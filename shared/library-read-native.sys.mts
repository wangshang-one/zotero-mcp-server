/** Read-only Zotero adapter. The notebook cache reconciles against local DB metadata.
 * Zotero's getAllIDs itself materializes its directory before our 10000-ID
 * guard: this upstream allocation is not a pre-allocation memory guarantee. */
import { BridgeError } from './gateway-error.sys.mjs';
import { editableMetadata } from './item-metadata-native.sys.mjs';
import { registerNotebookUI } from './notebook-ui.sys.mjs';
import { NativeNotebook } from './notebook-native.sys.mjs';
import type { IndexEnvironment, NotebookIndexIO } from './notebook-index-file.sys.mjs';
import {
  metadataFields,
  noteEtag,
  type LibraryIdentity,
  type LibraryDirectoryEntry,
  type LibraryItem,
  type LibraryRow,
  type LibraryResult,
  type LibraryScope,
  type LibraryReadAPI,
  type LibrarySourceQuery,
} from './library-read-contract.sys.mjs';
// Zotero's dynamic privileged API is deliberately confined to this adapter.
export type NativeZotero = Record<string, any>;
export type NativeLibraryIO = {
  hash(text: string): string;
  stat(path: string): Promise<{ type: string; size: number; lastModified: number }>;
  read(path: string, options: { maxBytes: number }): Promise<Uint8Array>;
  yield(): Promise<void>;
  schedule?(callback: () => void, ms: number): () => void;
  notebookIndex?: NotebookIndexIO;
  itemsErased?(items: { identity: LibraryIdentity; key: string }[]): Promise<void>;
};
const MAX_IDS = 10000,
  MAX_CACHE = 1024 * 1024,
  MAX_PDF = 32 * 1024 * 1024;
export class NativeLibraryReader implements LibraryReadAPI {
  private readonly notebook: NativeNotebook;
  private epoch = 0;
  private disposed = false;
  private observer: unknown;
  private refreshNotebookUI?: () => void;
  private fileStamps = new Map<string, string>();
  constructor(
    private readonly zotero: NativeZotero,
    private readonly io: NativeLibraryIO,
  ) {
    this.notebook = new NativeNotebook(
      zotero,
      io.hash,
      () => io.yield(),
      io.schedule,
      (revisionChanged = true) => {
        if (revisionChanged) this.epoch++;
        this.refreshNotebookUI?.();
      },
      io.notebookIndex && {
        io: io.notebookIndex,
        environment: () => ({
          profile: io.notebookIndex!.profile,
          userID: this.zotero.Users.getCurrentUserID() || null,
          libraries: this.directory()
            .map(({ libraryID, identity }): IndexEnvironment['libraries'][number] => [
              libraryID,
              identity.groupID,
            ])
            .sort(([a], [b]) => a - b),
        }),
      },
    );
    // Subscription reads no library contents, including when Library is off.
    this.observer = zotero.Notifier.registerObserver(
      {
        notify: (
          action: string,
          type: string,
          ids: number[],
          data?: Record<number, { key?: string; libraryID?: number; mcpNotebookWrite?: boolean }>,
        ) => {
          this.epoch++;
          this.notebook.notify(action, type, ids, data);
          if (action === 'delete' && type === 'item' && this.io.itemsErased) {
            const items = ids.flatMap((id) => {
              const { key, libraryID } = data?.[id] ?? {};
              const identity = libraryID === undefined ? undefined : this.identity(libraryID);
              return identity && typeof key === 'string' ? [{ identity, key }] : [];
            });
            if (items.length) return this.io.itemsErased(items);
          }
        },
      },
      ['item', 'item-tag', 'tag', 'collection', 'collection-item', 'group', 'trash', 'file', 'setting'],
      'mcp-library-read',
    );
  }
  startNotebook(markReviewed: Parameters<typeof registerNotebookUI>[2]) {
    const ui = registerNotebookUI(this.zotero, this.notebook, markReviewed, this.io.schedule);
    this.refreshNotebookUI = ui.refresh;
    void this.notebook.start(this.directory().map(({ libraryID }) => libraryID)).then(() => {
      if (!this.disposed)
        this.zotero.debug?.('AI Notebook index: ' + JSON.stringify(this.notebook.diagnostics()));
    });
    return () => {
      this.refreshNotebookUI = undefined;
      ui.close();
    };
  }

  notebookDiagnostics() {
    return this.notebook.diagnostics();
  }

  revision() {
    if (this.disposed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    return this.epoch;
  }
  close(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true;
      this.epoch++;
      this.fileStamps.clear();
      this.zotero.Notifier.unregisterObserver(this.observer);
    }
    return this.notebook.close();
  }
  /** Trusted settings directory only. Remote reads receive the approved subset. */
  identity(libraryID: number): LibraryIdentity | undefined {
    if (this.disposed) return undefined;
    const library = this.zotero.Libraries.get(libraryID);
    if (!library || !['user', 'group'].includes(library.libraryType)) return undefined;
    try {
      return {
        libraryID,
        type: library.libraryType,
        groupID:
          library.libraryType === 'group' ? this.zotero.Groups.getGroupIDFromLibraryID(libraryID) : null,
      };
    } catch {
      return undefined;
    }
  }
  directory(): LibraryDirectoryEntry[] {
    return this.zotero.Libraries.getAll()
      .filter((library: any) => ['user', 'group'].includes(library.libraryType))
      .flatMap((library: any) => {
        const identity = this.identity(library.libraryID);
        return identity
          ? [
              {
                libraryID: library.libraryID,
                name: String(library.name),
                libraryType: library.libraryType,
                identity,
              },
            ]
          : [];
      });
  }
  private itemIdentity(item: any): LibraryItem {
    return { libraryID: item.libraryID, key: item.key };
  }
  private async active(item: any, check: () => void): Promise<boolean> {
    const seen = new Set<number>();
    while (item) {
      check();
      if (item.deleted || seen.has(item.id) || seen.size >= 16) return false;
      seen.add(item.id);
      if (!item.parentID) return true;
      const parent = await this.zotero.Items.getAsync(item.parentID);
      check();
      if (!parent || parent.libraryID !== item.libraryID) return false;
      item = parent;
    }
    return false;
  }
  private async get(item: LibraryItem, check: () => void) {
    check();
    const value = await this.zotero.Items.getByLibraryAndKeyAsync(item.libraryID, item.key);
    check();
    return value && (await this.active(value, check)) ? value : undefined;
  }
  private async load(item: any, names: string[], check: () => void) {
    for (const name of names) {
      check();
      await item.loadDataType(name);
      check();
    }
  }
  private async collectionActive(collection: any, check: () => void): Promise<boolean> {
    const seen = new Set<number>();
    while (collection) {
      check();
      if (collection.deleted || seen.has(collection.id) || seen.size >= 256) return false;
      seen.add(collection.id);
      if (!collection.parentID) return true;
      const parent = await this.zotero.Collections.getAsync(collection.parentID);
      check();
      if (!parent || parent.libraryID !== collection.libraryID) return false;
      collection = parent;
    }
    return false;
  }
  private async row(
    item: any,
    scope: LibraryScope,
    check: () => void,
    includeEditable = false,
  ): Promise<LibraryRow | undefined> {
    const identity = this.itemIdentity(item),
      parent = item.parentKey ? { libraryID: item.libraryID, key: item.parentKey } : null;
    if (item.isNote()) {
      if (!scope.notes) return undefined;
      await this.load(item, ['note'], check);
      const html: string = item.getNote();
      // Large notes still need an etag for append, even when the read body does not fit.
      const note =
        html.length <= 65536 && new TextEncoder().encode(JSON.stringify(html)).length <= 240 * 1024
          ? html
          : null;
      return { type: 'note', item: identity, parent, note, etag: noteEtag(item, html, this.io.hash) };
    }
    if (item.isAnnotation()) {
      if (!scope.notes) return undefined;
      await this.load(item, ['annotation', 'annotationDeferred'], check);
      let pageIndex: number | null = null;
      try {
        const position = JSON.parse(item.annotationPosition || '{}');
        if (Number.isSafeInteger(position.pageIndex) && position.pageIndex >= 0)
          pageIndex = position.pageIndex;
      } catch {
        /* Missing/corrupt annotation position is unknown, not inferred. */
      }
      return {
        type: 'annotation',
        item: identity,
        parent,
        annotationType: item.annotationType || '',
        text: item.annotationText || '',
        comment: item.annotationComment || '',
        color: item.annotationColor || '',
        pageLabel: item.annotationPageLabel || null,
        pageIndex,
      };
    }
    await this.load(item, ['itemData'], check);
    if (item.isAttachment())
      return {
        type: 'attachment',
        item: identity,
        parent,
        title: item.getField('title') || '',
        contentType: item.attachmentContentType || '',
      };
    if (!item.isRegularItem()) return undefined;
    await this.load(item, ['creators', 'tags', 'collections'], check);
    const fields: Record<string, string> = {};
    for (const field of metadataFields) {
      const value = item.getField(field);
      if (value && (!includeEditable || String(value).length <= 65536)) fields[field] = String(value);
    }
    const collections: string[] = [];
    for (const id of item.getCollections()) {
      const collection = await this.zotero.Collections.getAsync(id);
      check();
      if (
        collection &&
        collection.libraryID === item.libraryID &&
        (await this.collectionActive(collection, check))
      )
        collections.push(collection.key);
    }
    const title = String(item.getField('title') || '');
    const row: Extract<LibraryRow, { type: 'item' }> = {
      type: 'item',
      item: identity,
      parent,
      itemType: item.itemType,
      title,
      fields,
      creators: item.getCreatorsJSON().map((creator: any) => ({
        creatorType: creator.creatorType || '',
        firstName: creator.firstName || '',
        lastName: creator.lastName || '',
        name: creator.name || '',
      })),
      tags: item.getTags().map((tag: any) => String(tag.tag)),
      collections: collections.sort(),
    };
    if (includeEditable) {
      const editable = {
        ...editableMetadata(this.zotero, item, this.io.hash),
        reusedFields: [] as string[],
        omittedFields: [] as string[],
      };
      const encoder = new TextEncoder();
      // Leave room for the editable field directory and the enclosing result.
      let remaining = 250 * 1024 - encoder.encode(JSON.stringify(row)).length;
      for (const [name, value] of Object.entries(editable.fields)) {
        if (
          (name === 'title' && value === title) ||
          (Object.hasOwn(fields, name) && fields[name] === value)
        ) {
          editable.reusedFields.push(name);
        } else {
          const size = encoder.encode(JSON.stringify({ [name]: value })).length;
          if (value === null || (value.length <= 65536 && size <= remaining)) {
            remaining -= size;
            continue;
          }
          editable.omittedFields.push(name);
        }
        delete editable.fields[name];
      }
      row.editable = editable;
    }
    return row;
  }
  private async ids(libraryID: number, collections: boolean, check: () => void): Promise<number[]> {
    check();
    const ids = await (collections ? this.zotero.Collections : this.zotero.Items).getAllIDs(libraryID);
    check();
    if (!Array.isArray(ids) || ids.length > MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
    return ids;
  }
  async read(
    query: LibrarySourceQuery,
    scope: LibraryScope,
    signal: AbortSignal,
    assert: () => void,
  ): Promise<LibraryResult> {
    const check = () => {
      if (signal.aborted) throw new BridgeError('CANCELLED');
      this.revision();
      assert();
    };
    check();
    if (
      query.kind === 'notebook-list' ||
      query.kind === 'notebook-dictionary' ||
      query.kind === 'notebook-queue' ||
      query.kind === 'notebook-validate'
    )
      return this.notebook.read(query, scope, check);
    if (query.kind === 'libraries') {
      const rows: LibraryRow[] = scope.libraries
        .map((id) => this.zotero.Libraries.get(id))
        .filter((library) => library && ['user', 'group'].includes(library.libraryType))
        .sort((a, b) => a.libraryID - b.libraryID)
        .map((library) => ({
          type: 'library',
          libraryID: library.libraryID,
          name: String(library.name),
          libraryType: library.libraryType,
        }));
      return {
        state: 'page',
        rows: rows.slice(query.offset, query.offset + query.limit),
        hasMore: query.offset + query.limit < rows.length,
        total: rows.length,
      };
    }
    const libraryID = 'libraryID' in query ? query.libraryID : query.item.libraryID;
    // Scope is checked again at the source, before retrieving any item object.
    if (!scope.libraries.includes(libraryID)) throw new BridgeError('FORBIDDEN');
    const library = this.zotero.Libraries.get(libraryID);
    if (!library || !['user', 'group'].includes(library.libraryType)) {
      if ('item' in query) return { state: 'not-found' };
      throw new BridgeError('FORBIDDEN');
    }
    if (query.kind === 'detail' || query.kind === 'children' || query.kind === 'text') {
      if (
        (query.kind === 'text' && !scope.text) ||
        (query.kind === 'children' && query.content !== 'attachments' && !scope.notes)
      )
        throw new BridgeError('FORBIDDEN');
      const target = await this.get(query.item, check);
      if (!target) return { state: 'not-found' };
      if (query.kind === 'detail') {
        const row = await this.row(target, scope, check, query.editable === true);
        return row ? { state: 'present', row } : { state: 'not-found' };
      }
      if (query.kind === 'text') return this.text(target, query, check);
      // Child directory is supplied by Zotero, including annotation parents.
      if (query.content === 'annotations' ? !target.isFileAttachment() : !target.isRegularItem())
        return { state: 'not-found' };
      await this.load(target, ['childItems'], check);
      const ids: number[] =
        query.content === 'attachments'
          ? target.getAttachments(false)
          : query.content === 'notes'
            ? target.getNotes(false)
            : target.getAnnotations(false, true);
      if (ids.length > MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
      return this.page(
        ids,
        query.offset,
        query.limit,
        scope,
        check,
        async (item) => item.parentKey === target.key && item.libraryID === target.libraryID,
      );
    }
    if (query.kind === 'collections') {
      const ids = await this.ids(libraryID, true, check),
        entries: any[] = [];
      for (let i = 0; i < ids.length; i++) {
        if (i % 32 === 0) {
          await this.io.yield();
          check();
        }
        const collection = await this.zotero.Collections.getAsync(ids[i]);
        check();
        if (
          collection &&
          collection.libraryID === libraryID &&
          (await this.collectionActive(collection, check))
        )
          entries.push(collection);
      }
      entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return {
        state: 'page',
        rows: entries.slice(query.offset, query.offset + query.limit).map((collection) => ({
          type: 'collection',
          item: this.itemIdentity(collection),
          name: collection.name,
          parentKey: collection.parentKey || null,
        })),
        hasMore: query.offset + query.limit < entries.length,
        total: entries.length,
      };
    }
    if (query.collection) {
      const collection = await this.zotero.Collections.getByLibraryAndKeyAsync(libraryID, query.collection);
      check();
      if (!collection || !(await this.collectionActive(collection, check)))
        return { state: 'page', rows: [], hasMore: false, total: 0 };
    }
    if (query.itemType && !this.zotero.ItemTypes.getID(query.itemType))
      throw new BridgeError('INVALID_INPUT');
    if (['note', 'annotation'].includes(query.itemType ?? '') && !scope.notes)
      throw new BridgeError('FORBIDDEN');
    return this.page(
      await this.ids(libraryID, false, check),
      query.offset,
      query.limit,
      scope,
      check,
      async (item) => {
        if (
          item.libraryID !== libraryID ||
          (query.itemType ? item.itemType !== query.itemType : !item.isRegularItem())
        )
          return false;
        if (query.collection) {
          await this.load(item, ['collections'], check);
          const keys = item
            .getCollections()
            .map((id: number) => this.zotero.Collections.getLibraryAndKeyFromID(id)?.key);
          if (!keys.includes(query.collection)) return false;
        }
        if (!query.search) return true;
        const needle = query.search.toLocaleLowerCase();
        if (item.isNote()) {
          await this.load(item, ['note'], check);
          return item.getNote().toLocaleLowerCase().includes(needle);
        }
        if (item.isAnnotation()) {
          await this.load(item, ['annotation'], check);
          return [item.annotationText, item.annotationComment].some(
            (value) => typeof value === 'string' && value.toLocaleLowerCase().includes(needle),
          );
        }
        if (item.isAttachment()) {
          await this.load(item, ['itemData'], check);
          return (item.getField('title') || '').toLocaleLowerCase().includes(needle);
        }
        // Metadata-only search cannot match hidden note/annotation/fulltext data.
        await this.load(item, ['itemData', 'creators', 'tags'], check);
        return [
          item.getField('title'),
          ...metadataFields.map((field) => item.getField(field)),
          ...item
            .getCreatorsJSON()
            .flatMap((creator: any) => [creator.name, creator.firstName, creator.lastName]),
          ...item.getTags().map((tag: any) => tag.tag),
        ].some(
          (value) =>
            typeof value === 'string' &&
            value.toLocaleLowerCase().includes(query.search!.toLocaleLowerCase()),
        );
      },
    );
  }
  private async page(
    ids: number[],
    offset: number,
    limit: number,
    scope: LibraryScope,
    check: () => void,
    accepts: (item: any) => Promise<boolean>,
  ): Promise<LibraryResult> {
    // Retain only sorted identities, not cloned item content, for paging/counts.
    const accepted: { id: number; key: string }[] = [];
    for (let i = 0; i < ids.length; i++) {
      if (i % 32 === 0) {
        await this.io.yield();
        check();
      }
      const item = await this.zotero.Items.getAsync(ids[i]);
      check();
      if (
        item &&
        scope.libraries.includes(item.libraryID) &&
        (await this.active(item, check)) &&
        (await accepts(item))
      )
        accepted.push({ id: item.id, key: item.key });
    }
    accepted.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const rows: LibraryRow[] = [];
    for (const entry of accepted.slice(offset, offset + limit)) {
      const item = await this.zotero.Items.getAsync(entry.id);
      check();
      const row = await this.row(item, scope, check);
      if (!row) throw new BridgeError('STATE_CHANGED');
      rows.push(row);
    }
    return { state: 'page', rows, hasMore: offset + limit < accepted.length, total: accepted.length };
  }
  private async stat(path: string, maxBytes: number, check: () => void) {
    check();
    const stat = await this.io.stat(path);
    check();
    if (stat.type !== 'regular') throw new BridgeError('PROVIDER_FAILED');
    if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > maxBytes)
      throw new BridgeError('RESULT_TOO_LARGE');
    return stat;
  }
  private track(path: string, stat: { size: number; lastModified: number }, check: () => void) {
    const next = JSON.stringify([stat.size, stat.lastModified]),
      previous = this.fileStamps.get(path);
    if (!this.fileStamps.has(path) && this.fileStamps.size >= 128) {
      this.fileStamps.clear();
      this.epoch++;
    }
    this.fileStamps.set(path, next);
    if (previous !== undefined && previous !== next) this.epoch++;
    check();
  }
  private async text(
    item: any,
    query: Extract<LibrarySourceQuery, { kind: 'text' }>,
    check: () => void,
  ): Promise<LibraryResult> {
    const unavailable = (
      reason: Extract<LibraryResult, { state: 'unavailable' }>['reason'],
    ): LibraryResult => ({ state: 'unavailable', reason });
    if (!item.isFileAttachment()) return unavailable('unsupported');
    const path = await item.getFilePathAsync();
    check();
    if (!path) return unavailable('missing-file');
    let before;
    try {
      before = await this.stat(path, MAX_PDF, check);
    } catch (error) {
      if ((error as { name?: string }).name === 'NotFoundError') return unavailable('missing-file');
      throw error;
    }
    this.track(path, before, check);
    const unchanged = async (
      file: string,
      original: { size: number; lastModified: number },
      budget: number,
    ) => {
      const after = await this.stat(file, budget, check);
      if (after.size !== original.size || after.lastModified !== original.lastModified)
        throw new BridgeError('STATE_CHANGED');
    };
    if (query.mode === 'indexed') {
      const state = await this.zotero.Fulltext.getIndexedState(item);
      check();
      if (
        ![this.zotero.Fulltext.INDEX_STATE_PARTIAL, this.zotero.Fulltext.INDEX_STATE_INDEXED].includes(state)
      )
        return unavailable('not-indexed');
      const cache = this.zotero.Fulltext.getItemCacheFile(item).path;
      let cacheStat, bytes;
      try {
        cacheStat = await this.stat(cache, MAX_CACHE, check);
        bytes = await this.io.read(cache, { maxBytes: MAX_CACHE + 1 });
        check();
      } catch (error) {
        if ((error as { name?: string }).name === 'NotFoundError') return unavailable('not-indexed');
        throw error;
      }
      this.track(cache, cacheStat, check);
      if (bytes.length > MAX_CACHE || bytes.length !== cacheStat.size) throw new BridgeError('STATE_CHANGED');
      await unchanged(cache, cacheStat, MAX_CACHE);
      await unchanged(path, before, MAX_PDF);
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return unavailable('corrupt');
      }
      if (!text.trim()) return unavailable('empty-text');
      return {
        state: 'text',
        mode: 'indexed',
        text: text.slice(query.offset, query.offset + 8192),
        hasMore: query.offset + 8192 < text.length,
        indexed: state === this.zotero.Fulltext.INDEX_STATE_INDEXED ? 'complete' : 'partial',
        pageIndex: null,
        pageLabel: null,
        totalPages: null,
      };
    }
    if (!item.isPDFAttachment()) return unavailable('unsupported');
    // Array page selection is verified against this host version's worker,
    // beyond the documented integer maxPages API. Do not guess on other hosts:
    // coercing [1] to integer 1 would silently return the wrong physical page.
    if (this.zotero.version !== '10.0.7' || typeof this.zotero.PDFWorker?.getFullText !== 'function')
      return unavailable('unsupported');
    let extracted;
    try {
      // The installed Zotero 10 document worker accepts explicit zero-based page
      // indices through getFullText's second argument. Native acceptance verifies
      // extractedPages=1 and distinct pages; older hosts fail closed below.
      extracted = await this.zotero.PDFWorker.getFullText(item.id, [query.pageIndex]);
      check();
    } catch (error) {
      check();
      return unavailable((error as { name?: string }).name === 'PasswordException' ? 'encrypted' : 'corrupt');
    }
    await unchanged(path, before, MAX_PDF);
    if (
      !extracted ||
      !Number.isSafeInteger(extracted.totalPages) ||
      extracted.totalPages < 1 ||
      typeof extracted.text !== 'string'
    )
      return unavailable('unsupported');
    if (query.pageIndex! >= extracted.totalPages) return unavailable('page-out-of-range');
    if (extracted.extractedPages !== 1) return unavailable('unsupported');
    if (!extracted.text.trim()) return unavailable('empty-text');
    if (extracted.text.length > 8192) throw new BridgeError('RESULT_TOO_LARGE');
    return {
      state: 'text',
      mode: 'pdf-page',
      text: extracted.text,
      hasMore: false,
      indexed: null,
      pageIndex: query.pageIndex!,
      pageLabel: null,
      totalPages: extracted.totalPages,
    };
  }
}

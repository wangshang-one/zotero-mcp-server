import { BridgeError } from './gateway-error.sys.mjs';
import {
  libraryRowKey,
  matchesNotebookFilter,
  NOTEBOOK_DIRECTORY_MAX_IDS as MAX_IDS,
  noteEtag,
  type LibraryItem,
  type LibraryResult,
  type LibraryRow,
  type LibraryScope,
  type LibrarySourceQuery,
} from './library-read-contract.sys.mjs';
import {
  DICTIONARY_MARKER,
  isNotebookNote,
  NOTEBOOK_MARKER,
  isDictionaryNote,
  parseDictionary,
  parseNotebook,
  readMetricResults,
  validateProposedNotebook,
  type MetricIssue,
  type MetricTable,
} from './notebook-codec.sys.mjs';
import {
  loadNotebookIndex,
  saveNotebookIndex,
  type IndexEnvironment,
  type IndexRow,
  type NotebookIndexIO,
} from './notebook-index-file.sys.mjs';

type Hash = (text: string) => string;
type Check = () => void;
type NotebookQuery = Extract<
  LibrarySourceQuery,
  { kind: 'notebook-list' | 'notebook-queue' | 'notebook-dictionary' | 'notebook-validate' }
>;
type Dictionary = Extract<LibraryResult, { state: 'notebook-dictionary' }>;
type NotebookRow = Extract<LibraryRow, { type: 'notebook' }>;
type QueueRow = Extract<LibraryRow, { type: 'notebook-queue' }>;
type ParsedNote = NonNullable<ReturnType<typeof parseNotebook>['note']>;
type NotebookProjection = {
  note?: Pick<ParsedNote, 'marker' | 'sections' | 'status'> & {
    table?: Pick<MetricTable, 'ids' | 'rows' | 'legacyStatus'>;
  };
  issues: MetricIssue[];
};
type NotebookContent = { note: any; parsed: NotebookProjection; etag: string };
type IndexedNote = { row: IndexRow; content?: NotebookContent };
type NoteMetadata = {
  id: number;
  key: string;
  parentID: number;
  parentKey: string;
  modified: number;
  version: number;
};
type PersistentIndex = {
  io: NotebookIndexIO;
  environment(): IndexEnvironment;
};
type Schedule = (callback: () => void, ms: number) => () => void;
type Notes = Awaited<ReturnType<NativeNotebook['childNotes']>>;
export type NotebookDictionaryGuard = {
  item: LibraryItem;
  etag: string;
  definitions: Dictionary['definitions'];
};
const READ_CHUNK = 32;
const METADATA_CHUNK = 256;
const FILE_DELAY = 3000;
const MAX_FILE_DELAY = 5 * 60 * 1000;
class NotebookMetadataError extends Error {}
const identity = ({ libraryID, key }: LibraryItem): LibraryItem => ({ libraryID, key });

export function assertOrdinaryNote(html: string) {
  if (isNotebookNote(html) || isDictionaryNote(html)) throw new BridgeError('FORBIDDEN');
}

function indexProjection(html: string): NotebookProjection {
  const { note, issues } = parseNotebook(html);
  if (!note) return { issues };
  const { table, marker, sections, status } = note;
  return {
    issues,
    note: {
      marker,
      sections,
      status,
      table: table && { ids: table.ids, rows: table.rows, legacyStatus: table.legacyStatus },
    },
  };
}

export class NativeNotebook {
  private readonly byNote = new Map<number, IndexedNote>();
  private readonly byParent = new Map<number, Set<number>>();
  private readonly libraries = new Map<number, Promise<void>>();
  private readonly pending = new Map<number, { cancel: () => void; run: () => void }>();
  private readonly updates = new Map<number, object>();
  private readonly running = new Set<Promise<void>>();
  private readonly rebuilds = new Map<number, { milliseconds: number; notes: number }>();
  private starting?: Promise<void>;
  private snapshot?: { environment: IndexEnvironment; watermark: number };
  private saving?: Promise<void>;
  private cancelSave?: () => void;
  private dirty = false;
  private saveDelay = FILE_DELAY;
  private metadataAvailable = true;
  private closing?: Promise<void>;
  private closed = false;

  constructor(
    private readonly zotero: any,
    private readonly hash: Hash,
    private readonly yieldRead: () => Promise<void> = async () => {},
    private readonly schedule?: Schedule,
    private readonly changed: (revisionChanged?: boolean) => void = () => {},
    private readonly persistent?: PersistentIndex,
  ) {}

  diagnostics() {
    const timings = [...this.rebuilds.values()];
    return {
      libraries: timings.length,
      notes: timings.reduce((total, entry) => total + entry.notes, 0),
      milliseconds: timings.reduce((total, entry) => total + entry.milliseconds, 0),
    };
  }

  close(): Promise<void> {
    return (this.closing ??= (async () => {
      const starting = this.starting;
      for (const { cancel, run } of [...this.pending.values()]) {
        cancel();
        if (!starting && this.persistent) run();
      }
      this.pending.clear();
      if (!starting && this.persistent) await Promise.all(this.running);
      this.closed = true;
      this.cancelSave?.();
      this.cancelSave = undefined;
      await this.saving;
      await this.flush();
      this.updates.clear();
      this.byNote.clear();
      this.byParent.clear();
    })());
  }

  async start(libraries: readonly number[]) {
    if (this.persistent) {
      await this.startPersistent().catch((error: unknown) => this.zotero.logError?.(error));
      return;
    }
    for (const id of libraries) {
      if (this.closed) return;
      await this.ensureLibrary(id).catch((error: unknown) => this.zotero.logError?.(error));
    }
  }

  private async search(libraryID: number, marker: string): Promise<number[]> {
    const search = new this.zotero.Search();
    search.libraryID = libraryID;
    search.addCondition('itemType', 'is', 'note');
    search.addCondition('note', 'contains', marker);
    const ids: number[] = await search.search();
    if (ids.length > MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
    return ids;
  }

  private ensureLibrary(libraryID: number) {
    if (this.persistent) return this.startPersistent();
    const existing = this.libraries.get(libraryID);
    if (existing) return existing;
    const rebuild = this.rebuild(libraryID).catch((error: unknown) => {
      this.libraries.delete(libraryID);
      throw error;
    });
    this.libraries.set(libraryID, rebuild);
    return rebuild;
  }

  private startPersistent() {
    if (this.starting) return this.starting;
    if (!this.persistent || this.closed || this.closing) return Promise.resolve();
    const environment = this.persistent.environment();
    if (JSON.stringify(environment) === JSON.stringify(this.snapshot?.environment)) return Promise.resolve();
    return (this.starting = this.initialize(environment).finally(() => {
      this.starting = undefined;
    }));
  }

  private async initialize(environment: IndexEnvironment) {
    const { io } = this.persistent!;
    this.snapshot = undefined;
    this.byNote.clear();
    this.byParent.clear();
    this.rebuilds.clear();
    const cached = this.metadataAvailable ? await loadNotebookIndex(io, environment) : undefined;
    if (this.closed) return;
    for (const row of cached?.rows ?? []) if (!this.updates.has(row[1])) this.setEntry(row[1], { row });
    this.changed(false);
    // Fence the scan at its start, and replay the whole boundary second next time.
    // Notifier edits are saved against this watermark even if their debounce is pending.
    await this.zotero.DB.waitForTransaction?.();
    const watermark = Math.floor(io.now() / 1000);
    try {
      for (const [libraryID] of environment.libraries) {
        if (this.closed) return;
        if (cached) await this.catchUp(libraryID, cached.watermark);
        else await this.rebuild(libraryID);
      }
    } catch (error) {
      if (!(error instanceof NotebookMetadataError)) throw error;
      this.disableMetadata(error);
      this.byNote.clear();
      this.byParent.clear();
      this.rebuilds.clear();
      for (const [libraryID] of environment.libraries) {
        if (this.closed) return;
        await this.rebuild(libraryID);
      }
    }
    if (this.closed) return;
    this.snapshot = { environment, watermark };
    this.markDirty();
    this.changed(false);
  }

  private disableMetadata(error: NotebookMetadataError) {
    if (!this.metadataAvailable) return;
    this.metadataAvailable = false;
    this.zotero.logError?.(error);
  }

  private async activeMetadata(
    libraryID: number,
    condition: string,
    params: number[],
    page = false,
  ): Promise<NoteMetadata[]> {
    // Check the live note and parent rows. A hard deletion may no longer have a
    // sync tombstone, so cached IDs are checked here regardless of their dates.
    try {
      return await this.zotero.DB.queryAsync(
        `SELECT note.itemID AS id, note.key, parent.itemID AS parentID, parent.key AS parentKey,
         CAST(strftime('%s', note.clientDateModified) AS INTEGER) AS modified, note.version
       FROM items note
       JOIN itemNotes link ON link.itemID = note.itemID
       JOIN items parent ON parent.itemID = link.parentItemID AND parent.libraryID = note.libraryID
       WHERE note.libraryID = ?
         AND NOT EXISTS (SELECT 1 FROM deletedItems WHERE itemID IN (note.itemID, parent.itemID))
         AND (${condition})${page ? ' ORDER BY note.itemID LIMIT ' + METADATA_CHUNK : ''}`,
        [libraryID, ...params],
      );
    } catch (cause) {
      throw new NotebookMetadataError('AI Notebook metadata query failed', { cause });
    }
  }

  private metadataByIDs(libraryID: number, ids: number[]) {
    return this.activeMetadata(libraryID, `note.itemID IN (${ids.map(() => '?').join(',')})`, ids);
  }

  private async catchUp(libraryID: number, watermark: number) {
    const changed = new Map<number, NoteMetadata>();
    const known = [...this.byNote.values()].filter(({ row }) => row[0] === libraryID);
    for (let i = 0; i < known.length && !this.closed; i += METADATA_CHUNK) {
      const batch = known.slice(i, i + METADATA_CHUNK);
      await this.yieldRead();
      if (this.closed) return;
      const live = new Map(
        (
          await this.metadataByIDs(
            libraryID,
            batch.map(({ row }) => row[1]),
          )
        ).map((row) => [row.id, row]),
      );
      if (this.closed) return;
      for (const {
        row: [, id, key, parentID, parentKey, modified, version],
      } of batch) {
        const current = live.get(id);
        if (!current) this.setEntry(id);
        else if (
          current.key !== key ||
          current.parentID !== parentID ||
          current.parentKey !== parentKey ||
          current.modified !== modified ||
          current.version !== version
        )
          changed.set(id, current);
      }
    }
    // A parent restored from Trash can make a child visible without changing the child.
    let after = 0;
    while (!this.closed) {
      const delta = await this.activeMetadata(
        libraryID,
        `note.itemID > ? AND (note.clientDateModified >= datetime(?, 'unixepoch')
          OR parent.clientDateModified >= datetime(?, 'unixepoch'))`,
        [after, watermark, watermark],
        true,
      );
      if (this.closed) return;
      const batch = new Map<number, NoteMetadata>();
      for (const row of delta) {
        if (changed.delete(row.id) || row.modified >= watermark || !this.byNote.has(row.id))
          batch.set(row.id, row);
      }
      await this.scan(libraryID, batch.keys(), batch);
      if (delta.length < METADATA_CHUNK) break;
      after = delta[delta.length - 1]!.id;
      await this.yieldRead();
    }
    await this.scan(libraryID, changed.keys(), changed);
  }

  private async rebuild(libraryID: number) {
    const start = Date.now();
    const ids = await this.search(libraryID, NOTEBOOK_MARKER);
    let notes = 0;
    for (let i = 0; i < ids.length && !this.closed; i += METADATA_CHUNK) {
      const batch = ids.slice(i, i + METADATA_CHUNK);
      const metadata =
        this.persistent && this.metadataAvailable
          ? new Map((await this.metadataByIDs(libraryID, batch)).map((row) => [row.id, row]))
          : undefined;
      notes += await this.scan(libraryID, batch, metadata);
    }
    if (this.closed) return;
    this.rebuilds.set(libraryID, { milliseconds: Math.max(0, Date.now() - start), notes });
    this.changed(false);
  }

  private async scan(libraryID: number, ids: Iterable<number>, metadata?: Map<number, NoteMetadata>) {
    let index = 0;
    let notes = 0;
    for (const id of ids) {
      if (this.closed) break;
      if (index++ % READ_CHUNK === 0) await this.yieldRead();
      if (this.closed || this.updates.has(id)) continue;
      const row = metadata?.get(id);
      const entry =
        metadata && !row ? undefined : await this.indexEntry(await this.zotero.Items.getAsync(id), row);
      if (this.closed) break;
      if (this.updates.has(id)) continue;
      this.setEntry(id, entry?.row[0] === libraryID ? entry : undefined);
      if (entry?.row[0] === libraryID) notes++;
    }
    return notes;
  }

  private async indexEntry(
    note: any,
    metadata?: NoteMetadata,
    html?: string,
  ): Promise<IndexedNote | undefined> {
    if (!note?.isNote() || note.deleted || !note.parentID) return;
    if (metadata && (metadata.key !== note.key || metadata.parentID !== note.parentID)) return;
    const parent = await this.zotero.Items.getAsync(note.parentID);
    if (!parent?.isRegularItem() || parent.deleted || parent.parentID || parent.libraryID !== note.libraryID)
      return;
    if (metadata && metadata.parentKey !== parent.key) return;
    if (html === undefined) {
      await note.loadDataType('note');
      html = note.getNote() as string;
    }
    if (note.deleted || parent.deleted || note.parentID !== parent.id || !isNotebookNote(html)) return;
    const parsed = indexProjection(html);
    return {
      row: [
        note.libraryID,
        note.id,
        note.key,
        parent.id,
        parent.key,
        metadata?.modified ?? 0,
        metadata?.version ?? note.version,
        parsed.note?.status ?? '!',
      ],
      content: { note, parsed, etag: noteEtag(note, html, this.hash) },
    };
  }

  private markDirty() {
    if (!this.snapshot || this.closed) return;
    this.dirty = true;
    if (this.schedule && !this.cancelSave && !this.saving)
      this.cancelSave = this.schedule(() => {
        this.cancelSave = undefined;
        void this.flush();
      }, this.saveDelay);
  }

  private flush(): Promise<void> {
    if (this.saving) return this.saving;
    if (!this.persistent || !this.snapshot || !this.dirty) return Promise.resolve();
    const { environment, watermark } = this.snapshot;
    const rows = [...this.byNote.values()].map(({ row }) => row);
    this.dirty = false;
    return (this.saving = saveNotebookIndex(this.persistent.io, environment, { watermark, rows })
      .then(() => {
        this.saveDelay = FILE_DELAY;
      })
      .catch((error: unknown) => {
        this.dirty = true;
        if (this.saveDelay === FILE_DELAY) this.zotero.logError?.(error);
        this.saveDelay = Math.min(this.saveDelay * 2, MAX_FILE_DELAY);
      })
      .finally(() => {
        this.saving = undefined;
        if (this.dirty) this.markDirty();
      }));
  }

  private async liveEntry(
    note: any,
    { html, rebuildOnMetadataError = true }: { html?: string; rebuildOnMetadataError?: boolean } = {},
  ) {
    if (!note?.isNote()) return;
    if (!this.persistent || !this.metadataAvailable) return this.indexEntry(note, undefined, html);
    try {
      const [row] = await this.metadataByIDs(note.libraryID, [note.id]);
      if (row) return this.indexEntry(note, row, html);
    } catch (error) {
      if (!(error instanceof NotebookMetadataError) || !rebuildOnMetadataError) throw error;
      if (this.metadataAvailable) {
        this.disableMetadata(error);
        this.snapshot = undefined;
      }
      await this.startPersistent();
      return this.indexEntry(note, undefined, html);
    }
  }

  private async content(entry: IndexedNote) {
    if (entry.content) return entry.content;
    const [, id, key, parentID] = entry.row;
    const note = await this.zotero.Items.getAsync(id);
    if (note?.key !== key || note?.parentID !== parentID) return;
    return (await this.indexEntry(note))?.content;
  }

  private setEntry(id: number, entry?: IndexedNote) {
    const previous = this.byNote.get(id);
    if (previous) {
      const parentID = previous.row[3];
      const siblings = this.byParent.get(parentID)!;
      siblings.delete(id);
      if (!siblings.size) this.byParent.delete(parentID);
      this.byNote.delete(id);
    }
    if (entry) {
      const parentID = entry.row[3];
      this.byNote.set(id, entry);
      const siblings = this.byParent.get(parentID) ?? new Set<number>();
      siblings.add(id);
      this.byParent.set(parentID, siblings);
    }
  }

  private removeItem(id: number) {
    if (!this.byNote.has(id) && !this.byParent.has(id)) return;
    this.setEntry(id);
    for (const { row } of this.indexed(id)) this.setEntry(row[1]);
    this.markDirty();
    this.changed();
  }

  notify(
    action: string,
    type: string,
    ids: readonly number[],
    data?: Record<number, { mcpNotebookWrite?: boolean }>,
  ) {
    if (this.closed || this.closing) return;
    if (type === 'group' && this.persistent) {
      // A group event can arrive while the previous directory is still being scanned.
      void this.start([]).then(() => this.start([]));
      return;
    }
    if (type !== 'item' || !['add', 'modify', 'delete', 'trash'].includes(action)) return;
    const deleting = action === 'delete' || action === 'trash';
    const startup = this.starting ?? (deleting ? Promise.allSettled(this.libraries.values()) : undefined);
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      this.pending.get(id)?.cancel();
      this.pending.delete(id);
      const update = {};
      this.updates.set(id, update);
      const finished = () => {
        if (this.updates.get(id) === update) this.updates.delete(id);
      };
      if (deleting) {
        this.removeItem(id);
        // Keep the tombstone until pending startup reads have installed their results.
        void Promise.resolve(startup).then(finished, finished);
        continue;
      }
      const run = () => {
        this.pending.delete(id);
        const task = this.update(id, update)
          .catch((error: unknown) => this.zotero.logError?.(error))
          .finally(() => {
            this.running.delete(task);
            finished();
          });
        this.running.add(task);
      };
      const cached = this.zotero.Items.get?.(id);
      if (
        action === 'modify' &&
        (!cached || cached.isNote()) &&
        !data?.[id]?.mcpNotebookWrite &&
        this.schedule
      )
        this.pending.set(id, { cancel: this.schedule(run, 2000), run });
      else run();
    }
  }

  private async update(id: number, token: object) {
    const item = await this.zotero.Items.getAsync(id);
    if (this.closed || !item) return;
    await (this.starting ?? this.libraries.get(item.libraryID));
    const current = () => !this.closed && this.updates.get(id) === token;
    if (!current()) return;
    if (item.deleted) {
      this.removeItem(id);
      return;
    }
    if (item.isRegularItem()) {
      // Restoring a paper can restore the visibility of its child notes in one event.
      await item.loadDataType('childItems');
      const ids: number[] = item.getNotes(false);
      for (const noteID of ids.slice(0, MAX_IDS)) {
        if (!current()) return;
        if (this.byNote.has(noteID) || this.updates.has(noteID)) continue;
        const entry = await this.liveEntry(await this.zotero.Items.getAsync(noteID));
        if (current() && !this.updates.has(noteID) && entry) {
          this.setEntry(noteID, entry);
          this.markDirty();
          this.changed();
        }
      }
      return;
    }
    const entry = await this.liveEntry(item);
    if (!current() || (!entry && !this.byNote.has(id))) return;
    this.setEntry(id, entry);
    this.markDirty();
    this.changed();
  }

  private indexed(parentID: number) {
    return [...(this.byParent.get(parentID) ?? [])].map((id) => this.byNote.get(id)!);
  }

  reviewState(item: any) {
    if (item.deleted) return;
    const isNote = item.isNote();
    const matches = ({ row }: IndexedNote) =>
      row[0] === item.libraryID && (isNote ? row[2] : row[4]) === item.key;
    const note = this.byNote.get(item.id);
    const entries = (isNote ? (note ? [note] : []) : this.indexed(item.id)).filter(matches);
    if (!entries.length) return;
    let unreviewed = 0,
      reviewed = 0,
      issues = entries.length > 1 ? 1 : 0;
    for (const { row } of entries) {
      if (row[7] === 'unreviewed') unreviewed++;
      else if (row[7] === 'reviewed') reviewed++;
      else issues++;
    }
    return { unreviewed, reviewed, issues };
  }

  async refreshReview(item: any) {
    if (this.closed || !item || item.deleted) return;
    const parent = item.isNote() && item.parentID ? await this.zotero.Items.getAsync(item.parentID) : item;
    if (!parent?.isRegularItem() || parent.deleted) return;
    // Let any startup scan finish without starting a library rebuild from the menu.
    await (this.starting ?? this.libraries.get(parent.libraryID));
    if (this.closed) return;
    const active = await this.childNotes(parent, () => {}, true);
    if (active.length > 1) throw new BridgeError('NOTEBOOK_CONFLICT');
    const [first] = active;
    const candidate =
      first && (await this.liveEntry(first.note, { html: first.html, rebuildOnMetadataError: false }));
    if (this.closed) return;
    const entry = candidate?.row[3] === parent.id ? candidate : undefined;
    const note = first?.note;
    const target =
      entry && (!item.isNote() || note.id === item.id)
        ? { parent: identity(parent), note: identity(note) }
        : undefined;
    const affected = new Set(this.byParent.get(parent.id));
    const entryID = entry?.row[1];
    if (entryID !== undefined) affected.add(entryID);
    const previous = [...affected].map((id) => [id, this.byNote.get(id)] as const);
    try {
      for (const id of affected) this.setEntry(id, id === entryID ? entry : undefined);
      this.markDirty();
      this.changed();
    } catch (error) {
      for (const [id, entry] of previous) this.setEntry(id, entry);
      throw error;
    }
    return target;
  }

  async childNotes(parent: any, check: Check, fresh = false) {
    await parent.loadDataType('childItems');
    if (fresh) await parent.reload(['childItems'], true);
    check();
    const ids: number[] = parent.getNotes(false);
    if (ids.length > MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
    const notes: { note: any; html: string }[] = [];
    for (const id of ids) {
      const note = await this.zotero.Items.getAsync(id);
      check();
      if (
        !note?.isNote() ||
        note.deleted ||
        note.parentID !== parent.id ||
        note.libraryID !== parent.libraryID
      )
        continue;
      await note.loadDataType('note');
      if (fresh && !note.hasChanged()) await note.reload(['primaryData', 'note'], true);
      check();
      if (note.deleted || note.parentID !== parent.id || note.libraryID !== parent.libraryID) continue;
      const html: string = note.getNote();
      if (isNotebookNote(html)) {
        if (fresh && note.hasChanged()) throw new BridgeError('STATE_CHANGED');
        notes.push({ note, html });
      }
    }
    return notes;
  }

  async dictionary(
    libraryID: number,
    check: Check,
    fresh = false,
  ): Promise<{
    report: Dictionary;
    guard?: NotebookDictionaryGuard;
  }> {
    const ids = await this.search(libraryID, DICTIONARY_MARKER);
    check();
    const candidates = [];
    for (const id of ids) {
      const note = await this.zotero.Items.getAsync(id);
      check();
      if (!note?.isNote() || note.deleted || note.parentID || note.libraryID !== libraryID) continue;
      if (fresh) {
        if (note.hasChanged()) throw new BridgeError('STATE_CHANGED');
        await note.reload(['primaryData'], true);
        check();
        if (note.deleted || note.parentID || note.libraryID !== libraryID) continue;
      }
      await note.loadDataType('note');
      if (fresh) await note.reload(['note'], true);
      check();
      if (!isDictionaryNote(note.getNote())) continue;
      candidates.push(note);
      if (candidates.length === 2) break;
    }
    const report: Dictionary = {
      state: 'notebook-dictionary',
      libraryID,
      notes: candidates.map(identity).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
      definitions: [],
      issues: [],
    };
    if (candidates.length !== 1) {
      report.issues.push({ code: candidates.length ? 'conflicting-dictionary' : 'missing-dictionary' });
      return { report };
    }
    const note = candidates[0];
    await note.loadDataType('note');
    if (fresh) await note.reload(['note'], true);
    check();
    const html: string = note.getNote();
    const parsed = parseDictionary(html);
    Object.assign(report, parsed);
    if (report.issues.length) return { report };
    return {
      report,
      guard: { item: identity(note), etag: noteEtag(note, html, this.hash), definitions: report.definitions },
    };
  }

  async verifyDictionary(guard: NotebookDictionaryGuard, check: Check) {
    const current = (await this.dictionary(guard.item.libraryID, check, true)).guard;
    if (!current || current.item.key !== guard.item.key || current.etag !== guard.etag)
      throw new BridgeError('STATE_CHANGED');
  }

  async read(query: NotebookQuery, scope: LibraryScope, check: Check): Promise<LibraryResult> {
    if (!scope.notes) throw new BridgeError('FORBIDDEN');
    const libraryID =
      'libraryID' in query
        ? query.libraryID
        : 'collection' in query
          ? query.collection?.libraryID
          : undefined;
    if (libraryID !== undefined && !scope.libraries.includes(libraryID)) throw new BridgeError('FORBIDDEN');
    if (query.kind === 'notebook-dictionary') return (await this.dictionary(query.libraryID, check)).report;
    if (query.kind === 'notebook-validate') {
      if ('libraryID' in query) {
        const { report } = await this.dictionary(query.libraryID, check);
        const validation = report.issues.length
          ? { issues: report.issues }
          : validateProposedNotebook(query, report.definitions);
        return {
          state: 'notebook-validation',
          ...validation,
        };
      }
      if (!scope.libraries.includes(query.item.libraryID)) return { state: 'not-found' };
      const note = await this.zotero.Items.getByLibraryAndKeyAsync(query.item.libraryID, query.item.key);
      check();
      if (!note?.isNote() || note.deleted) return { state: 'not-found' };
      const parent = note.parentID && (await this.zotero.Items.getAsync(note.parentID));
      check();
      if (parent?.deleted) return { state: 'not-found' };
      if (!parent?.isRegularItem() || parent.parentID || parent.libraryID !== note.libraryID)
        return { state: 'notebook-validation', issues: [{ code: 'invalid-parent' }] };
      await note.loadDataType('note');
      check();
      const notes = await this.childNotes(parent, check);
      const html: string = note.getNote();
      const { issues, results } = await this.notebookRow(
        parent,
        { note, parsed: parseNotebook(html), etag: noteEtag(note, html, this.hash) },
        async () => (await this.dictionary(note.libraryID, check)).report,
      );
      if (notes.length > 1) issues.push({ code: 'conflicting-notes' });
      return { state: 'notebook-validation', issues, ...(results.length ? { results } : {}) };
    }
    return this.list(query, scope, check);
  }

  private async collectionItems(target: LibraryItem, check: Check) {
    const manager = this.zotero.Collections;
    const ids = new Set<number>();
    const root = await manager.getByLibraryAndKeyAsync(target.libraryID, target.key);
    check();
    const ancestors = new Set<number>();
    let current = root;
    for (;;) {
      if (!current || current.deleted || current.libraryID !== target.libraryID || ancestors.has(current.id))
        return ids;
      if (!current.parentID) break;
      if (ancestors.size >= 256) throw new BridgeError('RESULT_TOO_LARGE');
      ancestors.add(current.id);
      current = await manager.getAsync(current.parentID);
      check();
    }
    const queue = [root];
    const visited = new Set([root.id]);
    for (const collection of queue) {
      if (collection.deleted) continue;
      await collection.loadDataType('childCollections');
      await collection.loadDataType('childItems');
      check();
      for (const id of collection.getChildItems(true, false)) ids.add(id);
      if (ids.size > MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
      for (const id of collection.getChildCollections(true, false)) {
        if (visited.has(id)) throw new BridgeError('STATE_CHANGED');
        if (visited.size >= MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
        visited.add(id);
        const child = await manager.getAsync(id);
        check();
        if (!child || child.libraryID !== target.libraryID || child.parentID !== collection.id)
          throw new BridgeError('STATE_CHANGED');
        queue.push(child);
      }
    }
    return ids;
  }

  private async notebookRow(
    parent: any,
    entry: NotebookContent | undefined,
    dictionary: () => Promise<Dictionary>,
  ): Promise<NotebookRow> {
    const row: NotebookRow = {
      type: 'notebook',
      item: identity(parent),
      note: null,
      etag: null,
      marker: null,
      status: null,
      sections: null,
      results: [],
      issues: [],
    };
    if (!entry) {
      row.issues.push({ code: 'conflicting-notes' });
      return row;
    }
    row.note = identity(entry.note);
    row.etag = entry.etag;
    const { parsed } = entry;
    row.issues = [...parsed.issues];
    if (!parsed.note) return row;
    const { table, marker, sections, status } = parsed.note;
    row.sections = sections;
    row.marker = marker;
    row.status = status;
    if (table) {
      const report = await dictionary();
      const typed = readMetricResults(table, report.issues.length ? undefined : report.definitions, status);
      row.results = typed.results.map(({ fields, ...result }) => ({
        ...result,
        fields: fields['source type'] === 'abstract' ? { ...fields, 'source type': 'abstract only' } : fields,
      }));
      row.issues.push(...typed.issues);
      const issue = report.issues[0];
      if (issue)
        row.issues.push({
          code:
            issue.code === 'missing-dictionary' || issue.code === 'conflicting-dictionary'
              ? issue.code
              : 'invalid-dictionary',
        });
    }
    return row;
  }

  private async list(
    query: Extract<NotebookQuery, { kind: 'notebook-list' | 'notebook-queue' }>,
    scope: LibraryScope,
    check: Check,
  ) {
    const libraries = new Set(query.collection ? [query.collection.libraryID] : []);
    if (query.kind === 'notebook-queue') {
      for (const item of query.items ?? []) libraries.add(item.libraryID);
    } else if (!query.collection) {
      for (const id of scope.libraries) libraries.add(id);
    }
    if ([...libraries].some((id) => !scope.libraries.includes(id))) throw new BridgeError('FORBIDDEN');
    for (const libraryID of libraries) {
      await this.ensureLibrary(libraryID);
      check();
    }
    const ids = query.collection
      ? await this.collectionItems(query.collection, check)
      : new Set(query.kind === 'notebook-list' ? this.byParent.keys() : []);
    if (query.kind === 'notebook-queue') {
      for (const [index, { libraryID, key }] of (query.items ?? []).entries()) {
        if (index % READ_CHUNK === 0) {
          await this.yieldRead();
          check();
        }
        const item = await this.zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
        check();
        if (item?.libraryID === libraryID && item.key === key) ids.add(item.id);
        if (ids.size > MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
      }
    }
    const reports = new Map<number, Promise<Dictionary>>();
    const report = (libraryID: number) => {
      const existing = reports.get(libraryID);
      if (existing) return existing;
      const next = this.dictionary(libraryID, check).then(({ report }) => report);
      reports.set(libraryID, next);
      return next;
    };
    const hasResultFilters =
      query.kind === 'notebook-list' && !!(query.sourceType || query.category || query.fieldPresent);
    const candidates: { parent: any; indexed?: IndexedNote; content?: NotebookContent }[] = [];
    let index = 0;
    for (const id of ids) {
      if (index++ % READ_CHUNK === 0) {
        await this.yieldRead();
        check();
      }
      const parent = await this.zotero.Items.getAsync(id);
      check();
      if (!parent?.isRegularItem() || parent.deleted || parent.parentID || !libraries.has(parent.libraryID))
        continue;
      const entries = this.indexed(id).filter(
        ({ row }) => row[0] === parent.libraryID && row[4] === parent.key,
      );
      if (query.kind === 'notebook-queue' ? entries.length > 0 : !entries.length) continue;
      if (candidates.length >= MAX_IDS) throw new BridgeError('RESULT_TOO_LARGE');
      if (query.kind === 'notebook-queue') {
        candidates.push({ parent });
        continue;
      }
      const indexed = entries.length === 1 ? entries[0] : undefined;
      const content =
        indexed && (query.marker !== undefined || query.status || hasResultFilters)
          ? await this.content(indexed)
          : undefined;
      check();
      if (query.marker !== undefined && query.marker !== content?.parsed.note?.marker) continue;
      if (query.status && query.status !== content?.parsed.note?.status) continue;
      if (!hasResultFilters) {
        candidates.push({ parent, indexed, content });
        continue;
      }
      const row = await this.notebookRow(parent, content, () => report(parent.libraryID));
      if (row.results.some((result) => matchesNotebookFilter(result, query)))
        candidates.push({ parent, indexed, content });
    }
    const order = ({ parent }: (typeof candidates)[number]) =>
      libraryRowKey({ type: 'notebook', item: identity(parent) });
    candidates.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
    const rows: (NotebookRow | QueueRow)[] = [];
    for (const { parent, indexed, content } of candidates.slice(query.offset, query.offset + query.limit)) {
      if (query.kind === 'notebook-queue') {
        rows.push({ type: 'notebook-queue', item: identity(parent) });
        continue;
      }
      const current = content ?? (indexed && (await this.content(indexed)));
      check();
      const row = await this.notebookRow(parent, current, () => report(parent.libraryID));
      if (hasResultFilters)
        row.results = row.results.filter((result) => matchesNotebookFilter(result, query));
      rows.push(row);
    }
    return {
      state: 'page' as const,
      rows,
      hasMore: query.offset + rows.length < candidates.length,
      total: candidates.length,
    };
  }
}

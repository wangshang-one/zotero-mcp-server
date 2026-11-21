import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { NativeLibraryReader } from '../shared/library-read-native.sys.mjs';
import { Gateway, type GatewayLimits } from '../shared/gateway-core.sys.mjs';
import { createLibraryReadHost } from '../shared/library-read-host.sys.mjs';
import { libraryBinding, type LibraryScope } from '../shared/library-read-contract.sys.mjs';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const runtime = {
  now: Date.now,
  createId: randomUUID,
  sha256,
  schedule(callback: () => void, ms: number) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};
export const pairingRuntime = {
  now: Date.now,
  id: randomUUID,
  secret: () => randomBytes(32).toString('hex'),
  code: () => '123456',
  hash: sha256,
  equal: (a: string, b: string) => a === b,
};
export function memoryStore(initial?: unknown) {
  let value = structuredClone(initial);
  return {
    async load() {
      return structuredClone(value);
    },
    async save(next: unknown) {
      value = structuredClone(next);
    },
    get value() {
      return structuredClone(value);
    },
  };
}
export function libraryFixture(limits: GatewayLimits = {}) {
  const itemFields = ['title', 'abstractNote', 'extra', 'DOI', 'publicationTitle', 'date', 'accessDate'];
  const calls = { content: 0, note: 0, annotation: 0, files: 0, pdf: 0, unregister: 0 },
    items = new Map<number, any>(),
    collections = new Map<number, any>(),
    files = new Map<string, { bytes: Uint8Array; size: number; lastModified: number }>();
  const libraries: { libraryID: number; name: string; libraryType: string; groupID?: number }[] = [
    { libraryID: 1, name: 'Generated personal', libraryType: 'user' },
    { libraryID: 2, name: 'Generated group', libraryType: 'group', groupID: 200 },
  ];
  let observer:
      | { notify(action?: string, type?: string, ids?: number[], data?: Record<number, object>): void }
      | undefined,
    beforeRead: (() => Promise<void>) | undefined;
  const key = (id: number) => 'I' + String(id).padStart(7, '0');
  const add = (id: number, kind = 'journalArticle', libraryID = 1, parentID?: number) => {
    const item: any = {
      id,
      key: key(id),
      libraryID,
      version: 0,
      dateModified: '2026-11-21 00:00:00',
      parentID,
      parentKey: parentID ? key(parentID) : false,
      itemType: kind,
      itemTypeID: kind === 'book' ? 2 : 1,
      deleted: false,
      title: 'Generated ' + id,
      fields: { abstractNote: 'Metadata abstract' },
      tags: ['public'],
      creators: [],
      collectionIDs: [],
      attachmentContentType: 'application/pdf',
      annotationText: 'HIDDEN annotation',
      annotationComment: 'HIDDEN comment',
      annotationType: 'highlight',
      annotationColor: '#ffd400',
      annotationPageLabel: 'iv',
      annotationPosition: '{"pageIndex":0}',
      async loadDataType() {
        calls.content++;
        await beforeRead?.();
      },
      getField(field: string) {
        calls.content++;
        return field === 'title' ? this.title : this.fields[field] || '';
      },
      getCreatorsJSON() {
        return this.creators;
      },
      getTags() {
        return this.tags.map((tag: string) => ({ tag }));
      },
      getCollections() {
        return this.collectionIDs;
      },
      isRegularItem() {
        return !['attachment', 'note', 'annotation'].includes(kind);
      },
      isAttachment() {
        return kind === 'attachment';
      },
      isFileAttachment() {
        return kind === 'attachment';
      },
      isPDFAttachment() {
        return this.attachmentContentType === 'application/pdf';
      },
      isNote() {
        return kind === 'note';
      },
      isAnnotation() {
        return kind === 'annotation';
      },
      getNote() {
        calls.note++;
        return 'HIDDEN note';
      },
      async getFilePathAsync() {
        calls.files++;
        return '/generated/' + id + '.pdf';
      },
      getAttachments() {
        return [...items.values()]
          .filter((item) => item.parentID === id && item.isAttachment())
          .map((item) => item.id);
      },
      getNotes() {
        return [...items.values()]
          .filter((item) => item.parentID === id && item.isNote())
          .map((item) => item.id);
      },
      getAnnotations(_trash: boolean, asIDs: boolean) {
        calls.annotation++;
        const rows = [...items.values()].filter((item) => item.parentID === id && item.isAnnotation());
        return asIDs ? rows.map((item) => item.id) : rows;
      },
    };
    items.set(id, item);
    return item;
  };
  for (let id = 1; id <= 7; id++) add(id);
  add(8, 'journalArticle', 2);
  const deleted = add(9);
  deleted.deleted = true;
  add(10, 'attachment', 1, 1);
  add(11, 'note', 1, 1);
  add(12, 'annotation', 1, 10);
  add(13, 'attachment', 1, 9);
  add(14, 'note');
  collections.set(1, {
    id: 1,
    key: 'COLL0001',
    libraryID: 1,
    name: 'Generated collection',
    parentID: false,
    parentKey: false,
    deleted: false,
  });
  items.get(1).collectionIDs = [1];
  const setFile = (path: string, text: string, size?: number) => {
    const bytes = new TextEncoder().encode(text);
    files.set(path, {
      bytes,
      size: size ?? bytes.length,
      lastModified: (files.get(path)?.lastModified ?? 0) + 1,
    });
  };
  setFile('/generated/10.pdf', 'generated PDF');
  setFile('/generated/10.cache', 'Indexed generated text');
  const z: any = {
    version: '10.0.7',
    Notifier: {
      registerObserver(value: any) {
        observer = value;
        return 1;
      },
      unregisterObserver() {
        calls.unregister++;
        observer = undefined;
      },
    },
    ItemTypes: {
      getID: (name: string) =>
        ['journalArticle', 'book', 'note', 'annotation', 'attachment'].includes(name) ? 1 : false,
    },
    ItemFields: {
      getItemTypeFields: (type: number) => (type === 1 ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 5, 6]),
      getName: (id: number) => itemFields[id],
      getID: (name: string) => itemFields.indexOf(name),
      isDate: (id: number) => itemFields[id] === 'date',
    },
    Date: { isMultipart: (value: string) => /^\d{4}-\d{2}-\d{2} /.test(value) },
    CreatorTypes: {
      getTypesForItemType: () => [{ name: 'author' }, { name: 'editor' }],
    },
    Groups: {
      getGroupIDFromLibraryID: (id: number) =>
        libraries.find((library) => library.libraryID === id)?.groupID ?? id * 100,
    },
    Libraries: {
      userLibraryID: 1,
      getAll: () => libraries,
      get: (id: number) => libraries.find((lib) => lib.libraryID === id),
    },
    Search: class {
      libraryID = 0;
      private marker = '';
      addCondition(field: string, _operator: string, value: string) {
        if (field === 'note') this.marker = value;
      }
      async search() {
        return [...items.values()]
          .filter(
            (item) =>
              item.libraryID === this.libraryID &&
              item.isNote() &&
              !item.deleted &&
              item.getNote().includes(this.marker),
          )
          .map((item) => item.id);
      }
    },
    Items: {
      async getAllIDs(id: number) {
        calls.content++;
        return [...items.values()].filter((item) => item.libraryID === id).map((item) => item.id);
      },
      async getAsync(id: number) {
        calls.content++;
        await beforeRead?.();
        return items.get(id);
      },
      async getByLibraryAndKeyAsync(id: number, key: string) {
        calls.content++;
        await beforeRead?.();
        return [...items.values()].find((item) => item.libraryID === id && item.key === key);
      },
    },
    Collections: {
      async getAllIDs(id: number) {
        return [...collections.values()].filter((item) => item.libraryID === id).map((item) => item.id);
      },
      async getAsync(id: number) {
        return collections.get(id);
      },
      async getByLibraryAndKeyAsync(id: number, key: string) {
        return [...collections.values()].find((item) => item.libraryID === id && item.key === key);
      },
      getLibraryAndKeyFromID(id: number) {
        return collections.get(id);
      },
    },
    Fulltext: {
      INDEX_STATE_PARTIAL: 2,
      INDEX_STATE_INDEXED: 3,
      async getIndexedState() {
        calls.files++;
        return 3;
      },
      getItemCacheFile(item: any) {
        return { path: '/generated/' + item.id + '.cache' };
      },
    },
    PDFWorker: {
      async getFullText(_id: number, pages: number[]) {
        calls.pdf++;
        return {
          text: pages[0] === 0 ? 'Generated first page' : 'Generated second page',
          totalPages: 2,
          extractedPages: pages[0]! < 2 ? 1 : 0,
        };
      },
    },
  };
  const io = {
    hash: pairingRuntime.hash,
    async stat(path: string) {
      calls.files++;
      const file = files.get(path);
      if (!file) throw Object.assign(new Error(), { name: 'NotFoundError' });
      return { type: 'regular', size: file.size, lastModified: file.lastModified };
    },
    async read(path: string, options: { maxBytes: number }) {
      calls.files++;
      return files.get(path)!.bytes.slice(0, options.maxBytes);
    },
    async yield() {
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
  const source = new NativeLibraryReader(z, io),
    instanceId = randomUUID(),
    gateway = new Gateway(
      runtime,
      { timeoutMs: 1000, maxResultBytes: 256 * 1024, ...limits },
      () => instanceId,
    );
  gateway.libraryRead.register(source);
  const scope: LibraryScope = { libraries: [1], notes: false, text: false };
  const enable = (next = scope, client = 'one') => {
    gateway.libraryRead.setPolicy(true, next);
    gateway.libraryRead.grant(
      client,
      libraryBinding(
        next,
        next.libraries.map((id) => source.identity(id)!),
      ),
    );
  };
  return {
    source,
    gateway,
    scope,
    enable,
    instanceId,
    z,
    io,
    calls,
    items,
    collections,
    libraries,
    files,
    add,
    setFile,
    key,
    notify(action?: string, type?: string, ids?: number[], data?: Record<number, object>) {
      observer?.notify(action, type, ids, data);
    },
    block(fn?: () => Promise<void>) {
      beforeRead = fn;
    },
    close() {
      gateway.close();
      source.close();
    },
  };
}
export function hostFixture(tracker?: Parameters<typeof createLibraryReadHost>[0]['tracker']) {
  const f = libraryFixture();
  f.gateway.close();
  const source = new NativeLibraryReader(f.z, f.io),
    instanceId = randomUUID(),
    pairingStore = memoryStore(),
    serviceStore = memoryStore(),
    scopeStore = memoryStore();
  let listening = false;
  const ports = {
    instanceId,
    runtime,
    pairingRuntime,
    pairingStore,
    serviceStore,
    scopeStore,
    source,
    userLibraryID: 1,
    directory: () => source.directory(),
    startListening() {
      listening = true;
    },
    stopListening() {
      listening = false;
    },
    listening: () => listening,
    ...(tracker ? { tracker } : {}),
  };
  return { ...f, ...ports, host: createLibraryReadHost(ports) };
}

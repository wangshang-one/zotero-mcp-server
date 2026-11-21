import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  allowsAutomatic,
  capabilityCatalog,
  destructiveChangeIds,
  isWriteCapability,
  libraryChangeIds,
  NOTE_TEXT_BYTES,
  noteChange,
  validateWrite,
  writeCapability,
  type Capability,
} from '../shared/capability-catalog.sys.mjs';
import {
  LibraryOperations,
  describeChange,
  type OperationAdapter,
  type OperationResult,
} from '../shared/note-mutation.sys.mjs';
import {
  BATCH_ITEMS,
  BATCH_PREVIEW_BYTES,
  BEFORE_BYTES,
  CLIENT_LIMIT,
  CLIENT_LOG_BYTES,
  HOUR_MS,
  HOURLY_ITEMS,
  PENDING_BATCHES,
  RETENTION_MS,
  REVIEW_MS,
  TERMINAL_BATCHES,
  beforeBytes,
  historyPreviewBytes,
  reservedBytes,
  validateLog,
  NATIVE_NOTEBOOK_CLIENT,
  type OperationLog,
} from '../shared/operation-log.sys.mjs';
import { libraryBinding, noteEtag } from '../shared/library-read-contract.sys.mjs';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import {
  ADD_BY_IDENTIFIER,
  IDENTIFIER_BATCH_ITEMS,
  IDENTIFIER_SOCKET_MS,
  LOOKUP_MS,
  identifierInput,
} from '../shared/item-identifier.sys.mjs';
import { MAX_CREATORS, METADATA_PREVIEW_LENGTH } from '../shared/item-metadata.sys.mjs';
import {
  NOTEBOOK_MY_NOTES,
  NOTEBOOK_WRITE,
  metricGrid,
  parseNotebook,
  renderNotebook,
  type MetricResult,
} from '../shared/notebook-codec.sys.mjs';
import {
  dictionaryHTML,
  grid,
  legacyGrid,
  legacyNotebookHTML,
  notebookHTML,
  result,
  sectionPreview,
} from './notebook-fixture.js';
import { NativeNoteAdapter } from '../shared/note-native.sys.mjs';
import {
  NOTEBOOK_PROTECTION_BYTES,
  notebookProtectionKey,
  NotebookProtectionStore,
} from '../shared/notebook-protection.sys.mjs';
import { createNoteReadHost } from '../shared/note-read-host.sys.mjs';
import { hostFixture, libraryFixture, pairingRuntime } from './library-fixture.js';

const hash = pairingRuntime.hash;
const item = { libraryID: 1, key: 'ABCDEFGH' };
const binding = libraryBinding({ libraries: [1], notes: true, text: false }, [
  { libraryID: 1, type: 'user', groupID: null },
]);
const signal = () => new AbortController().signal;
const create = { capability: 'note.create', parent: item, text: 'generated confidential note' } as const;
const ids = (batch: OperationResult) => batch.items.map((item) => item.itemId);
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
const tier2 = {
  id: 'fixture.edit',
  tier: 2,
  autoAllowed: false,
  objects: ['generated-item'],
  undo: 'none',
  inputSchema: { item: 'item' },
  targetField: 'item',
} as const satisfies Capability;

function fixture(native?: OperationAdapter, catalog?: readonly Capability[]) {
  let saved: unknown;
  let now = 100;
  let access = binding;
  let attempts = 0;
  let key = 0;
  let failWhen = (_value: OperationLog) => false;
  let beforeSave = async (_value: OperationLog) => {};
  let timer: { callback: () => void; deadline: number } | undefined;
  const client = randomUUID();
  const other = randomUUID();
  const store = {
    async load() {
      return structuredClone(saved);
    },
    async save(value: OperationLog) {
      await beforeSave(value);
      if (failWhen(value)) throw new Error('private store failure');
      saved = structuredClone(value);
    },
  };
  const adapter: OperationAdapter = native ?? {
    async prepare(command, check) {
      check();
      const target =
        command.capability === 'note.create' && !command.source
          ? { libraryID: command.subject.libraryID, key: 'N' + String(++key).padStart(7, '0') }
          : { libraryID: command.subject.libraryID, key: command.subject.key! };
      return {
        target,
        baseGuard: command.source?.afterGuard ?? null,
        before: null,
        afterHash: hash('after'),
        preview: { parentTitle: 'Generated title', beforeHTML: null, afterHTML: null, text: create.text },
      };
    },
    async execute(work, check, arm, saveStarted, seal) {
      check();
      await arm();
      check();
      saveStarted();
      attempts++;
      await seal(work.map(() => ({ afterGuard: hash('etag'), afterHash: hash('after') })));
    },
    async reconcile() {
      return 'unknown';
    },
  };
  const ports = {
    instanceId: randomUUID(),
    id: randomUUID,
    now: () => now,
    schedule(callback: () => void, ms: number) {
      const entry = { callback, deadline: now + ms };
      timer = entry;
      return () => {
        if (timer === entry) timer = undefined;
      };
    },
    store,
    adapter,
    catalog,
    libraryIdentity: (id: number) => access.identities.find((identity) => identity.libraryID === id),
    access(_client: string, target?: typeof item) {
      if (target && !access.scope.libraries.includes(target.libraryID)) throw new BridgeError('FORBIDDEN');
      return access;
    },
  };
  const engine = new LibraryOperations(ports);
  return {
    client,
    other,
    engine,
    ports,
    adapter,
    async ready() {
      await engine.initialize();
      await engine.setClientWrite(client, true, binding);
    },
    prepare: (items: unknown = [create], owner = client) => engine.prepare(owner, items, signal()),
    confirm: (batch: OperationResult, selected = ids(batch), owner = client) =>
      engine.confirm(batch.batchId, owner, selected),
    undo: (selection: unknown, owner = client) => engine.undo(owner, selection, signal()),
    async advance(ms: number) {
      now += ms;
      if (timer && timer.deadline <= now) timer.callback();
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    setAccess: (next: typeof binding) => {
      access = next;
    },
    beforeStoreSave: (fn: typeof beforeSave) => {
      beforeSave = fn;
    },
    failStore: (fn: typeof failWhen) => {
      failWhen = fn;
    },
    attempts: () => attempts,
    snapshot: () => structuredClone(saved) as OperationLog,
    seed: (value: unknown) => {
      saved = structuredClone(value);
    },
    log: (owner = client) => (saved as OperationLog).clients.find((row) => row.client === owner)!,
  };
}

const original =
  ' <div data-schema-version="9"><table><tr><td>Before</td></tr></table>' +
  '<div><img data-attachment-key="IMG23456" /><span data-annotation="x">A</span>' +
  '<span class="citation" data-citation="x">Citation</span><!-- </div> --></div></div>\n';

function nativeFixture(allowTier2 = true) {
  const read = libraryFixture();
  const parent = read.add(700);
  const first = read.add(701, 'note', 1, parent.id);
  const second = read.add(702, 'note', 1, parent.id);
  read.z.Libraries.get(1).editable = true;
  parent.isEditable = () => true;
  parent.hasChanged = () => false;
  parent.reload = async () => {};
  parent.getDisplayTitle = () => 'A generated parent';
  type Saved = { item: any; body: string; deleted: boolean; dateModified: string };
  const durable = new Map<string, Saved>();
  let staged: Map<string, Saved> | undefined;
  const stagedObjects = new Map<number, () => void>();
  const stagedMetadata = new Map<
    number,
    { title: string; fields: Record<string, string>; creators: unknown[] }
  >();
  const stagedItemState = new Map<
    number,
    {
      version: string;
      deleted: boolean;
      tags: [string, number][];
      members: number[];
      parentID: number | null;
      relations: Record<string, string[]>;
      dateAdded: string;
    }
  >();
  const stagedCollections = new Map<number, { name: string; parentKey: string | false; deleted: boolean }>();
  const restoreObjects = new Map<number, () => void>();
  const unloadedCollections: number[] = [];
  const rollback: (() => void)[] = [];
  let afterNativeSave = async () => {};
  let transactions = 0,
    saves = 0,
    transactionSaves = 0,
    serial = 0;
  let mode: 'normal' | 'setter-fails' | 'second-save-fails' | 'post-commit-error' = 'normal';
  let trashAutoEmptyDays: number | undefined;
  read.z.Prefs = {
    get(key: string) {
      assert.equal(key, 'trashAutoEmptyDays');
      return trashAutoEmptyDays;
    },
  };
  const recordSave = () => {
    saves++;
    transactionSaves++;
    if (mode === 'second-save-fails' && transactionSaves === 2) throw new Error('private native failure');
  };
  const attach = (note: any, body: string) => {
    note.getNote = () => body;
    note.isEditable = () => true;
    note.hasChanged = () => false;
    note.setOutsideBody = (html: string) => {
      body = html;
    };
    note.reload = async () => {
      const row = staged?.get(note.key) ?? durable.get(note.key);
      if (row) {
        body = row.body;
        note.deleted = row.deleted;
        note.dateModified = row.dateModified;
      }
    };
    note.setNote = (html: string) => {
      assert.ok(staged);
      if (mode === 'setter-fails') throw new Error('private native failure');
      body = html;
    };
    note.save = async () => {
      assert.ok(staged);
      recordSave();
      const wrapped = durable.has(note.key) ? body : '<div data-schema-version="9">' + body + '</div>';
      staged.set(note.key, {
        item: note,
        body: wrapped,
        deleted: !!note.deleted,
        dateModified: String(++serial),
      });
      await afterNativeSave();
    };
  };
  for (const note of [first, second]) {
    attach(note, original);
    durable.set(note.key, { item: note, body: original, dateModified: note.dateModified, deleted: false });
  }
  let newKey = 0,
    nextNoteId = 1000;
  read.z.Utilities = { generateObjectKey: () => 'NOTE' + String(++newKey).padStart(4, '0') };
  const saveObject = async (id: number, commit: () => void) => {
    assert.ok(staged);
    recordSave();
    stagedObjects.set(id, commit);
    await afterNativeSave();
    return id;
  };
  const metadataSetters = {
    setField(this: any, field: string, value: string | false) {
      const normalized = value === false ? '' : value.trim().normalize('NFC');
      if (field === 'title') this.title = normalized;
      else if (field === 'date' && normalized && !read.z.Date.isMultipart(normalized))
        this.fields[field] = '2026-01-01 ' + normalized;
      else if (field !== 'accessDate' || normalized !== '2026-01-01') this.fields[field] = normalized;
    },
    setCreators(this: any, creators: unknown[]) {
      this.creators = structuredClone(creators);
    },
    getCreatorsJSON(this: any) {
      return this.creators;
    },
    getField(this: any, field: string, raw = false, includeBaseMapped = false) {
      const mapped = includeBaseMapped && fieldFromBase(this.itemTypeID, read.z.ItemFields.getID(field));
      if (mapped) field = read.z.ItemFields.getName(mapped) ?? field;
      const value = field === 'title' ? this.title : this.fields[field] || '';
      return field === 'date' && !raw && read.z.Date.isMultipart(value) ? value.slice(11) : value;
    },
  };
  const enableItem = (item: any) => {
    let tags: [string, number][] = item.tags.map((tag: string) => [tag, 0]);
    let members: number[] = [...item.collectionIDs];
    let version: string = item.dateModified;
    let deleted: boolean = item.deleted;
    let parentID: number | null = item.parentID ?? null;
    let relations: Record<string, string[]> = {};
    let dateAdded: string = item.dateAdded ?? '2026-11-21 00:00:00';
    const metadata = () => ({
      title: item.title,
      fields: { ...item.fields },
      creators: structuredClone(item.creators ?? []),
    });
    let savedMetadata = metadata();
    if (item.isRegularItem()) Object.assign(item, metadataSetters);
    const nativeReload = item.reload;
    item.reload = async (types: string[] = ['primaryData', 'tags', 'collections', 'note']) => {
      if (item.isNote() && (types.includes('note') || types.includes('primaryData'))) {
        await nativeReload?.();
      }
      const state = stagedItemState.get(item.id);
      if (!item.isNote() && types.includes('primaryData')) {
        item.dateModified = state?.version ?? version;
        item.deleted = state?.deleted ?? deleted;
      }
      if (types.includes('primaryData')) {
        item.parentID = state?.parentID ?? (state ? null : parentID);
        item.dateAdded = state?.dateAdded ?? dateAdded;
      }
      if (types.includes('relations')) item.relations = structuredClone(state?.relations ?? relations);
      if (types.includes('tags')) item.manualTags = new Map(state?.tags ?? tags);
      if (types.includes('collections')) item.collectionIDs = [...(state?.members ?? members)];
      const currentMetadata = stagedMetadata.get(item.id) ?? savedMetadata;
      if (types.includes('itemData')) {
        item.title = currentMetadata.title;
        item.fields = { ...currentMetadata.fields };
      }
      if (types.includes('creators')) item.creators = structuredClone(currentMetadata.creators);
    };
    item.hasChanged ??= () => false;
    item.isEditable ??= () => true;
    item.getDisplayTitle ??= () => item.title;
    item.loadAllData = (reload: boolean) => {
      assert.equal(reload, true);
      return item.reload(['primaryData', 'itemData', 'creators', 'tags', 'collections', 'relations', 'note']);
    };
    item.isFileAttachment ??= () => false;
    item.relations = {};
    item.dateAdded = dateAdded;
    item.getRelations = () => structuredClone(item.relations);
    item.setRelations = (value: Record<string, string[]>) => (item.relations = structuredClone(value));
    Object.defineProperty(item, 'parentKey', {
      configurable: true,
      get: () => read.items.get(item.parentID)?.key || false,
      set: (key: string | false) => {
        item.parentID = [...read.items.values()].find((entry) => entry.key === key)?.id ?? null;
      },
    });
    item.toJSON = () => ({
      ...item.fields,
      itemType: item.itemType,
      key: item.key,
      title: item.title,
      version: item.version,
      dateModified: item.dateModified,
      dateAdded: item.dateAdded,
      deleted: item.deleted,
      creators: structuredClone(item.creators),
      tags: item.getTags(),
      relations: item.getRelations(),
      ...(item.parentID
        ? { parentItem: item.parentKey }
        : { collections: item.collectionIDs.map((id: number) => read.collections.get(id)?.key) }),
      ...(item.isNote() || item.isAttachment() ? { note: item.getNote() } : {}),
    });
    const fromJSON = item.fromJSON;
    item.fromJSON = (json: Record<string, any>, options?: { strict: boolean }) => {
      if (!options?.strict) return fromJSON.call(item, json);
      const { itemType, key, title, creators, tags, collections, relations, deleted, dateAdded, ...fields } =
        json;
      assert.equal(itemType, item.itemType);
      assert.equal(key, item.key);
      item.title = title;
      item.creators = structuredClone(creators);
      item.manualTags = new Map(tags.map(({ tag, type }: { tag: string; type: number }) => [tag, type]));
      item.collectionIDs = collections.map(
        (key: string) => [...read.collections.values()].find((row) => row.key === key)?.id,
      );
      item.setRelations(relations);
      item.fields = fields;
      item.deleted = deleted;
      item.dateAdded = dateAdded;
    };
    item.getTags = () => [...item.manualTags].map(([tag, type]) => ({ tag, type }));
    item.addTag = (tag: string, type: number) => item.manualTags.set(tag, type);
    item.removeTag = (tag: string) => item.manualTags.delete(tag);
    item.addToCollection = (id: number) => item.collectionIDs.push(id);
    item.removeFromCollection = (id: number) =>
      (item.collectionIDs = item.collectionIDs.filter((member: number) => member !== id));
    const commit = () => {
      tags = [...item.manualTags];
      members = [...item.collectionIDs];
      version = item.dateModified;
      deleted = item.deleted;
      parentID = item.parentID;
      relations = item.getRelations();
      dateAdded = item.dateAdded;
      savedMetadata = metadata();
    };
    if (item.isNote()) {
      const nativeSave = item.save;
      item.save = async () => {
        await nativeSave();
        const state = snapshot(staged!.get(item.key)!.dateModified);
        stagedItemState.set(item.id, state);
        stagedObjects.set(
          item.id,
          () => ({ tags, members, version, parentID, relations, dateAdded } = state),
        );
        return item.id;
      };
    } else {
      item.save = () => {
        item.dateModified = String(++serial);
        const state = snapshot(item.dateModified);
        const nextMetadata = metadata();
        stagedItemState.set(item.id, state);
        stagedMetadata.set(item.id, nextMetadata);
        return saveObject(item.id, () => {
          ({ tags, members, version, deleted, parentID, relations, dateAdded } = state);
          savedMetadata = nextMetadata;
          read.items.set(item.id, item);
        });
      };
    }
    const snapshot = (version: string) => ({
      tags: [...item.manualTags] as [string, number][],
      members: [...item.collectionIDs],
      version,
      deleted: item.deleted,
      parentID: item.parentID ?? null,
      relations: item.getRelations(),
      dateAdded: item.dateAdded,
    });
    item.commitOutside = commit;
    item.manualTags = new Map(tags);
    return item;
  };
  class TestCollection {
    id = 0;
    libraryID = 1;
    key = '';
    parentKey: string | false = false;
    name = '';
    deleted = false;
    get parentID() {
      return [...read.collections.values()].find(
        (entry) => entry.libraryID === this.libraryID && entry.key === this.parentKey,
      )?.id;
    }
    isEditable = () => true;
    hasChanged = () => false;
    async loadPrimaryData() {}
    async loadDataType() {}
    async reload() {
      const next = stagedCollections.get(this.id);
      if (next) Object.assign(this, next);
      else restoreObjects.get(-this.id)?.();
    }
    getChildItems(ids: boolean, includeDeleted: boolean) {
      const children = [...read.items.values()].filter(
        (item) => item.collectionIDs.includes(this.id) && (includeDeleted || !item.deleted),
      );
      return ids ? children.map(({ id }) => id) : children;
    }
    getChildCollections(ids: boolean, includeDeleted: boolean) {
      const children = [...read.collections.values()].filter(
        (entry) => entry.parentID === this.id && (includeDeleted || !entry.deleted),
      );
      return ids ? children.map(({ id }) => id) : children;
    }
    commitOutside() {
      const { name, parentKey, deleted } = this;
      read.collections.set(this.id, this);
      restoreObjects.set(-this.id, () => Object.assign(this, { name, parentKey, deleted }));
    }
    async save() {
      this.id ||= 1000 + newKey;
      const entries = [this];
      const stage = (collection: TestCollection) => {
        const { name, parentKey, deleted } = collection;
        stagedCollections.set(collection.id, { name, parentKey, deleted });
      };
      if (this.deleted) {
        for (const entry of entries) {
          for (const child of entry.getChildCollections(false, false)) {
            child.deleted = true;
            entries.push(child);
          }
        }
      }
      entries.forEach(stage);
      const id = await saveObject(-this.id, () => entries.forEach((entry) => entry.commitOutside()));
      // Saving may register a new object before the enclosing transaction commits.
      read.collections.set(this.id, this);
      return id;
    }
  }
  read.z.Collection = TestCollection;
  read.z.Collections.unload = (id: number) => {
    unloadedCollections.push(id);
    read.collections.delete(id);
  };
  read.z.Items.unload = (id: number) => read.items.delete(id);
  const makeCollection = (id: number, libraryID: number, name: string, parentKey?: string) => {
    const collection = Object.assign(new TestCollection(), {
      id,
      libraryID,
      name,
      key: 'COLL' + String(id).padStart(4, '0'),
      parentKey: parentKey || false,
    });
    collection.commitOutside();
    return collection;
  };
  const collection = makeCollection(1, 1, 'Generated collection');
  const nested = makeCollection(2, 1, 'Nested', collection.key);
  const groupCollection = makeCollection(3, 2, 'Group collection');
  const addedFields = { ISBN: 7, publisher: 8, university: 9 };
  const regularTypes = ['journalArticle', 'book', 'thesis'];
  const itemFieldID = read.z.ItemFields.getID;
  const itemFieldName = read.z.ItemFields.getName;
  const itemTypeFields = read.z.ItemFields.getItemTypeFields;
  read.z.ItemFields.getID = (name: keyof typeof addedFields) => addedFields[name] ?? itemFieldID(name);
  read.z.ItemFields.getName = (id: number) => Object.keys(addedFields)[id - 7] ?? itemFieldName(id);
  read.z.ItemFields.getItemTypeFields = (id: number) => [
    ...itemTypeFields(id),
    ...(id === 2 ? [7, 8] : id === 3 ? [9] : []),
  ];
  read.z.ItemFields.isValidForType = (field: number, id: number) =>
    read.z.ItemFields.getItemTypeFields(id).includes(field);
  const fieldFromBase = (type: number, field: number) =>
    type === 3 && field === addedFields.publisher ? addedFields.university : false;
  Object.assign(read.z.ItemFields, { getFieldIDFromTypeAndBase: fieldFromBase });
  Object.assign(read.z.CreatorTypes, {
    getPrimaryIDForType: (type: number) => (type === 3 ? 2 : 1),
    getName: (id: number) => (id === 2 ? 'editor' : 'author'),
  });
  read.z.ItemTypes.getID = (type: string) => regularTypes.indexOf(type) + 1 || false;
  read.z.ItemTypes.getLocalizedString = (id: number) => ['Journal article', 'Book', 'Thesis'][id - 1] ?? '';
  read.z.Item = class {
    constructor(readonly kind: string | number) {
      if (typeof kind === 'number') Object.assign(this, metadataSetters);
    }
    id = ++nextNoteId;
    key = '';
    libraryID = 0;
    version = 0;
    deleted = false;
    parentID: number | null = null;
    tags = [];
    collectionIDs = [];
    title = 'Generated note';
    fields: Record<string, string> = {};
    creators = [];
    get itemType() {
      return typeof this.kind === 'number' ? regularTypes[this.kind - 1] : 'note';
    }
    isRegularItem = () => typeof this.kind === 'number';
    isNote = () => this.kind === 'note';
    get itemTypeID() {
      return this.kind;
    }
    getDisplayTitle = () => this.title;
    getCollections = () => this.collectionIDs;
    getRelations = () => ({});
    getNotes = () =>
      [...read.items.values()]
        .filter((item) => item.parentID === this.id && item.isNote())
        .map((item) => item.id);
    getAttachments = () =>
      [...read.items.values()]
        .filter((item) => item.parentID === this.id && item.isAttachment())
        .map((item) => item.id);
    fromJSON(json: Record<string, any>) {
      assert.equal(this.isRegularItem(), true);
      for (const [field, value] of Object.entries(json)) {
        if (field !== 'itemType' && field !== 'creators') {
          assert.ok(
            read.z.ItemFields.isValidForType(read.z.ItemFields.getID(field), this.itemTypeID as number),
          );
        }
        if (field === 'creators') this.creators = value;
        else if (field === 'title') this.title = value;
        else if (field !== 'itemType') this.fields[field] = value;
      }
    }
    async loadPrimaryData() {
      if (this.isNote()) attach(this, '');
      enableItem(this);
    }
    async loadDataType() {}
  };
  read.z.DB = {
    async queryAsync(sql: string, [libraryID, ...fields]: number[]) {
      assert.match(sql, /WHERE items\.libraryID = \?/);
      return [...read.items.values()]
        .filter((item) => item.libraryID === libraryID && !item.deleted)
        .flatMap((item) =>
          fields.flatMap((fieldID) => {
            const value = item.getField(read.z.ItemFields.getName(fieldID));
            return value ? [{ key: item.key, itemTypeID: item.itemTypeID, fieldID, value }] : [];
          }),
        );
    },
    addCurrentCallback(type: string, callback: () => void) {
      assert.equal(type, 'rollback');
      rollback.push(callback);
    },
    async executeTransaction(task: () => Promise<unknown>) {
      assert.equal(staged, undefined);
      staged = new Map();
      transactionSaves = 0;
      transactions++;
      let committed = false;
      try {
        const result = await task();
        for (const [key, row] of staged) {
          durable.set(key, row);
          read.items.set(row.item.id, row.item);
          read.notify();
        }
        for (const commit of stagedObjects.values()) commit();
        committed = true;
        if (mode === 'post-commit-error') throw new Error('private post-commit failure');
        return result;
      } catch (error) {
        if (!committed) {
          stagedMetadata.clear();
          stagedItemState.clear();
          stagedCollections.clear();
          for (const callback of rollback) callback();
        }
        throw error;
      } finally {
        staged = undefined;
        stagedObjects.clear();
        stagedMetadata.clear();
        stagedItemState.clear();
        stagedCollections.clear();
        rollback.length = 0;
      }
    },
  };
  const itemURI = (item: any) => 'https://zotero.invalid/libraries/' + item.libraryID + '/items/' + item.key;
  const replace = 'dc:replaces';
  read.z.URI = { getItemURI: itemURI };
  read.z.Relations = {
    replacedItemPredicate: replace,
    async getByObject(_type: string, uri: string) {
      return [...read.items.values()].flatMap((subject) =>
        Object.entries(subject.relations ?? {}).flatMap(([predicate, urls]) =>
          (urls as string[]).includes(uri) ? [{ subject, predicate }] : [],
        ),
      );
    },
  };
  read.z.Items.merge = (master: any, others: any[]) =>
    read.z.DB.executeTransaction(async () => {
      for (const other of others) {
        for (const id of [...other.getNotes(true), ...other.getAttachments(true)]) {
          const child = read.items.get(id)!;
          child.parentID = master.id;
          await child.save();
        }
        master.dateAdded = [master.dateAdded, other.dateAdded].sort()[0];
        master.collectionIDs = [...new Set([...master.collectionIDs, ...other.collectionIDs])];
        for (const { tag, type } of other.getTags())
          if (master.manualTags.get(tag) !== 0) master.addTag(tag, type);
        for (const [predicate, urls] of Object.entries(other.getRelations()))
          master.relations[predicate] = [
            ...new Set([
              ...(master.relations[predicate] ?? []),
              ...(urls as string[]).filter((uri) => uri !== itemURI(master)),
            ]),
          ];
        const uri = itemURI(other);
        for (const { subject, predicate } of await read.z.Relations.getByObject('item', uri)) {
          if (predicate === replace || subject === master || subject.libraryID !== master.libraryID) continue;
          subject.relations[predicate] = [
            ...new Set([
              ...subject.relations[predicate].filter((value: string) => value !== uri),
              itemURI(master),
            ]),
          ];
          await subject.save();
        }
        delete other.relations[replace];
        master.relations[replace] = [...new Set([...(master.relations[replace] ?? []), uri])];
        other.deleted = true;
        await other.save();
      }
      await master.save();
    });
  const translator = new Map<string, () => unknown[] | Promise<unknown[]>>();
  const lookupCalls: Record<string, string>[] = [];
  const lookupTimers = new Set<() => void>();
  read.z.Translate = {
    Search: class {
      identifier: Record<string, string> = {};
      ERROR_NO_RESULTS = 'No items returned from any translator';
      complete(_success: boolean, _error?: Error) {}
      setIdentifier(identifier: Record<string, string>) {
        this.identifier = identifier;
      }
      async getTranslators() {
        return ['generated'];
      }
      setTranslator(translators: string[]) {
        assert.deepEqual(translators, ['generated']);
      }
      async translate(options: object) {
        assert.deepEqual(options, { libraryID: false, saveAttachments: false, saveNotes: false });
        lookupCalls.push(this.identifier);
        try {
          const result = await translator.get(Object.values(this.identifier)[0]!)?.();
          if (result?.length) return result;
          this.complete(true);
        } catch (error) {
          this.complete(false, error as Error);
        }
        throw this.ERROR_NO_RESULTS;
      }
    },
  };
  let reviewState: unknown;
  let reviewBackup: unknown;
  let protectionReads = 0;
  let protectionWrites = 0;
  const protection = new NotebookProtectionStore({
    async load() {
      protectionReads++;
      return structuredClone(reviewState);
    },
    async save(value) {
      protectionWrites++;
      reviewState = structuredClone(value);
    },
    async moveToBackup() {
      if (reviewState === undefined) return;
      reviewBackup = reviewState;
      reviewState = undefined;
    },
  });
  Object.assign(read.io, {
    itemsErased: (items: { identity: (typeof binding.identities)[number]; key: string }[]) =>
      protection.prune(
        new Map(items.map(({ identity, key }) => [notebookProtectionKey(identity, key, hash), new Set()])),
      ),
  });
  const reopenAdapter = () =>
    new NativeNoteAdapter(
      read.z,
      hash,
      (callback, ms) => {
        assert.equal(ms, LOOKUP_MS);
        lookupTimers.add(callback);
        return () => {
          lookupTimers.delete(callback);
        };
      },
      protection,
    );
  const f = fixture(reopenAdapter());
  read.enable(binding.scope, f.client);
  const identity = (note: any) => ({ libraryID: note.libraryID, key: note.key });
  const update = (note: any, body: string) => {
    note.setOutsideBody(body);
    note.dateModified = String(++serial);
    durable.set(note.key, { item: note, body, dateModified: note.dateModified, deleted: note.deleted });
    read.notify();
  };
  const append = (note: any, text = '<script>&\r\nnext') => ({
    capability: 'note.append',
    item: identity(note),
    baseEtag: noteEtag(note, note.getNote(), hash),
    text,
  });
  return {
    ...f,
    async ready() {
      await f.ready();
      if (allowTier2) await f.engine.setClientTier2(f.client, true);
    },
    first,
    second,
    parent,
    read,
    reopenAdapter,
    protection,
    protectionState: () => structuredClone(reviewState),
    protectionBackup: () => structuredClone(reviewBackup),
    protectionReads: () => protectionReads,
    protectionWrites: () => protectionWrites,
    setProtectionState: (value: unknown) => {
      reviewState = value;
    },
    durable,
    append,
    update,
    identity,
    create: { ...create, parent: identity(parent) },
    enableItem,
    collection,
    nested,
    groupCollection,
    makeCollection,
    unloadedCollections,
    translator,
    lookupCalls,
    lookupTimers,
    saves: () => saves,
    afterNativeSave: (fn: typeof afterNativeSave) => {
      afterNativeSave = fn;
    },
    transactions: () => transactions,
    setTrashAutoEmptyDays: (days: number) => (trashAutoEmptyDays = days),
    mode(value: typeof mode) {
      mode = value;
    },
  };
}

test('capabilities declare a tier, object set, input schema and reversible strategy for tier 1', () => {
  assert.equal(new Set(capabilityCatalog.map((entry) => entry.id)).size, capabilityCatalog.length);
  for (const entry of capabilityCatalog as readonly Capability[]) {
    assert.equal(typeof entry.autoAllowed, 'boolean', entry.id);
    assert.ok([0, 1, 2, 'reserved'].includes(entry.tier), entry.id);
    assert.ok(entry.objects.length && Object.hasOwn(entry, 'inputSchema'), entry.id);
    if (entry.tier === 1) {
      assert.ok(entry.undo !== 'none' && entry.undo?.action, entry.id);
      assert.equal(typeof entry.undo.storesBefore, 'boolean');
    }
  }
  assert.deepEqual(
    capabilityCatalog.filter(isWriteCapability).map((entry) => entry.id),
    [
      'note.create',
      'note.append',
      'note.replace',
      ...libraryChangeIds,
      ...destructiveChangeIds,
      'metadata.edit',
      ADD_BY_IDENTIFIER,
      NOTEBOOK_WRITE,
      NOTEBOOK_MY_NOTES,
    ],
  );
  assert.equal(capabilityCatalog.find((entry) => entry.id === 'metadata.edit')?.autoAllowed, false);
  const futureMetadata = {
    ...capabilityCatalog.find((entry) => entry.id === 'note.create')!,
    id: 'metadata.edit',
  };
  assert.equal(allowsAutomatic(futureMetadata), false);
});

function notebookFixture(allowTier2 = true) {
  const f = nativeFixture(allowTier2);
  for (const item of [f.parent, f.first, f.second, f.read.items.get(14)]) f.enableItem(item);
  const definitions = f.read.add(725, 'note');
  definitions.getNote = () => dictionaryHTML;
  f.enableItem(definitions);
  const write = (results: MetricResult[] = [result()], note?: any, parent = f.parent) => ({
    capability: NOTEBOOK_WRITE,
    parent: f.identity(parent),
    results,
    sections: {},
    ...(note ? { note: { item: f.identity(note), baseEtag: f.append(note).baseEtag } } : {}),
  });
  const tags = () => [...f.parent.manualTags].sort();
  return { ...f, definitions, write, tags };
}

test('notebook create and replace use opt-in automation and support guarded undo with exact HTML', async (t) => {
  const f = notebookFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const tags = f.tags();
  const creation = await f.prepare([f.write()]);
  assert.equal(creation.state, 'pending');
  assert.equal(creation.items[0]?.tier, 1);
  assert.deepEqual(f.engine.pending()[0]?.items[0]?.notebook, {
    before: null,
    after: grid(),
    beforeText: [],
    afterText: sectionPreview,
  });
  const created = await f.confirm(creation);
  assert.equal(created.approval, 'user');
  assert.equal(created.items[0]?.undoState, 'available');
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  const before = note.getNote();
  assert.deepEqual(f.tags(), tags);

  await f.engine.setClientAutomatic(f.client, NOTEBOOK_WRITE, true);
  const written = '12.50e3 mW';
  const after = grid('R2');
  after.at(-1)![1] = written;
  const replacement = await f.prepare([f.write([result('R2', written)], note)]);
  const saved = await f.engine.status(f.client, replacement.batchId);
  assert.equal(saved.state, 'committed');
  assert.equal(saved.approval, 'automatic');
  assert.equal(saved.items[0]?.tier, 1);
  const details = (await f.engine.describeBatch(f.client, saved.batchId)).get(
    saved.items[0]!.itemId,
  )?.details;
  assert.ok(details && 'notebook' in details);
  assert.deepEqual(details.notebook.preview, {
    before: grid(),
    after,
    beforeText: sectionPreview,
    afterText: sectionPreview,
  });
  assert.deepEqual(metricGrid(parseNotebook(note.getNote()).note!.table!), after);
  assert.deepEqual(validateLog(f.snapshot(), f.ports.instanceId, capabilityCatalog), f.snapshot());
  const undo = await f.undo({ batchId: replacement.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(note.getNote(), before);
  const inverse = await f.undo({ batchId: creation.batchId });
  assert.equal((await f.confirm(inverse)).state, 'committed');
  assert.equal(note.deleted, true);
  assert.deepEqual(f.tags(), tags);
  assert.deepEqual(validateLog(f.snapshot(), f.ports.instanceId, capabilityCatalog), f.snapshot());
});

test('My notes uses individual tier 2 confirmation, an exact section diff and guarded undo', async (t) => {
  const f = notebookFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const source = await f.confirm(await f.prepare([f.write()]));
  const note = f.durable.get(source.items[0]!.target!.key)!.item;
  const privateHTML = '<p class="mine"><em>Original</em> &amp; private</p><p>Status: ok</p>';
  const original =
    '<div data-schema-version="9">' +
    notebookHTML(undefined, privateHTML, 'reviewed').replace(
      '<h2>Key Parameters</h2><p>Status: reviewed</p>',
      '<p>Status: reviewed</p><h2>Key Parameters</h2>',
    ) +
    '</div>';
  f.update(note, original);
  const change = (text: string, replace?: true) => ({
    capability: NOTEBOOK_MY_NOTES,
    parent: f.identity(f.parent),
    note: { item: f.identity(note), baseEtag: f.append(note).baseEtag },
    text,
    ...(replace ? { replace } : {}),
  });
  await f.engine.setClientAutomatic(f.client, NOTEBOOK_WRITE, true);
  await assert.rejects(f.engine.setClientAutomatic(f.client, NOTEBOOK_MY_NOTES, true), { code: 'FORBIDDEN' });
  await assert.rejects(f.prepare([change('Append')]), { code: 'FORBIDDEN' });
  await f.engine.setClientTier2(f.client, true);
  for (const combined of [
    { ...f.write([result('R2')], note), myNotes: 'Also write this' },
    { ...f.write([result('R2')], note), sections: { myNotes: ['Also write this'] } },
    { ...change('Append'), results: [result('R2')] },
    change(''),
  ])
    await assert.rejects(f.prepare([combined]), { code: 'INVALID_INPUT' });

  f.definitions.getNote = () => '<p>No dictionary available</p>';
  f.setProtectionState('invalid protection data');
  const appended = await f.prepare([change('Added <line>\n第二行')]);
  const addition = '<p>Added &lt;line&gt;<br>第二行</p>';
  const afterAppend = original.replace(privateHTML, privateHTML + addition);
  assert.equal((await f.engine.status(f.client, appended.batchId)).state, 'pending');
  assert.equal(appended.items[0]?.tier, 2);
  assert.equal(note.getNote(), original);
  assert.equal(f.engine.pending()[0]?.items[0]?.beforeHTML, privateHTML);
  assert.equal(f.engine.pending()[0]?.items[0]?.afterHTML, privateHTML + addition);
  const written = await f.confirm(appended);
  assert.equal(written.approval, 'user');
  assert.equal(written.items[0]?.undoState, 'available');
  assert.equal(note.getNote(), afterAppend);
  assert.equal(parseNotebook(note.getNote()).note?.status, 'reviewed');

  const replaced = await f.prepare([change('Replacement', true)]);
  const preview = f.engine.pending()[0]!.items[0]!;
  assert.equal(preview.beforeHTML, privateHTML + addition);
  assert.equal(preview.afterHTML, '<p>Replacement</p>');
  assert.equal((await f.confirm(replaced)).state, 'committed');
  const afterReplace = original.replace(privateHTML, '<p>Replacement</p>');
  assert.equal(note.getNote(), afterReplace);

  const cleared = await f.prepare([change('', true)]);
  assert.equal(f.engine.pending()[0]?.items[0]?.afterHTML, '');
  assert.equal((await f.confirm(cleared)).state, 'committed');
  assert.equal(note.getNote(), original.replace(privateHTML, ''));
  const undo = await f.undo({ batchId: cleared.batchId });
  assert.equal(undo.items[0]?.tier, 2);
  assert.equal(f.engine.pending()[0]?.items[0]?.beforeHTML, '');
  assert.equal(f.engine.pending()[0]?.items[0]?.afterHTML, '<p>Replacement</p>');
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(note.getNote(), afterReplace);

  const stale = await f.prepare([change('Stale append')]);
  const outside = afterReplace.replace('Replacement', 'Edited in Zotero');
  f.update(note, outside);
  assert.equal((await f.confirm(stale)).state, 'conflict');
  assert.equal(note.getNote(), outside);
  assert.equal(parseNotebook(note.getNote()).note?.status, 'reviewed');
  assert.equal(f.protectionReads(), 0);
  assert.equal(f.protectionWrites(), 0);
  assert.deepEqual(validateLog(f.snapshot(), f.ports.instanceId, capabilityCatalog), f.snapshot());
});

test('notebook appends preserve externally edited cells and bullets and only changes to them need tier 2', async (t) => {
  const f = notebookFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(
    await f.prepare([{ ...f.write([result(), result('R2')]), sections: { innovations: ['AI bullet'] } }]),
  );
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  const outsideCell = '<td class="outside"><p><strong>13.5</strong></p></td>';
  const outsideBullet = '<li><p><em>Native bullet</em></p></li>';
  const myNotes = '<p><b>Private note</b></p>';
  const edited = note
    .getNote()
    .replace('<td><p>12.5</p></td>', outsideCell)
    .replace('<li><p>AI bullet</p></li>', outsideBullet)
    .replace('<h2>My notes</h2>', '<h2>My notes</h2>' + myNotes);
  f.update(note, edited);
  await f.engine.setClientAutomatic(f.client, NOTEBOOK_WRITE, true);
  const add = await f.prepare([
    { ...f.write([result('R3')], note), append: true, sections: { innovations: ['New bullet'] } },
  ]);
  const saved = await f.engine.status(f.client, add.batchId);
  assert.equal(saved.state, 'committed');
  assert.equal(saved.approval, 'automatic');
  assert.equal(saved.items[0]?.tier, 1);
  assert.match(note.getNote(), new RegExp(outsideCell));
  assert.ok(note.getNote().includes(outsideBullet + '<li><p>New bullet</p></li>'));
  assert.equal(parseNotebook(note.getNote()).note!.myNotes, '<h2>My notes</h2>' + myNotes);

  const unchanged = result('R1', 13.5);
  const replace = (power: number, sections = {}) => ({
    ...f.write([{ ...unchanged, fields: { ...unchanged.fields, power } }, result('R2'), result('R3')], note),
    sections,
  });
  // A write to a separate, still AI-authored cell stays tier 1 after the outside edit.
  const update = replace(13.5);
  update.results[1]!.fields.power = 77;
  const unrelated = await f.prepare([update]);
  assert.equal((await f.engine.status(f.client, unrelated.batchId)).approval, 'automatic');
  assert.ok(note.getNote().includes(outsideCell));
  assert.ok(note.getNote().includes(outsideBullet));
  const change = replace(4);
  change.results[1]!.fields.power = 77;
  await assert.rejects(f.prepare([change]), { code: 'FORBIDDEN' });
  await f.engine.setClientTier2(f.client, true);
  const pending = await f.prepare([change]);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.items[0]?.tier, 2);
  assert.equal((await f.confirm(pending)).state, 'committed');
  const replaceBullet = replace(4, { innovations: ['Replacement'] });
  const bullet = await f.prepare([replaceBullet]);
  assert.equal(bullet.items[0]?.tier, 2);
  await f.engine.confirm(bullet.batchId, f.client, []);
  f.update(note, note.getNote().replace('Status: unreviewed', 'Status: ✓'));
  const reviewedBullet = await f.prepare([
    { ...f.write([], note), sections: { innovations: ['Replacement'] } },
  ]);
  assert.equal(reviewedBullet.items[0]?.tier, 2);
  assert.equal(reviewedBullet.state, 'pending');
  await f.engine.confirm(reviewedBullet.batchId, f.client, []);
  await assert.rejects(f.prepare([replace(5)]), { code: 'FORBIDDEN' });
  const alias = await f.prepare([
    {
      ...f.write([result('R4')], note),
      append: true,
      sections: { innovations: ['New reviewed-note bullet'] },
    },
  ]);
  assert.equal((await f.engine.status(f.client, alias.batchId)).approval, 'automatic');
  assert.equal(parseNotebook(note.getNote()).note?.status, 'unreviewed');
  assert.ok(note.getNote().includes(outsideBullet + '<li><p>New bullet</p></li>'));
  assert.deepEqual(f.tags(), [['public', 0]]);
});

test('notebook appends keep editor paragraphs and nested lists byte for byte', async (t) => {
  const f = notebookFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(
    await f.prepare([{ ...f.write(), sections: { innovations: ['First', 'Second'] } }]),
  );
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  const before = '<p dir="auto"><br></p><blockquote><ul><li><p>Before</p></li></ul></blockquote>';
  const between = '<p dir="auto">Between the bullets</p>';
  const nested = '<p></p><ul class="user-list"><li><p><em>Nested item</em></p></li></ul>';
  const after = '<p dir="auto"><strong>After the list</strong></p>';
  const edited = note
    .getNote()
    .replace(
      '<ul><li><p>First</p></li>',
      before + '<ul><li><p>First</p>' + nested + '</li></ul>' + between + '<ul>',
    )
    .replace('</ul><h2>Breakthroughs</h2>', '</ul>' + after + '<h2>Breakthroughs</h2>');
  f.update(note, edited);
  assert.deepEqual(parseNotebook(edited).note?.sections.innovations.bullets, ['First', 'Second']);
  await f.engine.setClientAutomatic(f.client, NOTEBOOK_WRITE, true);
  const append = await f.prepare([
    { ...f.write([], note), append: true, sections: { innovations: ['Third'] } },
  ]);
  assert.equal(append.items[0]?.tier, 1);
  assert.equal((await f.engine.status(f.client, append.batchId)).approval, 'automatic');
  assert.equal(
    note.getNote(),
    edited.replace('<li><p>Second</p></li></ul>', '<li><p>Second</p></li><li><p>Third</p></li></ul>'),
  );

  const replacement = await f.prepare([{ ...f.write([result()], note), sections: { innovations: [] } }]);
  assert.equal(replacement.items[0]?.tier, 1);
  const replaced = await f.engine.status(f.client, replacement.batchId);
  assert.equal(replaced.state, 'committed', JSON.stringify(replaced));
  assert.deepEqual(parseNotebook(note.getNote()).note?.sections.innovations.bullets, []);
  for (const userHTML of [before, between, nested, after]) assert.ok(note.getNote().includes(userHTML));
});

test('notebook editor normalization preserves authorship across a tier 1 append and replacement', async (t) => {
  const f = notebookFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(
    await f.prepare([{ ...f.write(), sections: { innovations: ['First bullet'] } }]),
  );
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  const edited = note
    .getNote()
    .replace('<div data-schema-version="9">', '<div class="zotero-note" data-schema-version="9">')
    .replace('<p>AI Notebook · v1</p>', '<p dir="auto"><span>AI Notebook · v1</span></p>')
    .replace(
      '<td><p>Generated result</p></td>',
      '<td rowspan="1" colspan="1"><div><span>Generated result</span></div></td>',
    )
    .replace('<li><p>First bullet</p></li>', '<li><p dir="auto"><span>First&nbsp; bullet</span></p></li>');
  f.update(note, edited);
  assert.ok(parseNotebook(edited).note);
  await f.engine.setClientAutomatic(f.client, NOTEBOOK_WRITE, true);
  const append = await f.prepare([
    { ...f.write([], note), append: true, sections: { innovations: ['Second bullet'] } },
  ]);
  assert.equal(append.items[0]?.tier, 1);
  assert.equal((await f.engine.status(f.client, append.batchId)).state, 'committed');
  assert.ok(note.getNote().includes('<span>First&nbsp; bullet</span>'));
  assert.ok(note.getNote().includes('<div><span>Generated result</span></div>'));

  const original = result();
  const changed = { ...original, fields: { ...original.fields, quote: 'Updated result' } };
  const replace = await f.prepare([
    { ...f.write([changed], note), sections: { innovations: ['Updated bullet'] } },
  ]);
  assert.equal(replace.items[0]?.tier, 1);
  assert.equal((await f.engine.status(f.client, replace.batchId)).approval, 'automatic');

  f.update(
    note,
    note.getNote().replace('Updated bullet', '<span style="background-color: yellow">Updated bullet</span>'),
  );
  await assert.rejects(
    f.prepare([{ ...f.write([changed], note), sections: { innovations: ['Another edit'] } }]),
    { code: 'FORBIDDEN' },
  );
});

test('notebook.write refuses protected result and section statuses and their aliases', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  await assert.rejects(f.prepare([{ ...f.write(), status: 'reviewed' }]), { code: 'INVALID_INPUT' });
  for (const status of ['reviewed', 'corrected', 'rejected', 'OK', '✓', '√', '已审核']) {
    const row = result();
    await assert.rejects(f.prepare([f.write([{ ...row, fields: { ...row.fields, status } }])]), {
      code: 'FORBIDDEN',
    });
    for (const section of ['innovations', 'breakthroughs', 'limitations']) {
      const sections = { [section]: { status, bullets: [] } };
      await assert.rejects(f.prepare([{ ...f.write(), sections }]), { code: 'INVALID_INPUT' });
    }
  }
});

test('notebook writes require tier 2 after the baseline is evicted', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(await f.prepare([f.write()]));
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  await f.advance(RETENTION_MS + 1);
  assert.ok(!f.log().batches.some(({ id }) => id === created.batchId));
  const pending = await f.prepare([{ ...f.write([result('R2')], note), append: true }]);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.items[0]?.tier, 2);
});

test('generic note operations protect either reserved first line and allow ordinary tags', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(await f.prepare([f.write()]));
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  for (const target of [note, f.definitions]) {
    for (const capability of ['note.append', 'note.replace'])
      await assert.rejects(f.prepare([{ ...f.append(target), capability }]), { code: 'FORBIDDEN' });
  }
  for (const text of ['AI Notebook · v1', 'AI Notebook dictionary · v1']) {
    await assert.rejects(f.prepare([{ ...f.create, text }]), { code: 'FORBIDDEN' });
    await assert.rejects(f.prepare([{ ...f.append(f.first, text), capability: 'note.replace' }]), {
      code: 'FORBIDDEN',
    });
  }
  const tag = { capability: 'item.tag.add', item: f.identity(f.parent), tag: 'metrics/dictionary' };
  const batch = await f.confirm(await f.prepare([tag]));
  assert.equal(batch.state, 'committed');
  assert.equal((await f.confirm(await f.undo({ batchId: batch.batchId }))).state, 'committed');
});

test('notebook writes preserve exact reviewed cell HTML and reject changes made by native save', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(await f.prepare([f.write()]));
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  const citation =
    '<span class="citation" data-citation="{}"><span class="citation-item">(Author, 2026)</span></span>';
  const annotation = '<a data-annotation="{}" href="zotero://open-pdf/library/items/ABCDEFGH">Fig. 1</a>';
  const original = notebookHTML(undefined, '', 'reviewed')
    .replace('<p>R1</p>', '<p><strong>R1</strong></p>')
    .replace('p. 2, Fig. 1', citation + ' ' + annotation)
    .replace('Generated result', 'first line\nsecond line')
    .replace('<td><p>12.5</p></td>', '<td class="reviewed-cell"><p>12.5 × 10<sup>2</sup></p></td>');
  f.update(note, original);
  const next = result('R2');
  const replacement = await f.prepare([
    f.write([{ ...next, fields: { ...next.fields, quote: '<sup>literal</sup>' } }], note),
  ]);
  assert.equal((await f.confirm(replacement)).state, 'committed');
  const saved = note.getNote();
  assert.equal(parseNotebook(saved).note?.status, 'unreviewed');
  assert.match(saved, /&lt;sup&gt;literal&lt;\/sup&gt;/);
  const before = parseNotebook(original).note!.table!;
  const after = parseNotebook(saved).note!.table!;
  assert.deepEqual(after.ids, ['R1', 'R2']);
  assert.deepEqual(
    after.cellHTML.map((row) => row[1]),
    before.cellHTML.map((row) => row[1]),
  );
  assert.match(saved, /first line\nsecond line/);
  const setNote = note.setNote;
  note.setNote = (html: string) => setNote(html.replace('<sup>2</sup>', '2'));
  const altered = await f.prepare([{ ...f.write([result('R3')], note), append: true }]);
  assert.equal((await f.confirm(altered)).state, 'unknown');
  assert.equal((await f.engine.status(f.client, altered.batchId)).state, 'failed');
  assert.equal(note.getNote(), saved);
});

test('review protects only results through an AI reset, operation-log eviction and restart', async (t) => {
  for (const method of ['Zotero editor', 'Mark all reviewed']) {
    await t.test(method, async (t) => {
      const f = notebookFixture();
      t.after(() => f.engine.close());
      await f.ready();
      const created = await f.confirm(
        await f.prepare([{ ...f.write(), sections: { innovations: ['Reviewed bullet'] } }]),
      );
      const note = f.durable.get(created.items[0]!.target!.key)!.item;
      if (method === 'Zotero editor')
        f.update(note, note.getNote().replace('Status: unreviewed', 'Status: 已审核'));
      else
        assert.equal(
          (await f.engine.markNotebookReviewed(f.identity(f.parent), f.identity(note)))?.state,
          'committed',
        );
      await f.engine.setClientAutomatic(f.client, NOTEBOOK_WRITE, true);
      const writeBullets = (bullets: string[], append = false) => ({
        ...f.write([], note),
        ...(append ? { append: true } : {}),
        sections: { innovations: bullets },
      });
      const beforeBullets = f.protectionReads();
      const bulletAppend = await f.prepare([writeBullets(['Extra bullet'], true)]);
      assert.equal((await f.engine.status(f.client, bulletAppend.batchId)).approval, 'automatic');
      assert.equal(parseNotebook(note.getNote()).note?.status, 'reviewed');
      const bulletReplacement = await f.prepare([writeBullets(['Updated reviewed bullet'])]);
      assert.equal((await f.engine.status(f.client, bulletReplacement.batchId)).approval, 'automatic');
      assert.equal(parseNotebook(note.getNote()).note?.status, 'reviewed');
      assert.equal(f.protectionReads(), beforeBullets + 2); // Post-commit pruning only.
      await assert.rejects(f.prepare([f.write([result('R1', 100)], note)]), { code: 'FORBIDDEN' });
      const appended = await f.prepare([
        {
          ...f.write([result('R2')], note),
          append: true,
          sections: { innovations: ['New bullet'] },
        },
      ]);
      assert.equal((await f.engine.status(f.client, appended.batchId)).state, 'committed');
      assert.equal(parseNotebook(note.getNote()).note?.status, 'unreviewed');
      const key = notebookProtectionKey(binding.identities[0]!, note.key, hash);
      const lockedResult = hash(JSON.stringify(['result', 'R1']));
      assert.deepEqual(f.protectionState(), { format: 1, notes: [[key, [lockedResult]]] });
      const legacyBullet = hash(JSON.stringify(['bullet', 0, '<p>Updated reviewed bullet</p>']));
      f.setProtectionState({ format: 1, notes: [[key, [lockedResult, legacyBullet]]] });

      const replaceReviewedResult = () => f.write([result('R1', 100), result('R2')], note);
      await assert.rejects(f.prepare([replaceReviewedResult()]), { code: 'FORBIDDEN' });
      const changeNewContent = {
        ...f.write([result('R2', 100)], note),
        sections: { innovations: ['Changed former reviewed bullet', 'Updated new bullet'] },
      };
      const updated = await f.prepare([changeNewContent]);
      assert.equal((await f.engine.status(f.client, updated.batchId)).state, 'committed');
      assert.deepEqual(f.protectionState(), { format: 1, notes: [[key, [lockedResult]]] });

      await f.advance(RETENTION_MS + 1);
      await f.engine.close();
      const restarted = new LibraryOperations({ ...f.ports, adapter: f.reopenAdapter() });
      t.after(() => restarted.close());
      await restarted.initialize();
      assert.ok(!f.log().batches.some(({ id }) => id === appended.batchId));
      await assert.rejects(restarted.prepare(f.client, [replaceReviewedResult()], signal()), {
        code: 'FORBIDDEN',
      });
    });
  }
});

test('unreadable review protection only blocks writes that need it', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const corrupt = 'invalid protection data';
  f.setProtectionState(corrupt);
  const created = await f.confirm(await f.prepare([f.write()]));
  assert.equal(created.state, 'committed');
  assert.equal(f.protectionReads(), 0);
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  const append = (id: string) => ({ ...f.write([result(id)], note), append: true });
  const appended = await f.prepare([{ ...append('R2'), sections: { innovations: ['Original bullet'] } }]);
  assert.equal(f.protectionReads(), 0);
  assert.equal((await f.confirm(appended)).state, 'committed');
  assert.deepEqual(parseNotebook(note.getNote()).note?.table?.ids, ['R1', 'R2']);
  await assert.rejects(f.prepare([f.write([result('R1', 99)], note)]), { code: 'STATE_STORE_UNAVAILABLE' });

  f.update(note, note.getNote().replace('Status: unreviewed', 'Status: reviewed'));
  const reads = f.protectionReads();
  const bullets = await f.prepare([{ ...f.write([], note), sections: { innovations: ['Replacement'] } }]);
  assert.equal(f.protectionReads(), reads);
  assert.equal((await f.confirm(bullets)).state, 'committed');
  assert.equal(parseNotebook(note.getNote()).note?.status, 'reviewed');
  await assert.rejects(f.prepare([append('R3')]), { code: 'STATE_STORE_UNAVAILABLE' });
  assert.equal(f.protectionWrites(), 0);
  assert.equal(f.protectionState(), corrupt);

  f.setProtectionState(undefined);
  const pending = await f.prepare([append('R3')]);
  assert.equal(f.protectionWrites(), 0);
  f.setProtectionState(corrupt);
  await assert.rejects(f.confirm(pending), { code: 'STATE_STORE_UNAVAILABLE' });
  assert.equal((await f.engine.status(f.client, pending.batchId)).state, 'failed');
  assert.equal(parseNotebook(note.getNote()).note?.status, 'reviewed');
  assert.equal(f.protectionState(), corrupt);
});

test('reset review protection moves unreadable state aside and replaces the single backup', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const key = hash('note');
  const corrupt = 'invalid protection data';
  f.setProtectionState(corrupt);
  await assert.rejects(f.protection.read(key), { code: 'STATE_STORE_UNAVAILABLE' });
  await f.engine.resetNotebookProtection();
  assert.equal(f.protectionBackup(), corrupt);
  assert.deepEqual(await f.protection.read(key), new Set());
  const replacement = { format: 1, notes: [[key, [hash('part')]]] };
  f.setProtectionState(replacement);
  await f.engine.resetNotebookProtection();
  assert.deepEqual(f.protectionBackup(), replacement);
  assert.equal(f.protectionState(), undefined);
  await f.engine.resetNotebookProtection();
  assert.deepEqual(f.protectionBackup(), replacement);
  assert.deepEqual(await f.protection.read(key), new Set());
});

test('review protection prunes removed parts and permanent deletions and allows reused result IDs', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const note = f.first;
  const key = notebookProtectionKey(binding.identities[0]!, note.key, hash);
  for (let i = 1; i <= 12; i++) {
    f.update(note, notebookHTML(renderNotebook(grid('R' + i)), '', 'reviewed'));
    const add = { ...f.write([result('new' + i)], note), append: true };
    assert.equal((await f.confirm(await f.prepare([add]))).state, 'committed');
    assert.deepEqual(await f.protection.read(key), new Set([hash(JSON.stringify(['result', 'R' + i]))]));
    assert.equal((f.protectionState() as { notes: unknown[] }).notes.length, 1);
  }

  // A user removes the reviewed column, and the next AI append reuses its ID.
  f.update(note, notebookHTML(renderNotebook(grid('new12'))));
  const reused = { ...f.write([result('R12')], note), append: true };
  assert.equal((await f.confirm(await f.prepare([reused]))).state, 'committed');
  assert.deepEqual(f.protectionState(), { format: 1, notes: [] });
  const replace = f.write([result('R12', 99)], note);
  assert.equal((await f.confirm(await f.prepare([replace]))).state, 'committed');

  f.update(note, notebookHTML(renderNotebook(grid('R12')), '', 'reviewed'));
  assert.equal(
    (await f.confirm(await f.prepare([{ ...f.write([result('R13')], note), append: true }]))).state,
    'committed',
  );
  const deletion = { [note.id]: f.identity(note) };
  f.read.notify('trash', 'item', [note.id], deletion);
  assert.equal((await f.protection.read(key)).size, 1);
  f.read.items.delete(note.id);
  f.read.notify('delete', 'item', [note.id], deletion);
  assert.equal((await f.protection.read(key)).size, 0);
  assert.deepEqual(f.protectionState(), { format: 1, notes: [] });
});

test('notebook review protection enforces per-note and file budgets before replacing state', async () => {
  const parts = Array.from({ length: 200 }, (_, i) => hash('part' + i));
  const rowBytes = Buffer.byteLength(JSON.stringify([hash('note'), parts])) + 1;
  const rows = Math.floor((NOTEBOOK_PROTECTION_BYTES - 32) / rowBytes);
  let file: unknown = {
    format: 1,
    notes: Array.from({ length: rows }, (_, i) => [hash('note' + i), parts]),
  };
  const original = file;
  const store = new NotebookProtectionStore({
    async load() {
      return file;
    },
    async save(value) {
      file = value;
    },
    async moveToBackup() {},
  });
  const newKey = hash('new note');
  assert.equal((await store.read(hash('note0'))).size, 200);
  await assert.rejects(store.replace(new Map([[newKey, parts]])), { code: 'RESULT_TOO_LARGE' });
  await assert.rejects(store.replace(new Map([[newKey, [...parts, hash('extra')]]])), {
    code: 'RESULT_TOO_LARGE',
  });
  assert.equal(file, original);
  await store.prune(new Map([[hash('note0'), new Set()]]));
  await store.replace(new Map([[newKey, parts]]));
  assert.equal((await store.read(hash('note0'))).size, 0);
  assert.equal((await store.read(newKey)).size, 200);
});

test('native Mark all reviewed is a user operation with guarded undo and no extra confirmation', async (t) => {
  const f = notebookFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const wrap = (html: string) =>
    '<div data-schema-version="9">' + html.replace('<table>', '<table style="width: 90%">') + '</div>';
  const ownNotes = '<p>My own notes</p>';
  for (const original of [
    wrap(notebookHTML(undefined, ownNotes)),
    wrap(notebookHTML(undefined, ownNotes, '<b>ok</b>')),
    wrap(legacyNotebookHTML(renderNotebook(legacyGrid('R1', '✓')), ownNotes, ['ok', '已审核', '√'])),
  ]) {
    f.update(f.first, original);
    const before = f.saves();
    const marked = await f.engine.markNotebookReviewed(f.identity(f.parent), f.identity(f.first));
    assert.equal(marked?.state, 'committed');
    assert.equal(marked?.approval, 'user');
    assert.equal(marked?.items[0]?.undoState, 'available');
    assert.equal(f.saves(), before + 1);
    assert.deepEqual(f.engine.pending(), []);
    assert.equal(f.first.getNote(), wrap(notebookHTML(undefined, ownNotes, 'reviewed')));
    assert.equal(await f.engine.markNotebookReviewed(f.identity(f.parent), f.identity(f.first)), undefined);
    assert.equal(f.engine.history(NATIVE_NOTEBOOK_CLIENT)[0]?.batchId, marked!.batchId);
    assert.deepEqual(validateLog(f.snapshot(), f.ports.instanceId, capabilityCatalog), f.snapshot());
    const undo = await f.engine.undoFromSettings(NATIVE_NOTEBOOK_CLIENT, { batchId: marked!.batchId });
    const restored = await f.engine.confirm(undo.batchId, NATIVE_NOTEBOOK_CLIENT, [undo.items[0]!.itemId]);
    assert.equal(restored.state, 'committed');
    assert.equal(f.first.getNote(), original);
    assert.deepEqual(validateLog(f.snapshot(), f.ports.instanceId, capabilityCatalog), f.snapshot());
  }
});

test('dictionary changes preserve historical cells and list dropped unreviewed results in native review', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(await f.prepare([f.write([result('R1'), result('R2'), result('R3')])]));
  const note = f.durable.get(created.items[0]!.target!.key)!.item;
  const prior = legacyGrid('R1', 'reviewed').map((row, i) => [
    ...row,
    legacyGrid('R2')[i]![1]!,
    legacyGrid('R3', 'rejected')[i]![1]!,
  ]);
  prior.find(([field]) => field === 'source')![3] = '';
  prior.find(([field]) => field === 'quote')![1] = 'quoted first line\nquoted second line';
  prior.find(([field]) => field === 'quote')![3] = '';
  prior.at(-1)![1] = '12.50 original';
  prior.at(-1)![3] = '';
  prior.push(['historical', 'legacy text', '', '']);
  prior.push(['obsolete one', '', 'old draft', ''], ['obsolete two', '', 'old draft', '']);
  prior.push(['annotated historical row', '', 'old draft', '']);
  const emptyAnnotation = '<td><p><span data-annotation="{}"></span></p></td>';
  f.update(
    note,
    legacyNotebookHTML(renderNotebook(prior)).replace(
      '<td><p>annotated historical row</p></td><td><p></p></td>',
      '<td><p>annotated historical row</p></td>' + emptyAnnotation,
    ),
  );
  f.definitions.getNote = () => dictionaryHTML.replace('<td>W</td>', '<td>mW</td>');
  const next = result('R4');
  const offered = { ...next, fields: { ...next.fields, comment: 'new requirement' } };
  await assert.rejects(
    f.prepare([f.write([{ ...offered, fields: { ...offered.fields, historical: 'x' } }], note)]),
    { code: 'INVALID_INPUT' },
  );
  const replacement = await f.prepare([f.write([offered], note)]);
  const preview = f.engine.pending()[0]!.items[0]!;
  assert.ok(preview.details);
  const changes = describeChange(preview.target, preview.capability, preview.reverses, preview.details);
  assert.ok(
    changes.fields.some(({ label, text }) => label === 'zmp-change-notebook-rows-removed' && text === 'R2'),
  );
  assert.equal((await f.confirm(replacement)).state, 'committed');
  const saved = metricGrid(parseNotebook(note.getNote()).note!.table!);
  assert.deepEqual(saved[0], ['Field', 'R1', 'R3', 'R4']);
  assert.deepEqual(
    saved.find(([label]) => label === 'power (W)'),
    ['power (W)', '12.50 original', '', ''],
  );
  assert.deepEqual(
    saved.find(([label]) => label === 'power (mW)'),
    ['power (mW)', '', '', '12.5'],
  );
  assert.deepEqual(
    saved.find(([label]) => label === 'historical'),
    ['historical', 'legacy text', '', ''],
  );
  assert.equal(saved.find(([label]) => label === 'quote')?.[1], 'quoted first line\nquoted second line');
  assert.equal(saved.find(([label]) => label === 'quote')?.[2], '');
  assert.ok(note.getNote().includes(emptyAnnotation));
});

test('notebook writes enforce one note per parent during preparation and native approval', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const batch = await f.prepare([f.write()]);
  f.update(f.first, notebookHTML());
  assert.equal((await f.confirm(batch)).state, 'conflict');
  await assert.rejects(f.prepare([f.write()]), { code: 'STATE_CHANGED' });
  const replace = await f.prepare([f.write([result('R2')], f.first)]);
  f.update(f.second, notebookHTML());
  assert.equal((await f.confirm(replace)).state, 'conflict');
  f.update(f.second, '<p>Ordinary note</p>');
  await assert.rejects(f.prepare([f.write([result('R2')], f.first), f.write([result('R3')], f.first)]), {
    code: 'INVALID_INPUT',
  });
  assert.equal((await f.confirm(await f.prepare([f.write([result('R2')], f.first)]))).state, 'committed');
});

test('notebook writes upgrade markers in place and undo restores the exact marker note', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.confirm(await f.prepare([{ ...f.write([]), marker: 'No source available' }]));
  assert.equal(creation.state, 'committed');
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  const before = note.getNote();
  assert.equal(parseNotebook(before).note?.marker, 'No source available');
  const saved = await f.confirm(await f.prepare([f.write([result()], note)]));
  assert.equal(saved.state, 'committed');
  assert.ok(parseNotebook(note.getNote()).note?.table);
  assert.equal((await f.confirm(await f.undo({ batchId: saved.batchId }))).state, 'committed');
  assert.equal(note.getNote(), before);
});

test('notebook group writes remain individually confirmed and approval rechecks definitions', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const both = libraryBinding({ ...binding.scope, libraries: [1, 2] }, [
    ...binding.identities,
    { libraryID: 2, type: 'group', groupID: 200 },
  ]);
  f.setAccess(both);
  await f.engine.setClientWrite(f.client, true, both);
  await f.engine.setClientTier2(f.client, true);
  await f.engine.setClientAutomatic(f.client, NOTEBOOK_WRITE, true);
  f.read.z.Libraries.get(2).editable = true;
  const group = f.enableItem(f.read.add(726, 'journalArticle', 2));
  const Search = f.read.z.Search;
  const lookups: number[] = [];
  f.read.z.Search = class extends Search {
    async search() {
      lookups.push(this.libraryID);
      return super.search();
    }
  };
  const writeGroup = () => f.write([result()], undefined, group);
  await assert.rejects(f.prepare([writeGroup()]), { code: 'INVALID_INPUT' });
  const groupDefinition = (id: number) => {
    const note = f.read.add(id, 'note', 2);
    note.getNote = () => dictionaryHTML;
    return f.enableItem(note);
  };
  const definitions = groupDefinition(727);
  const batch = await f.prepare([writeGroup()]);
  assert.equal(batch.state, 'pending');
  assert.equal(batch.items[0]?.tier, 2);
  const original = definitions.getNote;
  definitions.getNote = () => dictionaryHTML.replace('Output power', 'Updated definition');
  assert.equal((await f.confirm(batch)).state, 'conflict');
  definitions.getNote = original;
  const next = await f.prepare([writeGroup()]);
  const preparedLookups = lookups.length;
  assert.equal((await f.confirm(next)).approval, 'user');
  assert.ok(lookups.length > preparedLookups);
  assert.deepEqual([...new Set(lookups)], [2]);
  assert.deepEqual([...group.manualTags], [['public', 0]]);
  const groupNote = f.durable.get(next.items[0]!.target!.key)!.item;
  const replaceGroup = () => f.write([result('R2')], groupNote, group);
  const duplicate = await f.prepare([replaceGroup()]);
  groupDefinition(728);
  const refused = await f.confirm(duplicate);
  assert.equal(refused.state, 'conflict');
  assert.equal(refused.items[0]?.failureCode, 'STATE_CHANGED');
  await assert.rejects(f.prepare([replaceGroup()]), { code: 'INVALID_INPUT' });
  const personal = await f.prepare([f.write()]);
  assert.equal((await f.engine.status(f.client, personal.batchId)).state, 'committed');
});

test('notebook reconcile a committed transaction and roll back a partial batch', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const tags = f.tags();
  const other = f.enableItem(f.read.add(729));
  const first = await f.prepare([f.write(), f.write([result()], undefined, other)]);
  f.mode('second-save-fails');
  assert.equal((await f.confirm(first)).state, 'unknown');
  assert.deepEqual(f.tags(), tags);
  assert.equal(f.durable.has(first.items[0]!.target!.key), false);
  assert.equal((await f.engine.status(f.client, first.batchId)).state, 'failed');
  const second = await f.prepare([f.write()]);
  f.mode('post-commit-error');
  assert.equal((await f.confirm(second)).state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, second.batchId)).state, 'committed');
  assert.deepEqual(f.tags(), tags);
});

const identifierAdd = (type: string, value: string, library = 1) => ({
  capability: ADD_BY_IDENTIFIER,
  library,
  identifier: { type, value },
});
const generateArticle = (DOI = '10.1234/generated') => ({
  itemType: 'journalArticle',
  title: 'Generated translation',
  creators: [
    { creatorType: 'author', firstName: 'Test', lastName: 'Author' },
    { creatorType: 'editor', lastName: 'Generated group', fieldMode: 1 },
  ],
  DOI,
  date: '2026',
  publicationTitle: 'Generated journal',
  abstractNote: 'ABSTRACT_ONLY_IN_MEMORY_UNTIL_SAVE',
  attachments: [{ url: 'https://example.invalid/generated.pdf' }],
  notes: [{ note: 'TRANSLATOR_NOTE_NEVER_SAVED' }],
  parentItem: 'UNSCOPED',
  collections: ['EXTERNAL'],
  tags: ['TRANSLATOR_TAG_NEVER_SAVED'],
});

test('identifier inputs canonicalize resolver DOI, ISBN checksums, PMID and both arXiv styles', () => {
  for (const [type, value, expected] of [
    ['doi', ' https://DX.DOI.org/10.1234/UP%2FCase?ref=generated ', '10.1234/up/case?ref=generated'],
    ['doi', 'https://doi.org/10.1234/Example?part=A%2FB#C%2CD;', '10.1234/example?part=a/b#c,d'],
    ['doi', 'doi.org/10.1234/Example%3Fpart%23section', '10.1234/example?part#section'],
    ['doi', '10.1234/Example.,;', '10.1234/example'],
    ['doi', '10.1234/Example.1', '10.1234/example.1'],
    ['doi', 'DOI: 10.1234/Example', '10.1234/example'],
    ['doi', 'https://www.doi.org/10.1234/Example', '10.1234/example'],
    ['doi', 'www.doi.org/10.1234/Example', '10.1234/example'],
    ['doi', 'doi.org/10.1234/Example', '10.1234/example'],
    ['doi', 'info:doi/10.1234/Example', '10.1234/example'],
    ['doi', 'urn:doi:10.1234/Example', '10.1234/example'],
    ['isbn', '0-306-40615-2', '9780306406157'],
    ['isbn', '0 8044 2957 x', '9780804429573'],
    ['isbn', '979-10-90636-07-1', '9791090636071'],
    ['pmid', ' 12345678 ', '12345678'],
    ['arxiv', 'arXiv: 2601.01234V2', '2601.01234v2'],
    ['arxiv', 'math.gt/0309136v1', 'math.GT/0309136v1'],
    ['arxiv', 'hep-th/9901001', 'hep-th/9901001'],
  ] as const)
    assert.deepEqual(identifierInput({ type, value }), { type, value: expected });
  for (const [type, value] of [
    ['doi', 'https://example.invalid/10.1234/wrong-host'],
    ['doi', 'https://doi.org/10.1234/Example#%ZZ'],
    ['doi', '10.1234/with space'],
    ['isbn', '0306406153'],
    ['isbn', '9780306406158'],
    ['isbn', '1234567890128'],
    ['pmid', '123+45'],
    ['arxiv', '2613.12345'],
    ['arxiv', 'hep-th/9913001'],
    ['arxiv', '2601.12345v0'],
    ['url', 'https://example.invalid/'],
  ])
    assert.throws(() => identifierInput({ type, value }), /INVALID_INPUT/);
});

test('identifier review uses in-memory metadata and saves a single regular item in the chosen collection', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  f.translator.set('10.1234/generated', () => [generateArticle()]);
  const pending = await f.prepare([
    { ...identifierAdd('doi', 'https://doi.org/10.1234/GENERATED'), collection: f.identity(f.nested) },
  ]);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.items[0]!.tier, 1);
  assert.deepEqual(f.lookupCalls, [{ DOI: '10.1234/generated' }]);
  assert.equal(f.saves(), 0);
  assert.deepEqual(f.engine.pending()[0]?.items[0]?.identifierPreview, {
    title: 'Generated translation',
    creators: 'Author, Test (author), Generated group [single field] (editor)',
    year: '2026',
    publication: 'Generated journal',
    itemType: 'Journal article',
  });
  assert.equal(f.engine.pending()[0]?.items[0]?.labels?.collectionPath, 'Generated collection › Nested');
  assert.doesNotMatch(JSON.stringify(f.snapshot()), /ABSTRACT_ONLY|TRANSLATOR_|generated\.pdf/);
  const committed = await f.confirm(pending);
  assert.equal(committed.state, 'committed');
  assert.equal(committed.approval, 'user');
  assert.equal(f.lookupCalls.length, 1);
  assert.equal(f.saves(), 1);
  const created = [...f.read.items.values()].find((item) => item.key === committed.items[0]!.target!.key)!;
  assert.equal(created.getField('abstractNote'), generateArticle().abstractNote);
  assert.equal(created.parentID, null);
  assert.deepEqual(created.getTags(), []);
  assert.deepEqual(created.getCollections(), [f.nested.id]);
  assert.deepEqual(created.getNotes(), []);
  assert.deepEqual(created.getAttachments(), []);
  assert.match(f.log().batches[0]?.items[0]?.afterGuard ?? '', /^[a-f0-9]{64}$/);
  assert.deepEqual(committed.items[0]!.details, {
    identifier: { type: 'doi', value: '10.1234/generated' },
    duplicateKey: null,
  });
  assert.deepEqual((await f.engine.list(f.client, 1)).batches[0]?.capabilities, [ADD_BY_IDENTIFIER]);
  const undo = await f.undo({ batchId: committed.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(created.deleted, true);
  assert.equal(f.lookupCalls.length, 1);
  assert.equal((await f.engine.status(f.client, committed.batchId)).items[0]!.undoState, 'undone');
});

test('identifier lookup failures settle per item and survive confirmation and restart', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  f.translator.set('10.1234/generated', () => [generateArticle()]);
  f.translator.set('2345', () => {
    throw new Error('private simulated provider failure');
  });
  const started = gate();
  f.translator.set('2601.12345v2', () => {
    started.release();
    return new Promise(() => {});
  });
  const request = f.prepare([
    identifierAdd('pmid', '1234'),
    identifierAdd('doi', '10.1234/generated'),
    identifierAdd('arxiv', '2601.12345v2'),
    identifierAdd('pmid', '2345'),
  ]);
  await started.wait;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.lookupTimers.size, 1);
  for (const timeout of f.lookupTimers) timeout();
  const batch = await request;
  assert.deepEqual(
    batch.items.map((row) => row.failureCode),
    ['NOT_FOUND', null, 'TIMEOUT', 'LOOKUP_FAILED'],
  );
  assert.deepEqual(f.lookupCalls.map((input) => Object.keys(input)[0]).sort(), [
    'DOI',
    'PMID',
    'PMID',
    'arXiv',
  ]);
  assert.equal(f.lookupTimers.size, 0);
  assert.equal(batch.state, 'pending');
  const review = f.engine.pending()[0]!;
  assert.deepEqual(
    review.items.map((row) => row.id),
    [batch.items[1]!.itemId],
  );
  assert.equal(batch.items[0]!.target, null);
  const committed = await f.confirm(
    batch,
    review.items.map((row) => row.id),
  );
  assert.equal(committed.state, 'committed');
  assert.deepEqual(
    committed.items.map((row) => row.state),
    ['failed', 'committed', 'failed', 'failed'],
  );
  assert.doesNotMatch(JSON.stringify(f.snapshot()), /private simulated/);
  const allFailed = await f.prepare([identifierAdd('pmid', '1234')]);
  assert.equal(allFailed.state, 'failed');
  assert.equal(allFailed.approval, null);
  assert.ok(allFailed.finishedAt);
  const restarted = new LibraryOperations(f.ports);
  t.after(() => restarted.close());
  await restarted.initialize();
  assert.deepEqual(await restarted.status(f.client, committed.batchId), committed);
  assert.deepEqual(await restarted.status(f.client, allFailed.batchId), allFailed);
});

test('identifier prepares validate local failures first and keep lookup charges for rejected batches', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const proposal = Array.from({ length: IDENTIFIER_BATCH_ITEMS }, (_, i) => {
    const pmid = String(i + 1);
    f.translator.set(pmid, () => [generateArticle()]);
    return identifierAdd('pmid', pmid);
  });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(
      f.prepare([
        identifierAdd('doi', 'doi.org/10.1234/Example'),
        identifierAdd('doi', 'urn:doi:10.1234/example'),
      ]),
      { code: 'INVALID_INPUT' },
    );
    await assert.rejects(f.prepare([...proposal, { ...f.append(f.first), baseEtag: hash('stale') }]), {
      code: 'STATE_CHANGED',
    });
  }
  assert.equal(f.lookupCalls.length, 0);
  assert.deepEqual(f.log().rate, []);

  for (let i = 0; i < HOURLY_ITEMS / proposal.length; i++)
    await assert.rejects(f.prepare(proposal), { code: 'INVALID_INPUT' });
  assert.deepEqual(f.log().batches, []);
  assert.equal(
    f.log().rate.reduce((sum, { count }) => sum + count, 0),
    HOURLY_ITEMS,
  );
  await assert.rejects(f.prepare(proposal), { code: 'RATE_LIMIT' });
  assert.equal(f.lookupCalls.length, HOURLY_ITEMS);
});

for (const change of ['pause', 'revoke'] as const) {
  test(
    `another client can confirm while an identifier lookup is pending and ${change} aborts the lookup`,
    { timeout: 3000 },
    async (t) => {
      const f = nativeFixture(false);
      t.after(() => f.engine.close());
      await f.ready();
      await f.engine.setClientWrite(f.other, true, binding);
      const review = await f.prepare([f.create], f.other);
      const started = gate();
      const release = gate();
      f.translator.set('1234', async () => {
        started.release();
        await release.wait;
        return [generateArticle()];
      });
      const preparation = f.prepare([identifierAdd('pmid', '1234')]);
      const cancelled = assert.rejects(preparation, { code: 'CANCELLED' });
      try {
        await started.wait;
        assert.equal((await f.confirm(review, ids(review), f.other)).state, 'committed');
        assert.equal(f.lookupTimers.size, 1);
        if (change === 'pause') await f.engine.setClientWrite(f.client, false);
        else await f.engine.revokeClient(f.client);
        await cancelled;
        assert.equal(f.lookupTimers.size, 0);
        assert.deepEqual(f.log().batches, []);
        assert.deepEqual(
          f.log().rate.map(({ count }) => count),
          [1],
        );
        assert.equal(f.saves(), 1);
      } finally {
        release.release();
      }
    },
  );
}

test('only two identifier prepares per client can hold a lookup slot', { timeout: 3000 }, async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const release = gate();
  const started = [gate(), gate()];
  const pending = started.map((gate, i) => {
    const pmid = String(100 + i);
    f.translator.set(pmid, async () => {
      gate.release();
      await release.wait;
      return [];
    });
    return f.prepare([identifierAdd('pmid', pmid)]);
  });
  const done = Promise.all(pending);
  try {
    await Promise.all(started.map(({ wait }) => wait));
    const third = [identifierAdd('pmid', '102')];
    await assert.rejects(
      f.engine.prepare(f.client, third, signal(), {
        deadline: f.ports.now() + IDENTIFIER_SOCKET_MS,
        start: () => assert.fail('A refused prepare must keep its original socket deadline'),
      }),
      { code: 'BUSY' },
    );
    assert.deepEqual(
      f.log().rate.map(({ count }) => count),
      [1, 1],
    );
    assert.equal(f.lookupCalls.length, 2);
    assert.equal((await f.prepare(third, f.other)).items[0]?.failureCode, 'NOT_FOUND');
    release.release();
    await done;
    assert.equal((await f.prepare(third)).items[0]?.failureCode, 'NOT_FOUND');
    assert.deepEqual(
      f.log().rate.map(({ count }) => count),
      [1, 1, 1],
    );
  } finally {
    release.release();
  }
});

test('an outstanding identifier lookup reserves a pending batch slot', { timeout: 3000 }, async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  for (let i = 0; i < PENDING_BATCHES - 1; i++) await f.prepare([f.create]);
  const started = gate();
  const release = gate();
  f.translator.set('1234', async () => {
    started.release();
    await release.wait;
    return [generateArticle()];
  });
  const preparation = f.prepare([identifierAdd('pmid', '1234')]);
  try {
    await started.wait;
    await assert.rejects(f.prepare([f.create]), { code: 'BUSY' });
    await assert.rejects(f.prepare([identifierAdd('pmid', '4321')]), { code: 'BUSY' });
    assert.equal(f.log().rate.length, PENDING_BATCHES);
    assert.equal(f.lookupCalls.length, 1);
    release.release();
    assert.equal((await preparation).state, 'pending');
    assert.equal(f.log().batches.length, PENDING_BATCHES);
  } finally {
    release.release();
  }
});

test('identifier prepare revalidates the scoped binding after lookup', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  f.translator.set('1234', () => {
    f.setAccess(libraryBinding({ ...binding.scope, notes: false }, binding.identities));
    return [generateArticle()];
  });
  await assert.rejects(f.prepare([identifierAdd('pmid', '1234')]), { code: 'FORBIDDEN' });
  assert.deepEqual(f.log().batches, []);
  assert.equal(f.saves(), 0);
});

for (const delay of ['lookup', 'persistence'] as const) {
  test(`identifier prepare refuses automatic execution when ${delay} consumes the response margin`, async (t) => {
    const f = nativeFixture(false);
    t.after(() => f.engine.close());
    await f.ready();
    await f.engine.setClientAutomatic(f.client, ADD_BY_IDENTIFIER, true);
    const consumeMargin = () => f.advance(IDENTIFIER_SOCKET_MS - 1000);
    let started = false;
    f.translator.set('1234', async () => {
      assert.equal(started, true);
      if (delay === 'lookup') await consumeMargin();
      return [generateArticle()];
    });
    if (delay === 'persistence') {
      f.beforeStoreSave(async (value) => {
        if (value.clients[0]?.batches.some(({ state }) => state === 'pending')) await consumeMargin();
      });
    }
    await assert.rejects(
      f.engine.prepare(f.client, [identifierAdd('pmid', '1234')], signal(), {
        deadline: f.ports.now() + IDENTIFIER_SOCKET_MS,
        start: () => {
          started = true;
        },
      }),
      { code: 'TIMEOUT' },
    );
    assert.equal(f.engine.pending().length, 0);
    assert.deepEqual(
      f.log().batches.map(({ state }) => state),
      delay === 'lookup' ? [] : ['cancelled'],
    );
    assert.equal(f.saves(), 0);
  });
}

test('aborting prepare discards an in-flight lookup and its late result', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const started = gate();
  const release = gate();
  f.translator.set('10.1234/generated', async () => {
    started.release();
    await release.wait;
    return [generateArticle()];
  });
  const controller = new AbortController();
  const preparation = f.engine.prepare(
    f.client,
    [identifierAdd('doi', '10.1234/generated')],
    controller.signal,
  );
  await started.wait;
  controller.abort();
  await assert.rejects(preparation, /CANCELLED/);
  release.release();
  assert.equal(f.lookupTimers.size, 0);
  assert.equal(f.saves(), 0);
  assert.deepEqual(f.log().batches, []);
  assert.deepEqual(
    f.log().rate.map(({ count }) => count),
    [1],
  );
});

for (const scenario of [
  {
    type: 'doi',
    value: '10.1234/generated',
    field: 'DOI',
    legacy: 'https://doi.org/10.1234/GENERATED',
    kind: 'journalArticle',
  },
  {
    type: 'isbn',
    value: '9780306406157',
    field: 'ISBN',
    legacy: 'ISBN: 0-306-40615-2 (hardcover)',
    kind: 'book',
  },
  {
    type: 'doi',
    value: '10.1234/generated',
    field: 'extra',
    legacy: 'Other: value\r\nDOI: doi.org/10.1234/GENERATED',
    kind: 'book',
  },
  {
    type: 'doi',
    value: '10.1234/generated',
    field: 'extra',
    legacy: 'DOI: info:doi/10.1234/GENERATED.,;',
    kind: 'journalArticle',
  },
]) {
  test(`identifier adds refuse ${scenario.field} duplicates at prepare and execute`, async (t) => {
    const f = nativeFixture(false);
    t.after(() => f.engine.close());
    await f.ready();
    const input = identifierAdd(scenario.type, scenario.value);
    f.translator.set(scenario.value, () => [
      scenario.type === 'isbn'
        ? { itemType: 'book', title: 'Generated book', ISBN: '0-306-40615-2' }
        : generateArticle(),
    ]);
    const trashed = f.read.add(754, scenario.kind);
    trashed.fields[scenario.field] = scenario.legacy;
    trashed.deleted = true;
    const waiting = await f.prepare([input]);
    assert.equal(waiting.state, 'pending');
    const found = f.read.add(755, scenario.kind);
    found.fields[scenario.field] = scenario.legacy;
    const rejected = await f.confirm(waiting);
    assert.equal(rejected.state, 'conflict');
    const already = await f.prepare([input]);
    assert.equal(already.state, 'failed');
    for (const batch of [rejected, already]) {
      assert.equal(batch.items[0]?.failureCode, 'DUPLICATE');
      assert.deepEqual(batch.items[0]?.details, { identifier: input.identifier, duplicateKey: found.key });
      assert.equal(batch.items[0]?.target, null);
    }
    assert.equal(f.lookupCalls.length, 1);
    assert.equal(f.saves(), 0);
  });
}

test('fetched DOI is checked for duplicates even when the lookup is by PMID', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const found = f.read.add(755);
  found.fields.DOI = '10.1234/generated';
  f.translator.set('12345', () => [generateArticle()]);
  const result = await f.prepare([identifierAdd('pmid', '12345')]);
  assert.equal(result.items[0]?.failureCode, 'DUPLICATE');
  assert.deepEqual(result.items[0]?.details, {
    identifier: { type: 'pmid', value: '12345' },
    duplicateKey: found.key,
  });
  assert.equal(f.saves(), 0);
});

test('identifier lookup drops invalid translator metadata and bounds the review preview', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  f.translator.set('1234', () => [
    {
      ...generateArticle(),
      title: 'a'.repeat(METADATA_PREVIEW_LENGTH + 10),
      abstractNote: 'x'.repeat(64 * 1024 + 1),
      date: '2026\u0000',
      publisher: 'Invalid for an article',
      accessDate: 'CURRENT_TIMESTAMP',
      creators: [
        { creatorType: 'invalidRole', name: 'Unknown role' },
        { creatorType: 'author', name: 'bad\u0000name' },
        { creatorType: 'author', firstName: 42, lastName: 'Invalid name' },
        ...Array.from({ length: MAX_CREATORS + 1 }, (_, i) => ({
          creatorType: 'author',
          name: 'Creator ' + i,
        })),
      ],
    },
  ]);
  const batch = await f.prepare([identifierAdd('pmid', '1234')]);
  const preview = f.engine.pending()[0]!.items[0]!;
  assert.equal(preview.identifierOmissions, 'abstractNote, accessDate, creators, date, publisher');
  assert.equal(preview.identifierPreview?.title?.length, METADATA_PREVIEW_LENGTH);
  assert.equal(preview.identifierPreview?.creators?.length, METADATA_PREVIEW_LENGTH);
  assert.equal((await f.confirm(batch)).state, 'committed');
  const saved = [...f.read.items.values()].find((item) => item.key === batch.items[0]?.target?.key)!;
  assert.deepEqual(Object.keys(saved.fields).sort(), ['DOI', 'publicationTitle']);
  assert.equal(saved.getDisplayTitle().length, METADATA_PREVIEW_LENGTH + 10);
  assert.equal(saved.creators.length, MAX_CREATORS);
  assert.equal(saved.creators[0].name, 'Creator 0');
  assert.equal(saved.creators.at(-1).name, 'Creator ' + (MAX_CREATORS - 1));
});

test('identifier imports preserve DOI and ISBN in Extra and map base fields and the primary creator', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const doi = '10.1234/request?part=1#section';
  const isbn = '9780306406157';
  f.translator.set(doi, () => [
    {
      itemType: 'thesis',
      title: 'Generated thesis',
      publisher: 'Generated university',
      creators: [{ firstName: 'Test', lastName: 'Creator' }],
      extra: 'Translator note',
      DOI: 'urn:doi:10.1234/provider',
      ISBN: '0-8044-2957-X',
    },
  ]);
  f.translator.set(isbn, () => [{ itemType: 'thesis', title: 'Generated second thesis' }]);
  const doiInput = identifierAdd('doi', 'https://doi.org/' + doi + '.');
  const isbnInput = identifierAdd('isbn', '0-306-40615-2');
  const first = await f.prepare([doiInput]);
  const review = f.engine.pending()[0]?.items[0];
  assert.equal(review?.identifierOmissions, undefined);
  assert.equal(review?.identifierPreview?.publication, 'Generated university');
  assert.equal(review?.identifierPreview?.creators, 'Creator, Test (editor)');
  const committed = await f.confirm(first);
  const second = await f.confirm(await f.prepare([isbnInput]));
  assert.equal(committed.state, 'committed');
  assert.equal(second.state, 'committed');
  const firstKey = committed.items[0]?.target?.key;
  const secondKey = second.items[0]?.target?.key;
  const items = [...f.read.items.values()];
  const saved = items.find((item) => item.key === firstKey);
  assert.deepEqual(saved?.fields, {
    university: 'Generated university',
    extra: 'Translator note\nDOI: ' + doi + '\nDOI: 10.1234/provider\nISBN: 9780804429573',
  });
  assert.equal(items.find((item) => item.key === secondKey)?.getField('extra'), 'ISBN: ' + isbn);
  for (const [input, expected] of [
    [doiInput, firstKey],
    [identifierAdd('doi', '10.1234/provider,'), firstKey],
    [identifierAdd('isbn', '0-8044-2957-X'), firstKey],
    [isbnInput, secondKey],
  ] as const) {
    const batch = await f.prepare([input]);
    assert.equal(batch.items[0]?.failureCode, 'DUPLICATE');
    assert.equal((batch.items[0]?.details as { duplicateKey: string }).duplicateKey, expected);
  }
  assert.equal(f.lookupCalls.length, 2);
});

test('identifier batch limits, scoped collections and personal and group approval are enforced', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const addBook = identifierAdd('isbn', '0-306-40615-2');
  f.translator.set('9780306406157', () => [
    { itemType: 'book', title: 'Generated book', ISBN: '0-306-40615-2' },
  ]);
  await assert.rejects(f.prepare(Array(11).fill(addBook)), /INVALID_INPUT/);
  await assert.rejects(f.prepare([{ ...addBook, collection: f.identity(f.groupCollection) }]), /FORBIDDEN/);
  await assert.rejects(
    f.prepare([{ ...addBook, collection: { libraryID: 1, key: 'NOTFOUND' } }]),
    /FORBIDDEN/,
  );
  assert.equal(f.lookupCalls.length, 0);
  const access = libraryBinding({ ...binding.scope, libraries: [1, 2] }, [
    ...binding.identities,
    { libraryID: 2, type: 'group', groupID: 200 },
  ]);
  f.setAccess(access);
  f.read.z.Libraries.get(2).editable = true;
  await f.engine.setClientWrite(f.client, true, access);
  await f.engine.setClientAutomatic(f.client, ADD_BY_IDENTIFIER, true);
  const group = { ...addBook, library: 2, collection: f.identity(f.groupCollection) };
  await assert.rejects(f.prepare([group]), /FORBIDDEN/);
  await f.engine.setClientTier2(f.client, true);
  const groupBatch = await f.prepare([group]);
  assert.equal(groupBatch.items[0]?.tier, 2);
  assert.equal(f.engine.pending()[0]?.id, groupBatch.batchId);
  assert.equal((await f.confirm(groupBatch)).approval, 'user');
  const personal = await f.prepare([addBook]);
  const committed = await f.engine.status(f.client, personal.batchId);
  assert.equal(committed.approval, 'automatic');
  assert.equal(committed.state, 'committed');
  const saved = [...f.read.items.values()].find((item) => item.key === committed.items[0]?.target?.key);
  assert.equal(saved?.getField('ISBN'), '9780306406157');
});

test('undo of identifier creation conflicts on metadata edits and newly added children', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  for (const [index, suffix] of ['edited', 'child'].entries()) {
    const doi = '10.1234/' + suffix;
    f.translator.set(doi, () => [generateArticle(doi)]);
    const committed = await f.confirm(await f.prepare([identifierAdd('doi', doi)]));
    const created = [...f.read.items.values()].find((item) => item.key === committed.items[0]?.target?.key)!;
    const undo = await f.undo({ batchId: committed.batchId });
    if (suffix === 'edited') {
      created.setField('title', 'User edit');
      created.commitOutside();
    } else {
      f.read.add(756 + index, 'attachment', 1, created.id).deleted = true;
    }
    const result = await f.confirm(undo);
    assert.equal(result.state, 'conflict');
    assert.equal(result.items[0]?.failureCode, 'STATE_CHANGED');
    assert.equal(created.deleted, false);
  }
});

test('more than ten identifier creations can be undone in one batch without lookups', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const adds = Array.from({ length: IDENTIFIER_BATCH_ITEMS + 1 }, (_, i) => {
    const doi = '10.1234/generated-' + i;
    f.translator.set(doi, () => [generateArticle(doi)]);
    return identifierAdd('doi', doi);
  });
  const first = await f.confirm(await f.prepare(adds.slice(0, IDENTIFIER_BATCH_ITEMS)));
  const last = await f.confirm(await f.prepare(adds.slice(IDENTIFIER_BATCH_ITEMS)));
  const undo = await f.undo({ itemIds: [...ids(first), ...ids(last)] });
  assert.equal(undo.items.length, adds.length);
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(f.lookupCalls.length, adds.length);
  const keys = new Set(undo.items.map(({ target }) => target?.key));
  assert.equal(
    [...f.read.items.values()].filter((item) => keys.has(item.key) && item.deleted).length,
    adds.length,
  );
});

test('note input requires an append etag and limits nonblank text to 64 KiB UTF-8', () => {
  const maximum = 'é'.repeat(NOTE_TEXT_BYTES / 2);
  const append = { capability: 'note.append', item, baseEtag: hash('etag'), text: maximum };
  assert.deepEqual(noteChange(append), append);
  assert.deepEqual(noteChange({ ...create, text: maximum }), { ...create, text: maximum });
  for (const value of [
    { ...create, confirmed: true },
    { ...create, text: maximum + 'a' },
    { ...create, text: ' \n ' },
    { ...create, text: '\0' },
    { ...create, parent: { ...item, path: 'secret' } },
    { ...append, baseEtag: undefined },
    { ...append, baseEtag: 'v1' },
    { ...append, capability: 'note.edit' },
  ])
    assert.throws(() => noteChange(value), /INVALID_INPUT/);
});

test('batch shape and each capability are validated before native preparation or logging', async (t) => {
  let nativeReads = 0;
  const f = fixture({
    async prepare() {
      nativeReads++;
      throw new Error('must not read');
    },
    async execute() {
      throw new Error('must not execute');
    },
    async reconcile() {
      return 'unknown';
    },
  });
  t.after(() => f.engine.close());
  await f.ready();
  for (const value of [
    null,
    [],
    { items: [create] },
    Array(BATCH_ITEMS + 1).fill(create),
    [create, { ...create, extra: 1 }],
    ...capabilityCatalog
      .filter((row) => !isWriteCapability(row))
      .map(({ id }) => [create, { capability: id }]),
  ])
    await assert.rejects(f.prepare(value), /INVALID_INPUT/);
  assert.equal(nativeReads, 0);
  assert.deepEqual(f.log().batches, []);
  assert.deepEqual(f.log().rate, []);
});

test('prepare validates every native target and rejects duplicate targets and stale etags', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const append = f.append(f.first);
  await assert.rejects(f.prepare([append, append]), /INVALID_INPUT/);
  await assert.rejects(f.prepare([f.create, { ...append, baseEtag: hash('stale') }]), /STATE_CHANGED/);
  assert.deepEqual(f.log().batches, []);
  assert.equal(f.saves(), 0);
});

const z3aScenarios = {
  'item.tag.add': {
    input: (f: ReturnType<typeof nativeFixture>, target: any) => ({
      item: f.identity(target),
      tag: ' project-a ',
    }),
    setup: (_f: ReturnType<typeof nativeFixture>, _target: any) => {},
    state: (_f: ReturnType<typeof nativeFixture>, target: any) => target.manualTags.get('project-a') ?? null,
    outside: (_f: ReturnType<typeof nativeFixture>, target: any) => {
      target.manualTags.set('project-a', 1);
      target.commitOutside();
    },
    before: null,
    after: 0,
    noOp: 'TAG_ALREADY_PRESENT',
  },
  'item.tag.remove': {
    input: (f, target) => ({ item: f.identity(target), tag: 'project-a' }),
    setup: (_f, target) => {
      target.manualTags.set('project-a', 0);
      target.commitOutside();
    },
    state: (_f, target) => target.manualTags.get('project-a') ?? null,
    outside: (_f, target) => {
      target.manualTags.set('project-a', 1);
      target.commitOutside();
    },
    before: 0,
    after: null,
    noOp: 'TAG_ABSENT',
  },
  'collection.item.add': {
    input: (f, target) => ({ item: f.identity(target), collection: f.identity(f.nested) }),
    setup: () => {},
    state: (f, target) => target.collectionIDs.includes(f.nested.id),
    outside: (f, target) => {
      target.collectionIDs = [];
      target.commitOutside();
    },
    before: false,
    after: true,
    noOp: 'COLLECTION_ITEM_ALREADY_PRESENT',
  },
  'collection.item.remove': {
    input: (f, target) => ({ item: f.identity(target), collection: f.identity(f.nested) }),
    setup: (f, target) => {
      target.collectionIDs = [f.nested.id];
      target.commitOutside();
    },
    state: (f, target) => target.collectionIDs.includes(f.nested.id),
    outside: (f, target) => {
      target.collectionIDs = [f.nested.id];
      target.commitOutside();
    },
    before: true,
    after: false,
    noOp: 'COLLECTION_ITEM_ABSENT',
  },
  'collection.create': {
    input: (f) => ({ library: 1, parent: f.identity(f.nested), name: ' Notebook ' }),
    setup: () => {},
    state: (f) => [...f.read.collections.values()].find((entry) => entry.key === 'NOTE0001')?.deleted ?? null,
    outside: (f) => {
      const created = [...f.read.collections.values()].find((entry) => entry.key === 'NOTE0001');
      const child = f.makeCollection(10, 1, 'Outside child', created.key);
      child.deleted = true;
      child.commitOutside();
    },
    before: true,
    after: false,
    noOp: null,
  },
  'collection.rename': {
    input: (f) => ({ collection: f.identity(f.nested), name: ' Notebook ' }),
    setup: () => {},
    state: (f) => f.nested.name,
    outside: (f) => {
      f.nested.name = 'Outside name';
      f.nested.commitOutside();
    },
    before: 'Nested',
    after: 'Notebook',
    noOp: 'COLLECTION_NAME_UNCHANGED',
  },
} satisfies Record<
  (typeof libraryChangeIds)[number],
  {
    input: (f: ReturnType<typeof nativeFixture>, target: any) => object;
    setup: (f: ReturnType<typeof nativeFixture>, target: any) => void;
    state: (f: ReturnType<typeof nativeFixture>, target: any) => unknown;
    outside: (f: ReturnType<typeof nativeFixture>, target: any) => void;
    before: unknown;
    after: unknown;
    noOp: string | null;
  }
>;

for (const [capability, scenario] of Object.entries(z3aScenarios)) {
  test(`${capability} confirms once, reports its result, and supports guarded undo`, async (t) => {
    for (const conflict of [false, true]) {
      const f = nativeFixture(false);
      t.after(() => f.engine.close());
      await f.ready();
      const target = f.enableItem(f.read.add(720));
      scenario.setup(f, target);
      const change = { capability, ...scenario.input(f, target) };
      const batch = await f.prepare([change]);
      assert.equal(batch.state, 'pending');
      assert.equal(batch.items[0]!.tier, 1);
      const review = f.engine.pending()[0]!.items[0]!;
      assert.equal(review.labels?.itemTitle, 'item' in change ? target.title : undefined);
      if (capability.startsWith('collection.'))
        assert.match(review.labels!.collectionPath!, /Generated collection › Nested/);
      assert.equal((await f.confirm(batch)).state, 'committed');
      assert.equal(scenario.state(f, target), scenario.after);
      const result = await f.engine.status(f.client, batch.batchId);
      assert.equal(result.items[0]!.capability, capability);
      assert.equal(result.items[0]!.undoState, 'available');
      assert.ok(result.items[0]!.details);
      assert.deepEqual((await f.engine.list(f.client, 1)).batches[0]!.capabilities, [capability]);
      if (scenario.noOp) await assert.rejects(f.prepare([change]), { code: scenario.noOp });
      if (conflict) scenario.outside(f, target);
      const undo = await f.undo({ batchId: batch.batchId });
      assert.equal(undo.items[0]!.reverses, result.items[0]!.itemId);
      assert.equal((await f.confirm(undo)).state, conflict ? 'conflict' : 'committed');
      if (!conflict) assert.equal(scenario.state(f, target), scenario.before);
      assert.equal(
        (await f.engine.status(f.client, batch.batchId)).items[0]!.undoState,
        conflict ? 'available' : 'undone',
      );
      assert.equal(f.saves(), conflict ? 1 : 2);
      const restarted = new LibraryOperations(f.ports);
      t.after(() => restarted.close());
      await restarted.initialize();
      assert.equal((await restarted.status(f.client, batch.batchId)).items[0]!.capability, capability);
    }
  });

  test(`${capability} can run automatically with its own switch in a personal library`, async (t) => {
    const f = nativeFixture(false);
    t.after(() => f.engine.close());
    await f.ready();
    const target = f.enableItem(f.read.add(720));
    scenario.setup(f, target);
    await f.engine.setClientAutomatic(f.client, capability, true);
    const change = { capability, ...scenario.input(f, target) };
    const batch = await f.prepare([change]);
    const result = await f.engine.status(f.client, batch.batchId);
    assert.equal(result.approval, 'automatic');
    assert.equal(result.state, 'committed');
    assert.equal(scenario.state(f, target), scenario.after);
  });
}

const destructiveScenarios = {
  'item.trash': (f: ReturnType<typeof nativeFixture>) => {
    const target = f.enableItem(f.parent);
    f.enableItem(f.first);
    f.enableItem(f.second);
    return {
      change: { capability: 'item.trash', item: f.identity(target) },
      deleted: () => target.deleted,
      outside: () => f.update(f.first, '<p>Outside child edit</p>'),
      empty: () => f.read.items.delete(target.id),
    };
  },
  'collection.delete': (f: ReturnType<typeof nativeFixture>) => {
    const member = f.enableItem(f.parent);
    member.addToCollection(f.nested.id);
    member.commitOutside();
    const preTrashed = f.makeCollection(42, 1, 'Already in Trash', f.collection.key);
    preTrashed.deleted = true;
    preTrashed.commitOutside();
    return {
      change: { capability: 'collection.delete', collection: f.identity(f.collection) },
      deleted() {
        assert.equal(f.nested.deleted, f.collection.deleted);
        assert.equal(preTrashed.deleted, true);
        assert.deepEqual(member.collectionIDs, [f.nested.id]);
        assert.equal(member.deleted, false);
        return f.collection.deleted;
      },
      outside() {
        f.nested.name = 'Outside collection edit';
        f.nested.commitOutside();
      },
      empty: () => f.read.collections.delete(f.collection.id),
    };
  },
  'item.merge': (f: ReturnType<typeof nativeFixture>) => {
    const master = f.enableItem(f.read.add(731));
    const other = f.enableItem(f.read.add(732));
    return {
      change: { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] },
      deleted: () => other.deleted,
      outside() {
        master.setField('title', 'Outside master edit');
        master.commitOutside();
      },
      empty: () => f.read.items.delete(other.id),
    };
  },
} satisfies Record<(typeof destructiveChangeIds)[number], (f: ReturnType<typeof nativeFixture>) => unknown>;

for (const [capability, scenario] of Object.entries(destructiveScenarios)) {
  test(`${capability} requires Tier 2 and native approval, reports history, and restores from Trash`, async (t) => {
    const f = nativeFixture(false);
    t.after(() => f.engine.close());
    const { change, deleted } = scenario(f);
    await f.ready();
    const policy = writeCapability(capabilityCatalog, capability);
    assert.equal(policy.tier, 2);
    assert.equal(policy.autoAllowed, false);
    await assert.rejects(f.engine.setClientAutomatic(f.client, capability, true), { code: 'FORBIDDEN' });
    await assert.rejects(f.prepare([change]), { code: 'FORBIDDEN' });
    assert.equal(f.saves(), 0);
    await f.engine.setClientTier2(f.client, true);
    const skipped = await f.prepare([change]);
    assert.equal((await f.confirm(skipped, [])).state, 'cancelled');
    assert.equal(deleted(), false);
    f.setTrashAutoEmptyDays(capability === 'item.merge' ? 0 : 17);
    const batch = await f.prepare([change]);
    assert.equal(batch.state, 'pending');
    assert.equal(batch.approval, null);
    assert.equal(batch.items[0]!.tier, 2);
    assert.equal(f.saves(), 0);
    const review = f.engine.pending()[0]!.items[0]!;
    assert.equal(review.trashAutoEmptyDays, capability === 'item.merge' ? 0 : 17);
    const preview = describeChange(review.target, capability, null, review.details!, review.labels);
    if (capability === 'item.trash')
      assert.ok(preview.fields.some(({ label }) => label === 'zmp-change-item-trash-children'));
    if (capability === 'collection.delete') {
      assert.ok(
        preview.fields.some(
          ({ label, text }) => label === 'zmp-change-collection-item-count' && text === '2',
        ),
      );
      assert.ok(
        preview.fields.some(
          ({ label, text }) => label === 'zmp-change-collection-descendants' && text === 'Nested',
        ),
      );
    }
    if (capability === 'item.merge')
      assert.ok(preview.metadata?.some(({ field, before, after }) => field === 'title' && before === after));
    const committed = await f.confirm(batch);
    assert.equal(committed.state, 'committed');
    assert.equal(committed.approval, 'user');
    assert.equal(deleted(), true);
    assert.deepEqual(await f.engine.status(f.client, batch.batchId), committed);
    assert.equal(committed.items[0]!.undoState, 'available');
    assert.ok((await f.engine.describeBatch(f.client, batch.batchId)).get(ids(batch)[0]!));
    assert.deepEqual((await f.engine.list(f.client, 1)).batches[0]!.capabilities, [capability]);
    await f.engine.setClientTier2(f.client, false);
    await assert.rejects(f.undo({ batchId: batch.batchId }), { code: 'FORBIDDEN' });
    await f.engine.setClientTier2(f.client, true);
    const undo = await f.undo({ batchId: batch.batchId });
    assert.equal(undo.items[0]!.tier, 2);
    assert.equal(undo.items[0]!.reverses, ids(batch)[0]);
    assert.equal(undo.state, 'pending');
    assert.equal(deleted(), true);
    assert.equal((await f.confirm(undo)).state, 'committed');
    assert.equal(deleted(), false);
    const restarted = new LibraryOperations(f.ports);
    t.after(() => restarted.close());
    await restarted.initialize();
    assert.equal((await restarted.status(f.client, batch.batchId)).items[0]!.undoState, 'undone');
  });

  test(`${capability} undo conflicts on changes and reports a missing Trash entry`, async (t) => {
    for (const mode of ['changed', 'gone-before-undo', 'gone-after-undo']) {
      const f = nativeFixture();
      t.after(() => f.engine.close());
      const { change, deleted, outside, empty } = scenario(f);
      await f.ready();
      const batch = await f.prepare([change]);
      assert.equal((await f.confirm(batch)).state, 'committed');
      assert.equal(deleted(), true);
      if (mode === 'gone-before-undo') {
        empty();
        await assert.rejects(f.undo({ batchId: batch.batchId }), { code: 'TARGET_GONE' });
        continue;
      }
      const undo = await f.undo({ batchId: batch.batchId });
      if (mode === 'changed') outside();
      else empty();
      const saves = f.saves();
      const result = await f.confirm(undo);
      assert.equal(result.state, 'conflict');
      assert.equal(result.items[0]!.failureCode, mode === 'changed' ? 'STATE_CHANGED' : 'TARGET_GONE');
      assert.equal(f.saves(), saves);
      validateLog(f.snapshot(), f.ports.instanceId, capabilityCatalog);
    }
  });

  test(`${capability} conflicts if its target changes after forward review is prepared`, async (t) => {
    const f = nativeFixture();
    t.after(() => f.engine.close());
    const { change, deleted, outside } = scenario(f);
    await f.ready();
    const batch = await f.prepare([change]);
    outside();
    const outcome = await f.confirm(batch);
    assert.equal(outcome.state, 'conflict');
    assert.equal(outcome.items[0]!.failureCode, 'STATE_CHANGED');
    assert.equal(deleted(), false);
    assert.equal(f.saves(), 0);
  });
}

test('item.trash supports standalone notes, child notes and attachments while preserving other children', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  const parent = f.enableItem(f.parent);
  const child = f.enableItem(f.first);
  const standalone = f.enableItem(f.second);
  standalone.parentKey = false;
  standalone.commitOutside();
  const attachment = f.enableItem(f.read.add(733, 'attachment', 1, parent.id));
  await f.ready();
  for (const item of [child, standalone, attachment]) {
    const change = { capability: 'item.trash', item: f.identity(item) };
    const batch = await f.prepare([change]);
    assert.equal((await f.confirm(batch)).state, 'committed');
    assert.equal(item.deleted, true);
    assert.equal(parent.deleted, false);
    assert.equal([child, standalone, attachment].filter((entry) => entry.deleted).length, 1);
    await assert.rejects(f.prepare([change]), { code: 'STATE_CHANGED' });
    assert.equal((await f.confirm(await f.undo({ batchId: batch.batchId }))).state, 'committed');
    assert.equal(item.deleted, false);
  }
});

test('item.trash preserves definitions and protected notebook, including through a parent', async (t) => {
  const f = notebookFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const note = f.first;
  for (const html of [
    notebookHTML(undefined, '', 'reviewed'),
    ...['reviewed', 'corrected', 'rejected'].map((status) =>
      legacyNotebookHTML(renderNotebook(legacyGrid('R1', status))),
    ),
  ]) {
    f.update(note, html);
    for (const item of [note, f.parent])
      await assert.rejects(f.prepare([{ capability: 'item.trash', item: f.identity(item) }]), {
        code: 'FORBIDDEN',
      });
  }
  await assert.rejects(f.prepare([{ capability: 'item.trash', item: f.identity(f.definitions) }]), {
    code: 'FORBIDDEN',
  });
  f.update(note, notebookHTML());
  const batch = await f.prepare([{ capability: 'item.trash', item: f.identity(note) }]);
  assert.equal((await f.confirm(batch)).state, 'committed');
});

test('native destructive changes refuse invalid merge targets and writes to read-only groups', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  const master = f.enableItem(f.read.add(740));
  const book = f.enableItem(f.read.add(741, 'book'));
  const group = f.enableItem(f.read.add(742, 'journalArticle', 2));
  const note = f.enableItem(f.first);
  const attachment = f.enableItem(f.read.add(743, 'attachment', 1, master.id));
  const merge = (other: any) => ({
    capability: 'item.merge',
    master: f.identity(master),
    others: [f.identity(other)],
  });
  await f.ready();
  for (const item of [book, note, attachment, master])
    await assert.rejects(f.prepare([merge(item)]), { code: 'INVALID_INPUT' });
  await assert.rejects(f.prepare([merge(group)]), { code: 'FORBIDDEN' });
  const both = libraryBinding({ libraries: [1, 2], notes: true, text: false }, [
    { libraryID: 1, type: 'user', groupID: null },
    { libraryID: 2, type: 'group', groupID: 200 },
  ]);
  f.setAccess(both);
  await f.engine.setClientWrite(f.client, false, both);
  await f.engine.setClientWrite(f.client, true, both);
  await f.engine.setClientTier2(f.client, true);
  await assert.rejects(f.prepare([{ capability: 'item.trash', item: f.identity(group) }]), {
    code: 'FORBIDDEN',
  });
  assert.equal(f.saves(), 0);
});

test('merge undo restores master JSON, moved children, other items and redirected relations', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const master = f.enableItem(f.parent);
  f.enableItem(f.first);
  const child = f.enableItem(f.second);
  const other = f.enableItem(f.read.add(751));
  const another = f.enableItem(f.read.add(753));
  const related = f.enableItem(f.read.add(752));
  const uri = f.read.z.URI.getItemURI;
  master.setField('title', 'Chosen master');
  master.setCreators([{ creatorType: 'author', name: 'Group author' }]);
  master.manualTags = new Map([
    ['master', 0],
    ['shared', 1],
  ]);
  master.collectionIDs = [f.collection.id];
  master.setRelations({ 'dc:relation': [uri(related)] });
  master.commitOutside();
  other.setCreators([{ creatorType: 'author', firstName: 'Other', lastName: 'Author' }]);
  other.setField('title', 'Discarded title');
  other.fields.extra = 'Discarded extra';
  other.manualTags = new Map([
    ['other', 1],
    ['shared', 0],
  ]);
  other.collectionIDs = [f.nested.id];
  other.dateAdded = '2025-01-01 00:00:00';
  other.setRelations({ 'dc:replaces': ['https://zotero.invalid/previous'] });
  other.commitOutside();
  another.setField('title', 'Chosen master');
  another.fields.extra = '';
  another.manualTags.clear();
  another.commitOutside();
  child.parentKey = other.key;
  child.setRelations({ 'dc:relation': [uri(other)] });
  child.commitOutside();
  related.setRelations({ 'dc:relation': [uri(other)] });
  related.commitOutside();
  const snapshot = (item: any) => {
    const { dateModified, ...json } = item.toJSON();
    return json;
  };
  const items = [master, other, another, child, related];
  const before = items.map(snapshot);
  const batch = await f.prepare([
    {
      capability: 'item.merge',
      master: f.identity(master),
      others: [f.identity(other), f.identity(another)],
    },
  ]);
  const review = f.engine.pending()[0]!.items[0]!;
  assert.equal(review.trashAutoEmptyDays, 30);
  const preview = review.destructive;
  assert.ok(
    preview &&
      'merge' in preview &&
      preview.preview?.fields.some(({ field, after }) => field === 'dateAdded' && after === other.dateAdded),
  );
  const impact = review.mergeImpact!;
  assert.deepEqual(
    impact.discarded.map(({ fields }) => fields.map(({ field }) => field)),
    [['creators', 'extra', 'title'], ['dateAdded']],
  );
  assert.deepEqual(
    impact.discarded[0]!.fields.find(({ field }) => field === 'title'),
    {
      field: 'title',
      before: 'Discarded title',
      after: 'Chosen master',
    },
  );
  assert.deepEqual(impact.tags, { kept: 2, added: 1 });
  assert.deepEqual(impact.collections, { kept: 1, added: 1 });
  assert.deepEqual(impact.relations, { kept: 1, moved: 2, added: 3 });
  const transactions = f.transactions();
  assert.equal((await f.confirm(batch)).state, 'committed');
  assert.equal(f.transactions(), transactions + 1);
  assert.equal(master.title, 'Chosen master');
  assert.equal(master.manualTags.get('shared'), 0);
  assert.deepEqual(master.collectionIDs, [f.collection.id, f.nested.id]);
  assert.deepEqual(master.getRelations()['dc:replaces'], [
    'https://zotero.invalid/previous',
    uri(other),
    uri(another),
  ]);
  assert.equal(other.deleted, true);
  assert.equal(child.parentKey, master.key);
  assert.deepEqual(child.getRelations()['dc:relation'], [uri(master)]);
  assert.deepEqual(related.getRelations()['dc:relation'], [uri(master)]);
  const restarted = new LibraryOperations(f.ports);
  t.after(() => restarted.close());
  await restarted.initialize();
  const undo = await restarted.undo(f.client, { batchId: batch.batchId }, signal());
  assert.equal((await restarted.confirm(undo.batchId, f.client, ids(undo))).state, 'committed');
  assert.deepEqual(items.map(snapshot), before);
});

test('a merge whose master JSON exceeds the undo budget can still be confirmed', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  const master = f.enableItem(f.read.add(760));
  const other = f.enableItem(f.read.add(761));
  master.fields.extra = 'X'.repeat(BEFORE_BYTES);
  master.commitOutside();
  await f.ready();
  const batch = await f.prepare([
    { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] },
  ]);
  const review = f.engine.pending()[0]!.items[0]!;
  assert.equal(review.undoable, false);
  assert.equal(f.log().batches[0]!.items[0]!.before, null);
  assert.equal((await f.confirm(batch)).items[0]!.undoState, 'unavailable');
  assert.equal(other.deleted, true);
  await assert.rejects(f.undo({ batchId: batch.batchId }), { code: 'FORBIDDEN' });
});

test('merge with an attachment, annotation or embedded attachment note stores no undo', async (t) => {
  for (const kind of ['attachment', 'annotation', 'embedded note']) {
    const f = nativeFixture();
    t.after(() => f.engine.close());
    const master = f.enableItem(f.read.add(763));
    const other = f.enableItem(f.read.add(764));
    const attachment = f.enableItem(f.read.add(765, 'attachment', 1, other.id));
    attachment.getNote = () => (kind === 'embedded note' ? '<p>Embedded note</p>' : '');
    if (kind === 'annotation') f.enableItem(f.read.add(766, 'annotation', 1, attachment.id));
    await f.ready();
    const batch = await f.prepare([
      { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] },
    ]);
    assert.equal(f.engine.pending()[0]!.items[0]!.undoable, false, kind);
    assert.equal(f.log().batches[0]!.items[0]!.before, null);
    const result = await f.confirm(batch);
    assert.equal(result.state, 'committed');
    assert.equal(result.items[0]!.undoState, 'unavailable');
  }
});

test('merge refuses non-editable children, annotations and incoming relation subjects at prepare', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  const master = f.enableItem(f.read.add(773));
  const other = f.enableItem(f.read.add(774));
  const attachment = f.enableItem(f.read.add(775, 'attachment', 1, other.id));
  const annotation = f.enableItem(f.read.add(776, 'annotation', 1, attachment.id));
  const subject = f.enableItem(f.read.add(777));
  subject.setRelations({ 'dc:relation': [f.read.z.URI.getItemURI(other)] });
  subject.commitOutside();
  await f.ready();
  const change = { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] };
  for (const item of [attachment, annotation, subject]) {
    item.isEditable = () => false;
    await assert.rejects(f.prepare([change]), { code: 'FORBIDDEN' });
    item.isEditable = () => true;
  }
  assert.equal(f.saves(), 0);
  assert.deepEqual(f.engine.pending(), []);
});

test('merge with native data outside the strict snapshot shape warns before confirmation', async (t) => {
  for (const invalid of ['relation', 'creator']) {
    const f = nativeFixture();
    t.after(() => f.engine.close());
    const master = f.enableItem(f.read.add(778));
    const other = f.enableItem(f.read.add(779));
    if (invalid === 'relation')
      master.setRelations({ 'custom:has-part': ['https://zotero.invalid/resource'] });
    else master.setCreators([{ creatorType: 'author', name: 'Group', custom: 'value' }]);
    master.commitOutside();
    await f.ready();
    const batch = await f.prepare([
      { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] },
    ]);
    assert.equal(f.engine.pending()[0]!.items[0]!.undoable, false, invalid);
    assert.equal(f.log().batches[0]!.items[0]!.before, null);
    assert.equal((await f.confirm(batch)).state, 'committed');
    validateLog(f.snapshot(), f.ports.instanceId, capabilityCatalog);
  }
});

test('collection restore verifies every saved descendant', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const batch = await f.prepare([{ capability: 'collection.delete', collection: f.identity(f.collection) }]);
  assert.equal((await f.confirm(batch)).state, 'committed');
  const undo = await f.undo({ batchId: batch.batchId });
  f.nested.save = async () => f.nested.id;
  assert.equal((await f.confirm(undo)).state, 'unknown');
  assert.equal((await f.engine.status(f.client, undo.batchId)).state, 'failed');
  assert.equal(f.collection.deleted, true);
  assert.equal(f.nested.deleted, true);
});

test('native merge owns its transaction and reconciles failure or success after starting', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  const master = f.enableItem(f.read.add(770));
  const other = f.enableItem(f.read.add(771));
  const tagged = f.enableItem(f.read.add(772));
  const change = { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] };
  const tag = { capability: 'item.tag.add', item: f.identity(tagged), tag: 'new tag' };
  const nativeMerge = f.read.z.Items.merge;
  const executeTransaction = f.read.z.DB.executeTransaction;
  f.read.z.Items.merge = async (...args: Parameters<typeof nativeMerge>) => {
    const latest = f.log().batches.at(-1)!;
    assert.equal(latest.state, 'unknown');
    assert.equal(latest.items[0]!.afterGuard, null);
    assert.notEqual(latest.items[0]!.before, null);
    assert.equal(f.read.z.DB.executeTransaction, executeTransaction);
    await Promise.resolve();
    await nativeMerge(...args);
  };
  await f.ready();
  await assert.rejects(f.prepare([change, tag]), { code: 'INVALID_INPUT' });
  assert.equal(f.transactions(), 0);
  f.mode('second-save-fails');
  const first = await f.prepare([change]);
  assert.equal((await f.confirm(first)).state, 'unknown');
  assert.equal((await f.engine.status(f.client, first.batchId)).state, 'failed');
  assert.equal(other.deleted, false);
  assert.deepEqual(master.getRelations(), {});
  assert.equal(tagged.manualTags.has('new tag'), false);
  f.mode('post-commit-error');
  const second = await f.prepare([change]);
  assert.equal((await f.confirm(second)).state, 'unknown');
  f.mode('normal');
  const restarted = new LibraryOperations(f.ports);
  t.after(() => restarted.close());
  await restarted.initialize();
  const reconciled = await restarted.status(f.client, second.batchId);
  assert.equal(reconciled.state, 'committed');
  assert.equal(reconciled.items[0]!.undoState, 'available');
  assert.equal(other.deleted, true);
  const taggedBatch = await restarted.prepare(f.client, [tag], signal());
  assert.equal((await restarted.confirm(taggedBatch.batchId, f.client, ids(taggedBatch))).state, 'committed');
  await assert.rejects(
    restarted.undo(f.client, { itemIds: [ids(second)[0], ids(taggedBatch)[0]] }, signal()),
    { code: 'INVALID_INPUT' },
  );
  const undo = await restarted.undo(f.client, { batchId: second.batchId }, signal());
  assert.equal((await restarted.confirm(undo.batchId, f.client, ids(undo))).state, 'committed');
  assert.equal(other.deleted, false);
  assert.equal(tagged.manualTags.has('new tag'), true);
});

test('native merge remains unknown if the master does not match the reviewed result', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  const master = f.enableItem(f.read.add(780));
  const other = f.enableItem(f.read.add(781));
  const nativeMerge = f.read.z.Items.merge;
  f.read.z.Items.merge = async (...args: Parameters<typeof nativeMerge>) => {
    await nativeMerge(...args);
    master.setField('title', 'Unexpected master');
    master.commitOutside();
  };
  await f.ready();
  const batch = await f.prepare([
    { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] },
  ]);
  assert.equal((await f.confirm(batch)).state, 'unknown');
  assert.equal(other.deleted, true);
  assert.equal((await f.engine.status(f.client, batch.batchId)).state, 'unknown');
});

test('a failed native merge reloads the whole affected cache before reconciliation', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  const master = f.enableItem(f.read.add(782));
  const other = f.enableItem(f.read.add(783));
  const attachment = f.enableItem(f.read.add(784, 'attachment', 1, other.id));
  const annotation = f.enableItem(f.read.add(785, 'annotation', 1, attachment.id));
  const related = f.enableItem(f.read.add(786));
  related.setRelations({ 'dc:relation': [f.read.z.URI.getItemURI(other)] });
  related.commitOutside();
  master.addToCollection(f.collection.id);
  master.commitOutside();
  const title = master.title;
  master.hasChanged = () => master.title !== title;
  const tracked = [master, other, attachment, annotation, related, f.collection];
  const reloaded = new Set<string>();
  for (const object of tracked) {
    const reload = object.reload.bind(object);
    object.reload = async (types: string[], force: boolean) => {
      if (force === true) reloaded.add(object.key);
      await reload(types, force);
    };
  }
  const nativeMerge = f.read.z.Items.merge;
  f.read.z.Items.merge = () =>
    f.read.z.DB.executeTransaction(async () => {
      master.setField('title', 'Unsaved half-merge');
      assert.equal(master.hasChanged(), true);
      throw new Error('Native failure before the first save');
    });
  const change = { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] };
  await f.ready();
  const batch = await f.prepare([change]);
  assert.equal((await f.confirm(batch)).state, 'unknown');
  assert.deepEqual(reloaded, new Set(tracked.map(({ key }) => key)));
  assert.equal(master.title, title);
  assert.equal(master.hasChanged(), false);
  assert.equal(f.saves(), 0);
  assert.equal((await f.engine.status(f.client, batch.batchId)).state, 'failed');
  f.read.z.Items.merge = nativeMerge;
  assert.equal((await f.confirm(await f.prepare([change]))).state, 'committed');
});

test('a verified merge discards undo when the child or relation state differs from its snapshot', async (t) => {
  for (const changed of ['child', 'relation']) {
    const f = nativeFixture();
    t.after(() => f.engine.close());
    const master = f.enableItem(f.read.add(787));
    const other = f.enableItem(f.read.add(788));
    const related = f.enableItem(f.read.add(789));
    const uri = f.read.z.URI.getItemURI;
    related.setRelations({ 'dc:relation': [uri(other)] });
    related.commitOutside();
    const nativeMerge = f.read.z.Items.merge;
    f.read.z.Items.merge = async (...args: Parameters<typeof nativeMerge>) => {
      await nativeMerge(...args);
      if (changed === 'child') f.enableItem(f.read.add(790, 'note', 1, master.id));
      else {
        related.setRelations({ 'dc:relation': [uri(master), 'https://zotero.invalid/unexpected'] });
        related.commitOutside();
      }
    };
    await f.ready();
    const change = { capability: 'item.merge', master: f.identity(master), others: [f.identity(other)] };
    const batch = await f.prepare([change]);
    assert.equal(f.engine.pending()[0]!.items[0]!.undoable, true);
    const before = f.log().batches[0]!.items[0]!.before;
    assert.notEqual(before, null);
    const result = await f.confirm(batch);
    assert.equal(result.state, 'committed');
    assert.equal(result.items[0]!.undoState, 'unavailable');
    assert.equal(f.log().batches[0]!.items[0]!.before, null);
    assert.equal(other.deleted, true);
    await assert.rejects(f.undo({ batchId: batch.batchId }), { code: 'FORBIDDEN' });

    if (changed === 'child') {
      // Simulate a previously sealed log that retained the invalid inverse.
      const saved = f.snapshot();
      Object.assign(saved.clients[0]!.batches[0]!.items[0]!, { before, undoState: 'available' });
      f.seed(saved);
      const restarted = new LibraryOperations(f.ports);
      t.after(() => restarted.close());
      await restarted.initialize();
      const undo = await restarted.undo(f.client, { batchId: batch.batchId }, signal());
      const saves = f.saves();
      const refused = await restarted.confirm(undo.batchId, f.client, ids(undo));
      assert.equal(refused.state, 'conflict');
      assert.equal(refused.items[0]!.failureCode, 'STATE_CHANGED');
      assert.equal(f.saves(), saves);
      assert.equal(other.deleted, true);
    }
  }
});

test('tag and membership pairs are independent and share a transaction with notes', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const a = f.enableItem(f.read.add(720));
  const b = f.enableItem(f.read.add(721));
  const tag = { capability: 'item.tag.add', item: f.identity(a), tag: 'project-a' };
  const membership = {
    capability: 'collection.item.add',
    collection: f.identity(f.nested),
    item: f.identity(a),
  };
  await assert.rejects(f.prepare([tag, { ...tag, tag: ' project-a ' }]), { code: 'INVALID_INPUT' });
  await assert.rejects(f.prepare([membership, membership]), { code: 'INVALID_INPUT' });
  await assert.rejects(f.prepare([{ ...tag, capability: 'item.tag.remove', tag: 'not present' }]), {
    code: 'TAG_ABSENT',
  });
  a.manualTags.set('imported', 1);
  a.commitOutside();
  await assert.rejects(f.prepare([{ ...tag, capability: 'item.tag.remove', tag: 'imported' }]), {
    code: 'TAG_NOT_MANUAL',
  });
  for (const id of ['note.create', 'item.tag.add', 'collection.item.add'])
    await f.engine.setClientAutomatic(f.client, id, true);
  const batch = await f.prepare([
    f.create,
    tag,
    { ...tag, tag: 'project-b' },
    membership,
    { ...membership, item: f.identity(b) },
  ]);
  const result = await f.engine.status(f.client, batch.batchId);
  assert.equal(result.approval, 'automatic');
  assert.equal(result.state, 'committed');
  assert.equal(f.transactions(), 1);
  assert.equal(f.saves(), 5);
  assert.equal(a.manualTags.get('project-a'), 0);
  assert.equal(a.manualTags.get('project-b'), 0);
  assert.deepEqual(a.collectionIDs, [f.nested.id]);
  assert.deepEqual(b.collectionIDs, [f.nested.id]);
});

test('group tag and collection targets require Tier 2; cross-library references are forbidden', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const group = f.enableItem(f.read.add(720, 'journalArticle', 2));
  const personal = f.enableItem(f.read.add(721));
  f.read.z.Libraries.get(2).editable = true;
  const tag = { capability: 'item.tag.add', item: f.identity(group), tag: 'project-a' };
  const rename = {
    capability: 'collection.rename',
    collection: f.identity(f.groupCollection),
    name: 'New name',
  };
  const createCollection = { capability: 'collection.create', library: 2, name: 'New collection' };
  const membership = {
    capability: 'collection.item.add',
    item: f.identity(group),
    collection: f.identity(f.groupCollection),
  };
  for (const change of [
    tag,
    rename,
    createCollection,
    membership,
    { ...membership, item: f.identity(personal) },
  ])
    await assert.rejects(f.prepare([change]), { code: 'FORBIDDEN' });
  const both = libraryBinding({ ...binding.scope, libraries: [1, 2] }, [
    binding.identities[0]!,
    { libraryID: 2, type: 'group', groupID: 200 },
  ]);
  f.setAccess(both);
  await f.engine.setClientWrite(f.client, true, both);
  await assert.rejects(f.prepare([tag]), { code: 'FORBIDDEN' });
  await f.engine.setClientTier2(f.client, true);
  await assert.rejects(f.prepare([{ ...membership, item: f.identity(personal) }]), { code: 'FORBIDDEN' });
  await assert.rejects(f.prepare([{ ...createCollection, parent: f.identity(f.nested) }]), {
    code: 'FORBIDDEN',
  });
  for (const { capability } of [tag, rename, createCollection, membership])
    await f.engine.setClientAutomatic(f.client, capability, true);
  const batch = await f.prepare([tag, rename, createCollection, membership]);
  assert.equal(batch.approval, null);
  assert.ok(batch.items.every(({ tier }) => tier === 2));
  assert.equal((await f.confirm(batch)).state, 'committed');
});

test('a changed membership reports its own conflict and a native save failure rolls back a mixed batch', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const item = f.enableItem(f.read.add(720));
  const tag = { capability: 'item.tag.add', item: f.identity(item), tag: 'project-a' };
  const membership = {
    capability: 'collection.item.add',
    collection: f.identity(f.nested),
    item: f.identity(item),
  };
  const batch = await f.prepare([tag, membership]);
  item.addToCollection(f.nested.id);
  item.commitOutside();
  const conflict = await f.confirm(batch);
  assert.deepEqual(
    conflict.items.map(({ state, failureCode }) => [state, failureCode]),
    [
      ['failed', 'CANCELLED'],
      ['conflict', 'STATE_CHANGED'],
    ],
  );
  assert.equal(f.saves(), 0);
  f.mode('second-save-fails');
  const retry = await f.prepare([tag, { ...membership, capability: 'collection.item.remove' }]);
  assert.equal((await f.confirm(retry)).state, 'unknown');
  assert.equal((await f.engine.status(f.client, retry.batchId)).state, 'failed');
  assert.equal(item.manualTags.has('project-a'), false);
  assert.deepEqual(item.collectionIDs, [f.nested.id]);
  f.mode('post-commit-error');
  const committed = await f.prepare([tag, { ...membership, capability: 'collection.item.remove' }]);
  assert.equal((await f.confirm(committed)).state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, committed.batchId)).state, 'committed');
  assert.equal(item.manualTags.get('project-a'), 0);
  assert.deepEqual(item.collectionIDs, []);
});

test('created collection undo conflicts after a rename, move or membership change', async (t) => {
  for (const outside of ['rename', 'move', 'item']) {
    const f = nativeFixture(false);
    t.after(() => f.engine.close());
    await f.ready();
    const batch = await f.prepare([{ capability: 'collection.create', library: 1, name: 'Notebook' }]);
    assert.equal((await f.confirm(batch)).state, 'committed');
    const created = [...f.read.collections.values()].find(
      (entry) => entry.key === batch.items[0]!.target!.key,
    );
    if (outside === 'rename') created.name = 'Outside name';
    if (outside === 'move') created.parentKey = f.collection.key;
    if (outside === 'item') {
      const item = f.enableItem(f.read.add(720));
      item.addToCollection(created.id);
      item.commitOutside();
    }
    created.commitOutside();
    const undo = await f.undo({ batchId: batch.batchId });
    assert.equal((await f.confirm(undo)).items[0]!.failureCode, 'STATE_CHANGED');
    assert.equal(created.deleted, false);
  }
});

test('notes and attachments can carry manual tags, and child items cannot be filed independently', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const note = f.enableItem(f.first);
  const attachment = f.enableItem(f.read.add(720, 'attachment', 1, f.parent.id));
  const annotation = f.enableItem(f.read.add(721, 'annotation', 1, attachment.id));
  const tag = (item: any) => ({ capability: 'item.tag.add', item: f.identity(item), tag: 'project-a' });
  const batch = await f.prepare([f.append(note), tag(note), tag(attachment)]);
  await assert.rejects(f.prepare([tag(annotation)]), { code: 'INVALID_INPUT' });
  await assert.rejects(
    f.prepare([
      { capability: 'collection.item.add', collection: f.identity(f.nested), item: f.identity(attachment) },
    ]),
    { code: 'INVALID_INPUT' },
  );
  f.mode('post-commit-error');
  assert.equal((await f.confirm(batch)).state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, batch.batchId)).state, 'committed');
  assert.equal(note.manualTags.get('project-a'), 0);
  assert.equal(attachment.manualTags.get('project-a'), 0);
});

test('a collection create refuses an occupied key and reconciliation can identify a committed trash inverse', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  f.read.z.Utilities.generateObjectKey = () => f.nested.key;
  const change = { capability: 'collection.create', library: 1, name: 'Notebook' };
  await assert.rejects(f.prepare([change]), { code: 'STATE_CHANGED' });
  assert.equal(f.saves(), 0);
  f.read.z.Utilities.generateObjectKey = () => 'COLL0004';
  const batch = await f.prepare([change]);
  f.mode('post-commit-error');
  assert.equal((await f.confirm(batch)).state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, batch.batchId)).state, 'committed');
  const undo = await f.undo({ batchId: batch.batchId });
  f.mode('post-commit-error');
  assert.equal((await f.confirm(undo)).state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, undo.batchId)).state, 'committed');
  assert.equal((await f.engine.status(f.client, batch.batchId)).items[0]!.undoState, 'undone');
});

test('an own-note tag continues provenance for automatic append and create undo across restart', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.prepare([f.create]);
  assert.equal((await f.confirm(creation)).state, 'committed');
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  const before = f.append(note).baseEtag;
  const tag = await f.prepare([{ capability: 'item.tag.add', item: f.identity(note), tag: 'project-a' }]);
  assert.equal((await f.confirm(tag)).state, 'committed');
  const after = f.append(note).baseEtag;
  assert.notEqual(before, after);
  assert.deepEqual(f.log().batches.find(({ id }) => id === tag.batchId)!.items[0]!.noteTransition, {
    before,
    after,
  });

  const engine = new LibraryOperations(f.ports);
  t.after(() => engine.close());
  await engine.initialize();
  await engine.setClientAutomatic(f.client, 'note.append', true);
  const append = await engine.prepare(f.client, [f.append(note)], signal());
  assert.equal(append.items[0]!.tier, 1);
  assert.equal((await engine.status(f.client, append.batchId)).approval, 'automatic');
  assert.equal((await engine.status(f.client, append.batchId)).state, 'committed');
  const undo = await engine.undo(f.client, { batchId: creation.batchId }, signal());
  assert.equal((await engine.confirm(undo.batchId, f.client, ids(undo))).state, 'committed');
  assert.equal(note.deleted, true);
});

test('a saved outside edit between creation and tagging breaks provenance and blocks the create inverse', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.prepare([f.create]);
  await f.confirm(creation);
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  f.update(note, '<p>Outside edit</p>');
  const tag = await f.prepare([{ capability: 'item.tag.add', item: f.identity(note), tag: 'project-a' }]);
  assert.equal((await f.confirm(tag)).state, 'committed');
  await assert.rejects(f.prepare([f.append(note)]), { code: 'FORBIDDEN' });
  await f.engine.setClientTier2(f.client, true);
  const append = await f.prepare([f.append(note)]);
  assert.equal(append.items[0]!.tier, 2);
  const undo = await f.undo({ batchId: creation.batchId });
  assert.equal((await f.confirm(undo)).state, 'conflict');
  assert.equal(note.deleted, false);
});

test('an append inverse follows its own tag changes and restores the prior body', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.prepare([f.create]);
  await f.confirm(creation);
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  const original = note.getNote();
  const appended = await f.prepare([f.append(note)]);
  await f.confirm(appended);
  const tag = await f.prepare([{ capability: 'item.tag.add', item: f.identity(note), tag: 'project-a' }]);
  await f.confirm(tag);
  const undo = await f.undo({ batchId: appended.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(note.getNote(), original);
  assert.equal(note.manualTags.get('project-a'), 0);
});

test('standalone note membership advances the append undo guard without reverting membership', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  f.first.parentID = null;
  const note = f.enableItem(f.first);
  const beforeHTML = note.getNote();
  const append = await f.prepare([f.append(note)]);
  assert.equal((await f.confirm(append)).state, 'committed');
  const beforeEtag = f.append(note).baseEtag;
  const membership = await f.prepare([
    {
      capability: 'collection.item.add',
      collection: f.identity(f.nested),
      item: f.identity(note),
    },
  ]);
  assert.equal((await f.confirm(membership)).state, 'committed');
  const afterEtag = f.append(note).baseEtag;
  assert.notEqual(beforeEtag, afterEtag);
  assert.deepEqual(f.log().batches.find(({ id }) => id === membership.batchId)!.items[0]!.noteTransition, {
    before: beforeEtag,
    after: afterEtag,
  });
  const undo = await f.undo({ batchId: append.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(note.getNote(), beforeHTML);
  assert.deepEqual(note.collectionIDs, [f.nested.id]);
});

test('tag removal matches stored spelling; additions reject NFC twins and allow case variants', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const item = f.enableItem(f.read.add(720));
  const add = (tag: string) => ({ capability: 'item.tag.add', item: f.identity(item), tag });
  const decomposed = 'Cafe\u0301';
  const composed = 'Caf\u00e9';
  // New names must be NFC; a decomposed tag can only come from outside (e.g. an older Zotero edit).
  await assert.rejects(f.prepare([add(decomposed)]), { code: 'INVALID_INPUT' });
  item.addTag(decomposed, 0);
  item.commitOutside();
  const first = await f.prepare([add(' caf\u00e9 ')]);
  assert.equal((await f.confirm(first)).state, 'committed');
  assert.equal(item.manualTags.has(decomposed), true);
  assert.equal(item.manualTags.has('caf\u00e9'), true);
  await assert.rejects(f.prepare([add(composed)]), { code: 'TAG_ALREADY_PRESENT' });
  const remove = (tag: string) => ({ ...add(tag), capability: 'item.tag.remove' });
  await assert.rejects(f.prepare([remove(composed)]), { code: 'TAG_ABSENT' });
  const removal = await f.prepare([remove(decomposed)]);
  assert.equal((await f.confirm(removal)).state, 'committed');
  const pending = await f.prepare([add(composed)]);
  item.addTag(decomposed, 0);
  item.commitOutside();
  item.removeTag(decomposed); // The cache omits the newly saved twin.
  assert.equal((await f.confirm(pending)).state, 'conflict');
});

test('missing or inactive collection targets and a trashed create parent fail at prepare', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const item = f.enableItem(f.read.add(720));
  const createChild = {
    capability: 'collection.create',
    library: 1,
    parent: f.identity(f.nested),
    name: 'Child',
  };
  const rename = { capability: 'collection.rename', collection: f.identity(f.nested), name: 'Changed' };
  const add = { capability: 'collection.item.add', collection: f.identity(f.nested), item: f.identity(item) };
  await assert.rejects(f.prepare([{ ...rename, collection: { libraryID: 1, key: 'MISSING1' } }]), {
    code: 'STATE_CHANGED',
  });
  f.parent.deleted = true;
  await assert.rejects(f.prepare([f.create]), { code: 'STATE_CHANGED' });
  for (const trashed of [f.nested, f.collection]) {
    trashed.deleted = true;
    trashed.commitOutside();
    for (const change of [createChild, rename, add])
      await assert.rejects(f.prepare([change]), { code: 'STATE_CHANGED' });
    trashed.deleted = false;
    trashed.commitOutside();
  }
});

test('collection rename stores up to 4 KiB UTF-8 of the old name and requires review above the cap', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientAutomatic(f.client, 'collection.rename', true);
  const rename = { capability: 'collection.rename', collection: f.identity(f.nested), name: 'Changed' };
  const boundary = '\u00e9'.repeat(2048);
  f.nested.name = boundary;
  f.nested.commitOutside();
  const accepted = await f.prepare([rename]);
  const result = await f.engine.status(f.client, accepted.batchId);
  assert.equal(result.approval, 'automatic');
  assert.equal(result.items[0]!.undoState, 'available');
  const undo = await f.undo({ batchId: accepted.batchId });
  await f.confirm(undo);
  assert.equal(f.nested.name, boundary);
  f.nested.name = boundary + 'a';
  f.nested.commitOutside();
  const pending = await f.prepare([rename]);
  const review = f.engine.pending()[0]!.items[0]!;
  assert.equal(review.undoable, false);
  assert.equal(review.labels?.previousName, boundary + 'a');
  assert.equal((await f.confirm(pending)).items[0]!.undoState, 'unavailable');
  assert.equal(JSON.stringify(f.log()).includes(boundary + 'a'), false);
});

test('a native rollback refreshes touched caches and unregisters a collection created mid-batch', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const item = f.enableItem(f.read.add(720));
  const batch = await f.prepare([
    { capability: 'collection.create', library: 1, parent: f.identity(f.nested), name: 'Child' },
    { capability: 'collection.item.add', collection: f.identity(f.nested), item: f.identity(item) },
    { capability: 'item.tag.add', item: f.identity(item), tag: 'project-a' },
  ]);
  let writes = 0;
  f.afterNativeSave(async () => {
    if (++writes === 3) throw new Error('generated failure after writes');
  });
  assert.equal((await f.confirm(batch)).state, 'unknown');
  assert.deepEqual(f.unloadedCollections, [1001]);
  assert.equal(f.read.collections.has(1001), false);
  assert.deepEqual(item.collectionIDs, []);
  assert.equal(item.manualTags.has('project-a'), false);
  assert.equal((await f.engine.status(f.client, batch.batchId)).state, 'failed');
});

test('grants and tier settings default off, pause is per client, and settings survive restart', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.engine.initialize();
  assert.deepEqual(f.engine.settings(f.client), {
    enabled: false,
    automaticCapabilities: [],
    tier2Allowed: false,
  });
  await assert.rejects(f.prepare(), /FORBIDDEN/);
  await f.engine.setClientWrite(f.client, true, binding);
  await f.engine.setClientWrite(f.other, true, binding);
  const own = await f.prepare();
  const peer = await f.prepare([create], f.other);
  await f.engine.setClientAutomatic(f.client, 'note.create', true);
  await f.engine.setClientTier2(f.client, true);
  await f.engine.setClientWrite(f.client, false);
  assert.deepEqual(f.engine.settings(f.client).automaticCapabilities, []);
  assert.equal((await f.engine.status(f.client, own.batchId)).state, 'cancelled');
  assert.equal((await f.engine.status(f.other, peer.batchId)).state, 'pending');
  assert.deepEqual(f.engine.settings(f.other).automaticCapabilities, []);
  assert.equal(f.engine.settings(f.other).tier2Allowed, false);
  await f.engine.close();
  const restarted = new LibraryOperations(f.ports);
  t.after(() => restarted.close());
  await restarted.initialize();
  assert.deepEqual(restarted.settings(f.client), {
    enabled: false,
    automaticCapabilities: [],
    tier2Allowed: false,
  });
  await restarted.setClientWrite(f.client, true, binding);
  assert.deepEqual(restarted.settings(f.client).automaticCapabilities, []);
  assert.equal((await restarted.status(f.other, peer.batchId)).state, 'expired');
});

test('partial untick commits selected items exactly once in one native transaction', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const pending = await f.prepare([f.create, f.append(f.first), f.append(f.second)]);
  assert.deepEqual(pending.capabilities, ['note.create', 'note.append']);
  assert.equal(pending.expiresAt - pending.createdAt, REVIEW_MS);
  assert.equal(pending.state, 'pending');
  assert.deepEqual(
    f.engine.pending()[0]!.items.map((row) => row.parentTitle),
    Array(3).fill('A generated parent'),
  );
  assert.equal(JSON.stringify(f.snapshot()).includes(create.text), false);
  assert.equal(f.log().batches[0]!.items[1]!.before, original);
  assert.equal(f.saves(), 0);
  await assert.rejects(f.confirm(pending, [randomUUID()]), /INVALID_INPUT/);
  await assert.rejects(f.confirm(pending, [ids(pending)[0]!, ids(pending)[0]!]), /INVALID_INPUT/);
  f.update(f.second, 'unticked user change');
  const selected = ids(pending).slice(0, 2);
  const results = await Promise.all([f.confirm(pending, selected), f.confirm(pending, selected)]);
  assert.deepEqual(
    results.map((row) => row.state),
    ['committed', 'committed'],
  );
  assert.deepEqual(
    results[0]!.items.map((row) => row.state),
    ['committed', 'committed', 'cancelled'],
  );
  assert.deepEqual(
    results[0]!.items.map((row) => row.undoState),
    ['available', 'available', 'unavailable'],
  );
  assert.equal(f.transactions(), 1);
  assert.equal(f.saves(), 2);
  assert.equal(
    f.durable.get(f.first.key)!.body,
    original.replace(/<\/div>\n$/, '<p>&lt;script&gt;&amp;</p><p>next</p></div>\n'),
  );
  assert.equal(f.durable.get(f.second.key)!.body, 'unticked user change');
  assert.deepEqual(f.engine.pending(), []);
});

test('one selected etag conflict rolls back the batch and identifies the mismatched item', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const pending = await f.prepare([f.create, f.append(f.first), f.append(f.second)]);
  f.update(f.first, '<p>Concurrent edit</p>');
  const result = await f.confirm(pending);
  assert.equal(result.state, 'conflict');
  assert.deepEqual(
    result.items.map((row) => row.state),
    ['failed', 'conflict', 'failed'],
  );
  assert.deepEqual(
    result.items.map((row) => row.failureCode),
    ['CANCELLED', 'STATE_CHANGED', 'CANCELLED'],
  );
  assert.equal(f.saves(), 0);
  assert.equal(f.transactions(), 1);
  assert.equal(f.durable.get(f.second.key)!.body, original);
  assert.equal(f.durable.has(pending.items[0]!.target!.key), false);
});

test('cancel, expiry, aborted prepare and scope loss cannot start a save', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  assert.equal((await f.confirm(await f.prepare(), [])).state, 'cancelled');
  const expired = await f.prepare();
  await f.advance(REVIEW_MS);
  assert.equal((await f.confirm(expired)).state, 'expired');
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(f.engine.prepare(f.client, [create], abort.signal), /CANCELLED/);
  const pending = await f.prepare();
  f.setAccess(libraryBinding({ ...binding.scope, text: true }, binding.identities));
  assert.deepEqual(f.engine.pending(), []);
  assert.equal((await f.confirm(pending)).items[0]!.failureCode, 'FORBIDDEN');
  assert.equal(f.attempts(), 0);
});

test('catalog tier 2 requires a grant and review even in mixed batches', async (t) => {
  const f = fixture(undefined, [...capabilityCatalog, tier2]);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientAutomatic(f.client, 'note.create', true);
  const risk = { capability: tier2.id, item };
  await assert.rejects(f.prepare([risk]), /FORBIDDEN/);
  const auto = await f.prepare();
  assert.equal(auto.state, 'pending');
  assert.deepEqual(f.engine.pending(), []);
  assert.equal((await f.engine.status(f.client, auto.batchId)).items[0]!.undoState, 'available');
  const inverse = await f.undo({ batchId: auto.batchId });
  assert.equal(f.engine.pending()[0]?.id, inverse.batchId);
  assert.equal(f.engine.pending()[0]?.items[0]?.undoable, false);
  assert.equal((await f.confirm(inverse)).state, 'committed');
  assert.equal(f.attempts(), 2);
  await f.engine.setClientTier2(f.client, true);
  const mixed = await f.prepare([create, risk]);
  const alone = await f.prepare([risk]);
  assert.deepEqual(
    f.engine.pending().map((batch) => batch.items.map((row) => row.tier)),
    [[1, 2], [2]],
  );
  assert.equal(f.attempts(), 2);
  assert.deepEqual(
    (await f.confirm(mixed, ids(mixed).slice(0, 1))).items.map((row) => row.state),
    ['committed', 'cancelled'],
  );
  assert.equal((await f.confirm(alone)).items[0]!.undoState, 'unavailable');
  const revokedTier = await f.prepare([risk]);
  await f.engine.setClientTier2(f.client, false);
  assert.equal((await f.engine.status(f.client, revokedTier.batchId)).state, 'cancelled');
});

test('undo restores exact append HTML and trashes the note this client created', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const forward = await f.confirm(await f.prepare([f.create, f.append(f.first)]));
  const createdKey = forward.items[0]!.target!.key;
  const undo = await f.undo({ batchId: forward.batchId });
  assert.deepEqual(
    undo.items.map((row) => row.reverses),
    ids(forward),
  );
  assert.deepEqual(
    f.engine.pending()[0]!.items.map((row) => row.afterHTML),
    [null, original],
  );
  assert.equal(f.engine.pending()[0]!.items[0]!.beforeHTML, f.durable.get(createdKey)!.body);
  assert.deepEqual(
    (await f.engine.status(f.client, forward.batchId)).items.map((row) => row.undoState),
    ['pending', 'pending'],
  );
  await assert.rejects(f.undo({ itemIds: [ids(forward)[0]!] }), /BUSY/);
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(f.durable.get(createdKey)!.deleted, true);
  assert.equal(f.durable.get(f.first.key)!.body, original);
  assert.equal(f.durable.get(f.second.key)!.deleted, false);
  const status = await f.engine.status(f.client, forward.batchId);
  assert.deepEqual(
    status.items.map((row) => row.undoState),
    ['undone', 'undone'],
  );
  assert.ok(
    f
      .log()
      .batches.find((row) => row.id === forward.batchId)!
      .items.every((row) => row.before === null),
  );
  await assert.rejects(f.undo({ batchId: undo.batchId }), /FORBIDDEN/);
});

test('an undo etag conflict reverts no other selected item; an explicit single item can still be undone', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const forward = await f.confirm(await f.prepare([f.create, f.append(f.first)]));
  f.update(f.first, 'user edit after append');
  const result = await f.confirm(await f.undo({ itemIds: ids(forward) }));
  assert.deepEqual(
    result.items.map((row) => row.state),
    ['failed', 'conflict'],
  );
  assert.equal(f.durable.get(f.first.key)!.body, 'user edit after append');
  assert.equal(f.durable.get(forward.items[0]!.target!.key)!.deleted, false);
  const single = await f.undo({ itemIds: [ids(forward)[0]!] });
  assert.equal((await f.confirm(single)).state, 'committed');
});
test('result, list, review and undo do not cross client boundaries', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const row = await f.prepare();
  await assert.rejects(f.confirm(row, ids(row), f.other), /FORBIDDEN/);
  await f.confirm(row);
  await assert.rejects(f.engine.status(f.other, row.batchId), /FORBIDDEN/);
  await assert.rejects(f.undo({ batchId: row.batchId }, f.other), /FORBIDDEN/);
  await assert.rejects(f.undo({ itemIds: ids(row) }, f.other), /FORBIDDEN/);
  assert.deepEqual((await f.engine.list(f.other, 50)).batches, []);
  const list = await f.engine.list(f.client, 1);
  assert.equal(list.batches[0]!.undoableItemCount, 1);
  assert.equal(list.batches[0]!.state, 'committed');
  assert.equal(JSON.stringify(list).includes(create.text), false);
});

test('pending limit applies independently to each client and cancellation frees slots', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const pending = [];
  for (let i = 0; i < PENDING_BATCHES; i++) pending.push(await f.prepare());
  await assert.rejects(f.prepare(), /BUSY/);
  assert.equal((await f.prepare([create], f.other)).state, 'pending');
  await f.confirm(pending[0]!, []);
  assert.equal((await f.prepare()).state, 'pending');
});

test('hourly item rate counts cancelled reviews and undo, survives restart and is per client', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const first = await f.confirm(await f.prepare());
  const inverse = await f.undo({ batchId: first.batchId });
  await f.confirm(inverse, []);
  for (let count = 2; count < HOURLY_ITEMS; ) {
    const size = Math.min(BATCH_ITEMS, HOURLY_ITEMS - count);
    const batch = await f.prepare(Array(size).fill(create));
    assert.equal(batch.items.length, size);
    await f.confirm(batch, []);
    count += size;
  }
  assert.equal((await f.prepare([create], f.other)).state, 'pending');
  await assert.rejects(f.prepare(), /RATE_LIMIT/);
  await assert.rejects(f.undo({ batchId: first.batchId }), /RATE_LIMIT/);
  await f.advance(HOUR_MS - 1);
  await f.engine.close();
  const restarted = new LibraryOperations(f.ports);
  t.after(() => restarted.close());
  await restarted.initialize();
  await assert.rejects(restarted.prepare(f.client, [create], signal()), /RATE_LIMIT/);
  await f.advance(1);
  assert.equal((await restarted.prepare(f.client, [create], signal())).state, 'pending');
});

test('terminal history is capped by client, settles ties newest first and expires after 30 days', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const peer = await f.confirm(await f.prepare([create], f.other), undefined, f.other);
  const first = await f.confirm(await f.prepare());
  for (let i = 0; i < TERMINAL_BATCHES; i++) await f.confirm(await f.prepare());
  assert.equal(f.log().batches.length, TERMINAL_BATCHES);
  await assert.rejects(f.engine.status(f.client, first.batchId), /FORBIDDEN/);
  assert.equal((await f.engine.status(f.other, peer.batchId)).state, 'committed');
  await f.advance(RETENTION_MS);
  assert.equal(f.log().batches.length, 0);
  assert.equal(f.log(f.other).batches.length, 0);
});

test('undo data has a per-item JSON byte cap and pending data cannot exceed the client budget', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const body = '\\'.repeat((BEFORE_BYTES - 2) / 2);
  f.update(f.first, body + 'x');
  assert.equal(beforeBytes(body + 'x'), BEFORE_BYTES + 1);
  const oversized = await f.prepare([f.append(f.first)]);
  assert.equal(f.engine.pending()[0]?.items[0]?.undoable, false);
  assert.equal((await f.confirm(oversized)).items[0]?.undoState, 'unavailable');
  f.update(f.first, body);
  f.update(f.second, body);
  assert.equal(beforeBytes(body), BEFORE_BYTES);
  const row = await f.prepare([f.append(f.first)]);
  const pressure = await f.prepare([f.append(f.second)]);
  assert.equal(f.engine.pending().find((batch) => batch.id === row.batchId)?.items[0]?.undoable, true);
  assert.equal(f.engine.pending().find((batch) => batch.id === pressure.batchId)?.items[0]?.undoable, false);
  await f.engine.setClientTier2(f.other, true);
  const peer = await f.prepare([f.append(f.second)], f.other);
  assert.equal(f.engine.pending().find((batch) => batch.id === peer.batchId)?.items[0]?.undoable, true);
  assert.equal(f.log().batches.length, 3);
  for (const log of f.snapshot().clients) assert.ok(reservedBytes(log) <= CLIENT_LOG_BYTES);
});

test('byte pressure evicts this client’s committed undo data while retaining the outcome', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const body = 'a'.repeat(BEFORE_BYTES - 2);
  f.update(f.first, body);
  f.update(f.second, body);
  await f.engine.setClientTier2(f.other, true);
  const peer = await f.confirm(await f.prepare([f.append(f.second)], f.other), undefined, f.other);
  const first = await f.confirm(await f.prepare([f.append(f.first)]));
  f.update(f.second, body);
  await f.prepare([f.append(f.second)]);
  const retained = await f.engine.status(f.client, first.batchId);
  assert.equal(retained.state, 'committed');
  assert.equal(retained.items[0]!.undoState, 'evicted');
  assert.equal(f.log().batches.find((batch) => batch.id === first.batchId)!.items[0]!.before, null);
  assert.equal((await f.engine.status(f.other, peer.batchId)).items[0]!.undoState, 'available');
  await assert.rejects(f.undo({ batchId: first.batchId }), /FORBIDDEN/);
});

test('large note detail and child etags agree; a sync-only version bump leaves append valid', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  f.update(f.first, 'a'.repeat(65_537));
  const detail = (
    await f.read.gateway.libraryRead.query(f.client, { kind: 'detail', item: f.identity(f.first) }, signal())
  ).data;
  const children = (
    await f.read.gateway.libraryRead.query(
      f.client,
      {
        kind: 'children',
        item: f.identity(f.parent),
        content: 'notes',
        limit: 10,
      },
      signal(),
    )
  ).data;
  assert.ok(detail.state === 'present' && detail.row.type === 'note');
  assert.ok(children.state === 'page');
  const child = children.rows.find((row) => row.type === 'note' && row.item.key === f.first.key);
  assert.ok(child?.type === 'note');
  assert.equal(detail.row.note, null);
  assert.equal(detail.row.etag, child.etag);
  const pending = await f.prepare([f.append(f.first)]);
  f.first.version++;
  f.read.notify();
  assert.equal((await f.confirm(pending)).state, 'committed');
});

test('an occupied create key conflicts and a native setter failure is definite', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const waiting = await f.prepare([f.create]);
  const userItem = f.read.add(888);
  userItem.key = waiting.items[0]!.target!.key;
  assert.equal((await f.confirm(waiting)).state, 'conflict');
  f.read.z.Utilities.generateObjectKey = () => userItem.key;
  await assert.rejects(f.prepare([f.create]), /STATE_CHANGED/);
  assert.equal(f.log().batches.length, 1);
  const pending = await f.prepare([f.append(f.first)]);
  f.mode('setter-fails');
  assert.equal((await f.confirm(pending)).items[0]!.failureCode, 'NATIVE_FAILED');
  assert.equal(f.saves(), 0);
});

test('unknown reconciles atomically from actual etags after commit or rollback', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const pending = await f.prepare([f.append(f.first), f.append(f.second)]);
  f.mode('second-save-fails');
  assert.equal((await f.confirm(pending)).state, 'unknown');
  assert.equal(f.durable.get(f.first.key)!.body, original);
  assert.equal((await f.engine.status(f.client, pending.batchId)).state, 'failed');
  assert.equal(f.saves(), 2);
  f.mode('post-commit-error');
  const next = await f.prepare([f.create, f.append(f.first)]);
  assert.equal((await f.confirm(next)).state, 'unknown');
  f.mode('normal');
  assert.ok(
    (await f.engine.status(f.client, next.batchId)).items.every((row) => row.undoState === 'available'),
  );
  assert.equal(f.saves(), 4);
  f.mode('post-commit-error');
  const undo = await f.undo({ batchId: next.batchId });
  assert.equal((await f.confirm(undo)).state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, undo.batchId)).state, 'committed');
  assert.ok((await f.engine.status(f.client, next.batchId)).items.every((row) => row.undoState === 'undone'));
});

test('mixed evidence remains unknown beyond terminal retention and is never retried', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  f.mode('post-commit-error');
  const next = await f.prepare([f.create, f.append(f.first)]);
  assert.equal((await f.confirm(next)).state, 'unknown');
  f.mode('normal');
  f.update(f.first, 'third-party state');
  assert.equal((await f.engine.status(f.client, next.batchId)).state, 'unknown');
  assert.equal((await f.confirm(next)).state, 'unknown');
  assert.equal(f.saves(), 2);
  await f.advance(RETENTION_MS + HOUR_MS);
  assert.equal((await f.engine.status(f.client, next.batchId)).state, 'unknown');
});

test('terminal log save failure leaves a sealed marker that reconciles across restart', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const next = await f.prepare([f.create, f.append(f.first)]);
  f.failStore((value) =>
    value.clients.some((client) => client.batches.some((row) => row.state === 'committed')),
  );
  await assert.rejects(f.confirm(next), /STATE_STORE_UNAVAILABLE/);
  assert.equal(f.log().batches[0]!.state, 'unknown');
  assert.ok(f.log().batches[0]!.items.every((row) => row.afterGuard));
  await f.engine.close();
  f.failStore(() => false);
  const restarted = new LibraryOperations(f.ports);
  t.after(() => restarted.close());
  await restarted.initialize();
  assert.equal((await restarted.status(f.client, next.batchId)).state, 'committed');
  assert.equal(f.saves(), 2);
});

test('earlier, oversized and reserved operation log records are refused and preserved', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.prepare();
  const initial = f.snapshot();
  const reserved = f.snapshot();
  reserved.clients[0]!.batches[0]!.items[0]!.capability = 'trash.empty';
  const tooLarge = f.snapshot();
  tooLarge.clients[0]!.batches[0]!.items[0]!.before = 'x'.repeat(CLIENT_LOG_BYTES + 1);
  for (const [value, code] of [
    [{ ...initial, schemaVersion: 0 }, /RE_PAIR_REQUIRED/],
    [{ ...initial, schemaVersion: 1 }, /RE_PAIR_REQUIRED/],
    [{ ...initial, format: 'zotero-mcp-note-ledger' }, /RE_PAIR_REQUIRED/],
    [reserved, /STATE_STORE_UNAVAILABLE/],
    [tooLarge, /STATE_STORE_UNAVAILABLE/],
    [{ ...initial, clients: Array(CLIENT_LIMIT + 1).fill(initial.clients[0]) }, /STATE_STORE_UNAVAILABLE/],
  ] as const) {
    f.seed(value);
    const engine = new LibraryOperations(f.ports);
    try {
      await assert.rejects(engine.initialize(), code);
      assert.deepEqual(f.snapshot(), value);
    } finally {
      await engine.close();
    }
  }
});
test('the authenticated bridge exposes only prepare, result, list and undo operation routes', async () => {
  const f = hostFixture();
  let time = 1000;
  let saved: OperationLog | undefined;
  const h = createNoteReadHost({
    ...f,
    runtime: { ...f.runtime, now: () => time },
    operationStore: {
      async load() {
        return saved;
      },
      async save(value) {
        saved = structuredClone(value);
      },
    },
    noteAdapter: fixture().adapter,
  });
  await h.initialize();
  await h.backend.setServiceEnabled(true);
  await h.backend.setLibraryScope!({ libraries: [1], notes: true, text: true });
  await h.backend.setSources(['zotero-library']);
  const pair = async () => {
    await h.backend.openPairing();
    const session = await h.authority.request('generated');
    h.backend.confirmation();
    await h.backend.approve(session.sessionId);
    const claim = await h.authority.claim(session.sessionId, session.sessionSecret);
    await h.authority.activate(claim.token);
    return claim;
  };
  try {
    const reader = await pair(),
      writer = await pair();
    const call = (request: object, startIdentifierPrepare?: () => void) =>
      h.router.handle(
        {
          operation: 'bridge.call',
          instanceId: f.instanceId,
          bridgeVersion: 1,
          request,
        },
        signal(),
        startIdentifierPrepare,
      );
    const writable = async (token: string) =>
      ((await call({ operation: 'client.status', token })) as { noteWrite: boolean }).noteWrite;
    const lastUsed = (id: string) => h.backend.view().clients.find((row) => row.clientId === id)?.lastUsed;
    assert.equal(await writable(writer.token), false);
    await h.backend.setClientWrite(writer.clientId, true);
    assert.equal(await writable(reader.token), false);
    assert.equal(await writable(writer.token), true);
    assert.ok(
      'data' in
        (await call({
          operation: 'library.read',
          token: reader.token,
          query: { kind: 'libraries', limit: 1 },
        })),
    );
    time++;
    const prepare = (token: string, items: unknown) => call({ operation: 'operation.prepare', token, items });
    assert.deepEqual(await prepare(reader.token, [create]), { error: 'FORBIDDEN' });
    assert.deepEqual(await prepare(writer.token, [{ capability: 'trash.empty' }]), {
      error: 'INVALID_INPUT',
    });
    const identifierRequest = {
      operation: 'operation.prepare',
      token: writer.token,
      items: [identifierAdd('pmid', '1234')],
    };
    assert.deepEqual(await call(identifierRequest), { error: 'INVALID_INPUT' });
    let identifierStarted = false;
    assert.deepEqual(
      await call({ ...identifierRequest, deadline: time + 1000 }, () => {
        identifierStarted = true;
      }),
      { error: 'TIMEOUT' },
    );
    assert.equal(identifierStarted, true);
    let notifications = 0;
    const remove = h.backend.onNotePending(() => {
      notifications++;
    });
    const pending = (await prepare(writer.token, [create])) as OperationResult;
    assert.equal(pending.state, 'pending');
    assert.equal(notifications, 1);
    remove();
    assert.deepEqual(
      await call({ operation: 'operation.execute', token: writer.token, batchId: pending.batchId }),
      { error: 'INVALID_OPERATION' },
    );
    assert.deepEqual(await call({ operation: 'note.prepare', token: writer.token, change: create }), {
      error: 'INVALID_OPERATION',
    });
    assert.deepEqual(
      await call({ operation: 'operation.result', token: reader.token, batchId: pending.batchId }),
      { error: 'FORBIDDEN' },
    );
    assert.deepEqual(
      await call({
        operation: 'operation.undo',
        token: reader.token,
        selection: { batchId: pending.batchId },
      }),
      { error: 'FORBIDDEN' },
    );
    assert.equal(
      (await h.backend.confirmNote(pending.batchId, writer.clientId, ids(pending))).state,
      'committed',
    );
    const own = await call({ operation: 'operation.list', token: writer.token, limit: 20 });
    assert.ok('batches' in own && Array.isArray(own.batches) && own.batches.length === 1);
    assert.equal(own.batches[0]?.approval, 'user');
    assert.equal(
      (
        (await call({
          operation: 'operation.result',
          token: writer.token,
          batchId: pending.batchId,
        })) as OperationResult
      ).approval,
      'user',
    );
    const inverse = await h.backend.undoOperation(writer.clientId, { itemIds: ids(pending) });
    assert.equal(
      (await h.backend.confirmNote(inverse.batchId, writer.clientId, ids(inverse))).state,
      'committed',
    );
    assert.equal(lastUsed(reader.clientId), 1000);
    assert.equal(lastUsed(writer.clientId), 1001);
    await h.backend.setLibraryScope!({ libraries: [1], notes: true, text: false });
    assert.equal(
      h.backend.view().clients.find((row) => row.clientId === writer.clientId)?.libraryWriteStatus,
      'stale',
    );
    assert.equal(await writable(writer.token), false);
    await h.backend.setClientWrite(writer.clientId, false);
    await h.backend.setClientWrite(writer.clientId, true);
    assert.equal(await writable(writer.token), true);
    const beforeRevoke = (await prepare(writer.token, [create])) as OperationResult;
    await h.backend.confirmNote(beforeRevoke.batchId, writer.clientId, ids(beforeRevoke));
    await h.backend.revoke(writer.clientId);
    assert.ok(
      h.backend.operationHistory(writer.clientId).some((batch) => batch.batchId === beforeRevoke.batchId),
    );
    const revokedUndo = await h.backend.undoOperation(writer.clientId, { batchId: beforeRevoke.batchId });
    assert.ok(h.backend.noteOperations().find((batch) => batch.id === revokedUndo.batchId)?.operatorUndo);
    assert.equal(
      (await h.backend.confirmNote(revokedUndo.batchId, writer.clientId, ids(revokedUndo))).state,
      'committed',
    );
    assert.equal(saved!.clients.find((row) => row.client === writer.clientId)?.grant, null);
    assert.equal(await writable(writer.token), false);
    await assert.rejects(h.backend.setClientWrite(writer.clientId, true), /FORBIDDEN/);
  } finally {
    await h.close();
  }
});

test('automatic permission is per capability, including mixed eligible tier 1 batches', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientAutomatic(f.client, 'note.create', true);
  await assert.rejects(f.engine.setClientAutomatic(f.client, 'metadata.edit', true), /FORBIDDEN/);
  const initial = await f.prepare([f.create]);
  assert.equal((await f.engine.status(f.client, initial.batchId)).state, 'committed');
  const note = f.durable.get(initial.items[0]!.target!.key)!.item;

  const manualAppend = await f.prepare([f.append(note)]);
  assert.equal(f.engine.pending()[0]?.id, manualAppend.batchId);
  assert.equal(manualAppend.items[0]?.tier, 1);
  assert.equal((await f.confirm(manualAppend)).state, 'committed');

  const mixed = await f.prepare([f.create, f.append(note)]);
  assert.deepEqual(
    mixed.items.map((row) => row.tier),
    [1, 1],
  );
  assert.equal(f.engine.pending()[0]?.id, mixed.batchId);
  assert.equal(f.saves(), 2);
  await f.confirm(mixed, []);

  await f.engine.setClientAutomatic(f.client, 'note.append', true);
  const automatic = await f.prepare([f.create, f.append(note)]);
  assert.deepEqual(f.engine.pending(), []);
  assert.equal((await f.engine.status(f.client, automatic.batchId)).state, 'committed');
  assert.equal(f.saves(), 4);
});

test('a pinned group target requires tier 2 consent even with the capability enabled for automatic execution', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const access = libraryBinding({ ...binding.scope, libraries: [1, 2] }, [
    ...binding.identities,
    { libraryID: 2, type: 'group', groupID: 200 },
  ]);
  f.setAccess(access);
  await f.engine.setClientWrite(f.client, true, access);
  await f.engine.setClientAutomatic(f.client, 'note.create', true);
  const group = { ...create, parent: { ...item, libraryID: 2 } };
  await assert.rejects(f.prepare([group]), /FORBIDDEN/);

  await f.engine.setClientTier2(f.client, true);
  const mixed = await f.prepare([create, group]);
  assert.deepEqual(
    mixed.items.map((row) => row.tier),
    [1, 2],
  );
  assert.deepEqual(
    f.log().batches[0]?.items.map((row) => row.identity.type),
    ['user', 'group'],
  );
  assert.equal(f.engine.pending()[0]?.id, mixed.batchId);
  assert.equal(f.attempts(), 0);
  assert.deepEqual(
    (await f.confirm(mixed, ids(mixed).slice(1))).items.map((row) => row.state),
    ['cancelled', 'committed'],
  );
  const inverse = await f.undo({ itemIds: ids(mixed).slice(1) });
  assert.equal(inverse.items[0]?.tier, 2);
  assert.equal(f.engine.pending()[0]?.id, inverse.batchId);
});

test('an append stays tier 1 only for a note with this client’s intact creation and after-etag history', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientAutomatic(f.client, 'note.append', true);
  const created = await f.confirm(await f.prepare([f.create]));
  const own = f.durable.get(created.items[0]!.target!.key)!.item;

  const first = await f.prepare([f.append(own)]);
  assert.equal(first.items[0]?.tier, 1);
  assert.equal((await f.engine.status(f.client, first.batchId)).state, 'committed');
  const next = await f.prepare([f.append(own)]);
  assert.equal(next.items[0]?.tier, 1);
  assert.equal((await f.engine.status(f.client, next.batchId)).state, 'committed');

  await f.engine.setClientWrite(f.other, true, binding);
  await f.engine.setClientAutomatic(f.other, 'note.append', true);
  await assert.rejects(f.prepare([f.append(own)], f.other), /FORBIDDEN/);
  f.update(own, '<p>Edited by the user</p>');
  await assert.rejects(f.prepare([f.append(own)]), /FORBIDDEN/);
  await assert.rejects(f.prepare([f.append(f.first)]), /FORBIDDEN/);

  await f.engine.setClientTier2(f.client, true);
  const review = await f.prepare([f.append(own), f.append(f.first)]);
  assert.deepEqual(
    review.items.map((row) => row.tier),
    [2, 2],
  );
  assert.equal(f.engine.pending()[0]?.id, review.batchId);
  assert.equal((await f.confirm(review)).state, 'committed');
  const stillReview = await f.prepare([f.append(own)]);
  assert.equal(stillReview.items[0]?.tier, 2);
  assert.equal(f.engine.pending()[0]?.id, stillReview.batchId);
});

async function metadataInput(f: ReturnType<typeof nativeFixture>, target: any) {
  const { data: detail } = await f.read.gateway.libraryRead.query(
    f.client,
    { kind: 'detail', item: f.identity(target), editable: true },
    signal(),
  );
  assert.ok(detail.state === 'present' && detail.row.type === 'item' && detail.row.editable);
  return {
    editable: detail.row.editable,
    change: { capability: 'metadata.edit', item: f.identity(target), baseEtag: detail.row.editable.etag },
  };
}

test('metadata edits and creator replacement use native review, survive restart and undo only edited values', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientAutomatic(f.client, 'note.create', true);
  await assert.rejects(f.engine.setClientAutomatic(f.client, 'metadata.edit', true), { code: 'FORBIDDEN' });
  const target = f.enableItem(f.read.add(720));
  const oldCreators = [{ creatorType: 'author', firstName: '', lastName: 'Original' }];
  const creators = [
    { creatorType: 'editor', name: '<Research group>' },
    { creatorType: 'author', firstName: 'A', lastName: 'B' },
  ];
  target.creators = oldCreators;
  target.fields.extra = 'original extra';
  target.commitOutside();
  const { change, editable } = await metadataInput(f, target);
  assert.ok(editable.reusedFields.includes('title'));
  assert.equal(editable.fields.DOI, null);
  assert.deepEqual(editable.creatorTypes, ['author', 'editor']);
  const batch = await f.prepare([
    { ...change, fields: { title: ' Updated  ', extra: null }, creators },
    f.create,
  ]);
  assert.equal((await f.engine.status(f.client, batch.batchId)).state, 'pending');
  assert.equal(f.saves(), 0);
  assert.deepEqual(f.engine.pending()[0]?.items[0]?.metadata, [
    { field: 'extra', before: 'original extra', after: null },
    { field: 'title', before: 'Generated 720', after: 'Updated' },
    {
      field: 'creators',
      before: 'Original, (author)',
      after: '<Research group> [single field] (editor), B, A (author)',
    },
  ]);
  const confirmed = await f.confirm(batch, [ids(batch)[0]!]);
  assert.equal(confirmed.approval, 'user');
  assert.equal(confirmed.state, 'committed');
  assert.equal(target.title, 'Updated');
  assert.equal(target.getField('extra'), '');
  assert.deepEqual(target.creators, creators);
  assert.deepEqual(confirmed.items[0]?.details, { fields: ['extra', 'title'], creators: true });
  assert.equal(confirmed.items[0]?.undoState, 'available');
  assert.deepEqual((await f.engine.status(f.client, batch.batchId)).items, confirmed.items);
  assert.ok((await f.engine.list(f.client, 5)).batches[0]?.capabilities.includes('metadata.edit'));
  await f.engine.close();
  const engine = new LibraryOperations(f.ports);
  t.after(() => engine.close());
  await engine.initialize();
  const descriptions = await engine.describeBatch(f.client, batch.batchId);
  assert.deepEqual(descriptions.get(ids(batch)[0]!)?.details, {
    metadata: [
      { field: 'extra', before: 'original extra', after: null },
      { field: 'title', before: 'Generated 720', after: 'Updated' },
      {
        field: 'creators',
        before: 'Original, (author)',
        after: '<Research group> [single field] (editor), B, A (author)',
      },
    ],
  });
  target.fields.DOI = 'outside DOI';
  target.commitOutside();
  const undo = await engine.undo(f.client, { batchId: batch.batchId }, signal());
  assert.equal((await engine.confirm(undo.batchId, f.client, ids(undo))).state, 'committed');
  assert.equal(target.title, 'Generated 720');
  assert.equal(target.getField('extra'), 'original extra');
  assert.equal(target.getField('DOI'), 'outside DOI');
  assert.deepEqual(target.creators, oldCreators);
  assert.deepEqual(f.log().batches.find(({ id }) => id === undo.batchId)?.items[0]?.details, {
    metadata: [{ field: 'extra' }, { field: 'title' }, { field: 'creators' }],
  });
});

test('creator review shows name split changes and switching to one field', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  target.creators = [{ creatorType: 'author', firstName: 'Given Middle', lastName: 'Family' }];
  target.commitOutside();
  for (const [creators, before, after] of [
    [
      [{ creatorType: 'author', firstName: 'Given', lastName: 'Middle Family' }],
      'Family, Given Middle (author)',
      'Middle Family, Given (author)',
    ],
    [
      [{ creatorType: 'author', name: 'Given Middle Family' }],
      'Middle Family, Given (author)',
      'Given Middle Family [single field] (author)',
    ],
  ] as const) {
    const { change } = await metadataInput(f, target);
    const batch = await f.prepare([{ ...change, fields: {}, creators }]);
    assert.deepEqual(f.engine.pending()[0]?.items[0]?.metadata, [{ field: 'creators', before, after }]);
    assert.equal((await f.confirm(batch)).state, 'committed');
  }
});

test('multipart input is refused and review shows both raw dates when display values are equal', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  target.fields.date = '1999-01-01 Spring';
  target.commitOutside();
  const { change } = await metadataInput(f, target);
  await assert.rejects(f.prepare([{ ...change, fields: { date: ' 2026-01-01 Spring ' } }]), {
    code: 'INVALID_INPUT',
  });
  const batch = await f.prepare([{ ...change, fields: { date: 'Spring' } }]);
  assert.deepEqual(f.engine.pending()[0]?.items[0]?.metadata, [
    {
      field: 'date',
      before: 'Spring',
      after: 'Spring',
      rawBefore: '1999-01-01 Spring',
      rawAfter: '2026-01-01 Spring',
    },
  ]);
  assert.equal((await f.confirm(batch)).state, 'committed');
  const undo = await f.undo({ batchId: batch.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(target.fields.date, '1999-01-01 Spring');
});

test('accessDate rejects invalid or substituted values and cannot silently clear', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  target.fields.accessDate = '2000-01-01 12:00:00';
  target.commitOutside();
  const { change } = await metadataInput(f, target);
  for (const accessDate of [
    'CURRENT_TIMESTAMP',
    'now',
    '',
    '2026-02-30',
    '2026-01-01 24:00:00',
    '2026-01-01',
  ]) {
    await assert.rejects(f.prepare([{ ...change, fields: { accessDate } }]), { code: 'INVALID_INPUT' });
    assert.equal(target.fields.accessDate, '2000-01-01 12:00:00');
  }
  const batch = await f.prepare([{ ...change, fields: { accessDate: '2024-02-29 17:59:59' } }]);
  assert.equal((await f.confirm(batch)).state, 'committed');
  assert.equal(target.fields.accessDate, '2024-02-29 17:59:59');
  const next = await metadataInput(f, target);
  const clear = await f.prepare([{ ...next.change, fields: { accessDate: null } }]);
  assert.equal((await f.confirm(clear)).state, 'committed');
  assert.equal(target.fields.accessDate, '');
});

test('metadata undo restores the setter-normalized form of a legacy stored value', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  target.title = '  De\u0301compose\u0301  ';
  target.commitOutside();
  const { change } = await metadataInput(f, target);
  const batch = await f.prepare([{ ...change, fields: { title: 'Updated' } }]);
  assert.equal((await f.confirm(batch)).state, 'committed');
  const undo = await f.undo({ batchId: batch.batchId });
  assert.deepEqual(f.engine.pending()[0]?.items[0]?.metadata, [
    { field: 'title', before: 'Updated', after: 'Décomposé' },
  ]);
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(target.title, 'Décomposé');
});

test('a metadata inverse that normalizes to the saved value is unavailable at preparation', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  target.title = 'Title ';
  target.commitOutside();
  const { change } = await metadataInput(f, target);
  const batch = await f.confirm(await f.prepare([{ ...change, fields: { title: 'Title' } }]));
  assert.equal(batch.items[0]?.undoState, 'available');
  const saves = f.saves();
  await assert.rejects(f.engine.undoFromSettings(f.client, { batchId: batch.batchId }), {
    code: 'NOTHING_TO_UNDO',
  });
  assert.equal(f.saves(), saves);
  assert.equal(target.title, 'Title');
  assert.equal(f.engine.pending().length, 0);
  assert.equal(f.log().batches.length, 1);
  const retained = await f.engine.status(f.client, batch.batchId);
  assert.equal(retained.state, 'committed');
  assert.equal(retained.items[0]?.undoState, 'unavailable');
});

test('metadata, manual tags and collections allow joiners, soft hyphens and emoji tags but refuse other controls', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  const { change } = await metadataInput(f, target);
  const text = 'می\u200Cرود क्\u200Dष soft\u00ADhyphen 🏴\u{E0020}\u{E0067}\u{E0062}\u{E007F}';
  const tag = { capability: 'item.tag.add', item: change.item };
  const collection = { capability: 'collection.create', library: 1 };
  // A stray emoji tag character outside a flag sequence is invisible and refused like other controls.
  for (const control of [
    ...'\u0001\u061C\u200B\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2060\u2066\u2067\u2068\u2069\uFEFF',
    '\u{E0041}',
    '\u{E007F}',
  ]) {
    for (const invalid of [
      { ...change, fields: { title: text + control } },
      { ...tag, tag: text + control },
      { ...collection, name: text + control },
    ])
      await assert.rejects(f.prepare([invalid]), { code: 'INVALID_INPUT' });
  }
  const batch = await f.prepare([
    { ...change, fields: { title: text } },
    { ...tag, tag: text },
    { ...collection, name: text },
  ]);
  const resolved = await f.confirm(batch);
  assert.equal(resolved.state, 'committed');
  assert.equal(target.title, text);
  assert.deepEqual(resolved.items[1]?.details, { tag: text });
  assert.deepEqual(resolved.items[2]?.details, { name: text, parent: null });
});

test('metadata edits refuse invalid fields and no-ops and conflict on changed fields or creators', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720, 'book'));
  const { change } = await metadataInput(f, target);
  for (const fields of [
    {},
    { title: 'Generated 720' },
    { title: '  Generated 720 ' },
    { abstractNote: 'Metadata abstract', title: 'new' },
    { extra: null },
    { DOI: 'not valid for this type' },
    { bogus: 'x' },
    ...['itemType', 'dateAdded', 'dateModified', 'key', 'version'].map((field) => ({ [field]: 'refused' })),
    { title: 'broken\nline' },
    { extra: 'format\u2060character' },
    { abstractNote: 'x'.repeat(NOTE_TEXT_BYTES + 1) },
  ])
    await assert.rejects(f.prepare([{ ...change, fields }]), { code: 'INVALID_INPUT' });
  await assert.rejects(
    f.prepare([{ ...change, fields: {}, creators: [{ creatorType: 'translator', name: 'Unsupported' }] }]),
    { code: 'INVALID_INPUT' },
  );
  const edit = { ...change, fields: { extra: 'First line\r\nSecond line', title: 'New title' } };
  await assert.rejects(f.prepare([edit, { ...change, fields: { title: 'Different' } }]), {
    code: 'INVALID_INPUT',
  });
  const pending = await f.prepare([edit]);
  target.creators = [{ creatorType: 'author', name: 'Outside creator' }];
  target.commitOutside();
  await assert.rejects(f.prepare([edit]), { code: 'STATE_CHANGED' });
  const conflict = await f.confirm(pending);
  assert.equal(conflict.state, 'conflict');
  assert.equal(conflict.items[0]?.failureCode, 'STATE_CHANGED');
  const next = await metadataInput(f, target);
  const written = await f.confirm(await f.prepare([{ ...next.change, fields: edit.fields }]));
  assert.equal(written.state, 'committed');
  const undo = await f.undo({ batchId: written.batchId });
  target.title = 'Outside title';
  target.commitOutside();
  assert.equal((await f.confirm(undo)).state, 'conflict');
  assert.equal(target.title, 'Outside title');
  assert.equal(target.getField('extra'), 'First line\r\nSecond line');
});

test('group metadata requires tier 2 and an oversized before-value stays visible in review without undo', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const both = libraryBinding({ ...binding.scope, libraries: [1, 2] }, [
    binding.identities[0]!,
    { libraryID: 2, type: 'group', groupID: 200 },
  ]);
  f.setAccess(both);
  f.read.enable(both.scope, f.client);
  await f.engine.setClientWrite(f.client, true, both);
  f.read.z.Libraries.get(2).editable = true;
  const target = f.enableItem(f.read.add(720, 'journalArticle', 2));
  const huge = 'x'.repeat(BEFORE_BYTES);
  target.fields.extra = huge;
  target.commitOutside();
  const { change, editable } = await metadataInput(f, target);
  assert.deepEqual(editable.omittedFields, ['extra']);
  const request = { ...change, fields: { extra: 'new' } };
  await assert.rejects(f.prepare([request]), { code: 'FORBIDDEN' });
  await f.engine.setClientTier2(f.client, true);
  const review = await f.prepare([request]);
  assert.equal(review.items[0]?.tier, 2);
  const entry = f.engine.pending()[0]?.items[0];
  assert.equal(entry?.undoable, false);
  assert.equal(entry?.metadata?.[0]?.before?.length, huge.length);
  const committed = await f.confirm(review);
  assert.equal(committed.items[0]?.undoState, 'unavailable');
  await assert.rejects(f.undo({ batchId: review.batchId }), { code: 'FORBIDDEN' });
});

test('metadata rolls back touched cache data and reconciles an uncertain committed save', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  const { change } = await metadataInput(f, target);
  const edit = { ...change, fields: { title: 'Updated' }, creators: [{ creatorType: 'author', name: 'A' }] };
  const batch = await f.prepare([edit, f.create]);
  f.mode('second-save-fails');
  assert.equal((await f.confirm(batch)).state, 'unknown');
  assert.equal(target.title, 'Generated 720');
  assert.deepEqual(target.creators, []);
  assert.equal((await f.engine.status(f.client, batch.batchId)).state, 'failed');
  f.mode('post-commit-error');
  const uncertain = await f.confirm(await f.prepare([edit]));
  assert.equal(uncertain.state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, uncertain.batchId)).state, 'committed');
  assert.equal(target.title, 'Updated');
  assert.deepEqual(target.creators, edit.creators);
});

test('replacement of an own note is automatic, continues provenance, and undoes to exact HTML', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const created = await f.confirm(await f.prepare([f.create]));
  const own = f.durable.get(created.items[0]!.target!.key)!.item;
  const appended = await f.confirm(await f.prepare([f.append(own, 'First & second')]));
  assert.equal(appended.state, 'committed');
  const html = own.getNote();
  await f.engine.setClientAutomatic(f.client, 'note.replace', true);
  const replacement = await f.prepare([{ ...f.append(own), capability: 'note.replace' }]);
  assert.equal(replacement.items[0]?.tier, 1);
  const saved = await f.engine.status(f.client, replacement.batchId);
  assert.equal(saved.approval, 'automatic');
  assert.equal(saved.state, 'committed');
  assert.equal(own.getNote(), '<p>&lt;script&gt;&amp;</p><p>next</p>');
  assert.deepEqual(
    (await f.engine.describeBatch(f.client, replacement.batchId)).get(ids(replacement)[0]!)?.details,
    {
      replacement: { beforeHTML: html, afterHTML: own.getNote() },
    },
  );
  await f.engine.setClientAutomatic(f.client, 'note.append', true);
  const next = await f.prepare([f.append(own, 'Later content')]);
  assert.equal(next.items[0]?.tier, 1);
  assert.equal((await f.engine.status(f.client, next.batchId)).approval, 'automatic');
  const undo = await f.undo({ batchId: replacement.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(own.getNote(), html);
});

test('replacement of a user-created or externally edited note requires tier 2 and individual selection', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientAutomatic(f.client, 'note.replace', true);
  const created = await f.confirm(await f.prepare([f.create]));
  const own = f.durable.get(created.items[0]!.target!.key)!.item;
  f.update(own, original);
  const edits = [own, f.first].map((note) => ({
    ...f.append(note, 'Replacement'),
    capability: 'note.replace',
  }));
  for (const edit of edits) await assert.rejects(f.prepare([edit]), { code: 'FORBIDDEN' });
  await f.engine.setClientTier2(f.client, true);
  const review = await f.prepare(edits);
  assert.deepEqual(
    review.items.map(({ tier }) => tier),
    [2, 2],
  );
  assert.equal(f.engine.pending()[0]?.items[0]?.beforeHTML, original);
  assert.equal(f.engine.pending()[0]?.items[0]?.afterHTML, '<p>Replacement</p>');
  const committed = await f.confirm(review, [ids(review)[1]!]);
  assert.equal(committed.approval, 'user');
  assert.deepEqual(
    committed.items.map(({ state }) => state),
    ['cancelled', 'committed'],
  );
  const undo = await f.undo({ batchId: review.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(f.first.getNote(), original);
});

test('another client’s note remains tier 2 for note replacement', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const creation = await f.prepare([f.create], f.other);
  assert.equal((await f.confirm(creation, ids(creation), f.other)).state, 'committed');
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  const change = { ...f.append(note, 'Replacement'), capability: 'note.replace' };
  await f.engine.setClientAutomatic(f.client, 'note.replace', true);
  await assert.rejects(f.prepare([change]), { code: 'FORBIDDEN' });
  await f.engine.setClientTier2(f.client, true);
  const review = await f.prepare([change]);
  assert.equal(review.items[0]?.tier, 2);
  assert.equal(f.engine.pending()[0]?.id, review.batchId);
  assert.equal((await f.confirm(review)).approval, 'user');
});

test('undoing a replacement preserves provenance for the next automatic replacement', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.confirm(await f.prepare([f.create]));
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  const originalHTML = note.getNote();
  await f.engine.setClientAutomatic(f.client, 'note.replace', true);
  const replace = (text: string) => f.prepare([{ ...f.append(note, text), capability: 'note.replace' }]);
  const first = await replace('First');
  assert.equal((await f.engine.status(f.client, first.batchId)).approval, 'automatic');
  const undo = await f.undo({ batchId: first.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(note.getNote(), originalHTML);
  const next = await replace('Second');
  assert.equal(next.items[0]?.tier, 1);
  assert.equal((await f.engine.status(f.client, next.batchId)).approval, 'automatic');
  assert.equal(note.getNote(), '<p>Second</p>');
});

test('large automatic replacement batches evict oldest previews before undo data and leave room for settings undo', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const target = f.enableItem(f.read.add(720));
  const { change } = await metadataInput(f, target);
  const edited = await f.confirm(await f.prepare([{ ...change, fields: { title: 'Proposed metadata' } }]));
  assert.equal(edited.state, 'committed');
  const text = 'x'.repeat(2400);
  const created = await f.confirm(
    await f.prepare(Array.from({ length: BATCH_ITEMS }, () => ({ ...f.create, text }))),
  );
  assert.equal(created.state, 'committed');
  const notes = created.items.map(({ target }) => f.durable.get(target!.key)!.item);
  const originalHTML = notes[0].getNote();
  await f.engine.setClientAutomatic(f.client, 'note.replace', true);
  const replacements: string[] = [];
  const logged = (id: string) => f.log().batches.find((batch) => batch.id === id)!;
  const previewBytes = (id: string) =>
    logged(id).items.reduce((sum, row) => sum + historyPreviewBytes(row.details), 0);
  assert.ok(previewBytes(edited.batchId) > 0);
  for (let index = 0; index < 12; index++) {
    await f.advance(HOUR_MS + 1);
    const batch = await f.prepare(
      notes.map((note) => ({ ...f.append(note, index + text), capability: 'note.replace' })),
    );
    const result = await f.engine.status(f.client, batch.batchId);
    assert.equal(result.state, 'committed');
    assert.equal(result.approval, 'automatic');
    assert.ok(previewBytes(batch.batchId) <= BATCH_PREVIEW_BYTES);
    replacements.push(batch.batchId);
    if (index === 0) assert.ok(previewBytes(batch.batchId) > 0);
  }
  const oldest = logged(replacements[0]!);
  assert.equal(previewBytes(oldest.id), 0);
  assert.equal(previewBytes(edited.batchId), 0);
  assert.ok(previewBytes(replacements.at(-1)!) > 0);
  assert.ok(replacements.every((id) => logged(id).items.every(({ undoState }) => undoState === 'available')));
  assert.ok(reservedBytes(f.log()) <= CLIENT_LOG_BYTES);
  await f.engine.close();
  const engine = new LibraryOperations(f.ports);
  t.after(() => engine.close());
  await engine.initialize();
  const descriptions = await engine.describeBatch(f.client, oldest.id);
  const first = oldest.items[0]!;
  assert.deepEqual(descriptions.get(first.id)?.details, { replacement: null });
  const metadata = await engine.status(f.client, edited.batchId);
  assert.deepEqual(metadata.items[0]?.details, { fields: ['title'], creators: false });
  const undo = await engine.undoFromSettings(f.client, { itemIds: [first.id, ids(metadata)[0]!] });
  assert.equal(engine.pending()[0]?.items[0]?.afterHTML, originalHTML);
  assert.equal(previewBytes(undo.batchId), 0);
  assert.equal((await engine.confirm(undo.batchId, f.client, ids(undo))).state, 'committed');
  assert.equal(notes[0].getNote(), originalHTML);
  assert.equal(target.title, 'Generated 720');
});

test('dense metadata history drops terminal batches under byte pressure and permits settings undo', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const names = [
    'title',
    'abstractNote',
    'extra',
    'DOI',
    'publicationTitle',
    'journalAbbreviation',
    'seriesTitle',
    'seriesText',
    'volume',
    'issue',
    'pages',
    'language',
    'archive',
    'archiveLocation',
    'libraryCatalog',
    'shortTitle',
  ];
  Object.assign(f.read.z.ItemFields, {
    getItemTypeFields: () => names.map((_, index) => index),
    getName: (index: number) => names[index],
  });
  const targets = Array.from({ length: BATCH_ITEMS }, (_, index) => f.enableItem(f.read.add(720 + index)));
  const changes: Awaited<ReturnType<typeof metadataInput>>['change'][] = [];
  for (const target of targets) changes.push((await metadataInput(f, target)).change);
  let firstBatch = '';
  for (let index = 0; index < TERMINAL_BATCHES; index++) {
    await f.advance(HOUR_MS + 1);
    const fields = Object.fromEntries(names.map((field) => [field, 'Generated revision ' + index]));
    const result = await f.confirm(await f.prepare(changes.map((change) => ({ ...change, fields }))));
    assert.equal(result.state, 'committed');
    if (index === 0) firstBatch = result.batchId;
    const saved = f.log().batches.find((batch) => batch.id === result.batchId)!;
    for (const [index, change] of changes.entries()) change.baseEtag = saved.items[index]!.afterGuard!;
  }
  assert.ok(f.log().batches.length < TERMINAL_BATCHES);
  await assert.rejects(f.engine.status(f.client, firstBatch), { code: 'FORBIDDEN' });

  const { change } = await metadataInput(f, targets[0]);
  const originalTitle = targets[0].title;
  const last = await f.confirm(await f.prepare([{ ...change, fields: { title: 'A new title' } }]));
  const undo = await f.engine.undoFromSettings(f.client, { batchId: last.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(targets[0].title, originalTitle);
  assert.ok(reservedBytes(f.log()) <= CLIENT_LOG_BYTES);
});

test('dense history of approved 255-character CJK tags and their inverses permits settings undo', async (t) => {
  const f = nativeFixture();
  t.after(() => f.engine.close());
  await f.ready();
  const tag = '\u6F22'.repeat(255);
  const target = f.enableItem(f.read.add(800));
  const change = { capability: 'item.tag.add', item: f.identity(target), tag };
  const retained = await f.confirm(await f.prepare([change]));
  assert.equal(retained.state, 'committed');
  const changes = Array.from({ length: BATCH_ITEMS }, (_, index) => ({
    ...change,
    item: f.identity(f.enableItem(f.read.add(720 + index))),
  }));
  let firstBatch = '';
  // Forward and inverse batches both retain the complete tag in every row.
  for (let index = 0; index < TERMINAL_BATCHES / 2; index++) {
    await f.advance(HOUR_MS + 1);
    const batch = await f.confirm(await f.prepare(changes));
    assert.equal(batch.state, 'committed');
    if (index === 0) firstBatch = batch.batchId;
    const undo = await f.engine.undoFromSettings(f.client, { batchId: batch.batchId });
    assert.equal((await f.confirm(undo)).state, 'committed');
  }
  assert.ok(f.log().batches.length < TERMINAL_BATCHES);
  await assert.rejects(f.engine.status(f.client, firstBatch), { code: 'FORBIDDEN' });
  assert.equal((await f.engine.status(f.client, retained.batchId)).items[0]?.undoState, 'available');
  assert.equal(target.manualTags.get(tag), 0);
  const undo = await f.engine.undoFromSettings(f.client, { batchId: retained.batchId });
  assert.equal((await f.confirm(undo)).state, 'committed');
  assert.equal(target.manualTags.has(tag), false);
  assert.ok(reservedBytes(f.log()) <= CLIENT_LOG_BYTES);
});

test('missing undo data forces review of the whole eligible batch and still permits manual execution', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  for (const capability of ['note.create', 'note.append']) {
    await f.engine.setClientAutomatic(f.client, capability, true);
  }
  const large = '\n'.repeat(NOTE_TEXT_BYTES - 1) + 'x';
  const creation = await f.prepare([{ ...f.create, text: large }]);
  await f.engine.status(f.client, creation.batchId);
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  for (let i = 0; i < 2; i++) {
    const pending = await f.prepare([f.append(note, large)]);
    assert.equal((await f.engine.status(f.client, pending.batchId)).state, 'committed');
  }
  const previous = note.getNote();
  assert.ok(beforeBytes(previous) > BEFORE_BYTES);
  const mixed = await f.prepare([f.create, f.append(note, 'large-note-change')]);
  assert.deepEqual(
    mixed.items.map((row) => row.tier),
    [1, 1],
  );
  assert.equal(f.saves(), 3);
  assert.deepEqual(
    f.engine.pending()[0]?.items.map((row) => row.undoable),
    [true, false],
  );
  assert.deepEqual(
    f
      .log()
      .batches.find((batch) => batch.id === mixed.batchId)
      ?.items.map((row) => row.before),
    [null, null],
  );
  const committed = await f.confirm(mixed);
  assert.deepEqual(
    committed.items.map((row) => row.undoState),
    ['available', 'unavailable'],
  );
  assert.equal(note.getNote(), previous.replace(/<\/div>$/, '<p>large-note-change</p></div>'));
  await assert.rejects(f.undo({ itemIds: ids(committed).slice(1) }), /FORBIDDEN/);
});
test('a queued append to the client’s note still reports a native conflict when another batch wins', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.confirm(await f.prepare([f.create]));
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  const first = await f.prepare([f.append(note, 'first')]);
  const second = await f.prepare([f.append(note, 'stale')]);
  assert.equal((await f.confirm(first)).state, 'committed');
  assert.equal((await f.confirm(second)).items[0]?.failureCode, 'STATE_CHANGED');
  assert.match(note.getNote(), /first/);
  assert.doesNotMatch(note.getNote(), /stale/);
});

test('an expired creation record makes a matching later client etag insufficient for tier 1', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.confirm(await f.prepare([f.create]));
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  await f.advance(REVIEW_MS);
  const append = await f.confirm(await f.prepare([f.append(note)]));
  await f.advance(RETENTION_MS - REVIEW_MS);
  assert.equal((await f.engine.status(f.client, append.batchId)).state, 'committed');
  await assert.rejects(f.prepare([f.append(note)]), /FORBIDDEN/);
  await f.engine.setClientTier2(f.client, true);
  assert.equal((await f.prepare([f.append(note)])).items[0]?.tier, 2);
});

test('operator undo of a create conflicts if the user edited the created note', async (t) => {
  const f = nativeFixture(false);
  t.after(() => f.engine.close());
  await f.ready();
  const creation = await f.confirm(await f.prepare([f.create]));
  const note = f.durable.get(creation.items[0]!.target!.key)!.item;
  f.update(note, 'saved user edit');
  await f.engine.setClientWrite(f.client, false);
  const undo = await f.engine.undoFromSettings(f.client, { batchId: creation.batchId });
  assert.equal(undo.approval, null);
  const result = await f.confirm(undo);
  assert.equal(result.approval, 'user');
  assert.equal(result.state, 'conflict');
  assert.equal(result.items[0]?.failureCode, 'STATE_CHANGED');
  assert.equal(f.durable.get(note.key)?.deleted, false);
  assert.equal(note.getNote(), 'saved user edit');
});

test('operator undo can be reviewed after the client reaches its hourly rate limit and is paused', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientAutomatic(f.client, 'note.create', true);
  const created = [];
  for (let i = 0; i < HOURLY_ITEMS / BATCH_ITEMS; i++) {
    const batch = await f.prepare(Array(BATCH_ITEMS).fill(create));
    created.push(await f.engine.status(f.client, batch.batchId));
  }
  assert.ok(created.every((batch) => batch.approval === 'automatic' && batch.state === 'committed'));
  const source = created.at(-1)!;
  assert.equal(f.log().batches.find((batch) => batch.id === source.batchId)?.approval, 'automatic');
  assert.equal((await f.engine.list(f.client, 1)).batches[0]?.approval, 'automatic');
  await assert.rejects(f.undo({ itemIds: [ids(source)[0]] }), /RATE_LIMIT/);
  const rate = structuredClone(f.log().rate);
  const first = await f.engine.undoFromSettings(f.client, { itemIds: [ids(source)[0]] });
  assert.equal(f.engine.pending().find((batch) => batch.id === first.batchId)?.operatorUndo, true);
  assert.equal((await f.engine.status(f.client, first.batchId)).state, 'pending');
  await f.engine.setClientWrite(f.client, false);
  assert.deepEqual(f.engine.settings(f.client).automaticCapabilities, []);
  await assert.rejects(f.undo({ itemIds: [ids(source)[1]] }), /FORBIDDEN/);
  assert.equal((await f.confirm(first)).approval, 'user');
  const second = await f.engine.undoFromSettings(f.client, { itemIds: [ids(source)[1]] });
  assert.equal((await f.confirm(second)).state, 'committed');
  assert.deepEqual(f.log().rate, rate);
  await f.engine.setClientWrite(f.client, true, binding);
  assert.deepEqual(f.engine.settings(f.client).automaticCapabilities, []);
});

test('operator undo skips full client review slots and the tier 2 permission gate', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const access = libraryBinding({ ...binding.scope, libraries: [1, 2] }, [
    ...binding.identities,
    { libraryID: 2, type: 'group', groupID: 200 },
  ]);
  f.setAccess(access);
  await f.engine.setClientWrite(f.client, true, access);
  await f.engine.setClientTier2(f.client, true);
  const group = { ...create, parent: { ...item, libraryID: 2 } };
  const original = await f.confirm(await f.prepare([group, group]));
  await f.engine.setClientTier2(f.client, false);
  await assert.rejects(f.undo({ batchId: original.batchId }), /FORBIDDEN/);
  for (let i = 0; i < PENDING_BATCHES; i++) await f.prepare();
  await assert.rejects(f.undo({ batchId: original.batchId }), /BUSY/);

  const undo = await f.engine.undoFromSettings(f.client, { batchId: original.batchId });
  assert.ok(undo.items.every((row) => row.tier === 2));
  assert.equal(f.log().batches.filter((batch) => batch.state === 'pending').length, PENDING_BATCHES + 1);
  const result = await f.confirm(undo, ids(undo).slice(0, 1));
  assert.deepEqual(
    result.items.map((row) => row.state),
    ['committed', 'cancelled'],
  );
  assert.equal(f.log().batches.filter((batch) => batch.state === 'pending').length, PENDING_BATCHES);

  const remaining = await f.engine.undoFromSettings(f.client, { itemIds: ids(original).slice(1) });
  f.setAccess(
    libraryBinding(access.scope, [binding.identities[0]!, { libraryID: 2, type: 'group', groupID: 300 }]),
  );
  assert.equal((await f.confirm(remaining)).items[0]?.failureCode, 'FORBIDDEN');
});

for (const change of ['disable capability', 'pause client'] as const) {
  const stop = (f: ReturnType<typeof fixture>) =>
    change === 'disable capability'
      ? f.engine.setClientAutomatic(f.client, 'note.create', false)
      : f.engine.setClientWrite(f.client, false);

  test(`${change} cancels an automatic batch queued behind its log write`, async (t) => {
    const f = nativeFixture(false);
    t.after(() => f.engine.close());
    await f.ready();
    await f.engine.setClientAutomatic(f.client, 'note.create', true);
    const started = gate(),
      resume = gate();
    let blocked = false;
    f.beforeStoreSave(async (snapshot) => {
      if (blocked || !snapshot.clients.some((log) => log.batches.some((batch) => batch.state === 'pending')))
        return;
      blocked = true;
      started.release();
      await resume.wait;
    });
    const waiting = f.prepare([f.create]);
    await started.wait;
    const stopped = stop(f);
    resume.release();
    const prepared = await waiting;
    await stopped;
    const status = await f.engine.status(f.client, prepared.batchId);
    assert.equal(status.state, 'cancelled');
    assert.equal(status.approval, null);
    assert.equal(f.saves(), 0);
    assert.deepEqual(f.engine.settings(f.client).automaticCapabilities, []);
  });

  test(`${change} rolls back an automatic batch interrupted mid-transaction`, async (t) => {
    const f = nativeFixture(false);
    t.after(() => f.engine.close());
    await f.ready();
    await f.engine.setClientAutomatic(f.client, 'note.create', true);
    const started = gate(),
      resume = gate();
    f.afterNativeSave(async () => {
      started.release();
      await resume.wait;
    });
    const pending = await f.prepare([f.create, f.create]);
    await started.wait;
    const stopped = stop(f);
    resume.release();
    await stopped;
    const status = await f.engine.status(f.client, pending.batchId);
    assert.equal(status.state, 'failed');
    assert.equal(status.approval, 'automatic');
    assert.equal(f.saves(), 1);
    assert.ok(pending.items.every((row) => !f.durable.has(row.target!.key)));
    assert.deepEqual(f.engine.settings(f.client).automaticCapabilities, []);
  });
}

test('pausing and junk batches never evict retained undo records or hide them from settings history', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const committed: OperationResult[] = [];
  for (let i = 0; i < TERMINAL_BATCHES; i++) committed.push(await f.confirm(await f.prepare()));
  for (let i = 0; i < PENDING_BATCHES; i++) await f.prepare();
  const visible = (rows: OperationResult[]) =>
    committed.every((batch) =>
      rows.some((row) => row.batchId === batch.batchId && row.items[0]?.undoState === 'available'),
    );
  assert.equal(f.engine.history(f.client).length, TERMINAL_BATCHES + PENDING_BATCHES);
  assert.ok(visible(f.engine.history(f.client)));
  await f.engine.setClientWrite(f.client, false);
  assert.equal(f.log().batches.length, TERMINAL_BATCHES);
  assert.ok(f.log().batches.every((batch) => batch.state === 'committed'));
  assert.ok(visible(f.engine.history(f.client)));
  const oldest = await f.engine.undoFromSettings(f.client, { batchId: committed[0]!.batchId });
  assert.equal((await f.confirm(oldest)).state, 'committed');
});

test('operator undo survives Tier 2 off and revocation and still runs for a revoked client', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientTier2(f.client, true);
  const original = await f.confirm(await f.prepare([create, create]));
  const held = await f.engine.undoFromSettings(f.client, { itemIds: [ids(original)[0]] });
  const state = (batchId: string) => f.log().batches.find((batch) => batch.id === batchId)?.state;
  await f.engine.setClientTier2(f.client, false);
  assert.equal(state(held.batchId), 'pending');
  await f.engine.revokeClient(f.client);
  assert.equal(state(held.batchId), 'pending');
  await assert.rejects(f.undo({ itemIds: [ids(original)[1]] }), /FORBIDDEN/);
  assert.equal((await f.confirm(held)).state, 'committed');
  const later = await f.engine.undoFromSettings(f.client, { itemIds: [ids(original)[1]] });
  const result = await f.confirm(later);
  assert.equal(result.state, 'committed');
  assert.equal(result.approval, 'user');
});

test('status, list, history, pending and settings reads save nothing', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const done = await f.confirm(await f.prepare());
  const open = await f.prepare();
  let saves = 0;
  f.beforeStoreSave(async () => {
    saves++;
  });
  await f.engine.status(f.client, done.batchId);
  await f.engine.status(f.client, open.batchId);
  await f.engine.list(f.client, 10);
  f.engine.history(f.client);
  f.engine.pending();
  f.engine.settings(f.client);
  assert.equal(saves, 0);
});

test('new tag and collection names must be NFC while removal keeps exact matching', () => {
  const decomposed = 'cafe\u0301';
  const tagAdd = writeCapability(capabilityCatalog, 'item.tag.add');
  const tagRemove = writeCapability(capabilityCatalog, 'item.tag.remove');
  const rename = writeCapability(capabilityCatalog, 'collection.rename');
  assert.throws(
    () => validateWrite({ capability: 'item.tag.add', item, tag: decomposed }, tagAdd),
    /INVALID_INPUT/,
  );
  assert.throws(
    () => validateWrite({ capability: 'collection.rename', collection: item, name: decomposed }, rename),
    /INVALID_INPUT/,
  );
  const tagOf = (value: unknown) => (value as { tag: string }).tag;
  assert.equal(
    tagOf(validateWrite({ capability: 'item.tag.remove', item, tag: decomposed }, tagRemove)),
    decomposed,
  );
  assert.equal(
    tagOf(validateWrite({ capability: 'item.tag.add', item, tag: decomposed.normalize('NFC') }, tagAdd)),
    'café',
  );
});

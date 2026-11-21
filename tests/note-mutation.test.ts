import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  allowsAutomatic,
  capabilityCatalog,
  isWriteCapability,
  NOTE_TEXT_BYTES,
  noteChange,
  type Capability,
} from '../shared/capability-catalog.sys.mjs';
import {
  LibraryOperations,
  type OperationAdapter,
  type OperationResult,
} from '../shared/note-mutation.sys.mjs';
import {
  BATCH_ITEMS,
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
  reservedBytes,
  type OperationLog,
} from '../shared/operation-log.sys.mjs';
import { libraryBinding, noteEtag } from '../shared/library-read-contract.sys.mjs';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { NativeNoteAdapter } from '../shared/note-native.sys.mjs';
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
          : command.subject;
      return {
        target,
        baseEtag: command.source?.afterEtag ?? null,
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
      await seal(work.map(() => ({ afterEtag: hash('etag'), afterHash: hash('after') })));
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
  parent.getDisplayTitle = () => 'A generated parent';
  type Saved = { item: any; body: string; deleted: boolean; dateModified: string };
  const durable = new Map<string, Saved>();
  let staged: Map<string, Saved> | undefined;
  let afterNativeSave = async () => {};
  let transactions = 0,
    saves = 0,
    serial = 0;
  let mode: 'normal' | 'setter-fails' | 'second-save-fails' | 'post-commit-error' = 'normal';
  const attach = (note: any, body: string) => {
    note.getNote = () => body;
    note.isEditable = () => true;
    note.hasChanged = () => false;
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
      saves++;
      if (mode === 'second-save-fails' && staged.size === 1) throw new Error('private native failure');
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
  let newKey = 0;
  read.z.Utilities = { generateObjectKey: () => 'NOTE' + String(++newKey).padStart(4, '0') };
  read.z.Item = class {
    id = 703 + newKey;
    key = '';
    libraryID = 0;
    deleted = false;
    parentID: number | null = null;
    isNote = () => true;
    async loadPrimaryData() {
      attach(this, '');
    }
    async loadDataType() {}
  };
  read.z.DB = {
    async executeTransaction(task: () => Promise<unknown>) {
      assert.equal(staged, undefined);
      staged = new Map();
      transactions++;
      try {
        const result = await task();
        for (const [key, row] of staged) {
          durable.set(key, row);
          read.items.set(row.item.id, row.item);
          read.notify();
        }
        if (mode === 'post-commit-error') throw new Error('private post-commit failure');
        return result;
      } finally {
        staged = undefined;
        for (const row of durable.values()) await row.item.reload();
      }
    },
  };
  const f = fixture(new NativeNoteAdapter(read.z, hash));
  read.enable(binding.scope, f.client);
  const identity = (note: any) => ({ libraryID: note.libraryID, key: note.key });
  const update = (note: any, body: string) => {
    attach(note, body);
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
    durable,
    append,
    update,
    identity,
    create: { ...create, parent: identity(parent) },
    saves: () => saves,
    afterNativeSave: (fn: typeof afterNativeSave) => {
      afterNativeSave = fn;
    },
    transactions: () => transactions,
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
    ['note.create', 'note.append'],
  );
  assert.equal(capabilityCatalog.find((entry) => entry.id === 'metadata.edit')?.autoAllowed, false);
  const futureMetadata = {
    ...capabilityCatalog.find((entry) => entry.id === 'note.create')!,
    id: 'metadata.edit',
  };
  assert.equal(allowsAutomatic(futureMetadata), false);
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
  assert.equal(f.durable.has(pending.items[0]!.target.key), false);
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
  const createdKey = forward.items[0]!.target.key;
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
  assert.equal(f.durable.get(forward.items[0]!.target.key)!.deleted, false);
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
  userItem.key = waiting.items[0]!.target.key;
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
  assert.ok(f.log().batches[0]!.items.every((row) => row.afterEtag));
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
    const call = (request: object) =>
      h.router.handle(
        {
          operation: 'bridge.call',
          instanceId: f.instanceId,
          bridgeVersion: 1,
          request,
        },
        signal(),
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
  await assert.rejects(f.engine.setClientAutomatic(f.client, 'metadata.edit', true), /INVALID_INPUT/);
  const initial = await f.prepare([f.create]);
  assert.equal((await f.engine.status(f.client, initial.batchId)).state, 'committed');
  const note = f.durable.get(initial.items[0]!.target.key)!.item;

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
  const own = f.durable.get(created.items[0]!.target.key)!.item;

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
  const note = f.durable.get(creation.items[0]!.target.key)!.item;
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
  const note = f.durable.get(creation.items[0]!.target.key)!.item;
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
  const note = f.durable.get(creation.items[0]!.target.key)!.item;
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
  const note = f.durable.get(creation.items[0]!.target.key)!.item;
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
    assert.ok(pending.items.every((row) => !f.durable.has(row.target.key)));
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

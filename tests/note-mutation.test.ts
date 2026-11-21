import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  NOTE_BEFORE_BYTES,
  NOTE_LEDGER_BYTES,
  NOTE_TEXT_BYTES,
  NoteMutations,
  noteChange,
  type NoteLedger,
  type NoteAdapter,
} from '../shared/note-mutation.sys.mjs';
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
const change = { kind: 'create', parent: item, text: 'generated confidential note' };
const reviewMs = 30 * 60 * 1000;
const retentionMs = 30 * 24 * 60 * 60 * 1000;

function fixture(native?: NoteAdapter) {
  let saved: NoteLedger | undefined;
  let now = 100;
  let allowed = true;
  let fail = false;
  let attempts = 0;
  let preSave = async () => {};
  let postSave = async () => {};
  let timer: { callback: () => void; deadline: number } | undefined;
  const client = randomUUID();
  const other = randomUUID();
  const store = {
    async load() {
      return structuredClone(saved);
    },
    async save(value: NoteLedger) {
      if (fail) throw new Error();
      saved = structuredClone(value);
    },
  };
  const adapter: NoteAdapter = native ?? {
    async prepare(change, check) {
      check();
      return {
        target: item,
        parentTitle: 'Generated title',
        beforeHTML: change.kind === 'append' ? 'before' : null,
        after: { hash: hash('after'), bytes: 5 },
      };
    },
    async execute(_change, _preview, check, armSave, saveStarted) {
      check();
      await armSave();
      await preSave();
      check();
      saveStarted();
      attempts++;
      await postSave();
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
    access() {
      if (!allowed) throw new BridgeError('FORBIDDEN');
      return binding;
    },
  };
  const engine = new NoteMutations(ports);
  return {
    client,
    other,
    engine,
    ports,
    async ready() {
      await engine.initialize();
      await engine.setClientWrite(client, true, binding);
    },
    prepare: (input: unknown = change, owner = client) => engine.prepare(owner, input, signal()),
    async advance(ms: number) {
      now += ms;
      if (timer && timer.deadline <= now) timer.callback();
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    deny: () => {
      allowed = false;
    },
    fault: () => {
      fail = true;
    },
    before: (fn: () => Promise<void>) => {
      preSave = fn;
    },
    after: (fn: () => Promise<void>) => {
      postSave = fn;
    },
    attempts: () => attempts,
    snapshot: () => saved!,
  };
}

const original =
  ' <div data-schema-version="9"><table><tr><td>Before</td></tr></table>' +
  '<div><img data-attachment-key="IMG23456" /><span data-annotation="x">A</span>' +
  '<span class="citation" data-citation="x">Citation</span><!-- </div> --></div></div>\n';

function nativeFixture() {
  const read = libraryFixture();
  const parent = read.add(700);
  const first = read.add(701, 'note', 1, parent.id);
  const second = read.add(702, 'note', 1, parent.id);
  read.z.Libraries.get(1).editable = true;
  parent.isEditable = () => true;
  parent.getDisplayTitle = () => 'A generated parent';
  const durable = new Map<string, string>();
  const staged = new Map<string, { item: any; body: string }>();
  let transaction = false;
  let saves = 0;
  let mode: 'normal' | 'setter-fails' | 'rollback' | 'post-commit-error' = 'normal';
  function attachNote(note: any, body: string) {
    note.getNote = () => body;
    note.isEditable = () => true;
    note.hasChanged = () => false;
    note.reload = async () => {
      body = durable.get(note.key)!;
    };
    note.setNote = (html: string) => {
      assert.ok(transaction);
      if (mode === 'setter-fails') throw new Error('private native failure');
      body = html;
    };
    note.save = async () => {
      assert.ok(transaction);
      saves++;
      if (mode === 'rollback') throw new Error('private native failure');
      staged.set(note.key, { item: note, body });
    };
  }
  for (const note of [first, second]) {
    durable.set(note.key, original);
    attachNote(note, original);
  }
  read.z.Utilities = { generateObjectKey: () => 'NOTE2345' };
  read.z.Item = class {
    id = 703;
    key = '';
    libraryID = 0;
    isNote = () => true;
    private loaded = false;
    async loadPrimaryData() {
      this.loaded = true;
      attachNote(this, '');
    }
    set parentID(id: number) {
      assert.ok(this.loaded);
      assert.equal(id, parent.id);
    }
  };
  read.z.DB = {
    async executeTransaction(task: () => Promise<unknown>) {
      assert.equal(transaction, false);
      transaction = true;
      try {
        const result = await task();
        for (const [key, value] of staged) {
          if (!durable.has(key)) {
            // Emulate Zotero wrapping the first body on save.
            durable.set(key, '<div data-schema-version="9">' + value.body + '</div>');
            read.items.set(value.item.id, value.item);
          } else durable.set(key, value.body);
          read.notify();
        }
        if (mode === 'post-commit-error') throw new Error('private post-commit failure');
        return result;
      } finally {
        staged.clear();
        transaction = false;
      }
    },
  };
  const f = fixture(new NativeNoteAdapter(read.z, hash));
  read.enable(binding.scope, f.client);
  const identity = (note: any) => ({ libraryID: note.libraryID, key: note.key });
  function update(note: any, body: string) {
    durable.set(note.key, body);
    attachNote(note, body);
    read.notify();
  }
  async function append(note: any, text = '<script>&\r\nnext') {
    const { data } = await read.gateway.libraryRead.query(
      f.client,
      { kind: 'detail', item: identity(note) },
      signal(),
    );
    assert.ok(data.state === 'present' && data.row.type === 'note');
    return { kind: 'append', item: identity(note), baseEtag: data.row.etag, text } as const;
  }
  return {
    ...f,
    first,
    second,
    parent,
    read,
    durable,
    append,
    update,
    identity,
    saves: () => saves,
    mode(value: typeof mode) {
      mode = value;
    },
  };
}

test('note input requires an append etag and accepts exactly 64 KiB of UTF-8 plain text', () => {
  const maximum = 'é'.repeat(NOTE_TEXT_BYTES / 2);
  const append = { kind: 'append', item, baseEtag: hash('etag'), text: maximum };
  assert.deepEqual(noteChange(append), append);
  assert.deepEqual(noteChange({ ...change, text: maximum }), { ...change, text: maximum });
  for (const value of [
    { ...change, confirmed: true },
    { ...change, text: maximum + 'a' },
    { ...change, text: ' \n ' },
    { ...change, text: '\0' },
    { ...change, parent: { ...item, path: 'secret' } },
    { ...append, baseEtag: undefined },
    { ...append, baseEtag: 'v1' },
    { ...append, kind: 'edit' },
  ])
    assert.throws(() => noteChange(value));
});

test('write grants default to off and are isolated by client', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.engine.initialize();
  await assert.rejects(f.prepare(), /FORBIDDEN/);
  await f.engine.setClientWrite(f.client, true, binding);
  await assert.rejects(f.prepare(change, f.other), /FORBIDDEN/);
  assert.equal(f.attempts(), 0);
});

test('native confirmation binds client and operation, runs once on approval and keeps no text in the ledger', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const result = await f.prepare();
  assert.equal(result.state, 'pending');
  assert.equal(result.expiresAt - f.ports.now(), reviewMs);
  assert.equal(f.engine.pending()[0]?.text, change.text);
  assert.ok(!JSON.stringify(result).includes(change.text));
  assert.ok(!JSON.stringify(f.snapshot()).includes(change.text));
  assert.equal(f.attempts(), 0);
  await assert.rejects(f.engine.confirm(result.operationId, f.other, true), /FORBIDDEN/);
  const approve = () => f.engine.confirm(result.operationId, f.client, true);
  assert.deepEqual(
    (await Promise.all([approve(), approve()])).map((row) => row.state),
    ['committed', 'committed'],
  );
  assert.equal(f.attempts(), 1);
  assert.deepEqual(f.engine.pending(), []);
  const row = f.snapshot().operations[0]!;
  assert.equal(row.state, 'committed');
  assert.deepEqual(row.after, { hash: hash('after'), bytes: 5 });
  assert.ok(!JSON.stringify(row).includes(change.text));
});

test('cancel, timeout and restart discard pending previews with no save attempt', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const cancel = await f.prepare();
  assert.equal((await f.engine.confirm(cancel.operationId, f.client, false)).state, 'cancelled');
  const expire = await f.prepare();
  await f.advance(reviewMs - 1);
  assert.equal((await f.engine.status(f.client, expire.operationId)).state, 'pending');
  await f.advance(1);
  assert.equal(f.snapshot().operations.find((row) => row.id === expire.operationId)?.state, 'expired');
  assert.equal((await f.engine.confirm(expire.operationId, f.client, true)).state, 'expired');
  const waiting = await f.prepare();
  await f.engine.close();
  const restarted = new NoteMutations(f.ports);
  t.after(() => restarted.close());
  await restarted.initialize();
  assert.equal((await restarted.status(f.client, waiting.operationId)).state, 'expired');
  assert.equal(f.attempts(), 0);
});

test('policy loss and cancelled or expired pre-save paths never report unknown', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const cancelled = await f.prepare();
  f.before(async () => {
    throw new BridgeError('CANCELLED');
  });
  const result = await f.engine.confirm(cancelled.operationId, f.client, true);
  assert.equal(result.state, 'failed');
  assert.equal(result.failureCode, 'CANCELLED');
  const expiring = await f.prepare();
  f.before(async () => {
    // Advance without awaiting the queued timer.
    void f.advance(reviewMs);
  });
  assert.equal((await f.engine.confirm(expiring.operationId, f.client, true)).state, 'expired');
  const revoked = await f.prepare();
  f.before(async () => {
    f.deny();
  });
  const denied = await f.engine.confirm(revoked.operationId, f.client, true);
  assert.equal(denied.state, 'failed');
  assert.equal(denied.failureCode, 'FORBIDDEN');
  assert.equal(f.attempts(), 0);
});

test('pausing saves the grant and cancels only that client’s pending changes', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const one = await f.prepare();
  const two = await f.prepare(change, f.other);
  await f.engine.setClientWrite(f.client, false);
  assert.equal(f.snapshot().grants.find((row) => row.client === f.client)?.enabled, false);
  assert.equal((await f.engine.status(f.client, one.operationId)).state, 'cancelled');
  assert.equal((await f.engine.confirm(two.operationId, f.other, true)).state, 'committed');
  await f.engine.setClientWrite(f.client, true, binding);
  assert.equal((await f.prepare()).state, 'pending');
});

test('grant limit is explicit and revocation frees a slot', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  for (let i = 1; i < 128; i++) await f.engine.setClientWrite(randomUUID(), true, binding);
  await assert.rejects(f.engine.setClientWrite(f.other, true, binding), /NOTE_WRITE_GRANT_LIMIT/);
  await f.engine.revokeClient(f.client);
  await f.engine.setClientWrite(f.other, true, binding);
  assert.equal(f.engine.canWrite(f.other), true);
});

test('retention applies the 50-per-client and 200-global terminal limits and expires terminal history at 30 days', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  f.after(async () => {
    throw new Error();
  });
  const uncertain = await f.prepare();
  assert.equal((await f.engine.confirm(uncertain.operationId, f.client, true)).state, 'unknown');
  const oldest = await f.prepare();
  await f.engine.confirm(oldest.operationId, f.client, false);
  for (let i = 0; i < 50; i++) {
    const row = await f.prepare();
    await f.engine.confirm(row.operationId, f.client, false);
  }
  assert.equal(f.snapshot().operations.length, 51);
  await assert.rejects(f.engine.status(f.client, oldest.operationId), /FORBIDDEN/);
  for (const owner of [f.other, randomUUID(), randomUUID(), randomUUID()]) {
    await f.engine.setClientWrite(owner, true, binding);
    for (let i = 0; i < 50; i++) {
      const row = await f.prepare(change, owner);
      await f.engine.confirm(row.operationId, owner, false);
    }
  }
  assert.equal(f.snapshot().operations.length, 201);
  const pending = [];
  for (let i = 0; i < 8; i++) pending.push(await f.prepare());
  await assert.rejects(f.prepare(), /BUSY/);
  const other = await f.prepare(change, f.other);
  assert.equal(other.state, 'pending');
  assert.equal(f.snapshot().operations.length, 210);
  await f.engine.confirm(other.operationId, f.other, false);
  assert.equal(f.snapshot().operations.length, 209);
  assert.deepEqual(
    f.engine.pending().map((row) => row.id),
    pending.map((row) => row.operationId),
  );
  assert.equal((await f.prepare(change, f.other)).state, 'pending');
  await f.advance(retentionMs);
  assert.equal(f.snapshot().operations.filter((row) => row.state === 'cancelled').length, 0);
  assert.equal((await f.engine.status(f.client, uncertain.operationId)).state, 'unknown');
  assert.ok(f.snapshot().operations.some((row) => row.state === 'expired'));
});

test('unknown rows count toward the 2 MiB cap and the largest owner leaves capacity for another client', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const prepared = await f.prepare();
  f.after(async () => {
    throw new Error();
  });
  await f.engine.confirm(prepared.operationId, f.client, true);
  await f.engine.close();
  let saved = f.snapshot();
  const uncertain = saved.operations[0]!;
  assert.equal(uncertain.state, 'unknown');
  const baseBytes = Buffer.byteLength(JSON.stringify({ ...saved, operations: [] }));
  const rowBytes = Buffer.byteLength(JSON.stringify(uncertain)) + 1;
  const reservedRowBytes = rowBytes + 64;
  const count = Math.floor((NOTE_LEDGER_BYTES - 4096 - baseBytes - 2) / reservedRowBytes);
  saved.operations = Array.from({ length: count }, (_, i) => ({
    ...uncertain,
    id: '00000000-0000-4000-8000-' + i.toString(16).padStart(12, '0'),
  }));
  const store = {
    async load() {
      return structuredClone(saved);
    },
    async save(value: NoteLedger) {
      assert.ok(Buffer.byteLength(JSON.stringify(value)) <= NOTE_LEDGER_BYTES);
      saved = structuredClone(value);
    },
  };
  const engine = new NoteMutations({ ...f.ports, store });
  t.after(() => engine.close());
  await engine.initialize();
  await assert.rejects(engine.prepare(f.client, change, signal()), /BUSY/);
  assert.equal(saved.operations.length, count);
  const other = await engine.prepare(f.other, change, signal());
  assert.equal(other.state, 'pending');
  assert.equal((await engine.confirm(other.operationId, f.other, true)).state, 'unknown');
  assert.equal(saved.operations.length, count + 1);
  await engine.setClientWrite(f.client, false);
  assert.equal((await engine.status(f.client, saved.operations[0]!.id)).state, 'unknown');

  await engine.close();
  const oversizedCount = Math.ceil((NOTE_LEDGER_BYTES - baseBytes + 2) / rowBytes);
  saved.operations = Array.from({ length: oversizedCount }, (_, i) => ({
    ...uncertain,
    id: '00000000-0000-4000-8000-' + i.toString(16).padStart(12, '0'),
  }));
  const oversized = new NoteMutations({ ...f.ports, store });
  t.after(() => oversized.close());
  await assert.rejects(oversized.initialize(), /STATE_STORE_UNAVAILABLE/);
});

test('corrupt and earlier-format ledgers are refused and preserved', async () => {
  const f = fixture();
  for (const value of [
    { schemaVersion: 2 },
    { schemaVersion: 1, instanceId: f.ports.instanceId, grants: [], operations: [] },
    {
      schemaVersion: 1,
      format: 'zotero-mcp-note-ledger',
      instanceId: f.ports.instanceId,
      grants: [],
      operations: [{ state: 'prepared', preview: { before: 'private' } }],
    },
  ]) {
    let writes = 0;
    const engine = new NoteMutations({
      ...f.ports,
      store: {
        async load() {
          return value;
        },
        async save() {
          writes++;
        },
      },
    });
    await assert.rejects(engine.initialize());
    assert.equal(writes, 0);
    await engine.close();
  }
});

test('details and children return the same per-note etag; unrelated notifiers and two pending notes can both commit', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  const append = await f.append(f.first);
  assert.equal(
    append.baseEtag,
    hash(JSON.stringify([f.first.libraryID, f.first.key, f.first.dateModified, original])),
  );
  const children = await f.read.gateway.libraryRead.query(
    f.client,
    {
      kind: 'children',
      content: 'notes',
      item: f.identity(f.parent),
      limit: 10,
    },
    signal(),
  );
  assert.ok(children.data.state === 'page' && children.data.rows[0]?.type === 'note');
  assert.equal(children.data.rows[0].etag, append.baseEtag);
  const one = await f.prepare(append);
  const two = await f.prepare(await f.append(f.second, 'second note'));
  assert.equal(f.engine.pending()[0]?.parentTitle, 'A generated parent');
  const revision = f.read.source.revision();
  f.parent.title = 'User changed another item';
  f.read.notify();
  assert.ok(f.read.source.revision() > revision);
  assert.equal(f.saves(), 0);
  assert.equal((await f.engine.confirm(one.operationId, f.client, true)).state, 'committed');
  assert.equal((await f.engine.confirm(two.operationId, f.client, true)).state, 'committed');
  const insertion = original.lastIndexOf('</div>');
  assert.equal(
    f.durable.get(f.first.key),
    original.slice(0, insertion) + '<p>&lt;script&gt;&amp;</p><p>next</p>' + original.slice(insertion),
  );
  assert.ok(f.durable.get(f.second.key)?.includes('<p>second note</p>'));
  assert.equal(f.saves(), 2);
});

test('the target etag is checked at prepare and inside the approval transaction', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  const append = await f.append(f.first);
  const pending = await f.prepare(append);
  f.update(f.first, 'Changed without changing the native version or date');
  assert.equal((await f.engine.confirm(pending.operationId, f.client, true)).state, 'conflict');
  await assert.rejects(f.prepare(append), /STATE_CHANGED/);
  assert.equal(f.saves(), 0);
  assert.equal(f.engine.pending().length, 0);
  const nativeOnly = await f.prepare(await f.append(f.first));
  f.first.dateModified = '2026-11-21 09:00:00';
  assert.equal((await f.engine.confirm(nativeOnly.operationId, f.client, true)).state, 'conflict');
});

test('a sync-only version bump between prepare and approval leaves the append valid', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  const append = await f.append(f.first);
  const pending = await f.prepare(append);
  f.first.version++;
  f.read.notify();
  assert.equal((await f.append(f.first)).baseEtag, append.baseEtag);
  assert.equal((await f.engine.confirm(pending.operationId, f.client, true)).state, 'committed');
});

test('prepare-time conflict floods create no ledger rows and leave another client’s commit available', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  await f.engine.setClientWrite(f.other, true, binding);
  const other = await f.prepare({ ...change, parent: f.identity(f.parent) }, f.other);
  assert.equal((await f.engine.confirm(other.operationId, f.other, true)).state, 'committed');
  const stale = await f.append(f.first);
  f.update(f.first, 'Changed before prepare');
  for (let i = 0; i < 250; i++) await assert.rejects(f.prepare(stale), /STATE_CHANGED/);
  assert.deepEqual(
    f.snapshot().operations.map((row) => row.id),
    [other.operationId],
  );
  assert.equal((await f.engine.status(f.other, other.operationId)).state, 'committed');
});

test('append uses the final wrapper boundary without scanning raw element tags', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  const open = ' <div data-schema-version="9">';
  const body = '<script><style>'.repeat(40_000);
  const recorded = open + body + '</div>\n';
  f.update(f.first, recorded);
  const start = performance.now();
  const wrapped = await f.prepare(await f.append(f.first, 'end'));
  assert.equal((await f.engine.confirm(wrapped.operationId, f.client, true)).state, 'committed');
  assert.ok(performance.now() - start < 3000);
  assert.equal(f.durable.get(f.first.key), open + body + '<p>end</p></div>\n');
  const extra = open + 'first</div><p>Trailing content</p>\n';
  f.update(f.second, extra);
  const unwrapped = await f.prepare(await f.append(f.second, 'end'));
  assert.equal((await f.engine.confirm(unwrapped.operationId, f.client, true)).state, 'committed');
  assert.equal(f.durable.get(f.second.key), extra + '<p>end</p>');
});

test('before-content can reach 1 MiB and note reads still expose the etag when the body is too large', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  const large = 'x'.repeat(NOTE_BEFORE_BYTES);
  f.update(f.first, large);
  const { data } = await f.read.gateway.libraryRead.query(
    f.client,
    { kind: 'detail', item: f.identity(f.first) },
    signal(),
  );
  assert.ok(data.state === 'present' && data.row.type === 'note');
  assert.equal(data.row.note, null);
  assert.equal(data.row.etag, noteEtag(f.first, large, hash));
  const pending = await f.prepare(await f.append(f.first, '&'.repeat(NOTE_TEXT_BYTES)));
  assert.equal(f.engine.pending()[0]?.beforeHTML, large);
  assert.ok(JSON.stringify(f.snapshot()).length < 2000);
  assert.equal((await f.engine.confirm(pending.operationId, f.client, true)).state, 'committed');
  assert.equal(f.durable.get(f.first.key), large + '<p>' + '&amp;'.repeat(NOTE_TEXT_BYTES) + '</p>');
  await assert.rejects(f.prepare(await f.append(f.first)), /RESULT_TOO_LARGE/);
});

test('native setter failures are definite, and an occupied reserved create key conflicts', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  const row = await f.prepare(await f.append(f.first));
  f.mode('setter-fails');
  const result = await f.engine.confirm(row.operationId, f.client, true);
  assert.equal(result.state, 'failed');
  assert.equal(result.failureCode, 'NATIVE_FAILED');
  assert.equal(f.saves(), 0);
  const create = await f.prepare({ ...change, parent: f.identity(f.parent) });
  const collision = f.read.add(999);
  collision.key = create.target.key;
  assert.equal((await f.engine.confirm(create.operationId, f.client, true)).state, 'conflict');
  assert.equal(f.saves(), 0);
});

test('status reconciles unknown to committed, failed or unknown from the durable native content', async (t) => {
  const f = nativeFixture();
  t.after(async () => {
    await f.engine.close();
    f.read.close();
  });
  await f.ready();
  const rolledBack = await f.prepare(await f.append(f.first));
  f.mode('rollback');
  assert.equal((await f.engine.confirm(rolledBack.operationId, f.client, true)).state, 'unknown');
  f.first.version++;
  f.read.notify();
  assert.equal((await f.engine.status(f.client, rolledBack.operationId)).state, 'failed');

  const changed = await f.prepare(await f.append(f.first));
  assert.equal((await f.engine.confirm(changed.operationId, f.client, true)).state, 'unknown');
  f.mode('normal');
  f.update(f.first, 'A different durable body');
  assert.equal((await f.engine.status(f.client, changed.operationId)).state, 'unknown');

  const missedCreate = await f.prepare({ ...change, parent: f.identity(f.parent) });
  f.mode('rollback');
  assert.equal((await f.engine.confirm(missedCreate.operationId, f.client, true)).state, 'unknown');
  assert.equal((await f.engine.status(f.client, missedCreate.operationId)).state, 'failed');

  const create = await f.prepare({ ...change, parent: f.identity(f.parent) });
  f.mode('post-commit-error');
  assert.equal((await f.engine.confirm(create.operationId, f.client, true)).state, 'unknown');
  f.mode('normal');
  assert.equal((await f.engine.status(f.client, create.operationId)).state, 'committed');
  assert.equal((await f.engine.status(f.client, create.operationId)).state, 'committed');
  assert.equal(f.saves(), 4);
});

test('interrupted ledger finalization preserves the save marker across restarts without another attempt', async (t) => {
  const f = fixture();
  t.after(() => f.engine.close());
  await f.ready();
  const row = await f.prepare();
  f.after(async () => {
    f.fault();
  });
  await assert.rejects(f.engine.confirm(row.operationId, f.client, true), /STATE_STORE_UNAVAILABLE/);
  assert.equal(f.snapshot().operations[0]?.state, 'unknown');
  await f.engine.close();
  const store = {
    async load() {
      return structuredClone(f.snapshot());
    },
    async save() {},
  };
  const restarted = new NoteMutations({ ...f.ports, store });
  t.after(() => restarted.close());
  await restarted.initialize();
  assert.equal((await restarted.status(f.client, row.operationId)).state, 'unknown');
  assert.equal((await restarted.confirm(row.operationId, f.client, true)).state, 'unknown');
  assert.equal(f.attempts(), 1);
});

test('native per-client switch updates the current grant and tracks each successful client use', async () => {
  const f = hostFixture();
  let time = 1000;
  let saved: unknown;
  const h = createNoteReadHost({
    ...f,
    runtime: { ...f.runtime, now: () => time },
    noteStore: {
      async load() {
        return saved;
      },
      async save(value) {
        saved = structuredClone(value);
      },
    },
    noteAdapter: {
      async prepare() {
        return {
          target: item,
          parentTitle: 'Generated',
          beforeHTML: null,
          after: { hash: hash('generated'), bytes: 9 },
        };
      },
      async execute(_change, _preview, check, armSave, saveStarted) {
        check();
        await armSave();
        check();
        saveStarted();
      },
      async reconcile() {
        return 'unknown';
      },
    },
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
        { operation: 'bridge.call', instanceId: f.instanceId, bridgeVersion: 1, request },
        signal(),
      );
    const writable = async (token: string) =>
      ((await call({ operation: 'client.status', token })) as { noteWrite: boolean }).noteWrite;
    const lastUsed = (id: string) => h.backend.view().clients.find((row) => row.clientId === id)?.lastUsed;
    assert.equal(await writable(reader.token), false);
    assert.equal(await writable(writer.token), false);
    assert.equal(lastUsed(reader.clientId), null);
    assert.equal(lastUsed(writer.clientId), null);
    await h.backend.setClientWrite(writer.clientId, true);
    assert.equal(await writable(reader.token), false);
    assert.equal(await writable(writer.token), true);
    const read = await call({
      operation: 'library.read',
      token: reader.token,
      query: { kind: 'libraries', limit: 1 },
    });
    assert.ok('data' in read);
    time++;
    assert.deepEqual(await call({ operation: 'note.prepare', token: reader.token, change }), {
      error: 'FORBIDDEN',
    });
    let notifications = 0;
    const remove = h.backend.onNotePending(() => {
      notifications++;
    });
    const pending = await call({ operation: 'note.prepare', token: writer.token, change });
    assert.ok('operationId' in pending && typeof pending.operationId === 'string');
    assert.equal(notifications, 1);
    remove();
    assert.deepEqual(
      await call({ operation: 'note.execute', token: writer.token, operationId: pending.operationId }),
      { error: 'INVALID_OPERATION' },
    );
    assert.deepEqual(
      await call({ operation: 'note.status', token: reader.token, operationId: pending.operationId }),
      { error: 'FORBIDDEN' },
    );
    assert.equal(
      (await h.backend.confirmNote(pending.operationId, writer.clientId, true)).state,
      'committed',
    );
    assert.equal(
      (
        (await call({ operation: 'note.status', token: writer.token, operationId: pending.operationId })) as {
          state: string;
        }
      ).state,
      'committed',
    );
    assert.equal(lastUsed(reader.clientId), 1000);
    assert.equal(lastUsed(writer.clientId), 1001);
    await h.backend.setLibraryScope!({ libraries: [1], notes: true, text: false });
    const writerView = () => h.backend.view().clients.find((row) => row.clientId === writer.clientId);
    assert.equal(writerView()?.libraryWriteStatus, 'stale');
    assert.equal(await writable(writer.token), false);
    await h.backend.setClientWrite(writer.clientId, false);
    assert.equal(await writable(writer.token), false);
    assert.deepEqual(await call({ operation: 'note.prepare', token: writer.token, change }), {
      error: 'FORBIDDEN',
    });
    await h.backend.setClientWrite(writer.clientId, true);
    assert.equal(await writable(writer.token), true);
    assert.equal(writerView()?.libraryWriteStatus, undefined);
    assert.ok('operationId' in (await call({ operation: 'note.prepare', token: writer.token, change })));
    await h.backend.revoke(writer.clientId);
    assert.deepEqual((saved as NoteLedger).grants, []);
    assert.equal(await writable(writer.token), false);
    await assert.rejects(h.backend.setClientWrite(writer.clientId, true), /FORBIDDEN/);
  } finally {
    await h.close();
  }
});

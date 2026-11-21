import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  NoteMutations,
  noteChange,
  type NoteLedger,
  type NoteAdapter,
} from '../shared/note-mutation.sys.mjs';
import { libraryBinding } from '../shared/library-read-contract.sys.mjs';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { NativeNoteAdapter } from '../shared/note-native.sys.mjs';
import { createNoteReadHost } from '../shared/note-read-host.sys.mjs';
import { hostFixture } from './library-fixture.js';
const item = { libraryID: 1, key: 'ABCDEFGH' },
  binding = libraryBinding({ libraries: [1], notes: true, text: false }, [
    { libraryID: 1, type: 'user', groupID: null },
  ]);
const signal = () => new AbortController().signal;
function fixture() {
  let saved: unknown,
    now = 100,
    allowed = true,
    fail = false,
    attempts = 0,
    after = async () => {};
  const client = randomUUID(),
    other = randomUUID(),
    instanceId = randomUUID();
  const store = {
    async load() {
      return structuredClone(saved);
    },
    async save(value: NoteLedger) {
      if (fail) throw new Error();
      saved = structuredClone(value);
    },
  };
  const adapter: NoteAdapter = {
    async prepare(change, check) {
      check();
      return {
        target: item,
        parent: item,
        before: change.kind === 'edit' ? 'before' : null,
        after: '<p>after</p>',
        version: 'v1',
      };
    },
    async execute(_change, _preview, check) {
      check();
      attempts++;
      await after();
    },
  };
  const ports = {
    instanceId,
    id: randomUUID,
    now: () => now,
    store,
    adapter,
    access() {
      if (!allowed) throw new BridgeError('FORBIDDEN');
      return binding;
    },
  };
  const engine = new NoteMutations(ports);
  const ready = async () => {
    await engine.initialize();
    await engine.setEnabled(true);
    await engine.grant(client, binding);
  };
  return {
    client,
    other,
    engine,
    ports,
    ready,
    attempts: () => attempts,
    clock: () => {
      now += 121000;
    },
    deny: () => {
      allowed = false;
    },
    fault: () => {
      fail = true;
    },
    after: (fn: () => Promise<void>) => {
      after = fn;
    },
    snapshot: () => saved,
  };
}
const change = { kind: 'create', parent: item, text: 'generated' };

test('notes reject unknown fields, invalid identities and oversized Unicode before source access', () => {
  for (const value of [
    { ...change, confirmed: true },
    { ...change, text: '汉'.repeat(834) },
    { kind: 'delete', item, text: 'x' },
    { ...change, parent: { ...item, path: 'secret' } },
    { ...change, text: '\0' },
  ])
    assert.throws(() => noteChange(value));
  assert.deepEqual(noteChange(change), change);
});
test('write default off, explicit new grants required; enabling does not elevate reads', async () => {
  const f = fixture();
  await f.engine.initialize();
  await assert.rejects(f.engine.prepare(f.client, change, signal()), /FORBIDDEN/);
  await f.engine.setEnabled(true);
  await assert.rejects(f.engine.prepare(f.client, change, signal()), /FORBIDDEN/);
  assert.equal(f.attempts(), 0);
  await f.engine.close();
});
test('prepare has no writes; remote execute cannot supply native confirmation', async () => {
  const f = fixture();
  await f.ready();
  const row = await f.engine.prepare(f.client, change, signal());
  assert.equal(row.state, 'prepared');
  assert.equal(f.attempts(), 0);
  await assert.rejects(f.engine.execute(f.client, row.operationId, signal()), /NOT_APPROVED/);
  await f.engine.close();
});
test('confirmation binds client and operation; repeated execute does not create again', async () => {
  const f = fixture();
  await f.ready();
  const one = await f.engine.prepare(f.client, change, signal()),
    two = await f.engine.prepare(f.client, { ...change, text: 'another' }, signal());
  await assert.rejects(f.engine.confirm(one.operationId, f.other, true), /FORBIDDEN/);
  await f.engine.confirm(one.operationId, f.client, true);
  assert.equal((await f.engine.execute(f.client, one.operationId, signal())).state, 'committed');
  assert.equal((await f.engine.execute(f.client, one.operationId, signal())).state, 'committed');
  await assert.rejects(f.engine.execute(f.client, two.operationId, signal()), /NOT_APPROVED/);
  assert.equal(f.attempts(), 1);
  await f.engine.close();
});
test('native cancellation and expiry never execute', async () => {
  const f = fixture();
  await f.ready();
  const one = await f.engine.prepare(f.client, change, signal());
  await f.engine.confirm(one.operationId, f.client, false);
  assert.equal((await f.engine.execute(f.client, one.operationId, signal())).state, 'cancelled');
  const two = await f.engine.prepare(f.client, change, signal());
  f.clock();
  assert.equal((await f.engine.status(f.client, two.operationId)).state, 'expired');
  assert.equal(f.attempts(), 0);
  await f.engine.close();
});
test('source/client revocation blocks confirmed attempts', async () => {
  const f = fixture();
  await f.ready();
  const row = await f.engine.prepare(f.client, change, signal());
  await f.engine.confirm(row.operationId, f.client, true);
  f.deny();
  await assert.rejects(f.engine.execute(f.client, row.operationId, signal()), /FORBIDDEN/);
  assert.equal(f.attempts(), 0);
  await f.engine.close();
});
test('turning write off clears grants, reenabling requires another native connection approval', async () => {
  const f = fixture();
  await f.ready();
  await f.engine.setEnabled(false);
  await f.engine.setEnabled(true);
  await assert.rejects(f.engine.prepare(f.client, change, signal()), /FORBIDDEN/);
  await f.engine.close();
});
test('restart expires unexecuted confirmations and retains committed results', async () => {
  const f = fixture();
  await f.ready();
  const one = await f.engine.prepare(f.client, change, signal()),
    two = await f.engine.prepare(f.client, change, signal());
  await f.engine.confirm(one.operationId, f.client, true);
  await f.engine.execute(f.client, one.operationId, signal());
  await f.engine.confirm(two.operationId, f.client, true);
  await f.engine.close();
  const next = new NoteMutations(f.ports);
  await next.initialize();
  assert.equal((await next.status(f.client, one.operationId)).state, 'committed');
  assert.equal((await next.execute(f.client, two.operationId, signal())).state, 'expired');
  assert.equal(f.attempts(), 1);
  await next.close();
});
test('lost result after native save freezes outcome and never retries across restart', async () => {
  const f = fixture();
  await f.ready();
  const row = await f.engine.prepare(f.client, change, signal());
  await f.engine.confirm(row.operationId, f.client, true);
  f.after(async () => {
    f.fault();
  });
  await assert.rejects(f.engine.execute(f.client, row.operationId, signal()), /STATE_STORE_UNAVAILABLE/);
  assert.equal((f.snapshot() as NoteLedger).operations[0]!.state, 'executing');
  await f.engine.close();
  const snapshot = structuredClone(f.snapshot());
  const store = {
    async load() {
      return snapshot;
    },
    async save(value: NoteLedger) {
      Object.assign(snapshot as object, structuredClone(value));
    },
  };
  const next = new NoteMutations({ ...f.ports, store });
  await next.initialize();
  assert.equal((await next.execute(f.client, row.operationId, signal())).state, 'unknown');
  assert.equal(f.attempts(), 1);
  await next.close();
});
test('cancellation after a committed native save is not a fake rollback', async () => {
  const f = fixture();
  await f.ready();
  const row = await f.engine.prepare(f.client, change, signal());
  await f.engine.confirm(row.operationId, f.client, true);
  const abort = new AbortController();
  f.after(async () => {
    abort.abort();
  });
  assert.equal((await f.engine.execute(f.client, row.operationId, abort.signal)).state, 'committed');
  assert.equal(f.attempts(), 1);
  await f.engine.close();
});
test('native errors produce unknown once, not implicit retries', async () => {
  const f = fixture();
  await f.ready();
  const row = await f.engine.prepare(f.client, change, signal());
  await f.engine.confirm(row.operationId, f.client, true);
  f.after(async () => {
    throw new Error('private error text');
  });
  assert.equal((await f.engine.execute(f.client, row.operationId, signal())).state, 'unknown');
  assert.equal((await f.engine.execute(f.client, row.operationId, signal())).state, 'unknown');
  assert.equal(f.attempts(), 1);
  await f.engine.close();
});
test('corrupt and future ledgers are preserved and refused', async () => {
  for (const saved of [
    { schemaVersion: 2 },
    { schemaVersion: 1, instanceId: randomUUID(), enabled: true, grants: [], operations: [] },
  ]) {
    let writes = 0;
    const f = fixture(),
      engine = new NoteMutations({
        ...f.ports,
        store: {
          async load() {
            return saved;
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
test('native adapter checks actual content/version and escapes HTML instead of executing it', async () => {
  let revision = 1,
    saves = 0;
  const native: any = {
    id: 2,
    libraryID: 1,
    key: item.key,
    parentKey: null,
    parentID: null,
    dateModified: 'today',
    version: 0,
    deleted: false,
    isEditable: () => true,
    isNote: () => true,
    isRegularItem: () => false,
    loadDataType: async () => {},
    getNote: () => '<p>before</p>',
    setNote(value: string) {
      assert.equal(value, '<p>&lt;script&gt;&amp;</p><p>next</p>');
    },
    async save() {
      saves++;
    },
  };
  const z = {
    Items: { getByLibraryAndKeyAsync: async () => native },
    Libraries: { get: () => ({ editable: true }) },
    Utilities: { Internal: { md5: (value: string) => value } },
    DB: { executeTransaction: async (fn: () => Promise<void>) => fn() },
  };
  const adapter = new NativeNoteAdapter(z, () => revision),
    edit = { kind: 'edit' as const, item, text: '<script>&\nnext' },
    preview = await adapter.prepare(edit, () => {});
  revision++;
  await assert.rejects(
    adapter.execute(edit, preview, () => {}),
    /STATE_CHANGED/,
  );
  assert.equal(saves, 0);
  revision--;
  await adapter.execute(edit, preview, () => {});
  assert.equal(saves, 1);
});

test('creating a note loads its reserved native identity before parent/body setters', async () => {
  const parent: any = {
    id: 1,
    libraryID: 1,
    key: item.key,
    parentKey: null,
    parentID: null,
    dateModified: 'now',
    version: 0,
    isEditable: () => true,
    isRegularItem: () => true,
  };
  let saved = 0;
  class Note {
    libraryID = 0;
    key = '';
    private loaded = false;
    async loadPrimaryData() {
      this.loaded = true;
    }
    set parentID(id: number) {
      assert.equal(id, 1);
      assert.ok(this.loaded);
    }
    setNote(text: string) {
      assert.ok(this.loaded);
      assert.equal(text, '<p>generated</p>');
    }
    async save() {
      assert.equal(this.key, 'NOTE2345');
      saved++;
    }
  }
  const z = {
    Item: Note,
    Items: {
      getByLibraryAndKeyAsync: async (_id: number, key: string) => (key === item.key ? parent : false),
    },
    Libraries: { get: () => ({ editable: true }) },
    Utilities: { generateObjectKey: () => 'NOTE2345' },
    DB: { executeTransaction: async (task: () => Promise<void>) => task() },
  };
  const adapter = new NativeNoteAdapter(z, () => 1),
    change = { kind: 'create' as const, parent: item, text: 'generated' },
    preview = await adapter.prepare(change, () => {});
  await adapter.execute(change, preview, () => {});
  assert.equal(saved, 1);
});
test('composed native pairing explicitly grants only the new connection, not earlier readers', async () => {
  const f = hostFixture();
  let saved: unknown;
  const h = createNoteReadHost({
    ...f,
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
        return { target: item, parent: item, before: null, after: 'generated', version: '1' };
      },
      async execute() {},
    },
  });
  await h.initialize();
  await h.backend.setServiceEnabled(true);
  await h.backend.setLibraryScope!({ libraries: [1], notes: true, text: false });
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
  const old = await pair();
  await h.backend.setLibraryWriteEnabled(true);
  assert.equal(h.notes.granted(old.clientId), false);
  const current = await pair();
  assert.equal(h.notes.granted(current.clientId), true);
  assert.equal(h.notes.granted(old.clientId), false);
  await h.close();
});

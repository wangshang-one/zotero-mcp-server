import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Gateway, type GatewayLimits } from '../shared/gateway-core.sys.mjs';
import { NativeLibraryReader } from '../shared/library-read-native.sys.mjs';
import { libraryBinding, NOTEBOOK_DIRECTORY_MAX_IDS } from '../shared/library-read-contract.sys.mjs';
import { trackerReadBinding, type TrackerReadAPI } from '../shared/tracker-read-contract.sys.mjs';
import { libraryFixture, runtime } from './library-fixture.js';

const signal = () => new AbortController().signal;
const code = (expected: string) => (error: unknown) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === expected;
const stamp = { runtimeEpoch: 'c'.repeat(32), stateRevision: 1, monitoringRevision: 1, cacheRevision: 1 };
const row = (n: number) => ({
  item: { libraryID: 1, key: `ITEM${String(n).padStart(4, '0')}` },
  seedWorkId: null,
  monitoring: 'none',
  history: { state: 'uninitialized' },
});

/** Both live sources on one gateway with a controllable clock; clients 'one' and 'two' hold both grants. */
function budgetFixture(limits: GatewayLimits) {
  let now = 1_000_000;
  const generated = libraryFixture();
  generated.gateway.close();
  const source = new NativeLibraryReader(generated.z, generated.io),
    instanceId = randomUUID();
  const gateway = new Gateway(
    { ...runtime, now: () => now },
    { timeoutMs: 5000, ...limits },
    () => instanceId,
  );
  gateway.libraryRead.register(source);
  const scope = { libraries: [1], notes: false, text: false };
  gateway.libraryRead.setPolicy(true, scope);
  const gates: (() => void)[] = [];
  let holdTracker = false;
  const api: TrackerReadAPI = {
    contract: 'tracker.read.api.v1',
    capabilities: trackerReadBinding.capabilities,
    runtimeEpoch: stamp.runtimeEpoch,
    disposed: false,
    stamp: () => ({ ...stamp }),
    onDispose: () => () => {},
    async read(query) {
      if (holdTracker) {
        holdTracker = false;
        await new Promise<void>((resolve) => gates.push(resolve));
      }
      const offset = 'offset' in query ? query.offset : 0,
        limit = 'limit' in query ? query.limit : 1;
      return {
        revision: { ...stamp },
        monitoring: 'current',
        result: {
          rows: Array.from({ length: Math.max(0, Math.min(limit, 40 - offset)) }, (_, i) => row(offset + i)),
          hasMore: offset + limit < 40,
        },
      };
    },
  };
  gateway.trackerRead.register(api, trackerReadBinding.owner, () => {});
  for (const client of ['one', 'two']) {
    gateway.libraryRead.grant(client, libraryBinding(scope, [source.identity(1)!]));
    gateway.trackerRead.grant(client, trackerReadBinding);
  }
  let holdLibrary = 0;
  generated.block(async () => {
    if (holdLibrary > 0) {
      holdLibrary--;
      await new Promise<void>((resolve) => gates.push(resolve));
    }
  });
  return {
    gateway,
    advance(ms: number) {
      now += ms;
    },
    library: (client: string, cursor?: string) =>
      gateway.libraryRead.query(
        client,
        { kind: 'items', libraryID: 1, limit: 2, ...(cursor ? { cursor } : {}) },
        signal(),
      ),
    libraryDetail: (client: string) =>
      gateway.libraryRead.query(
        client,
        { kind: 'detail', item: { libraryID: 1, key: 'I0000001' } },
        signal(),
      ),
    tracker: (client: string, cursor?: string) =>
      gateway.trackerRead.query(
        client,
        { kind: 'records', limit: 2, ...(cursor ? { cursor } : {}) },
        signal(),
      ),
    /** Hold the next read of one source open until release(). */
    holdNextLibrary() {
      holdLibrary++;
    },
    holdNextTracker() {
      holdTracker = true;
    },
    libraries: (client: string) =>
      gateway.libraryRead.query(client, { kind: 'libraries', limit: 2 }, signal()),
    async started(count = 1) {
      while (gates.length < count) await new Promise((resolve) => setImmediate(resolve));
    },
    release() {
      for (const open of gates.splice(0)) open();
    },
    close() {
      this.release();
      gateway.close();
    },
  };
}

test('per-client limit blocks only the busy client, across both sources', async () => {
  const f = budgetFixture({ maxClient: 1, maxProvider: 8, maxActive: 8 });
  try {
    f.holdNextLibrary();
    const held = f.libraryDetail('one');
    await f.started();
    await assert.rejects(f.tracker('one'), code('BUSY'));
    await assert.rejects(f.library('one'), code('BUSY'));
    assert.equal((await f.library('two')).data.state, 'page');
    assert.equal((await f.tracker('two')).data.kind, 'records');
    f.release();
    await held;
    assert.equal((await f.tracker('one')).data.kind, 'records');
  } finally {
    f.close();
  }
});

test('per-source limit blocks only the busy source, for every client', async () => {
  const f = budgetFixture({ maxClient: 8, maxProvider: 1, maxActive: 8 });
  try {
    f.holdNextTracker();
    const held = f.tracker('one');
    await f.started();
    await assert.rejects(f.tracker('two'), code('BUSY'));
    assert.equal((await f.library('one')).data.state, 'page');
    assert.equal((await f.library('two')).data.state, 'page');
    f.release();
    await held;
    assert.equal((await f.tracker('two')).data.kind, 'records');
  } finally {
    f.close();
  }
});

test('the global limit counts reads of every client and source together', async () => {
  const f = budgetFixture({ maxClient: 8, maxProvider: 8, maxActive: 2 });
  try {
    f.holdNextLibrary();
    const first = f.libraryDetail('one');
    await f.started();
    f.holdNextTracker();
    const second = f.tracker('two');
    await f.started(2);
    await assert.rejects(f.library('two'), code('BUSY'));
    await assert.rejects(f.tracker('one'), code('BUSY'));
    f.release();
    await first;
    await second;
    assert.equal((await f.library('two')).data.state, 'page');
  } finally {
    f.close();
  }
});

test('cursors expire after five minutes and expired cursors free their pool slots', async () => {
  const f = budgetFixture({});
  try {
    const page = await f.tracker('one');
    assert.ok(page.nextCursor);
    f.advance(299_999);
    const next = await f.tracker('one', page.nextCursor);
    assert.ok(next.nextCursor);
    f.advance(300_000);
    await assert.rejects(f.tracker('one', next.nextCursor), code('CURSOR_EXPIRED'));
    const cursors: string[] = [];
    for (let i = 0; i < 32; i++) cursors.push((await f.tracker('one')).nextCursor!);
    await assert.rejects(f.tracker('one'), code('CURSOR_LIMIT'));
    assert.ok((await f.library('two')).nextCursor);
    f.advance(300_001);
    assert.ok((await f.tracker('one')).nextCursor);
    await assert.rejects(f.tracker('one', cursors[0]), code('CURSOR_EXPIRED'));
  } finally {
    f.close();
  }
});

test('the shared 32-cursor client cap frees the first slot when the oldest cursor expires', async (t) => {
  const f = budgetFixture({});
  t.after(() => f.close());
  const oldest = (await f.library('one')).nextCursor;
  assert.ok(oldest);
  f.advance(1);
  const newer = (await f.tracker('one')).nextCursor;
  assert.ok(newer);
  for (let i = 0; i < 30; i++) assert.ok((await f.tracker('one')).nextCursor);
  await assert.rejects(f.library('one'), code('CURSOR_LIMIT'));

  f.advance(299_999);
  await assert.rejects(f.library('one', oldest), code('CURSOR_EXPIRED'));
  assert.ok((await f.tracker('one', newer)).nextCursor);
  await assert.rejects(f.library('one'), code('CURSOR_LIMIT'));
});

test('Library queue cursors store a fixed-size digest and reject changed selections', async (t) => {
  const instanceId = randomUUID();
  const gateway = new Gateway(runtime, {}, () => instanceId);
  t.after(() => gateway.close());
  const read = gateway.libraryRead;
  const identity = { libraryID: 1, type: 'user', groupID: null } as const;
  const scope = { libraries: [1], notes: true, text: false };
  read.register({
    identity: () => identity,
    revision: () => 1,
    async read(query) {
      assert.equal(query.kind, 'notebook-queue');
      const items = query.items!;
      const end = query.offset + query.limit;
      return {
        state: 'page',
        rows: items.slice(query.offset, end).map((item) => ({ type: 'notebook-queue', item })),
        hasMore: end < items.length,
        total: items.length,
      };
    },
    close() {},
  });
  read.setPolicy(true, scope);
  read.grant('one', libraryBinding(scope, [identity]));

  for (const count of [2, NOTEBOOK_DIRECTORY_MAX_IDS]) {
    const items = Array.from({ length: count }, (_, i) => row(i).item);
    const query = { kind: 'notebook-queue', limit: 1, items } as const;
    const { nextCursor: cursor } = await read.query('one', query, signal());
    assert.ok(cursor);
    const stored = read['cursors'].get(cursor);
    assert.ok(stored);
    assert.equal(stored.queryDigest, createHash('sha256').update(JSON.stringify(query)).digest('hex'));
    assert.equal(stored.queryDigest.length, 64);
    assert.ok(!Object.hasOwn(stored, 'query'));

    const changed = [{ libraryID: 1, key: 'AAAAAAAA' }, ...items.slice(1)];
    await assert.rejects(
      read.query('one', { ...query, items: changed, cursor }, signal()),
      code('CURSOR_EXPIRED'),
    );
    const next = await read.query('one', { ...query, cursor }, signal());
    assert.equal(next.data.state, 'page');
    assert.deepEqual(next.data.rows, [{ type: 'notebook-queue', item: items[1] }]);
  }
});

test('an oversized reply releases its cursor and its read slot', async () => {
  const reference = budgetFixture({});
  let trackerBytes: number, libraryBytes: number;
  try {
    trackerBytes = Buffer.byteLength(JSON.stringify(await reference.tracker('one')));
    libraryBytes = Buffer.byteLength(JSON.stringify(await reference.libraries('one')));
  } finally {
    reference.close();
  }
  assert.ok(libraryBytes < trackerBytes);
  const f = budgetFixture({ maxResultBytes: libraryBytes, maxActive: 1 });
  try {
    // More attempts than the per-client cursor pool: a leaked cursor would turn into CURSOR_LIMIT.
    for (let i = 0; i < 40; i++) await assert.rejects(f.tracker('one'), code('RESULT_TOO_LARGE'));
    assert.equal((await f.libraries('one')).data.state, 'page');
  } finally {
    f.close();
  }
});

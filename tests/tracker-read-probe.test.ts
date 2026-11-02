import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrackerFixtureReader, TrackerFixtureError, type TrackerFixturePort, type TrackerFixtureRow,
  type TrackerFixtureCache, type TrackerFixtureStamp, type TrackerFixtureQuery, type TrackerFixtureRecord } from '../shared/tracker-read-probe.sys.mjs';
import { deferred } from './pairing-fixture.js';

const signal = () => new AbortController().signal;
function fixture(length = 7) {
  let allowed = true;
  const revision: TrackerFixtureStamp = { runtimeEpoch: 'a'.repeat(32), stateRevision: 1, monitoringRevision: 1, cacheRevision: 1 };
  const rows: TrackerFixtureRow[] = Array.from({ length }, (_, index) => ({ item: { libraryID: 1, key: 'ITEM' + String(index).padStart(4, '0') },
    seedWorkId: 'W100', monitoring: index === 1 ? 'none' : 'direct', history: { state: 'ready', knownCitations: 3, unreadCitations: 1, reportedTotal: 100,
      initializedAt: '2026-10-28T00:00:00.000Z', lastCheckedAt: '2026-10-30T00:00:00.000Z' } }));
  const caches = new Map<string, TrackerFixtureCache>(rows.map((row, index) => [row.item.key, {
    state: 'present', item: { ...row.item }, seedWorkId: 'W100', checkedAt: '2026-10-30T00:00:00.000Z', title: `Generated Tracker target ${index}`, doi: null }]));
  const calls = { stamp: 0, rows: 0, cache: 0, maxLimit: 0, cacheBudget: 0 };
  const port: TrackerFixturePort = { syntheticOnly: true,
    stamp() { calls.stamp++; return { state: 'ready', revision }; },
    async rows(offset, limit) { calls.rows++; calls.maxLimit = Math.max(calls.maxLimit, limit); return { rows: rows.slice(offset, offset + limit), hasMore: offset + limit < rows.length }; },
    async cache(row, _signal, maxBytes) { calls.cache++; calls.cacheBudget = maxBytes; return caches.get(row.item.key) ?? { state: 'missing' }; } };
  const create = (limits?: { timeoutMs: number; maxBytes: number }) => new TrackerFixtureReader(port,
    () => { if (!allowed) throw new TrackerFixtureError('FORBIDDEN'); },
    { now: Date.now, schedule(callback, ms) { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); } }, limits);
  return { rows, caches, revision, calls, port, create, revoke() { allowed = false; } };
}

test('generated Tracker record pages retain item identities, historical unmonitored records and separate citation counts', async () => {
  const f = fixture(), original = JSON.stringify(f.rows), reader = f.create(), records: TrackerFixtureRecord[] = [];
  let continuation: TrackerFixtureQuery['continuation'];
  do {
    const page = await reader.read({ limit: 2, ...(continuation ? { continuation } : {}) }, signal());
    assert.equal(page.schema, 'tracker.fixture.records.v1'); assert.equal(page.synthetic, true);
    records.push(...page.records); continuation = page.next ?? undefined;
  } while (continuation);
  assert.equal(records.length, 7); assert.equal(new Set(records.map(row => row.id)).size, 7);
  assert.equal(new Set(records.map(row => row.seedWorkId)).size, 1);
  assert.equal(records[1]!.monitoring, 'none'); assert.deepEqual(records[0]!.history, f.rows[0]!.history);
  assert.equal(f.calls.maxLimit, 2); assert.equal(f.calls.cache, 7); assert.equal(f.calls.cacheBudget, 4000);
  assert.throws(() => { records[0]!.item.key = 'CHANGED1'; }, TypeError);
  records[0]!.metadata.title = 'Changed result only'; assert.equal(JSON.stringify(f.rows), original);
});

test('missing, stale, corrupt, unavailable, mismatched and uninitialized content never become equivalent empty metadata', async () => {
  const f = fixture();
  f.caches.set('ITEM0001', { state: 'missing' }); f.caches.set('ITEM0003', { state: 'corrupt' }); f.caches.set('ITEM0004', { state: 'unavailable' });
  const stale = f.caches.get('ITEM0002')!; assert.equal(stale.state, 'present');
  if (stale.state === 'present') { stale.checkedAt = '2026-10-29T00:00:00.000Z'; stale.title = 'Must not escape stale'; }
  const wrong = f.caches.get('ITEM0005')!;
  if (wrong.state === 'present') { wrong.item.key = 'OTHER001'; wrong.title = 'Must not escape mismatch'; }
  f.rows[6]!.seedWorkId = null; f.rows[6]!.history = { state: 'uninitialized' };
  const page = await f.create().read({ limit: 10 }, signal());
  assert.deepEqual(page.records.map(row => row.metadata.availability), ['current','missing','stale','corrupt','unavailable','mismatch','not-requested']);
  assert.ok(page.records.slice(1).every(row => row.metadata.title === null && row.metadata.doi === null));
  assert.equal(f.calls.cache, 6); assert.equal(JSON.stringify(page).includes('Must not escape'), false);
  assert.deepEqual(page.records[6]!.history, { state: 'uninitialized' });
});

test('only an exact cache target, seed and check timestamp can supply metadata', async () => {
  for (const mismatch of ['libraryID','seedWorkId','checkedAt']) {
    const f = fixture(1), cache = f.caches.get('ITEM0000')!; assert.equal(cache.state, 'present');
    if (cache.state !== 'present') throw new Error('Fixture');
    if (mismatch === 'libraryID') cache.item.libraryID = 2;
    if (mismatch === 'seedWorkId') cache.seedWorkId = 'W200';
    if (mismatch === 'checkedAt') cache.checkedAt = '2026-10-29T00:00:00.000Z';
    const page = await f.create().read({ limit: 2 }, signal());
    assert.equal(page.records[0]!.metadata.availability, mismatch === 'checkedAt' ? 'stale' : 'mismatch');
    assert.equal(page.records[0]!.metadata.title, null);
  }
});

test('a truly empty initialized source differs from corrupt, recovery-required and unavailable sources', async () => {
  const empty = fixture(0); assert.deepEqual((await empty.create().read({ limit: 2 }, signal())).records, []);
  for (const state of ['corrupt','recovery-required','initializing','unavailable'] as const) {
    const f = fixture(0); f.port.stamp = () => ({ state });
    await assert.rejects(f.create().read({ limit: 2 }, signal()), new RegExp(state === 'corrupt' ? 'SOURCE_CORRUPT' : state === 'recovery-required' ? 'SOURCE_RECOVERY_REQUIRED' : 'PROVIDER_UNAVAILABLE'));
    assert.equal(f.calls.rows, 0); assert.equal(f.calls.cache, 0);
  }
});

test('permission is checked before any source access and again after each awaited row or cache read', async () => {
  const denied = fixture(); denied.revoke(); await assert.rejects(denied.create().read({ limit: 2 }, signal()), /FORBIDDEN/);
  assert.deepEqual(denied.calls, { stamp: 0, rows: 0, cache: 0, maxLimit: 0, cacheBudget: 0 });
  for (const phase of ['rows','cache'] as const) {
    const f = fixture(), entered = deferred(), release = deferred(), original = f.port[phase].bind(f.port);
    if (phase === 'rows') f.port.rows = async (...args) => { entered.resolve(); await release.promise; return (original as TrackerFixturePort['rows'])(...args); };
    else f.port.cache = async (...args) => { entered.resolve(); await release.promise; return (original as TrackerFixturePort['cache'])(...args); };
    const pending = f.create().read({ limit: 2 }, signal()), rejected = assert.rejects(pending, /FORBIDDEN/);
    await entered.promise; f.revoke(); release.resolve(); await rejected;
    assert.equal(f.calls.cache, phase === 'rows' ? 0 : 1);
  }
});

test('each state, monitoring, cache or runtime revision change discards awaited data and rejects old continuation before reading', async () => {
  for (const field of ['stateRevision','monitoringRevision','cacheRevision','runtimeEpoch'] as const) {
    const f = fixture(), reader = f.create(), first = await reader.read({ limit: 2 }, signal());
    const cache = f.port.cache.bind(f.port), entered = deferred(), release = deferred();
    f.port.cache = async (...args) => { entered.resolve(); await release.promise; return cache(...args); };
    const pending = reader.read({ limit: 2 }, signal()), rejected = assert.rejects(pending, /STATE_CHANGED/); await entered.promise;
    if (field === 'runtimeEpoch') f.revision.runtimeEpoch = 'b'.repeat(32); else f.revision[field]++;
    release.resolve(); await rejected;
    const before = f.calls.rows;
    await assert.rejects(reader.read({ limit: 2, continuation: first.next! }, signal()), /STATE_CHANGED/);
    assert.equal(f.calls.rows, before);
  }
});

test('unload during a cache read cannot return a late successful page', async () => {
  const f = fixture(), cache = f.port.cache.bind(f.port);
  f.port.cache = async (...args) => { const value = await cache(...args); f.port.stamp = () => ({ state: 'unavailable' }); return value; };
  await assert.rejects(f.create().read({ limit: 2 }, signal()), /PROVIDER_UNAVAILABLE/);
});

test('invalid and scope-injecting queries are rejected without invoking the source', async () => {
  for (const query of [{ limit: 0 }, { limit: 51 }, { limit: 2, scope: 'all-libraries' },
    { limit: 2, continuation: { offset: 1, after: 'arbitrary', revision: {} } }]) {
    const f = fixture(); await assert.rejects(f.create().read(query as TrackerFixtureQuery, signal()), /INVALID_INPUT/);
    assert.equal(f.calls.stamp, 0); assert.equal(f.calls.rows, 0);
  }
});

test('malformed rows, raw object fields, invalid unread counts and unstable page ordering reject the entire result', async () => {
  for (const mutate of [
    (rows: TrackerFixtureRow[]) => { Object.assign(rows[0]!, { rawZoteroItem: {} }); },
    (rows: TrackerFixtureRow[]) => { if (rows[0]!.history.state === 'ready') rows[0]!.history.unreadCitations = 4; },
    (rows: TrackerFixtureRow[]) => { rows[0]!.seedWorkId = null; },
    (rows: TrackerFixtureRow[]) => { rows.reverse(); },
    (rows: TrackerFixtureRow[]) => { rows[1]!.item.key = rows[0]!.item.key; },
  ]) {
    const f = fixture(2); mutate(f.rows); await assert.rejects(f.create().read({ limit: 2 }, signal()), /INVALID_OUTPUT/);
  }
  const extra = fixture(1); extra.caches.set('ITEM0000', { state: 'missing', privatePath: 'not allowed' } as TrackerFixtureCache);
  await assert.rejects(extra.create().read({ limit: 2 }, signal()), /INVALID_OUTPUT/);
  const failed = fixture(1); failed.port.cache = async () => { throw new Error('private file path and content'); };
  await assert.rejects(failed.create().read({ limit: 2 }, signal()), error => error instanceof TrackerFixtureError && error.message === 'PROVIDER_FAILED');
});

test('cancellation and deadlines bound ignored provider tasks and observe their late rejection', async () => {
  for (const mode of ['cancel','timeout']) {
    const f = fixture(), entered = deferred(); let lateReject!: (error: Error) => void; let aborted = false;
    f.port.rows = async (_offset, _limit, signal) => {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true }); entered.resolve();
      return new Promise((_, reject) => { lateReject = reject; });
    };
    const controller = new AbortController(), pending = f.create({ timeoutMs: 30, maxBytes: 4000 }).read({ limit: 2 }, controller.signal);
    const rejected = assert.rejects(pending, new RegExp(mode === 'cancel' ? 'CANCELLED' : 'TIMEOUT'));
    await entered.promise; if (mode === 'cancel') controller.abort(); await rejected;
    assert.equal(aborted, true); lateReject(new Error('late private failure')); await new Promise(resolve => setImmediate(resolve));
  }
});

test('UTF-8 bytes are bounded and mutable queries and source projections cannot silently expand the requested page', async () => {
  const wide = fixture(1), cached = wide.caches.get('ITEM0000')!;
  if (cached.state === 'present') cached.title = '漢'.repeat(300);
  await assert.rejects(wide.create({ timeoutMs: 1000, maxBytes: 1000 }).read({ limit: 1 }, signal()), /RESULT_TOO_LARGE/);
  const f = fixture(2), entered = deferred(), release = deferred(), query = { limit: 1 };
  f.port.rows = async () => { entered.resolve(); await release.promise; return { rows: f.rows, hasMore: false }; };
  const pending = f.create().read(query, signal()), rejected = assert.rejects(pending, /INVALID_OUTPUT/);
  await entered.promise; query.limit = 2; release.resolve(); await rejected;
});

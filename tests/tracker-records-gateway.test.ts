import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackerGatewayFixture } from './tracker-gateway-fixture.js';
import { deferred } from './pairing-fixture.js';
import { TRACKER_FIXTURE_OWNER } from '../shared/tracker-registration-probe.sys.mjs';
import { trackerCapability, validateTrackerBinding, validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';
import { syntheticDescriptor } from '../shared/provider-contract.sys.mjs';

const signal = () => new AbortController().signal;
const tick = () => new Promise(resolve => setImmediate(resolve));
test('Tracker binding is strict, frozen, independent of synthetic.read and never inferred from legacy source grants', async () => {
  const f = await trackerGatewayFixture();
  try {
    assert.deepEqual(f.calls, { stamp: 0, rows: 0, cache: 0 });
    const binding = f.gateway.tracker.getBinding()!;
    assert.equal(binding.contractVersion, 3); assert.equal(binding.capabilities[0]!.id, 'tracker.records.read');
    assert.equal(Object.isFrozen(binding.capabilities[0]), true);
    f.gateway.grant('one', ['synthetic.alpha', 'citation-tracker']);
    await assert.rejects(f.gateway.tracker.query('one', 2), /FORBIDDEN/); assert.equal(f.calls.stamp, 0);
    assert.equal((await f.gateway.query('one', 'synthetic.alpha', 2)).data.length, 2);
    for (const bad of [{ ...binding, contractVersion: 2 }, { ...binding, owner: 'foreign' }, { ...binding, extra: true },
      { ...binding, capabilities: [{ ...trackerCapability, id: 'synthetic.read' }] }, { ...binding, capabilities: [trackerCapability, trackerCapability] },
      { ...binding, capabilities: [{ ...trackerCapability, outputSchema: 'future' }] }]) {
      assert.throws(() => validateTrackerBinding(bad), /INVALID_PROVIDER/);
      assert.throws(() => f.gateway.tracker.grant('one', bad as typeof binding), /INVALID_INPUT/);
    }
    f.approve(); assert.equal((await f.gateway.tracker.query('one', 2)).data.length, 2);
    f.gateway.grant('one', ['synthetic.alpha']);
    await assert.rejects(f.gateway.tracker.query('one'), /FORBIDDEN/);
    assert.equal((await f.gateway.query('one', 'synthetic.alpha')).data.length, 5);
    assert.throws(() => f.gateway.register({ ...syntheticDescriptor('citation-tracker', 'synthetic-test-owner'), revision: 1,
      getStatus: () => 'ready', read: async () => [] }), /UNSUPPORTED_CAPABILITY/);
  } finally { f.close(); }
});

test('reviewed record pages preserve identities/counts/coverage and expose only center opaque cursors', async () => {
  const f = await trackerGatewayFixture();
  try {
    f.approve(); const records = []; let cursor: string | undefined;
    do {
      const page = await f.gateway.tracker.query('one', 2, cursor); validateTrackerPage(page, 2);
      assert.equal(page.schema, 'tracker.records.page.v1'); assert.equal(page.capabilityId, 'tracker.records.read');
      assert.equal(page.coverage.basis, 'tracker-collected-records'); assert.equal(page.coverage.returned, page.data.length);
      records.push(...page.data); cursor = page.nextCursor;
      if (cursor) assert.match(cursor, /^[a-f0-9-]{36}$/);
      assert.doesNotMatch(JSON.stringify(page), /tracker.fixture|continuation|seenWorkIds|unreadWorkIds/);
    } while (cursor);
    assert.equal(records.length, 7); assert.equal(new Set(records.map(row => row.id)).size, 7);
    assert.equal(records[1]!.monitoring, 'none'); assert.equal(records[6]!.metadata.availability, 'not-requested');
    assert.deepEqual(records[0]!.history, f.port.syntheticOnly && { state: 'ready', knownCitations: 3, unreadCitations: 1, reportedTotal: 100,
      initializedAt: '2026-10-28T00:00:00.000Z', lastCheckedAt: '2026-10-30T00:00:00.000Z' });
  } finally { f.close(); }
});

test('opaque cursors bind client, limit, grant, four revisions, registration and expiry before source rows', async () => {
  let clock = Date.now(); const f = await trackerGatewayFixture({}, () => clock);
  try {
    f.approve(); f.approve('two');
    const first = await f.gateway.tracker.query('one', 2), count = f.calls.rows;
    await assert.rejects(f.gateway.tracker.query('two', 2, first.nextCursor), /CURSOR_EXPIRED/);
    await assert.rejects(f.gateway.tracker.query('one', 1, first.nextCursor), /CURSOR_EXPIRED/);
    assert.equal(f.calls.rows, count);
    for (const field of ['stateRevision','monitoringRevision','cacheRevision'] as const) {
      const page = await f.gateway.tracker.query('one', 2), rows = f.calls.rows; f.revision[field]++;
      await assert.rejects(f.gateway.tracker.query('one', 2, page.nextCursor), /CURSOR_EXPIRED/); assert.equal(f.calls.rows, rows);
    }
    const grantPage = await f.gateway.tracker.query('one', 2); f.approve();
    await assert.rejects(f.gateway.tracker.query('one', 2, grantPage.nextCursor), /CURSOR_EXPIRED/);
    const expired = await f.gateway.tracker.query('one', 2); clock += 300001;
    await assert.rejects(f.gateway.tracker.query('one', 2, expired.nextCursor), /CURSOR_EXPIRED/);
    const old = await f.gateway.tracker.query('one', 2); f.dispose();
    const dispose = f.gateway.tracker.register(f.provider, TRACKER_FIXTURE_OWNER); f.dispose();
    assert.equal((await f.gateway.tracker.query('one', 2)).data.length, 2);
    await assert.rejects(f.gateway.tracker.query('one', 2, old.nextCursor), /CURSOR_EXPIRED/); dispose();
  } finally { f.close(); }
});

test('revocation and source unload cancel promptly while ignored source tasks retain shared concurrency slots', async () => {
  for (const phase of ['revoke','unload'] as const) {
    const f = await trackerGatewayFixture({ maxActive: 1 }), entered = deferred(), release = deferred(); let received: AbortSignal | undefined;
    f.port.rows = async (_offset, _limit, sourceSignal) => { received = sourceSignal; entered.resolve(); await release.promise; return { rows: [], hasMore: false }; };
    try {
      f.gateway.grant('legacy', ['synthetic.alpha']); f.approve();
      const pending = f.gateway.tracker.query('one', 1), rejected = assert.rejects(pending, phase === 'revoke' ? /FORBIDDEN/ : /PROVIDER_UNAVAILABLE/);
      await entered.promise;
      if (phase === 'revoke') f.gateway.tracker.revoke('one'); else f.api.dispose();
      await rejected; assert.equal(received?.aborted, true);
      await assert.rejects(f.gateway.query('legacy', 'synthetic.alpha'), /BUSY/);
      release.resolve(); await tick(); assert.equal((await f.gateway.query('legacy', 'synthetic.alpha')).data.length, 5);
    } finally { release.resolve(); f.close(); }
  }
});

test('Tracker timeout also retains the shared slot until the real provider promise settles', { timeout: 2000 }, async () => {
  const f = await trackerGatewayFixture({ timeoutMs: 25, maxActive: 1 }), entered = deferred(), release = deferred();
  f.port.rows = async () => { entered.resolve(); await release.promise; return { rows: [], hasMore: false }; };
  try {
    f.gateway.grant('legacy', ['synthetic.alpha']); f.approve();
    const pending = f.gateway.tracker.query('one', 1), rejected = assert.rejects(pending, /TIMEOUT/);
    await entered.promise; await rejected; await assert.rejects(f.gateway.query('legacy', 'synthetic.alpha'), /BUSY/);
    release.resolve(); await tick(); assert.equal((await f.gateway.query('legacy', 'synthetic.alpha')).data.length, 5);
  } finally { release.resolve(); f.close(); }
});

test('global, client and provider budgets count Tracker reads together with legacy reads', async () => {
  for (const limits of [{ maxActive: 1 }, { maxClient: 1 }, { maxProvider: 1 }]) {
    const f = await trackerGatewayFixture(limits), entered = deferred(), release = deferred();
    f.port.rows = async () => { entered.resolve(); await release.promise; return { rows: [], hasMore: false }; };
    try {
      f.gateway.grant('one', ['synthetic.alpha']); f.approve(); f.approve('two');
      const first = f.gateway.tracker.query('one', 1); await entered.promise;
      if ('maxProvider' in limits) await assert.rejects(f.gateway.tracker.query('two', 1), /BUSY/);
      else await assert.rejects(f.gateway.query('one', 'synthetic.alpha'), /BUSY/);
      release.resolve(); await first;
    } finally { release.resolve(); f.close(); }
  }
});

test('legacy and Tracker cursors share the same per-client quota and expired reservations are reclaimed', async () => {
  let clock = Date.now(); const f = await trackerGatewayFixture({}, () => clock);
  try {
    f.gateway.grant('one', ['synthetic.alpha']); f.approve();
    for (let n = 0; n < 20; n++) await f.gateway.query('one', 'synthetic.alpha', 1);
    for (let n = 0; n < 12; n++) await f.gateway.tracker.query('one', 1);
    await assert.rejects(f.gateway.query('one', 'synthetic.alpha', 1), /CURSOR_LIMIT/);
    await assert.rejects(f.gateway.tracker.query('one', 1), /CURSOR_LIMIT/);
    clock += 300001; assert.ok((await f.gateway.tracker.query('one', 1)).nextCursor);
    assert.ok((await f.gateway.query('one', 'synthetic.alpha', 1)).nextCursor);
  } finally { f.close(); }
});

test('output byte failures release reserved cursors rather than silently truncating or exhausting quota', async () => {
  const f = await trackerGatewayFixture({ maxResultBytes: 350 });
  try { f.approve(); for (let n = 0; n < 34; n++) await assert.rejects(f.gateway.tracker.query('one', 1), /RESULT_TOO_LARGE/); }
  finally { f.close(); }
});

test('source corruption/recovery and unknown failures stay distinct from valid empty records', async () => {
  const f = await trackerGatewayFixture();
  try {
    f.approve();
    for (const state of ['corrupt','recovery-required','unavailable'] as const) {
      f.port.stamp = () => ({ state });
      await assert.rejects(f.gateway.tracker.query('one'), new RegExp(state === 'corrupt' ? 'SOURCE_CORRUPT' : state === 'recovery-required' ? 'SOURCE_RECOVERY_REQUIRED' : 'PROVIDER_UNAVAILABLE'));
    }
    assert.equal(f.calls.rows, 0);
    f.port.stamp = () => { throw new Error('private-diagnostic'); };
    await assert.rejects(f.gateway.tracker.query('one'), /^Error: PROVIDER_FAILED$/);
  } finally { f.close(); }
});

test('center rejects malformed source pages, extra raw fields, leaked stale text and descriptor changes', async () => {
  const f = await trackerGatewayFixture();
  try {
    f.dispose(); const read = f.provider.read;
    for (const mutate of [(page: any) => { page.records[0].rawBaseline = ['secret']; },
      (page: any) => { page.records[0].metadata = { availability: 'stale', title: 'must not escape', doi: null }; },
      (page: any) => { page.records[0].history = { ...page.records[0].history, unreadCitations: 100 }; },
      (page: any) => { page.next.after = 'wrong'; }, (page: any) => { page.extra = true; }]) {
      const provider = { ...f.provider, read: async (...args: Parameters<typeof read>) => { const page = await read(...args); mutate(page); return page; } };
      const dispose = f.gateway.tracker.register(provider, TRACKER_FIXTURE_OWNER); f.approve();
      await assert.rejects(f.gateway.tracker.query('one', 2), /INVALID_OUTPUT/); dispose();
    }
    const provider = { ...f.provider }; const dispose = f.gateway.tracker.register(provider, TRACKER_FIXTURE_OWNER); f.approve();
    provider.pluginVersion = '0.20.2'; const rows = f.calls.rows;
    await assert.rejects(f.gateway.tracker.query('one', 2), /STATE_CHANGED/); assert.equal(f.calls.rows, rows); dispose();
  } finally { f.close(); }
});

test('caller cancellation affects only its own Tracker read and legacy authorization changes revoke the new permission', async () => {
  const f = await trackerGatewayFixture(), entered = deferred(), release = deferred(); let calls = 0;
  const signals: AbortSignal[] = [];
  f.port.rows = async (_offset, _limit, sourceSignal) => { signals.push(sourceSignal); if (++calls === 2) entered.resolve(); await release.promise; return { rows: [], hasMore: false }; };
  try {
    f.approve('one'); f.approve('two'); const abort = new AbortController();
    const first = f.gateway.tracker.query('one', 1, undefined, abort.signal), rejected = assert.rejects(first, /CANCELLED/);
    const second = f.gateway.tracker.query('two', 1); await entered.promise; abort.abort(); await rejected;
    assert.equal(signals[0]!.aborted, true); assert.equal(signals[1]!.aborted, false); release.resolve(); await second;
    f.gateway.grant('two', ['synthetic.alpha']); await assert.rejects(f.gateway.tracker.query('two'), /FORBIDDEN/);
    assert.equal((await f.gateway.query('two', 'synthetic.alpha')).data.length, 5);
  } finally { release.resolve(); f.close(); }
});

test('accidental rejecting async revisions are observed and fail before source rows', async () => {
  const f = await trackerGatewayFixture();
  try {
    f.approve();
    f.port.stamp = (() => Promise.reject(new Error('private-async-state'))) as unknown as typeof f.port.stamp;
    await assert.rejects(f.gateway.tracker.query('one'), /INVALID_OUTPUT/); await tick(); assert.equal(f.calls.rows, 0);
    f.dispose(); const provider = { ...f.provider, revision: (() => Promise.reject(new Error('private-async-revision'))) as unknown as typeof f.provider.revision };
    f.gateway.tracker.register(provider, TRACKER_FIXTURE_OWNER);
    await assert.rejects(f.gateway.tracker.query('one'), /INVALID_OUTPUT/); await tick(); assert.equal(f.calls.rows, 0);
  } finally { f.close(); }
});

test('the global cursor pool is shared across clients and both capability families', async () => {
  const f = await trackerGatewayFixture();
  try {
    for (let client = 0; client < 4; client++) {
      const id = 'client-' + client; f.gateway.grant(id, ['synthetic.alpha']); f.approve(id);
      for (let n = 0; n < 20; n++) await f.gateway.query(id, 'synthetic.alpha', 1);
      for (let n = 0; n < 12; n++) await f.gateway.tracker.query(id, 1);
    }
    f.approve('fifth'); await assert.rejects(f.gateway.tracker.query('fifth', 1), /CURSOR_LIMIT/);
    f.gateway.tracker.revoke('client-0');
    for (let n = 0; n < 12; n++) assert.ok((await f.gateway.tracker.query('fifth', 1)).nextCursor);
    await assert.rejects(f.gateway.tracker.query('fifth', 1), /CURSOR_LIMIT/);
  } finally { f.close(); }
});

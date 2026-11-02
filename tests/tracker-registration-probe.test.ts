import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticTrackerAPI, SyntheticTrackerRegistrationProbe, TRACKER_FIXTURE_OWNER,
  type SyntheticTrackerInventory, type SyntheticTrackerBinding, type SyntheticTrackerAPI } from '../shared/tracker-registration-probe.sys.mjs';
import { TrackerFixtureError, type TrackerFixturePort } from '../shared/tracker-read-probe.sys.mjs';
import { deferred } from './pairing-fixture.js';

const runtime = { now: Date.now, schedule(callback: () => void, milliseconds: number) {
  const timer = setTimeout(callback, milliseconds); return () => clearTimeout(timer);
} };
const signal = () => new AbortController().signal;
const authorized = () => {};
function source(epoch = 'a'.repeat(32)) {
  const calls = { stamp: 0, rows: 0, cache: 0 };
  const port: TrackerFixturePort = { syntheticOnly: true,
    stamp() { calls.stamp++; return { state: 'ready', revision: { runtimeEpoch: epoch, stateRevision: 1, monitoringRevision: 1, cacheRevision: 1 } }; },
    async rows() { calls.rows++; return { rows: [], hasMore: false }; },
    async cache() { calls.cache++; return { state: 'missing' }; }
  };
  const api = createSyntheticTrackerAPI(port, epoch);
  return { calls, port, api, binding: { plugin: { id: TRACKER_FIXTURE_OWNER, version: '0.20.1', active: true, instance: {} }, api } satisfies SyntheticTrackerBinding };
}
function fixture(initial?: SyntheticTrackerBinding) {
  let binding = initial;
  let listeners = new Set<Parameters<SyntheticTrackerInventory['subscribe']>[0]>();
  let inspections = 0;
  const ids: string[] = [];
  const inventory: SyntheticTrackerInventory = { syntheticOnly: true,
    async inspect(id) { ids.push(id); inspections++; return binding ? { ...binding.plugin } : undefined; },
    peek() { return binding; },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }
  };
  const probe = new SyntheticTrackerRegistrationProbe(inventory, runtime);
  return { probe, inventory, ids, get inspections() { return inspections; }, get subscriptions() { return listeners.size; },
    set(value: SyntheticTrackerBinding | undefined) { binding = value; },
    notify(kind: 'ready' | 'changed' | 'invalidating' = 'ready', id = TRACKER_FIXTURE_OWNER, api = binding?.api) {
      for (const listener of [...listeners]) {
        if (kind === 'invalidating') { assert.ok(api); listener({ id, kind, api }); }
        else listener({ id, kind });
      }
    }
  };
}

test('source-first and center-first load orders register exactly once without reading business data', async t => {
  for (const sourceFirst of [true, false]) await t.test(String(sourceFirst), async () => {
    const s = source(), f = fixture(sourceFirst ? s.binding : undefined);
    try {
      f.probe.start(); await f.probe.whenIdle();
      if (!sourceFirst) { assert.equal(f.probe.status, 'absent'); f.set(s.binding); f.notify(); await f.probe.whenIdle(); }
      const registered = f.probe.current()!; assert.ok(registered);
      assert.equal(registered.owner, TRACKER_FIXTURE_OWNER); assert.equal(registered.generation, 1);
      assert.deepEqual(s.calls, { stamp: 0, rows: 0, cache: 0 });
      f.notify(); f.notify(); f.probe.start(); await f.probe.whenIdle();
      assert.equal(f.probe.current(), registered); assert.equal(f.subscriptions, 1);
      assert.ok(f.ids.every(id => id === TRACKER_FIXTURE_OWNER));
      assert.deepEqual((await registered.read({ limit: 1 }, signal(), authorized)).records, []);
    } finally { f.probe.stop(); }
    assert.equal(f.subscriptions, 0);
  });
});

test('subscription precedes initial inspection, including synchronous ready notifications', async () => {
  const s = source(), f = fixture(); let subscribed = false;
  const original = f.inventory.subscribe;
  f.inventory.subscribe = listener => { subscribed = true; const remove = original(listener); f.set(s.binding); listener({ id: TRACKER_FIXTURE_OWNER, kind: 'ready' }); return remove; };
  const inspect = f.inventory.inspect;
  f.inventory.inspect = (...args) => { assert.equal(subscribed, true); return inspect(...args); };
  try { f.probe.start(); await f.probe.whenIdle(); assert.equal(f.probe.current()?.generation, 1); }
  finally { f.probe.stop(); }
});

test('foreign, inactive, unsupported plugin and API declarations never register or touch the source', async () => {
  const mutations: Array<(binding: SyntheticTrackerBinding) => void> = [
    b => { b.plugin.id = 'foreign@owner'; }, b => { b.plugin.active = false; }, b => { b.plugin.version = '0.20.2'; },
    b => { b.api = { ...b.api, contract: 'future' }; },
    b => { b.api = { ...b.api, capabilities: ['synthetic.read'] }; },
    b => { b.api = { ...b.api, capabilities: [...b.api.capabilities, 'tracker.write'] }; },
    b => { b.api = { ...b.api, syntheticOnly: false } as unknown as SyntheticTrackerAPI; },
    b => { b.api = { ...b.api, runtimeEpoch: 'not-an-epoch' }; }, b => { (b.api as ReturnType<typeof createSyntheticTrackerAPI>).dispose(); }
  ];
  for (const mutate of mutations) {
    const s = source(); mutate(s.binding); const f = fixture(s.binding);
    try { f.probe.start(); await f.probe.whenIdle(); assert.equal(f.probe.current(), undefined); assert.equal(f.probe.status, 'incompatible');
      assert.deepEqual(s.calls, { stamp: 0, rows: 0, cache: 0 }); }
    finally { f.probe.stop(); }
  }
});

test('descriptor and API identity are rechecked after asynchronous inspection', async () => {
  for (const phase of [1, 2]) for (const replacement of ['instance', 'api', 'version', 'active'] as const) {
    const s = source(), f = fixture(s.binding), entered = deferred(), release = deferred(); let calls = 0;
    const original = f.inventory.inspect;
    f.inventory.inspect = async (...args) => { const result = await original(...args); if (++calls === phase) { entered.resolve(); await release.promise; } return result; };
    try {
      f.probe.start(); await entered.promise;
      const next: SyntheticTrackerBinding = { ...s.binding, plugin: { ...s.binding.plugin } };
      if (replacement === 'instance') next.plugin.instance = {};
      if (replacement === 'api') next.api = source('b'.repeat(32)).api;
      if (replacement === 'version') next.plugin.version = '0.20.2';
      if (replacement === 'active') next.plugin.active = false;
      f.set(next); release.resolve(); await f.probe.whenIdle();
      // A replacement before API acquisition is allowed only when the first
      // inspected instance still matches. No stale first-instance registration.
      if (phase === 1 && replacement === 'api') assert.equal(f.probe.current()?.runtimeEpoch, 'b'.repeat(32));
      else assert.equal(f.probe.current(), undefined);
      assert.equal(s.calls.rows, 0);
    } finally { release.resolve(); f.probe.stop(); }
  }
});

test('new notification overtakes blocked discovery and late completion cannot overwrite its registration', async () => {
  const old = source(), next = source('b'.repeat(32)), f = fixture(old.binding), entered = deferred(), release = deferred(); let calls = 0;
  const original = f.inventory.inspect;
  f.inventory.inspect = async (...args) => { const value = await original(...args); if (++calls === 1) { entered.resolve(); await release.promise; } return value; };
  try {
    f.probe.start(); await entered.promise; f.set(next.binding); f.notify('changed'); await f.probe.whenIdle();
    const current = f.probe.current(); assert.equal(current?.runtimeEpoch, 'b'.repeat(32));
    release.resolve(); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.probe.current(), current);
  } finally { release.resolve(); f.probe.stop(); }
});

test('stop cancels ignored discovery promises, detaches notifications and prevents late registration', async () => {
  for (const phase of [1, 2]) {
    const s = source(), f = fixture(s.binding), entered = deferred(), release = deferred(); let calls = 0;
    const original = f.inventory.inspect;
    f.inventory.inspect = async (...args) => { const result = await original(...args); if (++calls === phase) { entered.resolve(); await release.promise; } return result; };
    f.probe.start(); await entered.promise; f.probe.stop(); await f.probe.whenIdle();
    assert.equal(f.probe.status, 'stopped'); assert.equal(f.subscriptions, 0);
    release.resolve(); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.probe.current(), undefined);
    assert.equal(s.calls.rows, 0);
  }
});

test('source disposal and invalidating events revoke synchronously before asynchronous shutdown cleanup', async () => {
  for (const mode of ['dispose', 'event'] as const) {
    const s = source(), f = fixture(s.binding);
    try {
      f.probe.start(); await f.probe.whenIdle(); const old = f.probe.current()!;
      if (mode === 'dispose') s.api.dispose(); else f.notify('invalidating');
      assert.equal(f.probe.current(), undefined);
      assert.notEqual(f.probe.status, 'registered');
      await assert.rejects(old.read({ limit: 1 }, signal(), authorized), /PROVIDER_UNAVAILABLE/);
      f.notify(); await f.probe.whenIdle(); assert.equal(f.probe.current(), undefined);
      const next = source('b'.repeat(32)); f.set(next.binding); f.notify(); await f.probe.whenIdle();
      const current = f.probe.current()!; assert.ok(current); assert.equal(current.generation, 2);
      old.dispose(); s.api.dispose(); f.notify('invalidating', TRACKER_FIXTURE_OWNER, s.api); await f.probe.whenIdle();
      assert.equal(f.probe.current(), current);
      assert.equal(s.calls.rows, 0);
    } finally { f.probe.stop(); }
  }
});

test('pending source disposal and invalidation cannot resurrect the same API handle', async () => {
  for (const mode of ['dispose', 'event'] as const) {
    const s = source(), f = fixture(s.binding), entered = deferred(), release = deferred(); let calls = 0;
    const original = f.inventory.inspect;
    f.inventory.inspect = async (...args) => { const result = await original(...args); if (++calls === 2) { entered.resolve(); await release.promise; } return result; };
    try {
      f.probe.start(); await entered.promise;
      if (mode === 'dispose') s.api.dispose(); else { f.set(undefined); f.notify('invalidating', TRACKER_FIXTURE_OWNER, s.api); }
      await f.probe.whenIdle(); release.resolve(); f.set(s.binding); f.notify(); await f.probe.whenIdle();
      assert.equal(f.probe.current(), undefined);
    } finally { release.resolve(); f.probe.stop(); }
  }
});

test('unload cancels an in-flight read immediately and discards late provider results', async () => {
  const s = source(), f = fixture(s.binding), entered = deferred(), release = deferred(); let received: AbortSignal | undefined;
  s.port.rows = async (_offset, _limit, readSignal) => { received = readSignal; entered.resolve(); await release.promise; throw new Error('late private failure'); };
  try {
    f.probe.start(); await f.probe.whenIdle();
    const pending = f.probe.current()!.read({ limit: 1 }, signal(), authorized), rejected = assert.rejects(pending, /CANCELLED/);
    await entered.promise; s.api.dispose(); assert.equal(received?.aborted, true); await rejected;
    release.resolve(); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.probe.current(), undefined);
  } finally { release.resolve(); f.probe.stop(); }
});

test('per-request authorization is mandatory and is checked again after awaited reads', async () => {
  const s = source(), f = fixture(s.binding);
  try {
    f.probe.start(); await f.probe.whenIdle();
    await assert.rejects(f.probe.current()!.read({ limit: 1 }, signal(), () => { throw new TrackerFixtureError('FORBIDDEN'); }), /FORBIDDEN/);
    assert.deepEqual(s.calls, { stamp: 0, rows: 0, cache: 0 });
    const entered = deferred(), release = deferred(); let allowed = true;
    s.port.rows = async () => { entered.resolve(); await release.promise; return { rows: [], hasMore: false }; };
    const read = f.probe.current()!.read({ limit: 1 }, signal(), () => { if (!allowed) throw new TrackerFixtureError('FORBIDDEN'); });
    const rejected = assert.rejects(read, /FORBIDDEN/); await entered.promise; allowed = false; release.resolve(); await rejected;
  } finally { f.probe.stop(); }
});

test('missing notifications still fail closed on identity changes before and after awaited reads', async () => {
  const s = source(), f = fixture(s.binding), entered = deferred(), release = deferred();
  s.port.rows = async () => { entered.resolve(); await release.promise; return { rows: [], hasMore: false }; };
  try {
    f.probe.start(); await f.probe.whenIdle(); const old = f.probe.current()!;
    const read = old.read({ limit: 1 }, signal(), authorized), rejected = assert.rejects(read, /CANCELLED/);
    await entered.promise; f.set(source('b'.repeat(32)).binding); release.resolve(); await rejected;
    assert.equal(f.probe.current(), undefined);
    await assert.rejects(old.read({ limit: 1 }, signal(), authorized), /PROVIDER_UNAVAILABLE/);
  } finally { release.resolve(); f.probe.stop(); }
});

test('source epoch must match its API handle before rows are read', async () => {
  const s = source(), f = fixture({ ...s.binding, api: createSyntheticTrackerAPI(s.port, 'b'.repeat(32)) });
  try {
    f.probe.start(); await f.probe.whenIdle();
    await assert.rejects(f.probe.current()!.read({ limit: 1 }, signal(), authorized), /PROVIDER_UNAVAILABLE/); assert.equal(s.calls.rows, 0);
  } finally { f.probe.stop(); }
});

test('inspection errors, bounded discovery timeout, and subscription errors leave no registration', async () => {
  const s = source();
  for (const mode of ['error', 'timeout', 'subscription'] as const) {
    const f = fixture(s.binding); let timeout: (() => void) | undefined;
    const probe = new SyntheticTrackerRegistrationProbe(f.inventory, { ...runtime, schedule(callback) { timeout = callback; return () => {}; } });
    if (mode === 'error') f.inventory.inspect = async () => { throw new Error('private failure'); };
    if (mode === 'timeout') f.inventory.inspect = () => new Promise(() => {});
    if (mode === 'subscription') f.inventory.subscribe = () => { throw new Error('private subscription failure'); };
    try {
      probe.start(); if (mode === 'timeout') timeout!(); await probe.whenIdle();
      assert.equal(probe.status, 'unavailable'); assert.equal(probe.current(), undefined);
    } finally { probe.stop(); }
  }
});

test('unrelated plugin events do no discovery and center restart does not revive old leases', async () => {
  const s = source(), f = fixture(s.binding);
  try {
    f.probe.start(); await f.probe.whenIdle(); const old = f.probe.current()!, count = f.inspections;
    f.notify('invalidating', 'other@plugin'); await f.probe.whenIdle(); assert.equal(f.inspections, count); assert.equal(f.probe.current(), old);
    f.probe.stop(); f.probe.stop(); f.probe.start(); await f.probe.whenIdle(); const next = f.probe.current()!;
    assert.equal(next.generation, 2); old.dispose(); assert.equal(f.probe.current(), next);
    await assert.rejects(old.read({ limit: 1 }, signal(), authorized), /PROVIDER_UNAVAILABLE/);
  } finally { f.probe.stop(); }
});

test('stale subscription callbacks after restart cannot invalidate the new lifecycle', async () => {
  const s = source(), f = fixture(s.binding);
  let saved: Parameters<SyntheticTrackerInventory['subscribe']>[0] | undefined;
  const subscribe = f.inventory.subscribe;
  f.inventory.subscribe = listener => { saved ??= listener; return subscribe(listener); };
  try {
    f.probe.start(); await f.probe.whenIdle(); f.probe.stop(); f.probe.start(); await f.probe.whenIdle();
    const current = f.probe.current(); saved!({ id: TRACKER_FIXTURE_OWNER, kind: 'invalidating', api: s.api });
    await f.probe.whenIdle(); assert.equal(f.probe.current(), current);
  } finally { f.probe.stop(); }
});

test('reentrant stop during subscription detaches its returned listener and does no discovery', async () => {
  const s = source(), f = fixture(s.binding); const subscribe = f.inventory.subscribe;
  f.inventory.subscribe = listener => { const remove = subscribe(listener); f.probe.stop(); return remove; };
  f.probe.start(); await f.probe.whenIdle();
  assert.equal(f.probe.status, 'stopped'); assert.equal(f.subscriptions, 0); assert.equal(f.inspections, 0);
});

test('continuations belong to exactly one registration and cannot be copied, edited or reused after restart', async () => {
  const s = source(), f = fixture(s.binding);
  s.port.rows = async (offset, limit) => { s.calls.rows++; return { rows: Array.from({ length: Math.min(limit, 2 - offset) }, (_, n) => ({
    item: { libraryID: 1, key: 'ITEM000' + (offset + n) }, seedWorkId: null, monitoring: 'direct', history: { state: 'uninitialized' }
  })), hasMore: offset + limit < 2 }; };
  try {
    f.probe.start(); await f.probe.whenIdle(); const old = f.probe.current()!;
    const page = await old.read({ limit: 1 }, signal(), authorized), cursor = page.next!;
    assert.ok(cursor); await old.read({ limit: 1, continuation: cursor }, signal(), authorized);
    let rows = s.calls.rows;
    await assert.rejects(old.read({ limit: 1, continuation: { ...cursor } }, signal(), authorized), /STATE_CHANGED/);
    cursor.offset++; await assert.rejects(old.read({ limit: 1, continuation: cursor }, signal(), authorized), /STATE_CHANGED/); cursor.offset--;
    assert.equal(s.calls.rows, rows);
    f.probe.stop(); f.probe.start(); await f.probe.whenIdle(); rows = s.calls.rows;
    await assert.rejects(f.probe.current()!.read({ limit: 1, continuation: cursor }, signal(), authorized), /STATE_CHANGED/);
    assert.equal(s.calls.rows, rows);
  } finally { f.probe.stop(); }
});

test('a reentrant stop from a cancelled source cannot schedule or publish a replacement', async () => {
  const s = source(), f = fixture(s.binding), entered = deferred();
  s.port.rows = async (_offset, _limit, readSignal) => {
    readSignal.addEventListener('abort', () => f.probe.stop(), { once: true }); entered.resolve();
    return new Promise(() => {});
  };
  try {
    f.probe.start(); await f.probe.whenIdle();
    const pending = f.probe.current()!.read({ limit: 1 }, signal(), authorized), rejected = assert.rejects(pending, /CANCELLED/);
    await entered.promise; f.set(source('b'.repeat(32)).binding); f.notify('changed'); await rejected; await f.probe.whenIdle();
    assert.equal(f.probe.current(), undefined); assert.equal(f.probe.status, 'stopped'); assert.equal(f.subscriptions, 0);
  } finally { f.probe.stop(); }
});

test('a reentrant notification during final binding verification cannot publish the superseded API', async () => {
  const s = source(), next = source('b'.repeat(32)), f = fixture(s.binding); let calls = 0;
  const peek = f.inventory.peek;
  f.inventory.peek = () => {
    const snapshot = peek();
    if (++calls === 2) { f.set(next.binding); f.notify('changed'); }
    return snapshot;
  };
  try {
    f.probe.start(); await f.probe.whenIdle();
    assert.equal(f.probe.current()?.runtimeEpoch, 'b'.repeat(32)); assert.equal(f.probe.current()?.generation, 1);
  } finally { f.probe.stop(); }
});

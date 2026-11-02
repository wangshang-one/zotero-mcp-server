import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NativeSyntheticTrackerInventory, publishNativeSyntheticTracker, TRACKER_FIXTURE_TOPIC,
  type NativeAddonManager, type NativeTrackerObservers, type NativeTrackerInstance } from '../shared/tracker-native-inventory.sys.mjs';
import { createSyntheticTrackerAPI, SyntheticTrackerRegistrationProbe, TRACKER_FIXTURE_OWNER } from '../shared/tracker-registration-probe.sys.mjs';
import type { TrackerFixturePort } from '../shared/tracker-read-probe.sys.mjs';
import { deferred } from './pairing-fixture.js';

const runtime = { now: Date.now, schedule(callback: () => void, ms: number) { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); } };
const signal = () => new AbortController().signal;
function fixture() {
  const record = { id: TRACKER_FIXTURE_OWNER, version: '0.20.1', isActive: true };
  const instance: NativeTrackerInstance = { data: { alive: true, initialized: true, config: { addonID: TRACKER_FIXTURE_OWNER } }, api: {} };
  let current: NativeTrackerInstance | undefined = instance;
  const port: TrackerFixturePort = { syntheticOnly: true,
    stamp: () => ({ state: 'ready', revision: { runtimeEpoch: 'a'.repeat(32), stateRevision: 0, monitoringRevision: 0, cacheRevision: 0 } }),
    rows: async () => ({ rows: [], hasMore: false }), cache: async () => ({ state: 'missing' }) };
  let addonListener: Parameters<NativeAddonManager['addAddonListener']>[0] | undefined;
  let observer: Parameters<NativeTrackerObservers['addObserver']>[0] | undefined;
  let calls = 0;
  const manager: NativeAddonManager = { async getAddonByID(id) { calls++; assert.equal(id, TRACKER_FIXTURE_OWNER); return record; },
    addAddonListener(value) { addonListener = value; }, removeAddonListener(value) { if (addonListener === value) addonListener = undefined; } };
  const observers: NativeTrackerObservers = { addObserver(value, topic) { assert.equal(topic, TRACKER_FIXTURE_TOPIC); observer = value; },
    removeObserver(value) { if (observer === value) observer = undefined; }, notifyObservers(subject, topic, data) { observer?.observe(subject, topic, data); } };
  const inventory = new NativeSyntheticTrackerInventory(manager, observers, () => current);
  const probe = new SyntheticTrackerRegistrationProbe(inventory, runtime);
  const api = createSyntheticTrackerAPI(port, 'a'.repeat(32));
  return { record, instance, api, inventory, manager, observers, probe, port,
    setInstance(value: NativeTrackerInstance | undefined) { current = value; }, get calls() { return calls; },
    get addonListener() { return addonListener; }, get observer() { return observer; },
    publish() { return publishNativeSyntheticTracker(instance, api, observers); } };
}

test('native adapter supports both publication orders, fixed lookup and duplicate readiness', async () => {
  for (const first of [true, false]) {
    const f = fixture(); let dispose: (() => void) | undefined;
    try {
      if (first) dispose = f.publish(); f.probe.start(); await f.probe.whenIdle();
      if (!first) { assert.equal(f.probe.current(), undefined); dispose = f.publish(); await f.probe.whenIdle(); }
      const lease = f.probe.current(); assert.ok(lease); assert.equal(lease.generation, 1);
      f.observers.notifyObservers({}, TRACKER_FIXTURE_TOPIC, 'ready'); await f.probe.whenIdle(); assert.equal(f.probe.current(), lease);
      assert.deepEqual((await lease.read({ limit: 1 }, signal(), () => {})).records, []);
      assert.ok(f.calls >= 2);
    } finally { dispose?.(); f.probe.stop(); }
    assert.equal(f.addonListener, undefined); assert.equal(f.observer, undefined);
  }
});

test('unverified global, inactive native record, wrong owner or version cannot register', async () => {
  for (const change of [(f: ReturnType<typeof fixture>) => { f.record.id = 'foreign'; },
    (f: ReturnType<typeof fixture>) => { f.record.isActive = false; },
    (f: ReturnType<typeof fixture>) => { f.record.version = '0.20.2'; },
    (f: ReturnType<typeof fixture>) => { f.instance.data.config.addonID = 'foreign'; },
    (f: ReturnType<typeof fixture>) => { f.instance.data.initialized = false; }]) {
    const f = fixture(); const dispose = f.publish(); change(f);
    try { f.probe.start(); await f.probe.whenIdle(); assert.equal(f.probe.current(), undefined); }
    finally { dispose(); f.probe.stop(); }
  }
});

test('native disabling immediately retires API even while native active and shutdown cleanup are delayed', async () => {
  const f = fixture(), dispose = f.publish();
  try {
    f.probe.start(); await f.probe.whenIdle(); const old = f.probe.current()!;
    f.addonListener!.onDisabling!(f.record); assert.equal(f.probe.current(), undefined);
    await f.probe.whenIdle(); assert.equal(f.record.isActive, true); assert.equal(f.probe.current(), undefined);
    await assert.rejects(old.read({ limit: 1 }, signal(), () => {}), /PROVIDER_UNAVAILABLE/);
    dispose(); f.record.isActive = false; f.addonListener!.onDisabled!(f.record); await f.probe.whenIdle();
    assert.equal(f.probe.current(), undefined);
  } finally { dispose(); f.probe.stop(); }
});

test('native retirement before discovery completes blocks late lookups and a ready event cannot bypass it', async () => {
  const f = fixture(), dispose = f.publish(), entered = deferred(), release = deferred();
  f.manager.getAddonByID = async () => { entered.resolve(); await release.promise; return f.record; };
  try {
    f.probe.start(); await entered.promise; f.addonListener!.onDisabling!(f.record);
    f.observers.notifyObservers({}, TRACKER_FIXTURE_TOPIC, 'ready'); await f.probe.whenIdle();
    release.resolve(); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.probe.current(), undefined);
  } finally { release.resolve(); dispose(); f.probe.stop(); }
});

test('old source notification and old publisher cleanup cannot remove a successor API', async () => {
  const f = fixture(), dispose = f.publish();
  try {
    f.probe.start(); await f.probe.whenIdle(); const old = f.probe.current()!; dispose();
    const nextAPI = createSyntheticTrackerAPI(f.port, 'a'.repeat(32));
    const next: NativeTrackerInstance = { data: { ...f.instance.data }, api: {} }; f.setInstance(next);
    const removeNext = publishNativeSyntheticTracker(next, nextAPI, f.observers);
    await f.probe.whenIdle(); const current = f.probe.current()!; assert.equal(current.generation, 2);
    f.observers.notifyObservers({ wrappedJSObject: { instance: f.instance, api: f.api } }, TRACKER_FIXTURE_TOPIC, 'invalidating');
    dispose(); old.dispose(); assert.equal(f.probe.current(), current); assert.equal(next.api.mcpSyntheticRead, nextAPI); removeNext();
  } finally { dispose(); f.probe.stop(); }
});

test('synchronous peek checks native liveness and current instance/API identity without extra lookups', async () => {
  for (const phase of ['active', 'instance', 'api', 'alive', 'version'] as const) {
    const f = fixture(), dispose = f.publish();
    try {
      f.probe.start(); await f.probe.whenIdle(); const old = f.probe.current()!, calls = f.calls;
      if (phase === 'active') f.record.isActive = false;
      if (phase === 'instance') f.setInstance({ ...f.instance });
      if (phase === 'api') f.instance.api.mcpSyntheticRead = createSyntheticTrackerAPI(f.port, 'a'.repeat(32));
      if (phase === 'alive') f.instance.data.alive = false;
      if (phase === 'version') f.record.version = '0.20.2';
      await assert.rejects(old.read({ limit: 1 }, signal(), () => {}), /PROVIDER_UNAVAILABLE/); assert.equal(f.calls, calls);
    } finally { dispose(); f.probe.stop(); }
  }
});

test('partial observer subscription failure removes manager listener and contains lookup failures', async () => {
  const f = fixture(), dispose = f.publish();
  f.observers.addObserver = () => { throw new Error('observer failed'); };
  try { f.probe.start(); await f.probe.whenIdle(); assert.equal(f.probe.current(), undefined); assert.equal(f.addonListener, undefined); }
  finally { dispose(); f.probe.stop(); }
});

test('publication rollback and cleanup are one-way and idempotent', () => {
  const f = fixture(); f.observers.notifyObservers = () => { throw new Error('notification failed'); };
  assert.throws(() => f.publish(), /notification failed/); assert.equal(f.instance.api.mcpSyntheticRead, undefined); assert.equal(f.api.disposed, true);
  assert.throws(() => f.publish(), /INVALID_INPUT/);
});

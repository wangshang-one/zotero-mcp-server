import { Gateway } from '../src/gateway.js';
import { fixture as synthetic } from '../src/synthetic.js';
import { createSyntheticTrackerAPI, SyntheticTrackerRegistrationProbe, TRACKER_FIXTURE_OWNER } from '../shared/tracker-registration-probe.sys.mjs';
import { trackerRecordsProvider } from '../shared/tracker-records-provider.sys.mjs';
import type { TrackerFixturePort, TrackerFixtureRow } from '../shared/tracker-read-probe.sys.mjs';

export async function trackerGatewayFixture(limits: SyntheticBridge.Limits = {}, now = Date.now) {
  const gateway = new Gateway(now, limits);
  gateway.register(synthetic('synthetic.alpha'));
  const revision = { runtimeEpoch: 'a'.repeat(32), stateRevision: 1, monitoringRevision: 1, cacheRevision: 1 };
  const calls = { stamp: 0, rows: 0, cache: 0 };
  const rows: TrackerFixtureRow[] = Array.from({ length: 7 }, (_, i) => ({ item: { libraryID: 1, key: 'ITEM000' + i },
    seedWorkId: i === 6 ? null : 'W100', monitoring: i === 1 ? 'none' : 'direct', history: i === 6 ? { state: 'uninitialized' } : {
      state: 'ready', knownCitations: 3, unreadCitations: 1, reportedTotal: 100, initializedAt: '2026-10-28T00:00:00.000Z', lastCheckedAt: '2026-10-30T00:00:00.000Z' } }));
  const port: TrackerFixturePort = { syntheticOnly: true,
    stamp() { calls.stamp++; return { state: 'ready', revision }; },
    async rows(offset, limit) { calls.rows++; return { rows: rows.slice(offset, offset + limit), hasMore: offset + limit < rows.length }; },
    async cache(row) { calls.cache++; return { state: 'present', item: { ...row.item }, seedWorkId: 'W100', checkedAt: '2026-10-30T00:00:00.000Z', title: 'Generated metadata', doi: null }; }
  };
  const api = createSyntheticTrackerAPI(port, revision.runtimeEpoch);
  const binding = { plugin: { id: TRACKER_FIXTURE_OWNER, active: true, version: '0.20.1', instance: {} }, api };
  const probe = new SyntheticTrackerRegistrationProbe({ syntheticOnly: true, async inspect() { return binding.plugin; }, peek: () => binding, subscribe: () => () => {} },
    { now: Date.now, schedule(callback, ms) { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); } });
  probe.start(); await probe.whenIdle();
  const lease = probe.current()!;
  const provider = trackerRecordsProvider(lease);
  const dispose = gateway.tracker.register(provider, TRACKER_FIXTURE_OWNER);
  return { gateway, revision, calls, port, api, probe, lease, provider, dispose,
    approve(client = 'one') { gateway.tracker.grant(client, gateway.tracker.getBinding()!); },
    close() { gateway.close(); probe.stop(); api.dispose(); }
  };
}

/** Explicit generated-lease adapter; cannot accept a raw Zotero instance. */
import { BridgeError } from './gateway-error.sys.mjs';
import { TrackerFixtureError } from './tracker-read-probe.sys.mjs';
import { TRACKER_FIXTURE_OWNER, type SyntheticTrackerRegistration } from './tracker-registration-probe.sys.mjs';
import { trackerCapability, trackerProviderId, type TrackerProvider } from './tracker-records-contract.sys.mjs';
export function trackerRecordsProvider(lease: SyntheticTrackerRegistration): TrackerProvider {
  if (lease.owner !== TRACKER_FIXTURE_OWNER) throw new BridgeError('OWNER_MISMATCH');
  return Object.freeze({ id: trackerProviderId, owner: TRACKER_FIXTURE_OWNER, pluginVersion: lease.pluginVersion, contractVersion: 3,
    capabilities: Object.freeze([trackerCapability]), syntheticOnly: true,
    revision: () => lease.revision(), onDispose: (listener: () => void) => lease.onDispose(listener),
    read: (query, signal, _context, assertAuthorized) => lease.read(query, signal, () => {
      try { assertAuthorized(); }
      catch (error) {
        if (error instanceof BridgeError && ['FORBIDDEN','STATE_CHANGED','PROVIDER_UNAVAILABLE'].includes(error.code))
          throw new TrackerFixtureError(error.code as 'FORBIDDEN' | 'STATE_CHANGED' | 'PROVIDER_UNAVAILABLE');
        throw new TrackerFixtureError('PROVIDER_FAILED');
      }
    }, true)
  } satisfies TrackerProvider);
}

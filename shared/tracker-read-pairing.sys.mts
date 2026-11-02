/** Explicit contract-4 authority. Old approvals/configurations are never migrated. */
import { VersionedPairingAuthority, validateBoundPairingSnapshot, type PairingRules, type PairingRuntime, type BoundPairingStore } from './pairing-core.sys.mjs';
import { trackerReadBinding, validateTrackerReadBinding, type TrackerReadBinding } from './tracker-read-contract.sys.mjs';
import { trackerReadBridgeIdentity } from './bridge-protocol.sys.mjs';
import type { Gateway } from './gateway-core.sys.mjs';
type Source = 'citation-tracker';
const rules: PairingRules<Source, TrackerReadBinding, 4> = Object.freeze({ schemaVersion: 4, defaultSources: Object.freeze([] as Source[]),
  sources(value: unknown, allowEmpty = false): value is Source[] { return Array.isArray(value) && (allowEmpty || value.length > 0) && value.length <= 1 && value.every(source => source === 'citation-tracker'); },
  binding: validateTrackerReadBinding, sameBinding(a: TrackerReadBinding, b: TrackerReadBinding) { validateTrackerReadBinding(a); validateTrackerReadBinding(b); return true; }, identity: trackerReadBridgeIdentity });
export function validateTrackerReadPairingSnapshot(value: unknown, instanceId: string) { return validateBoundPairingSnapshot(value, instanceId, rules); }
export class TrackerReadPairingAuthority extends VersionedPairingAuthority<Source, TrackerReadBinding, 4> {
  private readonly retire: () => void;
  constructor(instanceId: string, runtime: PairingRuntime, store: BoundPairingStore<Source, TrackerReadBinding, 4>, gateway: Gateway) {
    let retired = false;
    super(instanceId, runtime, store, (client, sources, bindings) => {
      if (retired) { gateway.trackerRead.revoke(client); return; }
      gateway.grant(client, [], []);
      if (sources.includes('citation-tracker') && bindings.length === 1) gateway.trackerRead.grant(client, bindings[0]);
    }, source => source === trackerReadBinding.providerId ? gateway.trackerRead.getBinding() : undefined, rules);
    this.retire = () => { retired = true; };
  }
  override close(): Promise<void> { this.retire(); return super.close(); }
}

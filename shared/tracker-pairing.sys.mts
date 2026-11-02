/** Generated-data pairing v3. Never selected by the existing host or CLI. */
import { VersionedPairingAuthority, validateBoundPairingSnapshot, type Source, type BoundSnapshot,
  type BoundPairingStore, type PairingRules, type PairingRuntime } from './pairing-core.sys.mjs';
import { validateProviderBinding, sameBinding } from './provider-contract.sys.mjs';
import { trackerProviderId, validateTrackerBinding, type TrackerBinding } from './tracker-records-contract.sys.mjs';
import { trackerBridgeIdentity } from './bridge-protocol.sys.mjs';
import type { Gateway } from './gateway-core.sys.mjs';

export type TrackerPairingSource = Source | typeof trackerProviderId;
export type TrackerPairingBinding = SyntheticBridge.ProviderBinding | TrackerBinding;
export type TrackerPairingSnapshot = BoundSnapshot<TrackerPairingSource, TrackerPairingBinding, 3>;
export type TrackerPairingStore = BoundPairingStore<TrackerPairingSource, TrackerPairingBinding, 3>;
function binding(value: unknown): TrackerPairingBinding {
  if (value && typeof value === 'object' && (value as { providerId?: unknown }).providerId === trackerProviderId) return validateTrackerBinding(value);
  const checked = validateProviderBinding(value);
  if (checked.providerId !== 'synthetic.alpha' && checked.providerId !== 'synthetic.beta') throw new Error('INVALID_PROVIDER');
  return checked;
}
const rules: PairingRules<TrackerPairingSource, TrackerPairingBinding, 3> = Object.freeze({
  schemaVersion: 3, defaultSources: Object.freeze([] as TrackerPairingSource[]),
  sources(value: unknown, allowEmpty = false): value is TrackerPairingSource[] {
    return Array.isArray(value) && (allowEmpty || value.length > 0) && value.length <= 3 && new Set(value).size === value.length &&
      value.every(source => source === 'synthetic.alpha' || source === 'synthetic.beta' || source === trackerProviderId);
  },
  binding,
  sameBinding(first: TrackerPairingBinding, second: TrackerPairingBinding) {
    const a = binding(first), b = binding(second);
    return a.contractVersion === 3 || b.contractVersion === 3 ? JSON.stringify(a) === JSON.stringify(b) : sameBinding(a, b);
  },
  identity: trackerBridgeIdentity
});
export function validateTrackerPairingSnapshot(value: unknown, instanceId: string): TrackerPairingSnapshot {
  return validateBoundPairingSnapshot(value, instanceId, rules);
}
export class TrackerPairingAuthority extends VersionedPairingAuthority<TrackerPairingSource, TrackerPairingBinding, 3> {
  constructor(instanceId: string, runtime: PairingRuntime, store: TrackerPairingStore,
    permissionsChanged: (clientId: string, sources: TrackerPairingSource[], bindings: readonly TrackerPairingBinding[]) => void,
    resolveBinding: (source: TrackerPairingSource) => TrackerPairingBinding | undefined) {
    super(instanceId, runtime, store, permissionsChanged, resolveBinding, rules);
  }
}
/** Trusted host closure only. Permission replacement revokes both paths first. */
export function trackerPairingGateway(gateway: Gateway) {
  return {
    resolveBinding(source: TrackerPairingSource): TrackerPairingBinding | undefined {
      return source === trackerProviderId ? gateway.tracker.getBinding() : gateway.getBinding(source);
    },
    permissionsChanged(client: string, sources: TrackerPairingSource[], bindings: readonly TrackerPairingBinding[]) {
      const checked = bindings.map(binding);
      const legacy = checked.filter((b): b is SyntheticBridge.ProviderBinding => b.contractVersion === 2);
      gateway.grant(client, sources.filter(source => source !== trackerProviderId), legacy);
      const tracker = checked.find((b): b is TrackerBinding => b.contractVersion === 3);
      if (sources.includes(trackerProviderId) && tracker) gateway.tracker.grant(client, tracker);
    }
  };
}

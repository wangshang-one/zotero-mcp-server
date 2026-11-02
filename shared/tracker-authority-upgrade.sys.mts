import { PairingError, validatePairingSnapshot } from './pairing-core.sys.mjs';
import { validateTrackerPairingSnapshot, type TrackerPairingSnapshot } from './tracker-pairing.sys.mjs';
import { ArchiveRecovery } from './archive-recovery.sys.mjs';
import type { HostHistoryFiles } from './host-maintenance.sys.mjs';

export type TrackerUpgradeAction = 'archive-v2';
export type TrackerUpgradeSummary = { action: TrackerUpgradeAction; instanceId: string; sourceSchema: 2; targetSchema: 3;
  selectedClientIds: string[]; removedClients: number; retainedClients: 0; closesAllSources: true;
  requiresFreshApproval: true; credentialsTouched: false };
/** Explicit archival is the only schema2 -> schema3 transition. No inferred grants. */
export function prepareTrackerAuthorityUpgrade(value: unknown, instanceId: string, selected: readonly string[] = []):
  { next: TrackerPairingSnapshot; summary: TrackerUpgradeSummary } {
  const current = validatePairingSnapshot(value, instanceId);
  if (!Array.isArray(selected) || selected.length || current.policyRevision >= Number.MAX_SAFE_INTEGER) throw new PairingError('INVALID_MAINTENANCE');
  const next = validateTrackerPairingSnapshot({ schemaVersion: 3, instanceId, policyRevision: current.policyRevision + 1, sources: [], clients: [] }, instanceId);
  return { next, summary: { action: 'archive-v2', instanceId, sourceSchema: 2, targetSchema: 3,
    selectedClientIds: current.clients.map(client => client.id).sort(), removedClients: current.clients.length, retainedClients: 0,
    closesAllSources: true, requiresFreshApproval: true, credentialsTouched: false } };
}
/** Recovery-only generated host. Construct the new authority only after reload. */
export class TrackerAuthorityUpgrade extends ArchiveRecovery<TrackerUpgradeSummary> {
  constructor(instanceId: string, files: HostHistoryFiles, hash: (bytes: Uint8Array) => string) {
    super(instanceId, files, hash, prepareTrackerAuthorityUpgrade, 'tracker-socket-pairing');
  }
}

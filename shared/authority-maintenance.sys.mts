import { validateLegacyPairingSnapshot, validatePairingSnapshot, PairingError, type PairingSnapshot } from './pairing-core.sys.mjs';

export type MaintenanceAction = 'archive-legacy' | 'prune-history';
export type MaintenanceSummary = { action: MaintenanceAction; instanceId: string; sourceSchema: 1 | 2; targetSchema: 2;
  selectedClientIds: string[]; removedClients: number; retainedClients: number; closesAllSources: boolean;
  requiresFreshApproval: boolean; credentialsTouched: false };
export function prepareAuthorityMaintenance(value: unknown, instanceId: string, action: MaintenanceAction, selected: readonly string[] = []):
  { next: PairingSnapshot; summary: MaintenanceSummary } {
  if (action === 'archive-legacy') {
    const legacy = validateLegacyPairingSnapshot(value, instanceId);
    if (selected.length || legacy.policyRevision >= Number.MAX_SAFE_INTEGER) throw new PairingError('INVALID_MAINTENANCE');
    const next = validatePairingSnapshot({ schemaVersion: 2, instanceId, policyRevision: legacy.policyRevision + 1, sources: [], clients: [] }, instanceId);
    return { next, summary: { action, instanceId, sourceSchema: 1, targetSchema: 2,
      selectedClientIds: legacy.clients.map(client => client.id).sort(), removedClients: legacy.clients.length, retainedClients: 0,
      closesAllSources: true, requiresFreshApproval: true, credentialsTouched: false } };
  }
  if (action !== 'prune-history' || !Array.isArray(selected) || selected.length < 1 || selected.length > 64 ||
      new Set(selected).size !== selected.length || selected.some(id => typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))) throw new PairingError('INVALID_MAINTENANCE');
  const snapshot = validatePairingSnapshot(value, instanceId), selectedIds = new Set(selected);
  if (selected.some(id => !snapshot.clients.some(client => client.id === id && (client.state === 'invalid' || client.state === 'revoked')))) throw new PairingError('INVALID_MAINTENANCE');
  const next = validatePairingSnapshot({ ...snapshot, clients: snapshot.clients.filter(client => !selectedIds.has(client.id)) }, instanceId);
  return { next, summary: { action, instanceId, sourceSchema: 2, targetSchema: 2, selectedClientIds: [...selected].sort(),
    removedClients: selected.length, retainedClients: next.clients.length, closesAllSources: false, requiresFreshApproval: false, credentialsTouched: false } };
}

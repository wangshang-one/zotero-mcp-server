import { prepareAuthorityMaintenance } from './authority-maintenance.sys.mjs';
import { PairingError, validatePairingSnapshot, type PairingSnapshot } from './pairing-core.sys.mjs';
import type { MaintenanceSummary } from './authority-maintenance.sys.mjs';

export type HostHistoryPlan = MaintenanceSummary & { planId: string; sourceHash: string; targetHash: string; archiveFile: string; applied: boolean };
export interface HostHistoryFiles {
  readCurrent(): Promise<Uint8Array>;
  readArchive(planId: string): Promise<Uint8Array | undefined>;
  publishArchive(planId: string, bytes: Uint8Array): Promise<void>;
  replaceCurrent(bytes: Uint8Array): Promise<void>;
}
/** Called only inside a paused authority's serial queue, under the Zotero profile lock. */
export async function maintainHostHistory(current: PairingSnapshot, selected: readonly string[], files: HostHistoryFiles,
  hash: (bytes: Uint8Array) => string, expectedPlanId?: string): Promise<{ next: PairingSnapshot; plan: HostHistoryPlan }> {
  if (expectedPlanId !== undefined && !/^[a-f0-9]{64}$/.test(expectedPlanId)) throw new PairingError('INVALID_MAINTENANCE');
  const bytes = await files.readCurrent();
  if (bytes.length > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
  const loaded = validatePairingSnapshot(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), current.instanceId);
  if (JSON.stringify(loaded) !== JSON.stringify(current)) throw new PairingError('MAINTENANCE_STALE');
  const { next, summary } = prepareAuthorityMaintenance(loaded, current.instanceId, 'prune-history', selected);
  const target = new TextEncoder().encode(JSON.stringify(next));
  const sourceHash = hash(bytes), targetHash = hash(target);
  const planId = hash(new TextEncoder().encode(JSON.stringify({ summary, sourceHash, targetHash })));
  const plan = { ...summary, planId, sourceHash, targetHash, archiveFile: `synthetic-pairing.archive-${planId}.json`, applied: false };
  if (expectedPlanId === undefined) return { next, plan };
  if (expectedPlanId !== planId) throw new PairingError('MAINTENANCE_STALE');
  const archived = await files.readArchive(planId);
  if (archived) {
    if (hash(archived) !== sourceHash) throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT');
  } else await files.publishArchive(planId, bytes);
  const confirmed = await files.readArchive(planId);
  if (!confirmed || hash(confirmed) !== sourceHash) throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT');
  if (hash(await files.readCurrent()) !== sourceHash) throw new PairingError('MAINTENANCE_STALE');
  await files.replaceCurrent(target);
  if (hash(await files.readCurrent()) !== targetHash) throw new PairingError('STATE_STORE_UNAVAILABLE');
  return { next, plan: { ...plan, applied: true } };
}

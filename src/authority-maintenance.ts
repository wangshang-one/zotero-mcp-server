import { fileURLToPath } from 'node:url';
import { lstat } from 'node:fs/promises';
import { PairingFileStore, type OfflineMaintenanceAction } from './pairing-file-store.js';
import { validatePairingSnapshot, PairingError } from '../shared/pairing-core.sys.mjs';
import { join } from 'node:path';
import { recheckSyntheticStateRoot, type SyntheticStateRoot } from './synthetic-state.js';

export async function maintainSyntheticAuthority(id: string, instanceId: string, action: OfflineMaintenanceAction, selected: readonly string[] = [], expectedPlanId?: string,
  checkpoint?: (stage: 'archive-published' | 'target-published') => Promise<void>, stateRoot?: SyntheticStateRoot) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new PairingError('INVALID_PROBE_PATH');
  if (stateRoot) await recheckSyntheticStateRoot(stateRoot);
  const directory = stateRoot ? join(stateRoot.root, 'pairing-' + id) : fileURLToPath(new URL(`../../.artifacts/pairing-${id}/`, import.meta.url));
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new PairingError('INVALID_PROBE_PATH');
  // Separate object guarantees a separate OS lease, including same-process callers.
  const store = new PairingFileStore(directory, 'authority', value => validatePairingSnapshot(value, instanceId), stateRoot);
  try { return await store.maintainAuthority(instanceId, action, selected, expectedPlanId, checkpoint); }
  finally { await store.close(); }
}

import { prepareAuthorityMaintenance, type MaintenanceSummary } from './authority-maintenance.sys.mjs';
import { ArchiveRecovery } from './archive-recovery.sys.mjs';
import type { HostHistoryFiles } from './host-maintenance.sys.mjs';

/** Existing schema1 recovery retains its exact plan and target schema2. */
export class LegacyRecovery extends ArchiveRecovery<MaintenanceSummary> {
  constructor(instanceId: string, files: HostHistoryFiles, hash: (bytes: Uint8Array) => string) {
    super(instanceId, files, hash, (value, id) => prepareAuthorityMaintenance(value, id, 'archive-legacy'), 'synthetic-pairing');
  }
}

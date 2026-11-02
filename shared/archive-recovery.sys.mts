import { PairingError } from './pairing-core.sys.mjs';
import type { HostHistoryFiles } from './host-maintenance.sys.mjs';

export type ArchiveRecoveryPlan<S> = S & { planId: string; sourceHash: string; targetHash: string; archiveFile: string; applied: boolean };
export type ArchivePreparation<S> = (value: unknown, instanceId: string) => { next: unknown; summary: S };

/** Trusted recovery-only controller. It owns no authority, grants or listener. */
export class ArchiveRecovery<S extends object> {
  private pending?: Promise<ArchiveRecoveryPlan<S>>;
  private closed = false;
  private completed = false;
  private faulted = false;
  constructor(private readonly instanceId: string, private readonly files: HostHistoryFiles, private readonly hash: (bytes: Uint8Array) => string,
    private readonly prepare: ArchivePreparation<S>, private readonly archivePrefix: string) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(archivePrefix)) throw new PairingError('INVALID_INPUT');
  }
  view() { return { instanceId: this.instanceId, busy: this.pending !== undefined, completed: this.completed, faulted: this.faulted }; }
  private async plan() {
    const bytes = await this.files.readCurrent();
    if (bytes.length > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
    const { next, summary } = this.prepare(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), this.instanceId);
    const target = new TextEncoder().encode(JSON.stringify(next)), sourceHash = this.hash(bytes), targetHash = this.hash(target);
    const planId = this.hash(new TextEncoder().encode(JSON.stringify({ summary, sourceHash, targetHash })));
    return { bytes, target, plan: { ...summary, planId, sourceHash, targetHash, archiveFile: `${this.archivePrefix}.archive-${planId}.json`, applied: false } };
  }
  maintain(expectedPlanId?: string): Promise<ArchiveRecoveryPlan<S>> {
    if (this.closed || this.completed || this.faulted) return Promise.reject(new PairingError('RECOVERY_NOT_READY'));
    if (this.pending) return Promise.reject(new PairingError('RECOVERY_BUSY'));
    if (expectedPlanId !== undefined && !/^[a-f0-9]{64}$/.test(expectedPlanId)) return Promise.reject(new PairingError('INVALID_MAINTENANCE'));
    const task = (async () => {
      try {
        const { bytes, target, plan } = await this.plan();
        if (this.closed) throw new PairingError('RECOVERY_NOT_READY');
        if (expectedPlanId === undefined) return plan;
        if (plan.planId !== expectedPlanId) throw new PairingError('MAINTENANCE_STALE');
        const archived = await this.files.readArchive(plan.planId);
        if (archived) { if (this.hash(archived) !== plan.sourceHash) throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT'); }
        else await this.files.publishArchive(plan.planId, bytes);
        const confirmed = await this.files.readArchive(plan.planId);
        if (!confirmed || this.hash(confirmed) !== plan.sourceHash) throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT');
        if (this.hash(await this.files.readCurrent()) !== plan.sourceHash) throw new PairingError('MAINTENANCE_STALE');
        if (this.closed) throw new PairingError('RECOVERY_NOT_READY');
        await this.files.replaceCurrent(target);
        if (this.hash(await this.files.readCurrent()) !== plan.targetHash) throw new PairingError('STATE_STORE_UNAVAILABLE');
        this.completed = true; return { ...plan, applied: true };
      } catch (error) { this.faulted = true; throw error; }
    })();
    this.pending = task;
    void task.finally(() => { this.pending = undefined; }).catch(() => {});
    return task;
  }
  async close() { this.closed = true; await this.pending?.catch(() => {}); }
}

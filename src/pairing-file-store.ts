import { open, mkdir, lstat, readFile, rename, unlink, link } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { resolve, basename, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { PairingError } from '../shared/pairing-core.sys.mjs';
import { prepareAuthorityMaintenance, type MaintenanceAction } from '../shared/authority-maintenance.sys.mjs';
import { prepareTrackerAuthorityUpgrade, type TrackerUpgradeAction } from '../shared/tracker-authority-upgrade.sys.mjs';
export type OfflineMaintenanceAction = MaintenanceAction | TrackerUpgradeAction;
import { assertSyntheticStateRoot, recheckSyntheticStateRoot, type SyntheticStateRoot } from './synthetic-state.js';

/** Atomic metadata store, exclusively restricted to generated pairing probes. */
export class PairingFileStore<T> {
  private lease?: Server;
  private leaseFaulted = false;
  private acquiring?: Promise<void>;
  private closed = false;
  readonly path: string;
  private readonly pipePath: string;
  constructor(private readonly directory: string, private readonly name: 'authority' | 'profile' | 'connection', private readonly validate: (value: unknown) => T,
    private readonly stateRoot?: SyntheticStateRoot) {
    if (stateRoot) assertSyntheticStateRoot(stateRoot);
    const root = stateRoot?.root ?? fileURLToPath(new URL('../../.artifacts/', import.meta.url));
    this.directory = resolve(directory);
    if (dirname(this.directory).toLowerCase() !== resolve(root).toLowerCase() || !/^pairing-[a-f0-9]{32}$/.test(basename(this.directory))) throw new PairingError('INVALID_PROBE_PATH');
    this.path = join(this.directory, `${name}.json`);
    // An OS-owned first-instance pipe is a lease only: no request protocol or
    // credentials. Windows releases it even if this Node process is killed.
    this.pipePath = '\\\\.\\pipe\\zotero-mcp-synthetic-f4e9ddf1-lock-' + createHash('sha256').update(this.path.toLowerCase()).digest('hex');
  }
  private async acquire() {
    if (this.closed || this.leaseFaulted || process.platform !== 'win32') throw new PairingError('STATE_STORE_UNAVAILABLE');
    if (this.stateRoot) await recheckSyntheticStateRoot(this.stateRoot);
    if (this.lease) return;
    if (!this.acquiring) this.acquiring = (async () => {
      await mkdir(this.directory, { recursive: true });
      if ((await lstat(this.directory)).isSymbolicLink()) throw new PairingError('INVALID_PROBE_PATH');
      // Old probe versions used a file lock. Do not guess whether its owner is
      // dead or delete it; no automatic takeover across old/new lock protocols.
      try { await lstat(this.path + '.lock'); throw new PairingError('STATE_STORE_BUSY'); }
      catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
      const lease = createServer(socket => socket.destroy());
      await new Promise<void>((resolve, reject) => {
        const failed = () => { lease.close(); reject(new PairingError('STATE_STORE_BUSY')); };
        lease.once('error', failed);
        lease.listen({ path: this.pipePath, exclusive: true }, () => { lease.removeListener('error', failed); resolve(); });
      });
      lease.on('error', () => { this.leaseFaulted = true; });
      lease.unref(); this.lease = lease;
    })();
    await this.acquiring;
    if (this.closed) throw new PairingError('STATE_STORE_UNAVAILABLE');
  }
  async load(): Promise<T | undefined> {
    await this.acquire();
    try {
      const info = await lstat(this.path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
      const text = await readFile(this.path, 'utf8');
      if (Buffer.byteLength(text) > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
      return this.validate(JSON.parse(text));
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
      throw new PairingError('INVALID_STATE_STORE');
    }
  }
  async save(value: T): Promise<void> {
    await this.acquire();
    // Do not replace an unreadable/future file with defaults, even when the
    // caller bypassed load(). This is metadata only; secrets never enter here.
    await this.load();
    const data = JSON.stringify(this.validate(value));
    if (Buffer.byteLength(data) > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
    const temp = this.path + `.tmp-${randomUUID()}`;
    let file: FileHandle | undefined;
    try {
      file = await open(temp, 'wx', 0o600); await file.writeFile(data); await file.sync(); await file.close(); file = undefined;
      await rename(temp, this.path);
    } finally { await file?.close(); await unlink(temp).catch(() => {}); }
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.acquiring?.catch(() => {});
    const lease = this.lease; this.lease = undefined;
    if (lease) await new Promise<void>((resolve, reject) => lease.close(error => error ? reject(new PairingError('STATE_STORE_UNAVAILABLE')) : resolve()));
  }
  async resetInvalid(expected: T): Promise<void> {
    const current = await this.load();
    if (this.name !== 'profile' || !current || typeof current !== 'object' || !('state' in current) || current.state !== 'invalid' ||
        JSON.stringify(current) !== JSON.stringify(this.validate(expected))) throw new PairingError('INVALID_PROFILE');
    // Explicit reset preserves the non-secret invalid profile as evidence.
    await rename(this.path, join(this.directory, `profile.invalid-${randomUUID()}.json`));
  }

  /** Exact bytes bind a trusted local connection-upgrade preview to this file. */
  async connectionRevision(): Promise<string> {
    if (this.name !== 'connection') throw new PairingError('INVALID_CONNECTION_UPGRADE');
    await this.acquire(); const bytes = await this.readMaintenanceBytes(this.path);
    this.validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    return createHash('sha256').update(bytes).digest('hex');
  }
  /** Caller invalidates its old profile and confirms credential absence first. */
  async upgradeConnection(expected: T, next: T, expectedHash: string): Promise<void> {
    if (this.name !== 'connection' || !/^[a-f0-9]{64}$/.test(expectedHash)) throw new PairingError('INVALID_CONNECTION_UPGRADE');
    await this.acquire();
    const source = this.validate(expected), target = this.validate(next);
    if (!source || !target || typeof source !== 'object' || typeof target !== 'object' ||
        !('schemaVersion' in source) || source.schemaVersion !== 1 || !('schemaVersion' in target) || target.schemaVersion !== 2 ||
        !('instanceId' in source) || !('instanceId' in target) || source.instanceId !== target.instanceId) throw new PairingError('INVALID_CONNECTION_UPGRADE');
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const current = await this.readMaintenanceBytes(this.path);
    if (digest(current) !== expectedHash || JSON.stringify(this.validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(current)))) !== JSON.stringify(source))
      throw new PairingError('CONNECTION_UPGRADE_STALE');
    const archive = join(this.directory, `connection.legacy-${expectedHash}.json`), temporary = this.path + '.upgrade-' + randomUUID();
    const targetBytes = Buffer.from(JSON.stringify(target));
    if (targetBytes.length > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(current); await file.sync(); } finally { await file.close(); }
      try { await link(temporary, archive); }
      catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
      }
      if (digest(await this.readMaintenanceBytes(archive)) !== expectedHash) throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT');
      if (digest(await this.readMaintenanceBytes(this.path)) !== expectedHash) throw new PairingError('CONNECTION_UPGRADE_STALE');
      await unlink(temporary);
      const file2 = await open(temporary, 'wx', 0o600);
      try { await file2.writeFile(targetBytes); await file2.sync(); } finally { await file2.close(); }
      await rename(temporary, this.path);
      if (digest(await this.readMaintenanceBytes(this.path)) !== digest(targetBytes)) throw new PairingError('STATE_STORE_UNAVAILABLE');
    } finally { await unlink(temporary).catch(() => {}); }
  }

  private async readMaintenanceBytes(path: string): Promise<Buffer> {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
    const file = await open(path, 'r');
    try {
      const bytes = Buffer.alloc(128 * 1024 + 1); let length = 0;
      while (length < bytes.length) {
        const read = await file.read(bytes, length, bytes.length - length, null); if (!read.bytesRead) break; length += read.bytesRead;
      }
      if (length > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
      return bytes.subarray(0, length);
    } finally { await file.close(); }
  }
  private maintenancePlan(bytes: Buffer, instanceId: string, action: OfflineMaintenanceAction, selected: readonly string[]) {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const prepared = action === 'archive-v2' ? prepareTrackerAuthorityUpgrade(value, instanceId, selected) : prepareAuthorityMaintenance(value, instanceId, action, selected);
    const target = Buffer.from(JSON.stringify(prepared.next));
    if (target.length > 128 * 1024) throw new PairingError('INVALID_STATE_STORE');
    const sourceHash = createHash('sha256').update(bytes).digest('hex'), targetHash = createHash('sha256').update(target).digest('hex');
    const planId = createHash('sha256').update(JSON.stringify({ summary: prepared.summary, sourceHash, targetHash })).digest('hex');
    return { bytes, target, summary: { ...prepared.summary, planId, sourceHash, targetHash, archiveFile: `authority.archive-${planId}.json` } };
  }
  /** A fresh offline authority lease is required; never call on a live authority's store object. */
  async maintainAuthority(instanceId: string, action: OfflineMaintenanceAction, selected: readonly string[] = [], expectedPlanId?: string,
    checkpoint?: (stage: 'archive-published' | 'target-published') => Promise<void>) {
    if (this.name !== 'authority' || (expectedPlanId !== undefined && !/^[a-f0-9]{64}$/.test(expectedPlanId))) throw new PairingError('INVALID_MAINTENANCE');
    await this.acquire();
    const current = await this.readMaintenanceBytes(this.path);
    const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    // Exact replay is recognized only from the explicit operation archive; never restore it.
    if (expectedPlanId !== undefined) {
      const archivePath = join(this.directory, `authority.archive-${expectedPlanId}.json`);
      let archived: Buffer | undefined;
      try { archived = await this.readMaintenanceBytes(archivePath); }
      catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
      if (archived) {
        let previous: ReturnType<PairingFileStore<T>['maintenancePlan']>;
        try { previous = this.maintenancePlan(archived, instanceId, action, selected); }
        catch { throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT'); }
        if (previous.summary.planId !== expectedPlanId) throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT');
        if (digest(current) === previous.summary.targetHash) return { ...previous.summary, applied: true, alreadyApplied: true };
        if (digest(current) !== previous.summary.sourceHash) throw new PairingError('MAINTENANCE_STALE');
      }
    }
    const plan = this.maintenancePlan(current, instanceId, action, selected);
    if (expectedPlanId === undefined) return { ...plan.summary, applied: false, alreadyApplied: false };
    if (plan.summary.planId !== expectedPlanId) throw new PairingError('MAINTENANCE_STALE');
    const archivePath = join(this.directory, plan.summary.archiveFile);
    const archiveTemp = this.path + `.archive-tmp-${randomUUID()}`, targetTemp = this.path + `.maintenance-tmp-${randomUUID()}`;
    try {
      // Publish a fully synced independent copy without ever overwriting an archive.
      const file = await open(archiveTemp, 'wx', 0o600);
      try { await file.writeFile(current); await file.sync(); } finally { await file.close(); }
      try { await link(archiveTemp, archivePath); }
      catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
        if (digest(await this.readMaintenanceBytes(archivePath)) !== plan.summary.sourceHash) throw new PairingError('MAINTENANCE_ARCHIVE_CONFLICT');
      }
      await checkpoint?.('archive-published');
      if (digest(await this.readMaintenanceBytes(this.path)) !== plan.summary.sourceHash) throw new PairingError('MAINTENANCE_STALE');
      const target = await open(targetTemp, 'wx', 0o600);
      try { await target.writeFile(plan.target); await target.sync(); } finally { await target.close(); }
      await rename(targetTemp, this.path);
      await checkpoint?.('target-published');
      return { ...plan.summary, applied: true, alreadyApplied: false };
    } finally { await unlink(archiveTemp).catch(() => {}); await unlink(targetTemp).catch(() => {}); }
  }
}

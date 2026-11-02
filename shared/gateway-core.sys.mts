/// <reference path="./contract-types.d.ts" />
import { describeProvider, ProviderContractError, sameDescriptor, providerBinding, validateProviderBinding, sameBinding } from './provider-contract.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { TrackerRecordsGateway } from './tracker-records-gateway.sys.mjs';
import { TrackerReadGateway } from './tracker-read-gateway.sys.mjs';
import { LibraryReadGateway } from './library-read-gateway.sys.mjs';
import { trackerProviderId } from './tracker-records-contract.sys.mjs';
export { syntheticDescriptor } from './provider-contract.sys.mjs';
export { BridgeError } from './gateway-error.sys.mjs';
type Page = SyntheticBridge.Page;
type Provider = SyntheticBridge.Provider;

export function createController(): AbortController { return new AbortController(); }

type Registration = { provider: Provider; descriptor: SyntheticBridge.ProviderDescriptor; generation: string;
  read: Provider['read']; getStatus: Provider['getStatus'] };
type ActiveRead = { client: string; source: string; registration: object; controller: AbortController };
type Cursor = {
  client: string; providerId: string; generation: string; grantRevision: number;
  dataRevision: number; offset: number; limit: number; expires: number;
};

/** Shared local read scheduler. Grants come from trusted host controls, never
 * model arguments; legacy synthetic and explicit source contracts stay distinct. */
export class Gateway {
  readonly tracker: TrackerRecordsGateway;
  readonly trackerRead: TrackerReadGateway;
  readonly libraryRead: LibraryReadGateway;
  private providers = new Map<string, Registration>();
  private owners = new Map<string, string>();
  private grants = new Map<string, { revision: number; sources: Set<string>; bindings?: Map<string, SyntheticBridge.ProviderBinding> }>();
  private cursors = new Map<string, Cursor>();
  private activeReads = new Set<ActiveRead>();
  private cursorOwners = new Map<string, { client: string; expires: number; discard(): void }>();
  private closed = false;
  private limits: Required<SyntheticBridge.Limits>;
  constructor(private readonly runtime: SyntheticBridge.Runtime, limits: SyntheticBridge.Limits = {}, instanceId: () => string = () => { throw new BridgeError('PROVIDER_UNAVAILABLE'); }) {
    this.limits = { timeoutMs: 1000, maxActive: 8, maxClient: 4, maxProvider: 4,
      maxResultBytes: 2 * 1024 * 1024, ...limits };
    if (Object.values(this.limits).some(value => !Number.isSafeInteger(value) || value < 1)) throw new BridgeError('INVALID_LIMITS');
    const trackerHost = { runtime, limits: this.limits,
      run: (client, source, token, signal, operation, mapError) => this.read(client, source, token, signal, operation, mapError),
      abort: (client, token, code) => {
        for (const read of this.activeReads) if (read.source === trackerProviderId && (client === undefined || read.client === client) &&
          (token === undefined || read.registration === token)) read.controller.abort(new BridgeError(code));
      }, reserve: (client, id, expires, discard) => this.reserveCursor(client, id, expires, discard),
      release: id => this.releaseCursor(id), expire: () => this.expireCursors() } satisfies import('./tracker-records-gateway.sys.mjs').TrackerGatewayHost;
    this.tracker = new TrackerRecordsGateway(trackerHost);
    this.trackerRead = new TrackerReadGateway(trackerHost);
    this.libraryRead = new LibraryReadGateway({ ...trackerHost, abort: (client, token, code) => {
      for (const read of this.activeReads) if (read.source === 'zotero-library' && (client === undefined || read.client === client) &&
        (token === undefined || read.registration === token)) read.controller.abort(new BridgeError(code));
    } },instanceId);
  }

  close(): void {
    this.closed = true;
    this.tracker.close();
    this.trackerRead.close();
    this.libraryRead.close();
    this.providers.clear(); this.owners.clear(); this.grants.clear(); this.cursors.clear();
    for (const id of this.cursorOwners.keys()) this.releaseCursor(id);
    for (const read of this.activeReads) read.controller.abort(new BridgeError('PROVIDER_UNAVAILABLE'));
  }

  register(provider: Provider, trustedOwner: string): () => void {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    if (provider?.id === trackerProviderId || provider?.id === 'zotero-library') throw new BridgeError('UNSUPPORTED_CAPABILITY');
    let descriptor: SyntheticBridge.ProviderDescriptor;
    try { descriptor = describeProvider(provider, trustedOwner); }
    catch (error) { throw new BridgeError(error instanceof ProviderContractError ? error.code : 'INVALID_PROVIDER'); }
    if (this.providers.has(descriptor.id)) throw new BridgeError('PROVIDER_CONFLICT');
    if (this.owners.has(descriptor.id) && this.owners.get(descriptor.id) !== trustedOwner) throw new BridgeError('OWNER_MISMATCH');
    if (!this.owners.has(descriptor.id) && this.owners.size >= 64) throw new BridgeError('PROVIDER_LIMIT');
    const registration = { provider, descriptor, generation: this.runtime.createId(), read: provider.read.bind(provider), getStatus: provider.getStatus.bind(provider) };
    this.owners.set(descriptor.id, trustedOwner); this.providers.set(descriptor.id, registration);
    return () => {
      if (this.providers.get(descriptor.id) !== registration) return;
      this.providers.delete(descriptor.id);
      for (const read of this.activeReads) {
        if (read.registration === registration) read.controller.abort(new BridgeError('PROVIDER_UNAVAILABLE'));
      }
      for (const [id, cursor] of this.cursors) {
        if (cursor.providerId === descriptor.id) this.releaseCursor(id);
      }
    };
  }

  describe(client: string, source: string): SyntheticBridge.ProviderDescriptor {
    const { registration } = this.access(client, source);
    this.checkRegistration(registration);
    return registration.descriptor;
  }
  /** Trusted registration/authorization integration only; never a remote catalog route. */
  getBinding(source: string): SyntheticBridge.ProviderBinding | undefined {
    const registration = this.providers.get(source);
    if (!registration) return undefined;
    this.checkRegistration(registration); return providerBinding(registration.descriptor);
  }
  private checkRegistration(registration: Registration) {
    try {
      if (!sameDescriptor(registration.descriptor, describeProvider(registration.provider, registration.descriptor.owner))) throw new Error();
    } catch { throw new BridgeError('STATE_CHANGED'); }
  }
  private status(registration: Registration): SyntheticBridge.ProviderStatus {
    let status: unknown;
    try { status = registration.getStatus(); } catch { throw new BridgeError('PROVIDER_FAILED'); }
    if (typeof status !== 'string') {
      // A faulty async implementation must not leave an unhandled rejection.
      void Promise.resolve(status).catch(() => {}); throw new BridgeError('INVALID_OUTPUT');
    }
    if (!['ready', 'initializing', 'unavailable', 'degraded'].includes(status as string)) throw new BridgeError('INVALID_OUTPUT');
    if (status !== 'ready' && status !== 'degraded') throw new BridgeError('PROVIDER_UNAVAILABLE');
    return status;
  }

  grant(client: string, sources: string[], bindings?: readonly SyntheticBridge.ProviderBinding[]): void {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    if (bindings === undefined && this.grants.get(client)?.bindings) throw new BridgeError('INVALID_INPUT');
    let checked: Map<string, SyntheticBridge.ProviderBinding> | undefined;
    if (bindings !== undefined) {
      try {
        if (!Array.isArray(bindings) || bindings.length > 2) throw new Error();
        checked = new Map(bindings.map(value => { const binding = validateProviderBinding(value); return [binding.providerId, binding]; }));
        if (checked.size !== bindings.length || sources.some(source => !checked!.has(source))) throw new Error();
      } catch { throw new BridgeError('INVALID_INPUT'); }
    }
    const revision = (this.grants.get(client)?.revision ?? 0) + 1;
    // Legacy permission replacement cannot accidentally retain a separately
    // approved new capability. Existing source-binding v2 remains unchanged.
    this.tracker.revoke(client);
    this.trackerRead.revoke(client);
    this.libraryRead.revoke(client);
    this.grants.set(client, { revision, sources: new Set(sources), ...(checked ? { bindings: checked } : {}) });
    for (const read of this.activeReads) {
      if (read.client === client) read.controller.abort(new BridgeError(sources.includes(read.source) ? 'STATE_CHANGED' : 'FORBIDDEN'));
    }
    for (const [id, cursor] of this.cursors) {
      if (cursor.client === client) this.releaseCursor(id);
    }
  }

  private access(client: string, source: string) {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    const grant = this.grants.get(client);
    if (!grant?.sources.has(source)) throw new BridgeError('FORBIDDEN');
    const registration = this.providers.get(source);
    if (!registration) throw new BridgeError('PROVIDER_UNAVAILABLE');
    if (grant.bindings && !sameBinding(grant.bindings.get(source)!, providerBinding(registration.descriptor))) throw new BridgeError('FORBIDDEN');
    return { grant, registration };
  }

  private async read<T>(client: string, source: string, registration: object,
    signal: AbortSignal, operation: (signal: AbortSignal) => Promise<T>, mapError?: (error: unknown) => Error): Promise<T> {
    if (signal.aborted) throw new BridgeError('CANCELLED');
    if (this.activeReads.size >= this.limits.maxActive ||
        [...this.activeReads].filter(read => read.client === client).length >= this.limits.maxClient ||
        [...this.activeReads].filter(read => read.source === source).length >= this.limits.maxProvider) throw new BridgeError('BUSY');
    const controller = new AbortController();
    const active = { client, source, registration, controller };
    const cancel = () => controller.abort(new BridgeError('CANCELLED'));
    signal.addEventListener('abort', cancel, { once: true });
    this.activeReads.add(active);
    const cancelDeadline = this.runtime.schedule(() => controller.abort(new BridgeError('TIMEOUT')), this.limits.timeoutMs);
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const task = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw controller.signal.reason;
      return operation(controller.signal);
    });
    // An uncooperative provider may outlive the caller. Observe late failures and
    // retain its active entry until actual settlement; cancellation cannot kill JS.
    void task.then(() => this.activeReads.delete(active), () => this.activeReads.delete(active));
    try { return await Promise.race([task, cancelled]); }
    catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (mapError) throw mapError(error);
      throw new BridgeError('PROVIDER_FAILED');
    } finally {
      cancelDeadline();
      signal.removeEventListener('abort', cancel);
      controller.signal.removeEventListener('abort', onAbort);
    }
  }

  private releaseCursor(id: string): void {
    const owner = this.cursorOwners.get(id); this.cursorOwners.delete(id); owner?.discard();
  }
  private expireCursors(): void {
    for (const [id, owner] of this.cursorOwners) if (owner.expires <= this.runtime.now()) this.releaseCursor(id);
  }
  private reserveCursor(client: string, id: string, expires: number, discard: () => void): void {
    this.expireCursors();
    if (this.cursorOwners.has(id) || this.cursorOwners.size >= 128 || [...this.cursorOwners.values()].filter(owner => owner.client === client).length >= 32)
      throw new BridgeError('CURSOR_LIMIT');
    this.cursorOwners.set(id, { client, expires, discard });
  }

  async query(client: string, source: string, limit = 50, cursorId?: string,
    signal: AbortSignal = new AbortController().signal): Promise<Page> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new BridgeError('INVALID_INPUT');
    const { grant, registration } = this.access(client, source);
    this.checkRegistration(registration);
    const status = this.status(registration);
    const revision = registration.provider.revision;
    const requestId = this.runtime.createId();
    const context: SyntheticBridge.ReadContext = Object.freeze({ requestId, clientId: client, providerId: source,
      capabilityId: 'synthetic.read', generation: registration.generation, grantRevision: grant.revision, dataRevision: revision,
      deadlineAt: this.runtime.now() + this.limits.timeoutMs, maxResultBytes: this.limits.maxResultBytes, synthetic: true });
    this.expireCursors();
    let offset = 0;
    if (cursorId) {
      const cursor = this.cursors.get(cursorId);
      if (!cursor || cursor.client !== client || cursor.providerId !== source ||
          cursor.generation !== registration.generation || cursor.grantRevision !== grant.revision ||
          cursor.dataRevision !== revision || cursor.limit !== limit) throw new BridgeError('CURSOR_EXPIRED');
      offset = cursor.offset;
    }
    const rows = await this.read(client, source, registration, signal, readSignal => registration.read(offset, limit + 1, readSignal, context));
    if (signal.aborted) throw new BridgeError('CANCELLED');
    const current = this.access(client, source);
    this.checkRegistration(registration);
    if (this.status(registration) !== status) throw new BridgeError('STATE_CHANGED');
    if (current.grant !== grant || current.registration !== registration || registration.provider.revision !== revision) {
      throw new BridgeError('STATE_CHANGED');
    }
    if (!Array.isArray(rows) || rows.length > limit + 1 || rows.some(row =>
      !row || typeof row.id !== 'string' || !row.id || row.id.length > 128 || typeof row.title !== 'string' || row.title.length > 4096) ||
      new Set(rows.map(row => row.id)).size !== rows.length) {
      throw new BridgeError('INVALID_OUTPUT');
    }
    const page: Page = { requestId, providerId: source, capabilityId: 'synthetic.read', revision, synthetic: true,
      coverage: { basis: 'synthetic-fixture', returned: Math.min(rows.length, limit), hasMore: rows.length > limit },
      warnings: status === 'degraded' ? ['PROVIDER_DEGRADED'] : [],
      data: rows.slice(0, limit).map(row => ({ id: row.id, title: row.title })) };
    if (new TextEncoder().encode(JSON.stringify(page)).length > this.limits.maxResultBytes) throw new BridgeError('RESULT_TOO_LARGE');
    if (rows.length > limit) {
      const id = this.runtime.createId();
      this.reserveCursor(client, id, this.runtime.now() + 300_000, () => { this.cursors.delete(id); });
      this.cursors.set(id, { client, providerId: source, generation: registration.generation,
        grantRevision: grant.revision, dataRevision: revision, offset: offset + limit, limit,
        expires: this.runtime.now() + 300_000 });
      page.nextCursor = id;
      if (new TextEncoder().encode(JSON.stringify(page)).length > this.limits.maxResultBytes) {
        this.releaseCursor(id); throw new BridgeError('RESULT_TOO_LARGE');
      }
    }
    return page;
  }
}

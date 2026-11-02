import { BridgeError } from './gateway-error.sys.mjs';
import { TrackerFixtureError, type TrackerFixtureQuery, type TrackerFixtureStamp, type TrackerFixtureContinuation } from './tracker-read-probe.sys.mjs';
import { describeTracker, trackerBinding, trackerProviderId, validateTrackerBinding, trackerStamp, projectTrackerSourcePage,
  type TrackerBinding, type TrackerProvider, type TrackerDescriptor, type TrackerContext, type TrackerPage } from './tracker-records-contract.sys.mjs';

export const trackerErrorCodes = new Set(['INVALID_INPUT','INVALID_OUTPUT','FORBIDDEN','PROVIDER_UNAVAILABLE','SOURCE_CORRUPT','SOURCE_RECOVERY_REQUIRED',
  'PROVIDER_FAILED','STATE_CHANGED','CURSOR_EXPIRED','CANCELLED','TIMEOUT','BUSY','RESULT_TOO_LARGE','CURSOR_LIMIT']);
function errorFromProvider(error: unknown): BridgeError {
  return new BridgeError((error instanceof BridgeError || error instanceof TrackerFixtureError) && trackerErrorCodes.has(error.code) ? error.code : 'PROVIDER_FAILED');
}
export interface TrackerGatewayHost {
  runtime: SyntheticBridge.Runtime;
  limits: Required<SyntheticBridge.Limits>;
  run<T>(client: string, source: string, token: object, signal: AbortSignal, operation: (signal: AbortSignal) => Promise<T>,
    mapError: (error: unknown) => Error): Promise<T>;
  abort(client: string | undefined, token: object | undefined, code: string): void;
  reserve(client: string, id: string, expires: number, discard: () => void): void;
  release(id: string): void;
  expire(): void;
}
type Registration = { provider: TrackerProvider; descriptor: TrackerDescriptor; generation: string;
  revision: TrackerProvider['revision']; read: TrackerProvider['read']; dispose(): void };
type Cursor = { client: string; registration: Registration; grantRevision: number; revision: TrackerFixtureStamp;
  limit: number; continuation: TrackerFixtureContinuation };
/** Separate reviewed permission surface, sharing the parent Gateway's global,
 * client/source read budgets and opaque-cursor pool. No pairing/wire activation. */
export class TrackerRecordsGateway {
  private registration?: Registration;
  private grants = new Map<string, { revision: number; binding: TrackerBinding }>();
  private grantRevision = 0;
  private cursors = new Map<string, Cursor>();
  private closed = false;
  constructor(private readonly host: TrackerGatewayHost) {}
  register(provider: TrackerProvider, trustedOwner: string): () => void {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    const descriptor = describeTracker(provider, trustedOwner);
    if (this.registration) throw new BridgeError('PROVIDER_CONFLICT');
    let detach = () => {};
    const registration: Registration = { provider, descriptor, generation: this.host.runtime.createId(),
      revision: provider.revision.bind(provider), read: provider.read.bind(provider), dispose: () => {
        if (this.registration !== registration) return;
        this.registration = undefined;
        this.host.abort(undefined, registration, 'PROVIDER_UNAVAILABLE');
        for (const [id, cursor] of this.cursors) if (cursor.registration === registration) this.host.release(id);
        try { detach(); } catch { /* The registration is already revoked. */ }
      } };
    this.registration = registration;
    try {
      const returned = provider.onDispose(registration.dispose);
      if (typeof returned !== 'function') throw new Error();
      detach = returned;
      if (this.registration !== registration) detach();
    } catch { registration.dispose(); throw new BridgeError('INVALID_PROVIDER'); }
    return registration.dispose;
  }
  getBinding(): TrackerBinding | undefined {
    const registration = this.registration;
    if (!registration) return undefined;
    this.check(registration); return trackerBinding(registration.descriptor);
  }
  grant(client: string, binding: TrackerBinding): void {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    let checked: TrackerBinding;
    try { checked = validateTrackerBinding(binding); } catch { throw new BridgeError('INVALID_INPUT'); }
    if (typeof client !== 'string' || !client || client.length > 128) throw new BridgeError('INVALID_INPUT');
    if (!this.grants.has(client) && this.grants.size >= 128) throw new BridgeError('CLIENT_LIMIT');
    this.grants.set(client, { revision: ++this.grantRevision, binding: checked });
    this.host.abort(client, undefined, 'STATE_CHANGED'); this.dropCursors(client);
  }
  revoke(client: string): void {
    this.grants.delete(client); this.host.abort(client, undefined, 'FORBIDDEN'); this.dropCursors(client);
  }
  close(): void {
    this.closed = true; this.grants.clear(); this.registration?.dispose();
    for (const id of this.cursors.keys()) this.host.release(id);
  }
  private dropCursors(client: string): void {
    for (const [id, cursor] of this.cursors) if (cursor.client === client) this.host.release(id);
  }
  private check(registration: Registration): void {
    try { if (JSON.stringify(describeTracker(registration.provider, registration.descriptor.owner)) !== JSON.stringify(registration.descriptor)) throw new Error(); }
    catch { throw new BridgeError('STATE_CHANGED'); }
  }
  private access(client: string) {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    const grant = this.grants.get(client);
    if (!grant) throw new BridgeError('FORBIDDEN');
    const registration = this.registration;
    if (!registration) throw new BridgeError('PROVIDER_UNAVAILABLE');
    this.check(registration);
    if (JSON.stringify(grant.binding) !== JSON.stringify(trackerBinding(registration.descriptor))) throw new BridgeError('FORBIDDEN');
    return { grant, registration };
  }
  async query(client: string, limit = 50, cursorId?: string, signal: AbortSignal = new AbortController().signal): Promise<TrackerPage> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || (cursorId !== undefined && (typeof cursorId !== 'string' || !cursorId || cursorId.length > 100)))
      throw new BridgeError('INVALID_INPUT');
    const { grant, registration } = this.access(client);
    let revision: TrackerFixtureStamp;
    try { revision = trackerStamp(registration.revision()); } catch (error) { throw errorFromProvider(error); }
    this.host.expire();
    let continuation: TrackerFixtureContinuation | undefined;
    if (cursorId !== undefined) {
      const cursor = this.cursors.get(cursorId);
      if (!cursor || cursor.client !== client || cursor.registration !== registration || cursor.grantRevision !== grant.revision ||
        cursor.limit !== limit || JSON.stringify(cursor.revision) !== JSON.stringify(revision)) throw new BridgeError('CURSOR_EXPIRED');
      continuation = cursor.continuation;
    }
    const query: TrackerFixtureQuery = { limit, ...(continuation ? { continuation } : {}) };
    const assertAuthorized = () => {
      const current = this.access(client);
      if (current.grant !== grant || current.registration !== registration) throw new BridgeError('STATE_CHANGED');
      if (JSON.stringify(trackerStamp(registration.revision())) !== JSON.stringify(revision)) throw new BridgeError('STATE_CHANGED');
    };
    const requestId = this.host.runtime.createId();
    const context: TrackerContext = Object.freeze({ requestId, clientId: client, providerId: trackerProviderId, capabilityId: 'tracker.records.read',
      generation: registration.generation, grantRevision: grant.revision, revision: Object.freeze({ ...revision }),
      deadlineAt: this.host.runtime.now() + this.host.limits.timeoutMs, maxResultBytes: this.host.limits.maxResultBytes, synthetic: true });
    const result = await this.host.run(client, trackerProviderId, registration, signal,
      async readSignal => { assertAuthorized(); return registration.read(query, readSignal, context, assertAuthorized); }, errorFromProvider);
    if (signal.aborted) throw new BridgeError('CANCELLED');
    try { assertAuthorized(); } catch (error) { throw errorFromProvider(error); }
    const source = projectTrackerSourcePage(result, query, revision);
    const page: TrackerPage = { schema: 'tracker.records.page.v1', requestId, providerId: trackerProviderId, capabilityId: 'tracker.records.read',
      synthetic: true, revision: { ...revision }, coverage: { basis: 'tracker-collected-records', returned: source.records.length, hasMore: source.next !== null }, data: source.records };
    let nextId: string | undefined;
    if (source.next) {
      nextId = this.host.runtime.createId();
      this.host.reserve(client, nextId, this.host.runtime.now() + 300_000, () => { this.cursors.delete(nextId!); });
      this.cursors.set(nextId, { client, registration, grantRevision: grant.revision, revision: { ...revision }, limit, continuation: source.next });
      page.nextCursor = nextId;
    }
    if (new TextEncoder().encode(JSON.stringify(page)).byteLength > this.host.limits.maxResultBytes) {
      if (nextId) this.host.release(nextId); throw new BridgeError('RESULT_TOO_LARGE');
    }
    return page;
  }
}

import { BridgeError } from './gateway-error.sys.mjs';
import type { SourceGatewayHost } from './gateway-core.sys.mjs';
import {
  trackerReadBinding,
  validateTrackerReadBinding,
  validateTrackerReadAPI,
  validateTrackerReadQuery,
  projectTrackerReadData,
  trackerStamp,
  trackerErrorCodes,
  type TrackerReadAPI,
  type TrackerReadQuery,
  type TrackerSourceQuery,
  type TrackerReadEnvelope,
} from './tracker-read-contract.sys.mjs';
type Registration = { api: TrackerReadAPI; check(): void; dispose(): void };
type Cursor = {
  client: string;
  registration: Registration;
  grant: object;
  revision: string;
  query: string;
  offset: number;
  after?: string;
};
function providerError(error: unknown) {
  return new BridgeError(
    error && typeof error === 'object' && 'code' in error && trackerErrorCodes.has(error.code as string)
      ? (error.code as string)
      : 'PROVIDER_FAILED',
  );
}
export class TrackerReadGateway {
  private registration?: Registration;
  private grants = new Map<string, object>();
  private cursors = new Map<string, Cursor>();
  private closed = false;
  constructor(private readonly host: SourceGatewayHost) {}
  register(api: TrackerReadAPI, trustedOwner: string, checkAssociation: () => void): () => void {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    if (trustedOwner !== trackerReadBinding.owner) throw new BridgeError('OWNER_MISMATCH');
    validateTrackerReadAPI(api);
    checkAssociation();
    if (this.registration) throw new BridgeError('PROVIDER_CONFLICT');
    const read = api.read,
      stamp = api.stamp,
      epoch = api.runtimeEpoch,
      subscribe = api.onDispose;
    let detach = () => {};
    const registration: Registration = {
      api,
      check: () => {
        checkAssociation();
        validateTrackerReadAPI(api);
        if (
          api.read !== read ||
          api.stamp !== stamp ||
          api.runtimeEpoch !== epoch ||
          api.onDispose !== subscribe
        )
          throw new BridgeError('STATE_CHANGED');
      },
      dispose: () => {
        if (this.registration !== registration) return;
        this.registration = undefined;
        this.host.abort(undefined, registration, 'PROVIDER_UNAVAILABLE');
        for (const [id, cursor] of this.cursors)
          if (cursor.registration === registration) this.host.release(id);
        try {
          detach();
        } catch {
          /* Already revoked. */
        }
      },
    };
    this.registration = registration;
    try {
      detach = api.onDispose(registration.dispose);
      if (typeof detach !== 'function') throw new Error();
      if (this.registration !== registration) detach();
    } catch {
      registration.dispose();
      throw new BridgeError('INVALID_PROVIDER');
    }
    return registration.dispose;
  }
  getBinding() {
    if (!this.registration) return undefined;
    this.registration.check();
    return trackerReadBinding;
  }
  grant(client: string, binding: unknown): void {
    validateTrackerReadBinding(binding);
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    if (!client || client.length > 128 || (!this.grants.has(client) && this.grants.size >= 128))
      throw new BridgeError('INVALID_INPUT');
    this.revoke(client);
    this.grants.set(client, {});
  }
  revoke(client: string): void {
    this.grants.delete(client);
    this.host.abort(client, undefined, 'FORBIDDEN');
    for (const [id, cursor] of this.cursors) if (cursor.client === client) this.host.release(id);
  }
  close(): void {
    this.closed = true;
    this.grants.clear();
    this.registration?.dispose();
    for (const id of this.cursors.keys()) this.host.release(id);
  }
  private access(client: string) {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    const grant = this.grants.get(client);
    if (!grant) throw new BridgeError('FORBIDDEN');
    const registration = this.registration;
    if (!registration) throw new BridgeError('PROVIDER_UNAVAILABLE');
    registration.check();
    return { grant, registration };
  }
  async query(client: string, input: TrackerReadQuery, signal: AbortSignal): Promise<TrackerReadEnvelope> {
    const query = validateTrackerReadQuery(input);
    const { grant, registration } = this.access(client);
    let revision;
    try {
      revision = trackerStamp(registration.api.stamp());
    } catch (error) {
      throw providerError(error);
    }
    if (revision.runtimeEpoch !== registration.api.runtimeEpoch) throw new BridgeError('STATE_CHANGED');
    const revisionKey = JSON.stringify(revision);
    const { cursor: cursorId, ...base } = query as Exclude<TrackerReadQuery, { kind: 'detail' }>;
    const queryKey = JSON.stringify(base);
    this.host.expire();
    let offset = 0,
      after: string | undefined;
    if (cursorId !== undefined) {
      const cursor = this.cursors.get(cursorId);
      if (
        !cursor ||
        cursor.client !== client ||
        cursor.registration !== registration ||
        cursor.grant !== grant ||
        cursor.revision !== revisionKey ||
        cursor.query !== queryKey
      )
        throw new BridgeError('CURSOR_EXPIRED');
      offset = cursor.offset;
      after = cursor.after;
    }
    const sourceQuery: TrackerSourceQuery = Object.freeze(
      query.kind === 'detail'
        ? { kind: 'detail', item: Object.freeze({ ...query.item }) }
        : ({
            ...base,
            ...('item' in query ? { item: Object.freeze({ ...query.item }) } : {}),
            offset,
          } as TrackerSourceQuery),
    );
    const check = () => {
      const current = this.access(client);
      if (
        current.grant !== grant ||
        current.registration !== registration ||
        JSON.stringify(trackerStamp(registration.api.stamp())) !== revisionKey
      )
        throw new BridgeError('STATE_CHANGED');
    };
    const result = await this.host.run(
      client,
      'citation-tracker',
      registration,
      signal,
      async (readSignal) => {
        check();
        return registration.api.read(
          sourceQuery,
          revision,
          readSignal,
          this.host.limits.maxResultBytes,
          check,
        );
      },
      providerError,
    );
    if (signal.aborted) throw new BridgeError('CANCELLED');
    try {
      check();
    } catch (error) {
      throw providerError(error);
    }
    const data = projectTrackerReadData(result, sourceQuery, revision);
    if (data.kind === 'records' && data.records.length && after !== undefined && data.records[0]!.id <= after)
      throw new BridgeError('INVALID_OUTPUT');
    const page: TrackerReadEnvelope = {
      schema: 'tracker.read.result.v1',
      requestId: this.host.runtime.createId(),
      providerId: 'citation-tracker',
      capabilityId:
        query.kind === 'records'
          ? 'tracker.records.read'
          : query.kind === 'detail'
            ? 'tracker.details.read'
            : 'tracker.relations.read',
      revision,
      coverage: {
        basis: 'tracker-collected-records',
        completeNetwork: false,
        monitoring: (result as { monitoring: 'current' | 'unavailable' }).monitoring,
      },
      data,
    };
    let nextId: string | undefined;
    const length =
      data.kind === 'records'
        ? data.records.length
        : data.kind === 'relations' && data.state === 'present'
          ? data.edges.length
          : 0;
    if ('hasMore' in data && data.hasMore) {
      nextId = this.host.runtime.createId();
      this.host.reserve(client, nextId, this.host.runtime.now() + 300_000, () => {
        this.cursors.delete(nextId!);
      });
      this.cursors.set(nextId, {
        client,
        registration,
        grant,
        revision: revisionKey,
        query: queryKey,
        offset: offset + length,
        ...(data.kind === 'records' ? { after: data.records.at(-1)!.id } : {}),
      });
      page.nextCursor = nextId;
    }
    if (new TextEncoder().encode(JSON.stringify(page)).byteLength > this.host.limits.maxResultBytes) {
      if (nextId) this.host.release(nextId);
      throw new BridgeError('RESULT_TOO_LARGE');
    }
    return page;
  }
}

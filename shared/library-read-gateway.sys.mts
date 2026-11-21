import { BridgeError } from './gateway-error.sys.mjs';
import type { SourceGatewayHost } from './gateway-core.sys.mjs';
import {
  libraryBinding,
  libraryScope,
  validateLibraryBinding,
  validateLibraryQuery,
  intersectLibraryScope,
  projectLibraryResult,
  isNotebookQuery,
  libraryRowKey,
  type LibraryBinding,
  type LibraryIdentity,
  type LibraryScope,
  type LibraryReadAPI,
  type LibraryQuery,
  type LibraryEnvelope,
} from './library-read-contract.sys.mjs';
type Grant = { binding: LibraryBinding };
type Cursor = {
  client: string;
  grant: Grant;
  queryDigest: string;
  scope: string;
  revision: number;
  policy: object;
  offset: number;
  api: LibraryReadAPI;
  after?: string;
};
const errors = new Set([
  'INVALID_INPUT',
  'FORBIDDEN',
  'PROVIDER_UNAVAILABLE',
  'STATE_CHANGED',
  'CURSOR_EXPIRED',
  'CANCELLED',
  'TIMEOUT',
  'BUSY',
  'RESULT_TOO_LARGE',
  'INVALID_OUTPUT',
  'CURSOR_LIMIT',
]);
const sourceError = (error: unknown) =>
  new BridgeError(error instanceof BridgeError && errors.has(error.code) ? error.code : 'PROVIDER_FAILED');
export class LibraryReadGateway {
  private api?: LibraryReadAPI;
  private grants = new Map<string, Grant>();
  private cursors = new Map<string, Cursor>();
  private scope: LibraryScope = libraryScope({ libraries: [], notes: false, text: false });
  private identities: readonly LibraryIdentity[] = [];
  private policy: object = {};
  private enabled = false;
  private closed = false;
  constructor(
    private readonly host: SourceGatewayHost,
    private readonly instanceId: () => string,
  ) {}
  register(api: LibraryReadAPI): () => void {
    if (this.closed || this.api) throw new BridgeError('PROVIDER_CONFLICT');
    if (
      !api ||
      typeof api.identity !== 'function' ||
      typeof api.revision !== 'function' ||
      typeof api.read !== 'function' ||
      typeof api.close !== 'function'
    )
      throw new BridgeError('INVALID_PROVIDER');
    this.api = api;
    return () => {
      if (this.api !== api) return;
      this.api = undefined;
      this.invalidate('PROVIDER_UNAVAILABLE');
      api.close();
    };
  }
  /** Trusted controls restrict immediately. There is no default Library grant. */
  setPolicy(enabled: boolean, input: LibraryScope, identities?: readonly LibraryIdentity[]): void {
    if (this.closed || typeof enabled !== 'boolean') throw new BridgeError('INVALID_INPUT');
    const scope = libraryScope(input),
      binding = libraryBinding(
        scope,
        identities ??
          scope.libraries.map((id) => {
            const pin = this.api?.identity(id);
            if (!pin) throw new BridgeError('PROVIDER_UNAVAILABLE');
            return pin;
          }),
      );
    this.enabled = enabled;
    this.scope = scope;
    this.identities = binding.identities;
    this.policy = {};
    this.invalidate('STATE_CHANGED');
  }
  getBinding(): LibraryBinding | undefined {
    if (!this.api || this.closed) return undefined;
    const identities = this.identities.filter(
      (pin) => JSON.stringify(this.api!.identity(pin.libraryID)) === JSON.stringify(pin),
    );
    return libraryBinding({ ...this.scope, libraries: identities.map((pin) => pin.libraryID) }, identities);
  }
  grant(client: string, value: unknown): void {
    const binding = validateLibraryBinding(value);
    if (
      this.closed ||
      !client ||
      client.length > 128 ||
      (!this.grants.has(client) && this.grants.size >= 128)
    )
      throw new BridgeError('INVALID_INPUT');
    this.revoke(client);
    this.grants.set(client, { binding });
  }
  revoke(client: string): void {
    this.grants.delete(client);
    this.host.abort(client, undefined, 'FORBIDDEN');
    for (const [id, cursor] of this.cursors) if (cursor.client === client) this.host.release(id);
  }
  private invalidate(code: string) {
    this.host.abort(undefined, undefined, code);
    for (const id of this.cursors.keys()) this.host.release(id);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.invalidate('PROVIDER_UNAVAILABLE');
    this.grants.clear();
    this.api?.close();
    this.api = undefined;
  }
  private access(client: string, query: LibraryQuery, queueLibraries: readonly number[] = []) {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    const grant = this.grants.get(client);
    if (!grant || !this.enabled) throw new BridgeError('FORBIDDEN');
    const current = this.getBinding();
    if (!current) throw new BridgeError('PROVIDER_UNAVAILABLE');
    const scope = intersectLibraryScope(grant.binding.scope, current.scope);
    scope.libraries = scope.libraries.filter(
      (id) =>
        JSON.stringify(grant.binding.identities.find((pin) => pin.libraryID === id)) ===
        JSON.stringify(current.identities.find((pin) => pin.libraryID === id)),
    );
    const libraryID =
      'item' in query
        ? query.item.libraryID
        : 'libraryID' in query
          ? query.libraryID
          : query.kind === 'notebook-list' || query.kind === 'notebook-queue'
            ? query.collection?.libraryID
            : undefined;
    // Out-of-scope identity and nonexistent identity have the same remote result.
    if (
      (libraryID !== undefined && !scope.libraries.includes(libraryID)) ||
      queueLibraries.some((id) => !scope.libraries.includes(id))
    )
      return { unavailable: true as const };
    if (
      (query.kind === 'children' && query.content !== 'attachments' && !scope.notes) ||
      (query.kind === 'items' && ['note', 'annotation'].includes(query.itemType ?? '') && !scope.notes) ||
      (isNotebookQuery(query) && !scope.notes) ||
      (query.kind === 'text' && !scope.text)
    )
      throw new BridgeError('FORBIDDEN');
    const api = this.api;
    if (!api) throw new BridgeError('PROVIDER_UNAVAILABLE');
    return { unavailable: false as const, grant, scope, api };
  }
  /** Trusted mutation coordinator needs the same effective, identity-pinned
   * read scope. This is not an authorization or registration route. */
  mutationBinding(client: string, item?: { libraryID: number; key: string }): LibraryBinding {
    const access = this.access(client, item ? { kind: 'detail', item } : { kind: 'libraries', limit: 1 });
    if (access.unavailable || !access.scope.notes || !access.scope.libraries.length)
      throw new BridgeError('FORBIDDEN');
    return libraryBinding(
      access.scope,
      access.grant.binding.identities.filter((pin) => access.scope.libraries.includes(pin.libraryID)),
    );
  }
  async query(client: string, input: LibraryQuery, signal: AbortSignal): Promise<LibraryEnvelope> {
    const query = validateLibraryQuery(input),
      queueLibraries =
        query.kind === 'notebook-queue' ? [...new Set(query.items?.map(({ libraryID }) => libraryID))] : [],
      access = this.access(client, query, queueLibraries);
    if (access.unavailable) {
      if (signal.aborted) throw new BridgeError('CANCELLED');
      if ('item' in query)
        return {
          schema: 'library.read.result.v1',
          requestId: this.host.runtime.createId(),
          instanceId: this.instanceId(),
          providerId: 'zotero-library',
          revision: 0,
          coverage: { basis: 'authorized-local-library', network: false },
          data: { state: 'not-found' },
        };
      throw new BridgeError('FORBIDDEN');
    }
    const { api, grant, scope } = access,
      scopeKey = JSON.stringify(scope),
      policy = this.policy,
      revision = api.revision();
    if (!Number.isSafeInteger(revision) || revision < 0) throw new BridgeError('PROVIDER_FAILED');
    const { cursor: cursorID, ...base } = query as LibraryQuery & { cursor?: string },
      queryDigest = this.host.runtime.sha256(JSON.stringify(base));
    this.host.expire();
    let offset = 0,
      after: string | undefined;
    if (cursorID) {
      const cursor = this.cursors.get(cursorID);
      if (
        !cursor ||
        cursor.client !== client ||
        cursor.api !== api ||
        cursor.grant !== grant ||
        cursor.queryDigest !== queryDigest ||
        cursor.scope !== scopeKey ||
        cursor.revision !== revision ||
        cursor.policy !== policy
      )
        throw new BridgeError('CURSOR_EXPIRED');
      offset = cursor.offset;
      after = cursor.after;
    }
    const check = () => {
      const current = this.access(client, query, queueLibraries);
      if (
        current.unavailable ||
        current.api !== api ||
        current.grant !== grant ||
        JSON.stringify(current.scope) !== scopeKey ||
        this.policy !== policy ||
        api.revision() !== revision
      )
        throw new BridgeError('STATE_CHANGED');
    };
    const result = await this.host.run(
      client,
      'zotero-library',
      api,
      signal,
      async (readSignal) => {
        const guard = () => {
          if (readSignal.aborted) throw new BridgeError('CANCELLED');
          check();
        };
        guard();
        const value = await api.read(
          { ...base, offset } as LibraryQuery & { offset: number },
          libraryScope(scope),
          readSignal,
          guard,
        );
        guard();
        return value;
      },
      sourceError,
    );
    check();
    if (signal.aborted) throw new BridgeError('CANCELLED');
    const data = projectLibraryResult(result, query, scope);
    if (data.state === 'page') {
      if (offset + data.rows.length > data.total || data.hasMore !== offset + data.rows.length < data.total)
        throw new BridgeError('INVALID_OUTPUT');
      for (let i = 0; i < data.rows.length; i++) {
        const row = data.rows[i]!;
        if (
          (i > 0 && libraryRowKey(row) <= libraryRowKey(data.rows[i - 1]!)) ||
          (i === 0 && after !== undefined && libraryRowKey(row) <= after)
        )
          throw new BridgeError('INVALID_OUTPUT');
        if ('libraryID' in query && 'item' in row && row.item.libraryID !== query.libraryID)
          throw new BridgeError('INVALID_OUTPUT');
        if (
          query.kind === 'children' &&
          (!('parent' in row) || JSON.stringify(row.parent) !== JSON.stringify(query.item))
        )
          throw new BridgeError('INVALID_OUTPUT');
      }
    }
    const envelope: LibraryEnvelope = {
      schema: 'library.read.result.v1',
      requestId: this.host.runtime.createId(),
      instanceId: this.instanceId(),
      providerId: 'zotero-library',
      revision,
      coverage: { basis: 'authorized-local-library', network: false },
      data,
    };
    let next: string | undefined;
    if ('hasMore' in data && data.hasMore) {
      next = this.host.runtime.createId();
      const id = next;
      this.host.reserve(
        client,
        id,
        this.host.runtime.now() + 300000,
        this.cursors.delete.bind(this.cursors, id),
      );
      this.cursors.set(id, {
        client,
        grant,
        queryDigest,
        scope: scopeKey,
        revision,
        policy,
        offset:
          offset + (data.state === 'page' ? data.rows.length : data.state === 'text' ? data.text.length : 0),
        api,
        ...(data.state === 'page' && data.rows.length ? { after: libraryRowKey(data.rows.at(-1)!) } : {}),
      });
      envelope.nextCursor = id;
    }
    if (new TextEncoder().encode(JSON.stringify(envelope)).length > this.host.limits.maxResultBytes) {
      if (next) this.host.release(next);
      throw new BridgeError('RESULT_TOO_LARGE');
    }
    return envelope;
  }
}

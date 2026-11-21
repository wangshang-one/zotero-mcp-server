import { PairingError, type VersionedPairingAuthority } from './pairing-core.sys.mjs';
import { BridgeError } from './gateway-core.sys.mjs';
import { wireErrorCode } from './bridge-protocol.sys.mjs';
import type { BridgeIdentity } from './bridge-protocol.sys.mjs';
import { validateTrackerReadQuery, type TrackerReadQuery } from './tracker-read-contract.sys.mjs';
import { validateLibraryQuery, type LibraryQuery } from './library-read-contract.sys.mjs';

type RoutingAuthority = Pick<
  VersionedPairingAuthority<string, { readonly providerId: string }, 5>,
  'request' | 'sessionStatus' | 'claim' | 'cancel' | 'ownStatus' | 'activate'
> & {
  identity(): BridgeIdentity;
  authorize(token: string): { clientId: string; sources: string[] };
};

/** Bounded Socket application protocol, not a new MCP transport or OAuth flow.
 * Only the bridge 4 / provider contract 5 envelope is routed. */
export class PairingRouter {
  constructor(
    private readonly authority: RoutingAuthority,
    private readonly readCompleted: () => void,
    private readonly trackerRead: (
      client: string,
      query: TrackerReadQuery,
      signal: AbortSignal,
    ) => Promise<object>,
    private readonly libraryRead: (
      client: string,
      query: LibraryQuery,
      signal: AbortSignal,
    ) => Promise<object>,
  ) {}
  async handle(input: unknown, signal: AbortSignal): Promise<object> {
    return this.route(input, signal, false);
  }
  private async route(input: unknown, signal: AbortSignal, bound: boolean): Promise<object> {
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new PairingError('INVALID_INPUT');
      const value = input as Record<string, unknown>,
        operation = value.operation;
      const shape = (required: string[], optional: string[] = []) => {
        if (
          required.some((key) => !(key in value)) ||
          Object.keys(value).some((key) => !['operation', ...required, ...optional].includes(key))
        )
          throw new PairingError('INVALID_INPUT');
      };
      const proof = () => {
        if (typeof value.sessionId !== 'string' || typeof value.sessionSecret !== 'string')
          throw new PairingError('INVALID_INPUT');
      };
      const token = () => {
        if (typeof value.token !== 'string') throw new PairingError('INVALID_INPUT');
        return value.token;
      };
      if (operation === 'bridge.hello' || operation === 'bridge.call') {
        if (bound) throw new PairingError('INVALID_INPUT');
        shape(['instanceId', 'bridgeVersion', ...(operation === 'bridge.call' ? ['request'] : [])]);
        const identity = this.authority.identity();
        if (
          identity.bridgeVersion !== 4 ||
          identity.providerContractVersion !== 5 ||
          identity.synthetic !== false
        )
          throw new PairingError('INCOMPATIBLE_PROTOCOL');
        if (value.bridgeVersion !== identity.bridgeVersion) throw new PairingError('INCOMPATIBLE_PROTOCOL');
        if (value.instanceId !== identity.instanceId) throw new PairingError('INSTANCE_MISMATCH');
        return operation === 'bridge.hello' ? identity : await this.route(value.request, signal, true);
      }
      if (!bound) throw new PairingError('INCOMPATIBLE_PROTOCOL');
      if (operation === 'library.read') {
        shape(['token', 'query']);
        const principal = this.authority.authorize(token());
        if (!principal.sources.includes('zotero-library')) throw new PairingError('FORBIDDEN');
        const result = await this.libraryRead(principal.clientId, validateLibraryQuery(value.query), signal);
        this.authority.authorize(token());
        this.readCompleted();
        return result;
      }
      if (operation === 'tracker.read') {
        shape(['token', 'query']);
        const principal = this.authority.authorize(token());
        if (!principal.sources.includes('citation-tracker')) throw new PairingError('FORBIDDEN');
        const result = await this.trackerRead(
          principal.clientId,
          validateTrackerReadQuery(value.query),
          signal,
        );
        this.authority.authorize(token());
        this.readCompleted();
        return result;
      }
      if (operation === 'pair.request') {
        shape(['name']);
        if (typeof value.name !== 'string') throw new PairingError('INVALID_INPUT');
        return await this.authority.request(value.name);
      }
      if (operation === 'pair.status' || operation === 'pair.claim' || operation === 'pair.cancel') {
        shape(['sessionId', 'sessionSecret']);
        proof();
        const id = value.sessionId as string,
          secret = value.sessionSecret as string;
        if (operation === 'pair.status') return this.authority.sessionStatus(id, secret);
        if (operation === 'pair.claim') return await this.authority.claim(id, secret);
        await this.authority.cancel(id, secret);
        return { cancelled: true };
      }
      if (operation === 'client.status' || operation === 'client.activate') {
        shape(['token']);
        return operation === 'client.status'
          ? this.authority.ownStatus(token())
          : await this.authority.activate(token());
      }
      if (operation === 'query') {
        // Retired synthetic read. Bridge 4 still answers it exactly as before
        // (validated, then never granted) until the protocol reset in Z1.
        shape(['token', 'provider'], ['limit', 'cursor']);
        this.authority.authorize(token());
        if (
          (value.provider !== 'synthetic.alpha' && value.provider !== 'synthetic.beta') ||
          (value.limit !== undefined &&
            (!Number.isInteger(value.limit) ||
              (value.limit as number) < 1 ||
              (value.limit as number) > 200)) ||
          (value.cursor !== undefined && (typeof value.cursor !== 'string' || value.cursor.length > 100))
        )
          throw new PairingError('INVALID_INPUT');
        throw new PairingError('FORBIDDEN');
      }
      throw new PairingError('INVALID_OPERATION');
    } catch (error) {
      return {
        error: wireErrorCode(
          error instanceof PairingError || error instanceof BridgeError ? error.code : undefined,
          true,
        ),
      };
    }
  }
}

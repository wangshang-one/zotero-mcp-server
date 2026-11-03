import { z } from 'zod';
import { PairingError } from '../shared/pairing-error.sys.mjs';
import { socketFrameRequest } from './socket-transport.js';
import type { PairingTransport } from './pairing-client.js';
import { checkBridgeIdentity, remoteErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { syntheticPageSchema } from './page-schema.js';
import type { BridgeIdentity } from '../shared/bridge-protocol.sys.mjs';

const uuid = z.string().uuid(), secret = z.string().regex(/^[a-f0-9]{64}$/);
const status = z.object({ instanceId: uuid, clientId: uuid, state: z.enum(['pending','active','invalid','revoked']) }).strict();
const session = z.object({ sessionId: uuid, clientId: uuid, sessionSecret: secret, verificationCode: z.string().regex(/^\d{6}$/), expiresAt: z.number().int().nonnegative() }).strict();

/** Setup transport only; never registered as MCP model-callable tools. */
export class PairingSocketClient implements PairingTransport {
  constructor(private readonly port: number, private readonly binding?: { instanceId: string; bridgeVersion: 1 | 2 | 3 | 4 }, private readonly defaultSignal?: AbortSignal) {}
  protected peerError(response: unknown) { return remoteErrorCode(response); }
  protected socketLimits() {return {maxResponseBytes:4096,timeoutMs:3000};}
  protected async call<T>(operation: string, fields: object, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const request = { operation, ...fields };
    const response = await socketFrameRequest(this.port, this.binding && operation !== 'bridge.hello' ?
      { operation: 'bridge.call', ...this.binding, request } : request, signal ?? this.defaultSignal,this.socketLimits());
    const error = this.peerError(response); if (error) throw new PairingError(error);
    const parsed = schema.safeParse(response); if (!parsed.success) throw new PairingError('INVALID_RESPONSE'); return parsed.data;
  }
  async verify(instanceId: string, signal?: AbortSignal): Promise<BridgeIdentity> {
    const checked = checkBridgeIdentity(await this.call('bridge.hello', { instanceId, bridgeVersion: 1 }, z.unknown(), signal), instanceId);
    if ('error' in checked) throw new PairingError(checked.error);
    return checked.identity;
  }
  read(token: string, source: 'synthetic.alpha' | 'synthetic.beta', signal: AbortSignal, limit = 50, cursor?: string) {
    return this.call('query', { token, provider: source, limit, ...(cursor ? { cursor } : {}) }, syntheticPageSchema(source, limit), signal);
  }
  request(name: string) { return this.call('pair.request', { name }, session); }
  sessionStatus(sessionId: string, sessionSecret: string) {
    return this.call('pair.status', { sessionId, sessionSecret }, z.object({ state: z.enum(['waiting','approved','pending']), verificationCode: z.string().regex(/^\d{6}$/), expiresAt: z.number().int().nonnegative() }).strict());
  }
  claim(sessionId: string, sessionSecret: string) {
    return this.call('pair.claim', { sessionId, sessionSecret }, z.object({ instanceId: uuid, clientId: uuid, token: secret, expiresAt: z.number().int().nonnegative() }).strict());
  }
  activate(token: string) { return this.call('client.activate', { token }, status); }
  ownStatus(token: string) { return this.call('client.status', { token }, status); }
  async cancel(sessionId: string, sessionSecret: string) { await this.call('pair.cancel', { sessionId, sessionSecret }, z.object({ cancelled: z.literal(true) }).strict()); }
}

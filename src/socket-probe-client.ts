/** Retained synthetic probe adapter. Common framing belongs to socket-transport. */
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { remoteErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { syntheticPageSchema } from './page-schema.js';
import { socketFrameRequest } from './socket-transport.js';
// Preserve existing probe/test imports without making the product depend on them.
export { frame, socketFrameRequest } from './socket-transport.js';
export function socketRequest(port: number, token: string, operation: string, signal = new AbortController().signal,
  query?: { provider: string; limit?: number; cursor?: string }): Promise<unknown> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) throw new BridgeError('INVALID_PROBE_CONFIG');
  return socketFrameRequest(port, { token, operation, ...query }, signal);
}
export class SocketProbeClient {
  constructor(private readonly port: number, private readonly token: string) {}
  async read(source: 'synthetic.alpha' | 'synthetic.beta', signal: AbortSignal, limit = 50, cursor?: string) {
    const response = await socketRequest(this.port, this.token, 'query', signal, { provider: source, limit, ...(cursor ? { cursor } : {}) });
    const error = remoteErrorCode(response);
    if (error) throw new BridgeError(error);
    const result = syntheticPageSchema(source, limit).safeParse(response);
    if (!result.success) throw new BridgeError('INVALID_RESPONSE');
    return result.data;
  }
}

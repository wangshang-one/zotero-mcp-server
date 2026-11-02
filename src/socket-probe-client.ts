import { connect } from 'node:net';
import { BridgeError } from './gateway.js';
import { remoteErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { syntheticPageSchema } from './page-schema.js';

export function frame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > 4096) throw new BridgeError('REQUEST_TOO_LARGE');
  const header = Buffer.alloc(8); header.write('ZMP1'); header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}
export function socketRequest(port: number, token: string, operation: string, signal = new AbortController().signal,
  query?: { provider: string; limit?: number; cursor?: string }): Promise<unknown> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) throw new BridgeError('INVALID_PROBE_CONFIG');
  return socketFrameRequest(port, { token, operation, ...query }, signal);
}
export function socketFrameRequest(port: number, request: unknown, signal = new AbortController().signal, limits = {maxResponseBytes:4096,timeoutMs:3000}): Promise<unknown> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BridgeError('INVALID_PROBE_CONFIG');
  if (!Number.isSafeInteger(limits.maxResponseBytes) || limits.maxResponseBytes < 2 || limits.maxResponseBytes > 256*1024 ||
    !Number.isSafeInteger(limits.timeoutMs) || limits.timeoutMs < 1 || limits.timeoutMs > 12000) throw new BridgeError('INVALID_PROBE_CONFIG');
  const outgoing = frame(request);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    let bytes = Buffer.alloc(0), done = false;
    const finish = (error?: Error, value?: unknown) => {
      if (done) return; done = true; clearTimeout(timer); signal.removeEventListener('abort', cancel); socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    const cancel = () => finish(new BridgeError('CANCELLED'));
    const timer = setTimeout(() => finish(new BridgeError('TIMEOUT')), limits.timeoutMs);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) { cancel(); return; }
    socket.on('connect', () => { socket.write(outgoing); });
    socket.on('data', chunk => {
      if (bytes.length + chunk.length > limits.maxResponseBytes+8) { finish(new BridgeError('RESULT_TOO_LARGE')); return; }
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length < 8) return;
      const length = bytes.readUInt32BE(4);
      if (bytes.subarray(0, 4).toString() !== 'ZMP1' || length > limits.maxResponseBytes || length < 2 || bytes.length > length + 8) {
        finish(new BridgeError('INVALID_RESPONSE')); return;
      }
      if (bytes.length === length + 8) {
        try { finish(undefined, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(8)))); }
        catch { finish(new BridgeError('INVALID_RESPONSE')); }
      }
    });
    socket.on('error', () => finish(new BridgeError('BRIDGE_UNAVAILABLE')));
    socket.on('close', () => { if (!done) finish(new BridgeError('CONNECTION_CLOSED')); });
  });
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

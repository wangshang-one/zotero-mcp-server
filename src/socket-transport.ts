/** Common Node ZMP1 framing and loopback request transport. */
import { connect } from 'node:net';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { IDENTIFIER_SOCKET_MS } from '../shared/item-identifier.sys.mjs';
import { SOCKET_REQUEST_BYTES, SOCKET_RESPONSE_BYTES } from '../shared/bridge-protocol.sys.mjs';

export function frame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > SOCKET_REQUEST_BYTES) throw new BridgeError('REQUEST_TOO_LARGE');
  const header = Buffer.alloc(8);
  header.write('ZMP1');
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}
export function socketFrameRequest(
  port: number,
  request: unknown,
  signal = new AbortController().signal,
  limits = { maxResponseBytes: 4096, timeoutMs: 3000 },
): Promise<unknown> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BridgeError('INVALID_PROBE_CONFIG');
  if (
    !Number.isSafeInteger(limits.maxResponseBytes) ||
    limits.maxResponseBytes < 2 ||
    limits.maxResponseBytes > SOCKET_RESPONSE_BYTES ||
    !Number.isSafeInteger(limits.timeoutMs) ||
    limits.timeoutMs < 1 ||
    (limits.timeoutMs > 12000 && limits.timeoutMs !== IDENTIFIER_SOCKET_MS)
  )
    throw new BridgeError('INVALID_PROBE_CONFIG');
  const outgoing = frame(request);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    let bytes = Buffer.alloc(0),
      done = false;
    const finish = (error?: Error, value?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const cancel = () => finish(new BridgeError('CANCELLED'));
    const timer = setTimeout(() => finish(new BridgeError('TIMEOUT')), limits.timeoutMs);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) {
      cancel();
      return;
    }
    socket.on('connect', () => {
      socket.write(outgoing);
    });
    socket.on('data', (chunk) => {
      if (bytes.length + chunk.length > limits.maxResponseBytes + 8) {
        finish(new BridgeError('RESULT_TOO_LARGE'));
        return;
      }
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length < 8) return;
      const length = bytes.readUInt32BE(4);
      if (
        bytes.subarray(0, 4).toString() !== 'ZMP1' ||
        length > limits.maxResponseBytes ||
        length < 2 ||
        bytes.length > length + 8
      ) {
        finish(new BridgeError('INVALID_RESPONSE'));
        return;
      }
      if (bytes.length === length + 8) {
        try {
          finish(undefined, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(8))));
        } catch {
          finish(new BridgeError('INVALID_RESPONSE'));
        }
      }
    });
    socket.on('error', () => finish(new BridgeError('BRIDGE_UNAVAILABLE')));
    socket.on('close', () => {
      if (!done) finish(new BridgeError('CONNECTION_CLOSED'));
    });
  });
}

import { request } from 'node:http';
import { z } from 'zod';
import { BridgeError } from './gateway.js';

const probePage = z.object({ synthetic: z.literal(true), providerId: z.literal('synthetic.alpha'),
  data: z.array(z.object({ id: z.string().max(128), title: z.string().max(4096) }).strict()).max(200),
}).strict();

/** Synthetic endpoint only: never accepts arbitrary URLs, headers or credentials from tools. */
export class ProbeClient {
  constructor(private readonly port: number, private readonly token: string) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) {
      throw new BridgeError('INVALID_PROBE_CONFIG');
    }
  }
  async read(source: 'synthetic.alpha' | 'synthetic.beta', signal: AbortSignal) {
    if (source !== 'synthetic.alpha' && source !== 'synthetic.beta') throw new BridgeError('INVALID_INPUT');
    const timeout = AbortSignal.timeout(5000);
    const combined = AbortSignal.any([signal, timeout]);
    return new Promise<z.infer<typeof probePage>>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: this.port,
        path: `/synthetic/${source === 'synthetic.alpha' ? 'alpha' : 'beta'}`, method: 'GET',
        agent: false, signal: combined, maxHeaderSize: 8192,
        headers: { Authorization: `Bearer ${this.token}` },
      }, response => {
        const status = response.statusCode;
        if (status !== 200) {
          response.destroy();
          reject(new BridgeError(status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : 'BRIDGE_REJECTED'));
          return;
        }
        if (!response.headers['content-type']?.startsWith('application/json')) {
          response.destroy(); reject(new BridgeError('INVALID_RESPONSE')); return;
        }
        const chunks: Buffer[] = []; let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2 * 1024 * 1024) {
            response.destroy(); reject(new BridgeError('RESULT_TOO_LARGE')); return;
          }
          chunks.push(chunk);
        });
        response.on('error', () => reject(new BridgeError('BRIDGE_UNAVAILABLE')));
        response.on('end', () => {
          if (combined.aborted) { reject(new BridgeError('CANCELLED')); return; }
          try { resolve(probePage.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))); }
          catch { reject(new BridgeError('INVALID_RESPONSE')); }
        });
      });
      req.on('error', () => reject(new BridgeError(signal.aborted ? 'CANCELLED' : timeout.aborted ? 'TIMEOUT' : 'BRIDGE_UNAVAILABLE')));
      req.end();
    });
  }
}

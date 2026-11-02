import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { socketRequest, frame } from '../src/socket-probe-client.js';

async function serve(handler: (socket: Socket) => void, action: (port: number) => Promise<void>) {
  const peers = new Set<Socket>();
  const server = createServer(socket => { peers.add(socket); socket.on('close', () => peers.delete(socket)); socket.on('error', () => {}); handler(socket); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try { await action(address.port); }
  finally { for (const socket of peers) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); }
}
test('socket client reassembles fragmented response', async () => {
  await serve(socket => socket.once('data', () => {
    const bytes = frame({ synthetic: true }); socket.write(bytes.subarray(0, 3));
    setTimeout(() => socket.end(bytes.subarray(3)), 10);
  }), async port => { assert.deepEqual(await socketRequest(port, 'a'.repeat(64), 'alpha'), { synthetic: true }); });
});
test('socket client rejects oversized declaration and truncated frame', async () => {
  await serve(socket => socket.once('data', () => { const bytes = Buffer.from('ZMP1\0\0\0\0'); bytes.writeUInt32BE(4097, 4); socket.end(bytes); }), async port => {
    await assert.rejects(socketRequest(port, 'a'.repeat(64), 'alpha'), /INVALID_RESPONSE/);
  });
  await serve(socket => socket.once('data', () => socket.end(Buffer.from('ZMP1'))), async port => {
    await assert.rejects(socketRequest(port, 'a'.repeat(64), 'alpha'), /CONNECTION_CLOSED/);
  });
});
test('socket client cancellation closes an outstanding request', async () => {
  const abort = new AbortController();
  await serve(socket => socket.once('data', () => abort.abort()), async port => {
    await assert.rejects(socketRequest(port, 'a'.repeat(64), 'alpha', abort.signal), /CANCELLED/);
  });
});

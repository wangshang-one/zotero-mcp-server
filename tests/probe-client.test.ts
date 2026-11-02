import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { once } from 'node:events';
import { ProbeClient } from '../src/probe-client.js';

async function withServer(handler: RequestListener, run: (client: ProbeClient) => Promise<void>) {
  const server = createServer(handler); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  try { await run(new ProbeClient(address.port, 'a'.repeat(64))); }
  finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
}
test('HTTP adapter refuses redirects without sending credentials to destination', async () => {
  let requests = 0;
  await withServer((_req, res) => { requests++; res.writeHead(302, { Location: '/elsewhere' }); res.end(); }, async client => {
    await assert.rejects(client.read('synthetic.alpha', new AbortController().signal), /BRIDGE_REJECTED/);
    assert.equal(requests, 1);
  });
});
test('HTTP adapter rejects oversized and non-synthetic responses', async () => {
  await withServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('x'.repeat(2 * 1024 * 1024 + 1)); }, async client => {
    await assert.rejects(client.read('synthetic.alpha', new AbortController().signal), /RESULT_TOO_LARGE/);
  });
  await withServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('{"synthetic":false}'); }, async client => {
    await assert.rejects(client.read('synthetic.alpha', new AbortController().signal), /INVALID_RESPONSE/);
  });
});
test('HTTP adapter cancels an in-flight response', async () => {
  const abort = new AbortController();
  await withServer(() => { abort.abort(); }, async client => {
    await assert.rejects(client.read('synthetic.alpha', abort.signal), /CANCELLED/);
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { frame } from '../src/socket-probe-client.js';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';

test('IPC-bootstrapped MCP stays alive for repeated reads and exits after stdin EOF', { timeout: 20000 }, async () => {
  const peers = new Set<Socket>();
  const server = createServer(socket => {
    peers.add(socket); socket.on('error', () => {}); socket.once('close', () => peers.delete(socket));
    let request = Buffer.alloc(0);
    socket.on('data', chunk => {
      request = Buffer.concat([request, chunk]);
      if (request.length < 8 || request.length < request.readUInt32BE(4) + 8) return;
      socket.end(frame({ requestId: randomUUID(), capabilityId: 'synthetic.read', providerId: 'synthetic.alpha', revision: 1, synthetic: true,
        coverage: { basis: 'synthetic-fixture', returned: 1, hasMore: false }, warnings: [],
        data: [{ id: 'alpha:0', title: 'Synthetic record 0' }] }));
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  try {
    for (let round = 0; round < 3; round++) {
      const child = fork(fileURLToPath(new URL('../src/probe-main.js', import.meta.url)),
        ['--synthetic-probe','--lifecycle-diagnostics'], { stdio: ['pipe','pipe','pipe','ipc','pipe'], execArgv: [] });
      const exited = once(child, 'exit');
      const diagnosticPipe = child.stdio[4] as Readable;
      let diagnostics = '', stderr = '';
      diagnosticPipe.on('data', chunk => { if (diagnostics.length < 8192) diagnostics += String(chunk).slice(0, 8192 - diagnostics.length); });
      child.stderr!.on('data', chunk => { stderr += String(chunk); });
      child.send({ port: address.port, token: 'a'.repeat(64), transport: 'bounded-socket' });
      const client = new Client({ name: 'process-regression', version: '0.0.0' });
      let exitResult: unknown[] = [];
      let failure: string | undefined;
      try {
        await client.connect(new StdioServerTransport(child.stdout!, child.stdin!));
        for (let index = 0; index < 200; index++) {
          const result = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } });
          assert.notEqual(result.isError, true, `round ${round}, request ${index}`);
          assert.equal((result.structuredContent as { synthetic: boolean }).synthetic, true);
        }
        assert.equal(child.exitCode, null);
        assert.equal(child.stdout!.readableEnded, false);
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        failure = typeof code === 'string' && /^[A-Z_]{1,64}$/.test(code) ? code : 'TEST_FAILED';
        // Allow a premature process exit to be observed before deliberate cleanup.
        await new Promise(resolve => setTimeout(resolve, 100));
      } finally {
        await client.close(); child.stdin!.end();
        const timer = setTimeout(() => child.kill(), 2000);
        try { exitResult = await exited; } finally { clearTimeout(timer); }
      }
      // Wait for the diagnostic pipe to drain after the child exit event.
      if (!diagnosticPipe.readableEnded) await once(diagnosticPipe, 'end');
      if (failure) assert.fail(`Probe ${failure}; exit ${JSON.stringify(exitResult)}; lifecycle ${diagnostics}`);
      assert.deepEqual(exitResult, [0, null]); assert.equal(stderr, '');
      const events = diagnostics.trim().split('\n').map(line => JSON.parse(line));
      assert.ok(events.some(event => event.event === 'stdin-end' && event.stdinEnded === true));
      assert.ok(events.some(event => event.event === 'exit' && event.code === 0));
      assert.equal(diagnostics.includes('a'.repeat(64)), false);
    }
  } finally {
    for (const peer of peers) peer.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

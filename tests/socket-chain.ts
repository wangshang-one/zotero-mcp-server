import { connect } from 'node:net';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { socketRequest, frame } from '../src/socket-probe-client.js';
import { z } from 'zod';
import { hostSourceChecks } from './host-source-checks.js';

let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const config = z.object({ port: z.number().int(), token: z.string().regex(/^[a-f0-9]{64}$/), output: z.string(),
  readSamples: z.number().int().min(1).max(200).default(1), controlDir: z.string().optional() }).strict().parse(JSON.parse(input));
const results: { name: string; passed: boolean; code?: string }[] = [];
async function check(name: string, action: () => Promise<void>) {
  try { await action(); results.push({ name, passed: true }); }
  catch (error) {
    // Keep only known error codes, never request data or arbitrary exception text.
    const sdkCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    const code = error instanceof Error && /^(CONNECTION_CLOSED|BRIDGE_UNAVAILABLE|TIMEOUT|UNAUTHENTICATED|INVALID_RESPONSE|RESULT_TOO_LARGE|INTERNAL_ERROR)$/.test(error.message) ? error.message :
      typeof sdkCode === 'number' && Number.isSafeInteger(sdkCode) ? `SDK_${sdkCode}` :
      typeof sdkCode === 'string' && /^[A-Z_]{1,64}$/.test(sdkCode) ? `SDK_${sdkCode}` :
      error instanceof Error && error.name === 'AssertionError' ? 'ASSERTION_FAILED' :
      error instanceof Error && error.name === 'ZodError' ? 'INVALID_RESPONSE' : 'TEST_OPERATION_FAILED';
    results.push({ name, passed: false, ...(code ? { code } : {}) });
  }
  await writeFile(config.output, JSON.stringify(results, null, 2));
}
async function closes(payload?: Buffer, trickle = false, maxMs = 1000) {
  const socket = connect(config.port, '127.0.0.1'); socket.on('error', () => {});
  const closed = once(socket, 'close'); await once(socket, 'connect');
  const start = Date.now(); if (payload) socket.write(payload);
  const interval = trickle ? setInterval(() => socket.write(Buffer.from([0])), 200) : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Still open')), maxMs); })]);
    assert.ok(Date.now() - start < maxMs);
  } finally { clearTimeout(timer); clearInterval(interval); socket.destroy(); }
}
await check('oversize-header-rejected-before-body', async () => {
  const header = Buffer.alloc(8); header.write('ZMP1'); header.writeUInt32BE(4097, 4); await closes(header);
});
await check('browser-http-rejected', () => closes(Buffer.from('GET / HTTP/1.1\r\n')));
await check('idle-connection-deadline', () => closes(undefined, false, 2500));
await check('trickle-cannot-reset-deadline', () => {
  const header = Buffer.alloc(8); header.write('ZMP1'); header.writeUInt32BE(100, 4); return closes(header, true, 2500);
});
await check('connection-count-limit', async () => {
  const sockets = Array.from({ length: 8 }, () => connect(config.port, '127.0.0.1'));
  try { await Promise.all(sockets.map(socket => once(socket, 'connect'))); await closes(undefined, false, 800); }
  finally { for (const socket of sockets) socket.destroy(); }
  await new Promise(resolve => setTimeout(resolve, 100));
});
await check('wrong-token-rejected', async () => { assert.deepEqual(await socketRequest(config.port, '0'.repeat(64), 'alpha'), { error: 'UNAUTHENTICATED' }); });
await check('valid-after-malformed-traffic', async () => { z.object({ synthetic: z.literal(true) }).parse(await socketRequest(config.port, config.token, 'alpha')); });
await check('fragmented-valid-frame', async () => {
  const socket = connect(config.port, '127.0.0.1'); await once(socket, 'connect');
  const response = Promise.race([once(socket, 'data'), once(socket, 'close').then(() => { throw new Error('Closed before response'); })]); const data = frame({ token: config.token, operation: 'alpha' });
  socket.write(data.subarray(0, 3)); await new Promise(resolve => setTimeout(resolve, 20)); socket.write(data.subarray(3));
  const timer = setTimeout(() => socket.destroy(), 2000);
  try { const [body] = await response; assert.ok((body as Buffer).includes(Buffer.from('synthetic'))); }
  finally { clearTimeout(timer); socket.destroy(); }
});
const child = fork(fileURLToPath(new URL('../src/probe-main.js', import.meta.url)), ['--synthetic-probe','--lifecycle-diagnostics'], { stdio: ['pipe', 'pipe', 'pipe', 'ipc','pipe'], execArgv: [] });
const exit = once(child, 'exit'); let stderr = ''; child.stderr!.on('data', c => { stderr += c; });
let diagnostics = '';
child.stdio[4]!.on('data', chunk => { if (diagnostics.length < 8192) diagnostics += String(chunk).slice(0, 8192 - diagnostics.length); });
let closingChild = false;
let pipeClosed = false;
child.once('exit', (code, signal) => {
  if (!closingChild) results.push({ name: 'mcp-child-premature-exit', passed: false,
    code: signal && /^SIG[A-Z]+$/.test(signal) ? signal : `EXIT_${code}` });
});
child.send({ port: config.port, token: config.token, transport: 'bounded-socket' });
const client = new Client({ name: 'socket-chain-test', version: '0.0.0' });
try {
  const transport = new StdioServerTransport(child.stdout!, child.stdin!);
  await client.connect(transport);
  const onError = transport.onerror;
  transport.onerror = error => {
    const hostCode = 'code' in error ? error.code : undefined;
    results.push({ name: 'mcp-transport-error', passed: false,
      code: typeof hostCode === 'string' && /^[A-Z_]{1,64}$/.test(hostCode) ? hostCode : 'TRANSPORT_ERROR' });
    onError?.(error);
  };
  const onClose = transport.onclose;
  transport.onclose = () => {
    pipeClosed = true;
    if (!closingChild) results.push({ name: 'mcp-transport-premature-close', passed: false,
      code: `OUT_END_${Number(child.stdout!.readableEnded)}_OUT_DESTROYED_${Number(child.stdout!.destroyed)}_IN_DESTROYED_${Number(child.stdin!.destroyed)}` });
    onClose?.();
  };
  for (let index = 0; index < config.readSamples; index++) {
    if (pipeClosed) {
      // Yield for the child exit event instead of producing immediate failures for
      // every remaining request after the pipe has already ended.
      await new Promise(resolve => setTimeout(resolve, 100));
      results.push({ name: 'mcp-sample-run-interrupted', passed: false, code: `COMPLETED_${index}_OF_${config.readSamples}` });
      break;
    }
    await check(index === 0 ? 'mcp-socket-zotero-read' : `mcp-repeated-read-${index + 1}`, async () => {
      const result = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } });
      if (result.isError && Array.isArray(result.content)) {
        const message = result.content.find(entry => entry.type === 'text');
        if (message?.type === 'text' && typeof message.text === 'string') throw new Error(message.text);
      }
      assert.notEqual(result.isError, true); z.object({ synthetic: z.literal(true) }).parse(result.structuredContent);
    });
  }
  await check('mcp-socket-zotero-denial', async () => {
    const result = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.beta' } });
    assert.equal(result.isError, true); assert.match(JSON.stringify(result.content), /FORBIDDEN/);
  });
  if (config.controlDir && !pipeClosed) await hostSourceChecks({ ...config, controlDir: config.controlDir }, client, check);
} catch { results.push({ name: 'mcp-start', passed: false }); }
finally { closingChild = true; await client.close(); child.stdin!.end(); const timer = setTimeout(() => child.kill(), 2000); await exit; clearTimeout(timer); }
// This stream contains only fixed lifecycle fields emitted by our own child.
await writeFile(config.output.replace(/\.json$/, '-process.jsonl'), diagnostics);
results.push({ name: 'mcp-stderr-clean', passed: stderr === '' });
await check('authenticated-stop', async () => { assert.deepEqual(await socketRequest(config.port, config.token, 'stop'), { stopped: true }); });
await writeFile(config.output, JSON.stringify(results, null, 2));
process.exitCode = results.some(result => !result.passed) ? 1 : 0;

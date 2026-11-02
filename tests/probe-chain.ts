import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { request } from 'node:http';
import { connect } from 'node:net';
import { writeFile } from 'node:fs/promises';
import { z } from 'zod';

// Not part of npm test: invoked only by the isolated Zotero profile harness.
const results: { name: string; passed: boolean; detail?: string }[] = [];
const chunks: Buffer[] = []; let size = 0;
for await (const chunk of process.stdin) {
  const data = Buffer.from(chunk); size += data.length;
  if (size > 4096) throw new Error('Bootstrap too large'); chunks.push(data);
}
const config = z.object({ port: z.number().int(), token: z.string().regex(/^[a-f0-9]{64}$/),
  output: z.string() }).strict().parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));

async function check(name: string, action: () => Promise<void>) {
  try { await action(); results.push({ name, passed: true }); }
  catch { results.push({ name, passed: false }); }
}
async function httpStatus(headers: Record<string, string>, body?: string) {
  return new Promise<number>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: config.port, path: '/synthetic/alpha',
      method: body ? 'POST' : 'GET', agent: false, headers,
      signal: AbortSignal.timeout(5000) }, response => { response.resume(); resolve(response.statusCode ?? 0); });
    req.on('error', reject); req.end(body);
  });
}
await check('wrong-token-rejected', async () => {
  assert.equal(await httpStatus({ Authorization: `Bearer ${'0'.repeat(64)}` }), 401);
});
await check('wrong-host-rejected', async () => {
  const status = await httpStatus({ Host: 'example.invalid', Authorization: `Bearer ${config.token}` });
  assert.ok(status === 400 || status === 403);
});
await check('complete-oversize-body-rejected', async () => {
  const body = 'x'.repeat(262145);
  assert.equal(await httpStatus({ Authorization: `Bearer ${config.token}`, 'Content-Length': String(body.length) }, body), 400);
});
// Diagnostic, not a passing size-limit test: observe whether rejection occurs before reading the body.
await check('prebody-limit-measurement', async () => {
  const socket = connect(config.port, '127.0.0.1');
  await once(socket, 'connect');
  let received = false; socket.on('data', () => { received = true; });
  socket.on('error', () => {});
  socket.write(`POST /synthetic/alpha HTTP/1.1\r\nHost: 127.0.0.1:${config.port}\r\nContent-Length: 262145\r\n\r\n`);
  await new Promise(resolve => setTimeout(resolve, 500)); socket.destroy();
  results.push({ name: 'early-body-rejection-observed', passed: received,
    detail: received ? 'Response arrived before body' : 'No rejection within 500ms; parser body budget remains unverified' });
});

const child = fork(fileURLToPath(new URL('../src/probe-main.js', import.meta.url)), ['--synthetic-probe'],
  { stdio: ['pipe', 'pipe', 'pipe', 'ipc'], execArgv: [] });
let stderr = ''; child.stderr!.on('data', chunk => { stderr += String(chunk); });
const exited = once(child, 'exit');
child.send({ port: config.port, token: config.token });
const transport = new StdioServerTransport(child.stdout!, child.stdin!, { maxBufferSize: 2 * 1024 * 1024 });
const client = new Client({ name: 'zotero-chain-test', version: '0.0.0' });
try {
  await client.connect(transport);
  await check('stdio-tool-discovery', async () => {
    assert.equal((await client.listTools()).tools[0]?.name, 'synthetic_zotero_read');
  });
  await check('stdio-to-zotero-synthetic-read', async () => {
    const result = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } });
    assert.notEqual(result.isError, true); z.object({ synthetic: z.literal(true) }).parse(result.structuredContent);
  });
  await check('stdio-to-zotero-source-denial', async () => {
    const result = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.beta' } });
    assert.equal(result.isError, true); assert.match(JSON.stringify(result.content), /FORBIDDEN/);
  });
} catch { results.push({ name: 'chain-start', passed: false }); }
finally {
  await client.close(); child.stdin!.end();
  const timer = setTimeout(() => child.kill(), 2000);
  await exited; clearTimeout(timer);
  results.push({ name: 'chain-stderr-clean', passed: stderr === '' });
}
await writeFile(config.output, JSON.stringify(results, null, 2));
// A measured parser limitation is reported separately, never silently called a pass.
process.exitCode = results.some(r => !r.passed && r.name !== 'early-body-rejection-observed') ? 1 : 0;

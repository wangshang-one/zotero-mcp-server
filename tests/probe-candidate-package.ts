/** Offline execution checks of a freshly built candidate; never opens OS credentials. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { verifyCandidate } from './candidate-package.js';
import { syntheticPageSchema } from '../src/page-schema.js';

const [id, expected] = process.argv.slice(2);
if (!/^[a-f0-9]{32}$/.test(id ?? '') || !/^[a-f0-9]{64}$/.test(expected ?? '') || process.argv.length !== 4) throw new Error('CANDIDATE_USAGE');
const run = fileURLToPath(new URL(`../../.artifacts/package-${id}/`, import.meta.url)), payload = join(run, 'payload');
const flags = ['--permission', '--allow-fs-read=' + payload];
const env = { SystemRoot: process.env.SystemRoot ?? '' };
const results: { name: string; passed: boolean }[] = [];
async function check(name: string, action: () => Promise<void>) {
  try { await action(); results.push({ name, passed: true }); } catch { results.push({ name, passed: false }); throw new Error('Candidate probe failed'); }
}
async function command(args: string[]) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [...flags, ...args], { cwd: payload, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = ''; const timer = setTimeout(() => child.kill(), 10000);
    child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 16384) child.kill(); });
    child.stderr.on('data', chunk => { stderr += String(chunk); if (stderr.length > 16384) child.kill(); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}
try {
  await check('candidate-exact-inventory-and-helper-integrity', async () => { await verifyCandidate(payload, expected!); });
  await check('candidate-process-cannot-read-workspace-or-fall-back-to-its-node-modules', async () => {
    const outside = fileURLToPath(new URL('../../package.json', import.meta.url));
    const result = await command(['-e', "require('node:fs').readFileSync(process.argv[1])", outside]);
    assert.notEqual(result.code, 0); assert.match(result.stderr, /ERR_ACCESS_DENIED/);
    // This test-only client exists in the workspace but is absent from the
    // candidate. Exercise Node's module loader, not just an ordinary fs read.
    const fallback = await command(['--input-type=module','-e', "await import('@modelcontextprotocol/client');"]);
    assert.notEqual(fallback.code, 0); assert.match(fallback.stderr, /ERR_ACCESS_DENIED/);
  });
  await check('candidate-cli-imports-without-reading-credentials-or-creating-profile', async () => {
    const result = await command([join(payload, 'bridge/dist/src/cli.js')]);
    assert.equal(result.code, 2); assert.equal(result.stdout, ''); assert.deepEqual(JSON.parse(result.stderr), { error: 'CLI_USAGE' });
  });
  await check('candidate-validates-fixed-helper-without-executing-it', async () => {
    const result = await command(['--input-type=module','-e', "const m=await import(process.argv[1]);await m.verifyCredentialExecutable();process.stdout.write('verified');", pathToFileURL(join(payload, 'bridge/dist/src/credential-helper.js')).href]);
    assert.equal(result.code, 0); assert.equal(result.stdout, 'verified'); assert.equal(result.stderr, '');
  });
  await check('candidate-real-stdio-discovers-pages-v2-and-denies-ungranted-source', async () => {
    const client = new Client({ name: 'candidate-offline-check', version: '0.0.0' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [...flags, join(payload, 'bridge/dist/src/main.js'), '--synthetic'], env, stderr: 'pipe' });
    let stderr = ''; transport.stderr?.on('data', chunk => { stderr += String(chunk); });
    try {
      await client.connect(transport); assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['synthetic_read']);
      let cursor: string | undefined; const ids = new Set<string>(), requests = new Set<string>();
      do {
        const result = await client.callTool({ name: 'synthetic_read', arguments: { provider: 'synthetic.alpha', limit: 2, ...(cursor ? { cursor } : {}) } });
        assert.notEqual(result.isError, true); const page = syntheticPageSchema('synthetic.alpha', 2).parse(result.structuredContent);
        assert.equal(requests.has(page.requestId), false); requests.add(page.requestId);
        for (const row of page.data) { assert.equal(ids.has(row.id), false); ids.add(row.id); }
        assert.ok(ids.size <= 5); cursor = page.nextCursor;
      } while (cursor);
      // This standalone fixture has five records; the Zotero-host fixture has
      // seven. Keep their evidence and expectations separate.
      assert.equal(ids.size, 5); assert.equal(requests.size, 3);
      const denied = await client.callTool({ name: 'synthetic_read', arguments: { provider: 'synthetic.beta' } });
      assert.equal(denied.isError, true); assert.match(JSON.stringify(denied.content), /FORBIDDEN/); assert.equal(stderr, '');
    } finally { await client.close(); await transport.close(); }
  });
  await check('candidate-remains-byte-identical-after-read-only-execution', async () => { await verifyCandidate(payload, expected!); });
} catch { /* Only fixed check names are written; no arbitrary process output. */ }
const evidence = 'probe-' + randomUUID().replace(/-/g, '') + '-result.json';
await writeFile(join(run, evidence), JSON.stringify(results, null, 2), { flag: 'wx' });
process.stdout.write(JSON.stringify({ checks: results.length, passed: results.filter(result => result.passed).length, releaseReady: false, evidence }) + '\n');
process.exitCode = results.length !== 6 || results.some(result => !result.passed) ? 1 : 0;

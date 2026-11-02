// Explicit Windows generated-data CLI probe. Never called by ordinary tests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { profileWorkspace, validateConnection } from '../src/profile-workspace.js';
import { validateClientProfile } from '../src/pairing-client.js';
import { validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';
import { trackerClientHost } from './tracker-client-fixture.js';
import { supportedNodeVersion } from '../src/runtime.js';

type Outcome = { code: number | null; stdout: string; stderr: string };
type Check = { name: string; passed: boolean };
type Controls = { open(): Promise<unknown>; approve(): Promise<unknown>; revoke(): Promise<unknown> };
export function invoke(id: string, args: string[], waiting?: () => Promise<unknown>): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...args, '--synthetic-profile', id],
      { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = '', approval: Promise<unknown> | undefined;
    const timer = setTimeout(() => child.kill(), 20000);
    child.stdout.on('data', data => { stdout += String(data); if (stdout.length > 16384) child.kill(); });
    child.stderr.on('data', data => {
      stderr += String(data); if (stderr.length > 16384) child.kill();
      if (waiting && !approval && stderr.includes('"state":"waiting"')) approval = waiting().catch(() => { child.kill(); });
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', async code => { clearTimeout(timer); await approval; resolve({ code, stdout, stderr }); });
  });
}
async function owned(workspace: ReturnType<typeof profileWorkspace>, instanceId: string): Promise<string[]> {
  try {
    const text = await readFile(join(workspace.directory, 'owned-targets.json'), 'utf8'); if (Buffer.byteLength(text) > 8192) throw new Error();
    const value = JSON.parse(text);
    if (Object.keys(value).sort().join(',') !== 'instanceId,references' || value.instanceId !== instanceId || !Array.isArray(value.references) || value.references.length > 64 ||
        value.references.some((ref: unknown) => typeof ref !== 'string' || !/^c-[a-f0-9]{32}$/.test(ref))) throw new Error();
    return value.references;
  } catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return []; throw error; }
}

/** Fresh v3 pairing + actual OS credential + actual stdio MCP, with exact cleanup. */
export async function exerciseTrackerCLI(instanceId: string, port: number, controls: Controls, id = randomUUID().replaceAll('-', '')) {
  const workspace = profileWorkspace(id), checks: Check[] = [], captured: string[] = [], secrets: string[] = [];
  await mkdir(workspace.directory, { recursive: true });
  const cli = async (args: string[], waiting?: () => Promise<unknown>) => { const value = await invoke(id, args, waiting); captured.push(value.stdout, value.stderr); return value; };
  const check = async (name: string, task: () => Promise<void>) => { try { await task(); checks.push({ name, passed: true }); } catch { checks.push({ name, passed: false }); throw new Error(name); } };
  let failure = false;
  try {
    await controls.open();
    await check('cli-explicit-protocol-pair-stores-bound-profile-and-native-key', async () => {
      const result = await cli(['pair','--instance',instanceId,'--port',String(port),'--protocol','tracker-generated-v3'], controls.approve);
      assert.equal(result.code, 0); assert.equal(JSON.parse(result.stdout).state, 'active');
      const profile = validateClientProfile(JSON.parse(await readFile(join(workspace.directory, 'profile.json'), 'utf8')));
      assert.equal(profile.schemaVersion, 2);
      assert.equal(validateConnection(JSON.parse(await readFile(join(workspace.directory, 'connection.json'), 'utf8'))).schemaVersion, 2);
      assert.deepEqual(await workspace.credentials.inspect(profile.credentialRef), { found: true, type: 1, persistence: 2 });
      const key = await workspace.credentials.get(profile.credentialRef); assert.ok(key); secrets.push(key);
    });
    await check('cli-doctor-recover-and-secret-free-config-use-pinned-2-3', async () => {
      const ready = await cli(['doctor']); assert.equal(ready.code, 0); assert.equal(JSON.parse(ready.stdout).bridgeVersion, 2); assert.equal(JSON.parse(ready.stdout).providerContractVersion, 3);
      const recovered = await cli(['recover']); assert.equal(recovered.code, 0); assert.equal(JSON.parse(recovered.stdout).state, 'active');
      const config = await cli(['config']); assert.equal(config.code, 0); const entry = Object.values(JSON.parse(config.stdout).servers)[0] as { args: string[] };
      assert.deepEqual(entry.args, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'serve','--synthetic-profile',id]);
    });
    await check('actual-cli-stdio-discovers-tracker-and-pages-seven-generated-records', async () => {
      const client = new Client({ name: 'tracker-cli-probe', version: '0.0.0' });
      const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'serve','--synthetic-profile',id], stderr: 'pipe' });
      let stderr = ''; transport.stderr?.on('data', data => { stderr += String(data); });
      try {
        await client.connect(transport); assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['synthetic_zotero_read','tracker_records']);
        const records = []; let cursor: string | undefined, pages = 0;
        do { const result = await client.callTool({ name: 'tracker_records', arguments: { limit: 2, ...(cursor ? { cursor } : {}) } });
          assert.notEqual(result.isError, true); const page = validateTrackerPage(result.structuredContent, 2); records.push(...page.data); cursor = page.nextCursor; pages++;
        } while (cursor);
        assert.equal(records.length, 7); assert.equal(new Set(records.map(r => r.id)).size, 7); assert.equal(pages, 4); assert.equal(stderr, '');
      } finally { await client.close(); await transport.close(); captured.push(stderr); }
    });
    await check('cli-revoke-recovery-clears-only-owned-key-and-reset-archives-invalid-profile', async () => {
      await controls.revoke(); const result = await cli(['recover']); assert.equal(result.code, 2); assert.equal(JSON.parse(result.stderr).error, 'PAIRING_RESTART_REQUIRED');
      const profile = validateClientProfile(JSON.parse(await readFile(join(workspace.directory, 'profile.json'), 'utf8'))); assert.equal(profile.state, 'invalid');
      assert.equal((await workspace.credentials.inspect(profile.credentialRef)).found, false);
      assert.equal((await cli(['reset'])).code, 0); assert.ok((await readdir(workspace.directory)).some(f => f.startsWith('profile.invalid-')));
    });
  } catch { failure = true; }
  finally {
    try {
      for (const ref of await owned(workspace, instanceId)) { await workspace.credentials.remove(ref); if ((await workspace.credentials.inspect(ref)).found) throw new Error(); }
      checks.push({ name: 'all-owned-native-targets-confirmed-absent', passed: true });
    } catch { checks.push({ name: 'all-owned-native-targets-confirmed-absent', passed: false }); failure = true; }
    await workspace.close();
    const metadata: string[] = [];
    for (const name of await readdir(workspace.directory)) if (name.endsWith('.json') && !name.endsWith('result.json')) metadata.push(await readFile(join(workspace.directory, name), 'utf8'));
    checks.push({ name: 'metadata-and-cli-output-contain-no-raw-key', passed: secrets.every(key => !metadata.join('').includes(key) && !captured.join('').includes(key)) });
    await writeFile(join(workspace.directory, 'tracker-cli-result.json'), JSON.stringify({ syntheticOnly: true, node: process.version, checks, passed: !failure && checks.every(c => c.passed) }, null, 2));
  }
  return { id, evidence: workspace.directory, checks: checks.length, failed: checks.filter(c => !c.passed).length, passed: !failure && checks.every(c => c.passed) };
}

async function migration() {
  const host = await trackerClientHost(true), id = randomUUID().replaceAll('-', ''), workspace = profileWorkspace(id);
  await mkdir(workspace.directory, { recursive: true });
  const checks: Check[] = [], captured: string[] = [], secrets: string[] = [];
  const cli = async (args: string[], waiting?: () => Promise<unknown>) => { const value = await invoke(id, args, waiting); captured.push(value.stdout, value.stderr); return value; };
  const check = async (name: string, task: () => Promise<void>) => { try { await task(); checks.push({ name, passed: true }); } catch { checks.push({ name, passed: false }); throw new Error(name); } };
  let next: Awaited<ReturnType<typeof exerciseTrackerCLI>> | undefined;
  try {
    await host.open('synthetic.alpha'); const first = await cli(['pair','--instance',host.instanceId,'--port',String(host.port)], host.approve); assert.equal(first.code, 0);
    const profile = validateClientProfile(JSON.parse(await readFile(join(workspace.directory, 'profile.json'), 'utf8')));
    const oldKey = await workspace.credentials.get(profile.credentialRef); assert.ok(oldKey); secrets.push(oldKey);
    const original = await readFile(join(workspace.directory, 'connection.json'), 'utf8'); await host.upgrade();
    const target = ['--instance',host.instanceId,'--port',String(host.port),'--protocol','tracker-generated-v3']; let planId = '';
    await check('legacy-client-refuses-new-protocol-and-preview-transmits-no-old-token', async () => {
      const rejected = await cli(['doctor']); assert.equal(rejected.code, 2); assert.equal(JSON.parse(rejected.stderr).error, 'INCOMPATIBLE_PROTOCOL');
      const before = host.requests.length; const preview = await cli(['upgrade-preview', ...target]); assert.equal(preview.code, 0); const plan = JSON.parse(preview.stdout); planId = plan.planId;
      assert.equal(plan.applied, false); assert.equal(plan.remoteAuthorizationChanged, false);
      assert.ok(host.requests.slice(before).every(r => (r as { operation: string }).operation === 'bridge.hello'));
      assert.equal((await workspace.credentials.inspect(profile.credentialRef)).found, true); assert.equal(await readFile(join(workspace.directory, 'connection.json'), 'utf8'), original);
    });
    await check('upgrade-cli-requires-current-explicit-plan', async () => {
      assert.equal((await cli(['upgrade-apply', ...target])).code, 2);
      const stale = await cli(['upgrade-apply', ...target,'--expect','0'.repeat(64)]); assert.equal(stale.code, 2); assert.equal(JSON.parse(stale.stderr).error, 'CONNECTION_UPGRADE_STALE');
      assert.equal((await workspace.credentials.inspect(profile.credentialRef)).found, true);
    });
    await check('upgrade-cli-invalidates-clears-key-and-archives-exact-connection', async () => {
      const applied = await cli(['upgrade-apply', ...target,'--expect',planId]); assert.equal(applied.code, 0); assert.equal(JSON.parse(applied.stdout).applied, true);
      assert.equal((await workspace.credentials.inspect(profile.credentialRef)).found, false);
      assert.equal(validateClientProfile(JSON.parse(await readFile(join(workspace.directory, 'profile.json'), 'utf8'))).state, 'invalid');
      const archives = (await readdir(workspace.directory)).filter(name => /^connection\.legacy-[a-f0-9]{64}\.json$/.test(name)); assert.equal(archives.length, 1);
      assert.equal(await readFile(join(workspace.directory, archives[0]!), 'utf8'), original);
      assert.equal((await cli(['reset'])).code, 0);
    });
    await host.enable(); next = await exerciseTrackerCLI(host.instanceId, host.port, { open: () => host.open('citation-tracker'), approve: host.approve, revoke: host.revoke }, id);
    assert.equal(next.passed, true);
  } catch { checks.push({ name: 'migration-completed', passed: false }); }
  finally {
    try { for (const ref of await owned(workspace, host.instanceId)) { await workspace.credentials.remove(ref); assert.equal((await workspace.credentials.inspect(ref)).found, false); }
      checks.push({ name: 'migration-owned-targets-confirmed-absent', passed: true }); } catch { checks.push({ name: 'migration-owned-targets-confirmed-absent', passed: false }); }
    await workspace.close(); await host.cleanup();
    const metadata = await Promise.all((await readdir(workspace.directory)).filter(name => name.endsWith('.json') && !name.endsWith('result.json')).map(name => readFile(join(workspace.directory, name), 'utf8')));
    checks.push({ name: 'migration-output-and-metadata-contain-no-raw-old-key', passed: secrets.every(key => !captured.join('').includes(key) && !metadata.join('').includes(key)) });
    await writeFile(join(workspace.directory, 'tracker-cli-migration-result.json'), JSON.stringify({ syntheticOnly: true, node: process.version, checks, next,
      passed: !!next?.passed && checks.every(c => c.passed) }, null, 2));
  }
  process.stdout.write(JSON.stringify({ evidence: workspace.directory, checks: checks.length, failed: checks.filter(c => !c.passed).length, next }) + '\n');
  if (!next?.passed || checks.some(c => !c.passed)) process.exitCode = 1;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3 || process.argv[2] !== '--synthetic-tracker-cli' || process.platform !== 'win32' || !supportedNodeVersion(process.versions.node)) process.exitCode = 2;
  else await migration();
}

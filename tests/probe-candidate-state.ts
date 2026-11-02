/** Real candidate CLI/native credentials against a synthetic Node loopback host. No Zotero data. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, open, readFile, writeFile, readdir, lstat } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { verifyCandidate } from './candidate-package.js';
import { readSyntheticStateRoot } from '../src/synthetic-state.js';
import { profileWorkspace } from '../src/profile-workspace.js';
import { validateClientProfile } from '../src/pairing-client.js';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { MemoryPairingStore } from './pairing-fixture.js';
import { syntheticPairing } from '../src/pairing.js';
import { Gateway } from '../src/gateway.js';
import { fixture as syntheticFixture } from '../src/synthetic.js';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import { frame } from '../src/socket-probe-client.js';
import { syntheticPageSchema } from '../src/page-schema.js';

const [id, expected] = process.argv.slice(2);
if (!/^[a-f0-9]{32}$/.test(id ?? '') || !/^[a-f0-9]{64}$/.test(expected ?? '') || process.argv.length !== 4 || process.platform !== 'win32') throw new Error('CANDIDATE_STATE_USAGE');
const artifacts = fileURLToPath(new URL('../../.artifacts/', import.meta.url)), run = join(artifacts, 'package-' + id), payload = join(run, 'payload');
const stateId = randomUUID().replace(/-/g, ''), root = join(artifacts, 'state-' + stateId), profileId = randomUUID().replace(/-/g, '');
await mkdir(root); const marker = await open(join(root, 'synthetic-state.json'), 'wx');
try { await marker.writeFile(JSON.stringify({ schemaVersion: 1, syntheticOnly: true, stateId })); await marker.sync(); } finally { await marker.close(); }
const state = await readSyntheticStateRoot(root), workspace = profileWorkspace(profileId, state);
const gateway = new Gateway(); gateway.register(syntheticFixture('synthetic.alpha')); gateway.register(syntheticFixture('synthetic.beta'));
const store = new MemoryPairingStore(), instanceId = randomUUID();
const authority = syntheticPairing(instanceId, store, Date.now, (client, sources, bindings) => gateway.grant(client, sources, bindings), source => gateway.getBinding(source));
await authority.initialize(); const fixture = { gateway, store, instanceId, authority };
const flags = ['--permission','--disable-warning=SecurityWarning','--allow-fs-read=' + payload,'--allow-fs-read=' + root,'--allow-fs-write=' + root,'--allow-child-process'];
const env = { SystemRoot: process.env.SystemRoot ?? '' }, results: { name: string; passed: boolean; code?: string }[] = [], outputs: string[] = [], secrets: string[] = [];
const sockets = new Set<Socket>(), signal = new AbortController().signal;
const server = createServer(socket => {
  sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => {}); socket.setTimeout(2000, () => socket.destroy());
  let bytes = Buffer.alloc(0), busy = false;
  socket.on('data', chunk => {
    if (busy) return; bytes = Buffer.concat([bytes, chunk]);
    if (bytes.length > 4104 || (bytes.length >= 8 && (bytes.subarray(0, 4).toString() !== 'ZMP1' || bytes.readUInt32BE(4) > 4096))) { socket.destroy(); return; }
    if (bytes.length < 8 || bytes.length < bytes.readUInt32BE(4) + 8) return; busy = true;
    void (async () => {
      try {
        const response = await new PairingRouter(fixture.authority, fixture.gateway).handle(JSON.parse(bytes.subarray(8).toString('utf8')), signal);
        if (response && typeof response === 'object') for (const key of ['token','sessionSecret']) {
          const value = (response as Record<string, unknown>)[key]; if (typeof value === 'string') secrets.push(value);
        }
        socket.end(frame(response));
      } catch { socket.destroy(); }
    })();
  });
});
async function check(name: string, action: () => Promise<void>) {
  try { await action(); results.push({ name, passed: true }); }
  catch (error) { results.push({ name, passed: false, code: (error as { code?: string }).code ?? 'CHECK_FAILED' }); throw new Error('Candidate state check failed'); }
}
const cli = join(payload, 'bridge/dist/src/cli.js'), authorityCli = join(payload, 'bridge/dist/src/authority-maintenance-cli.js');
const stateArgs = ['--synthetic-profile', profileId, '--synthetic-state-root', root];
async function command(args: string[], approve = false, file = cli) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [...flags, file, ...args], { cwd: payload, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = '', line = ''; let approval: Promise<void> | undefined;
    const timer = setTimeout(() => child.kill(), 15000);
    child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 16384) child.kill(); });
    child.stderr.on('data', chunk => {
      stderr += String(chunk); line += String(chunk); if (stderr.length > 16384) child.kill();
      if (approve && !approval && line.includes('\n')) {
        try {
          assert.equal(JSON.parse(line.slice(0, line.indexOf('\n'))).state, 'waiting');
          const pending = fixture.authority.pendingConfirmation(); assert.ok(pending); approval = fixture.authority.approve(pending.sessionId); void approval.catch(() => child.kill());
        } catch { child.kill(); }
      }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); void (async () => {
      try { await approval; outputs.push(stdout, stderr); resolve({ code, stdout, stderr }); } catch { reject(new Error('Synthetic approval failed')); }
    })(); });
  });
}
let client: Client | undefined, transport: StdioClientTransport | undefined;
try {
  await check('candidate-state-package-integrity-before-run', async () => { await verifyCandidate(payload, expected!); });
  await check('packaged-client-and-maintenance-require-root-without-package-local-fallback', async () => {
    const result = await command(['doctor','--synthetic-profile',profileId]); assert.equal(result.code, 2); assert.deepEqual(JSON.parse(result.stderr), { error: 'SYNTHETIC_STATE_ROOT_REQUIRED' });
    const maintenance = await command(['preview','prune-history','--synthetic-profile',profileId,'--instance',fixture.instanceId,'--clients',randomUUID()], false, authorityCli);
    assert.equal(maintenance.code, 2); assert.deepEqual(JSON.parse(maintenance.stderr), { error: 'SYNTHETIC_STATE_ROOT_REQUIRED' });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  await check('candidate-pairs-and-stores-activation-only-in-explicit-state', async () => {
    await fixture.authority.openWindow(['synthetic.alpha']);
    const paired = await command(['pair',...stateArgs,'--instance',fixture.instanceId,'--port',String((server.address() as { port: number }).port),'--name','Synthetic packaged state client'], true);
    assert.equal(paired.code, 0); assert.equal(JSON.parse(paired.stdout).state, 'active');
    const profile = validateClientProfile(JSON.parse(await readFile(join(workspace.directory, 'profile.json'), 'utf8')));
    assert.equal(profile.instanceId, fixture.instanceId); assert.deepEqual(await workspace.credentials.inspect(profile.credentialRef), { found: true, type: 1, persistence: 2 });
    const token = await workspace.credentials.get(profile.credentialRef); assert.ok(token); secrets.push(token);
  });
  await check('candidate-config-preserves-external-state-and-new-process-recovers-active', async () => {
    const config = await command(['config',...stateArgs]); assert.equal(config.code, 0);
    const generated = Object.values(JSON.parse(config.stdout).servers)[0] as { args: string[] };
    assert.deepEqual(generated.args, [cli,'serve',...stateArgs]);
    const doctor = await command(['doctor',...stateArgs]); assert.equal(doctor.code, 0); assert.equal(JSON.parse(doctor.stdout).state, 'ready');
  });
  await check('candidate-mcp-serves-activated-state-and-preserves-source-permissions', async () => {
    client = new Client({ name: 'external-state-probe', version: '0.0.0' });
    transport = new StdioClientTransport({ command: process.execPath, args: [...flags, cli,'serve',...stateArgs], env, stderr: 'pipe' });
    transport.stderr?.on('data', chunk => outputs.push(String(chunk))); await client.connect(transport);
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['synthetic_zotero_read']);
    const page = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha', limit: 2 } });
    assert.notEqual(page.isError, true); assert.equal(syntheticPageSchema('synthetic.alpha', 2).parse(page.structuredContent).data.length, 2);
    const denied = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.beta' } });
    assert.equal(denied.isError, true); assert.match(JSON.stringify(denied.content), /FORBIDDEN/);
  });
  await check('candidate-revocation-recovery-cleans-exact-state-credential-and-reset-archives-outside-package', async () => {
    const profile = validateClientProfile(JSON.parse(await readFile(join(workspace.directory, 'profile.json'), 'utf8')));
    await fixture.authority.revoke(profile.clientId);
    const denied = await client!.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } });
    assert.equal(denied.isError, true); assert.match(JSON.stringify(denied.content), /NOT_ACTIVE/);
    await client!.close(); await transport!.close(); client = undefined; transport = undefined;
    const recovered = await command(['recover',...stateArgs]); assert.equal(recovered.code, 2); assert.deepEqual(JSON.parse(recovered.stderr), { error: 'PAIRING_RESTART_REQUIRED' });
    assert.equal((await workspace.credentials.inspect(profile.credentialRef)).found, false);
    const reset = await command(['reset',...stateArgs]); assert.equal(reset.code, 0);
    assert.ok((await readdir(workspace.directory)).some(file => /^profile\.invalid-.*\.json$/.test(file)));
  });
  await check('candidate-offline-maintenance-preview-apply-use-the-same-state-root', async () => {
    await fixture.authority.close(); const snapshot = validatePairingSnapshot(await fixture.store.load(), fixture.instanceId);
    const store = new PairingFileStore(workspace.directory, 'authority', value => validatePairingSnapshot(value, fixture.instanceId), state);
    try { await store.save(snapshot); } finally { await store.close(); }
    const args = ['prune-history',...stateArgs,'--instance',fixture.instanceId,'--clients',snapshot.clients[0]!.id];
    const preview = await command(['preview',...args], false, authorityCli); assert.equal(preview.code, 0);
    const apply = await command(['apply',...args,'--expect',JSON.parse(preview.stdout).planId], false, authorityCli); assert.equal(apply.code, 0);
    assert.deepEqual(validatePairingSnapshot(JSON.parse(await readFile(join(workspace.directory, 'authority.json'), 'utf8')), fixture.instanceId).clients, []);
  });
  await check('candidate-package-byte-identical-after-pair-serve-recover-reset-maintenance', async () => { await verifyCandidate(payload, expected!); });
} catch { /* Retain fixed check names and codes, not secret-bearing process output. */ }
finally {
  try { await client?.close(); await transport?.close(); } catch { results.push({ name: 'state-mcp-teardown', passed: false }); }
  for (const socket of sockets) socket.destroy();
  if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  await fixture.authority.close(); fixture.gateway.close(); await workspace.close();
  try {
    let ownership;
    try { ownership = JSON.parse(await readFile(join(workspace.directory, 'owned-targets.json'), 'utf8')); }
    catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error; ownership = { instanceId: fixture.instanceId, references: [] }; }
    assert.deepEqual(Object.keys(ownership).sort(), ['instanceId','references']);
    assert.equal(ownership.instanceId, fixture.instanceId); assert.ok(Array.isArray(ownership.references));
    assert.ok(ownership.references.length <= 64 && ownership.references.every((ref: unknown) => typeof ref === 'string' && /^c-[a-f0-9]{32}$/.test(ref)));
    for (const reference of ownership.references) { await workspace.credentials.remove(reference); assert.equal((await workspace.credentials.inspect(reference)).found, false); }
    results.push({ name: 'state-owned-credential-cleanup-confirmed', passed: true });
  } catch { results.push({ name: 'state-owned-credential-cleanup-confirmed', passed: false }); }
  try {
    for (const file of await readdir(workspace.directory)) if (file.endsWith('.json') && (await lstat(join(workspace.directory, file))).isFile()) outputs.push(await readFile(join(workspace.directory, file), 'utf8'));
    assert.ok(secrets.every(secret => outputs.every(text => !text.includes(secret)))); results.push({ name: 'state-metadata-and-captured-output-no-raw-secret', passed: true });
  } catch { results.push({ name: 'state-metadata-and-captured-output-no-raw-secret', passed: false }); }
  const evidence = 'state-probe-' + randomUUID().replace(/-/g, '') + '-result.json';
  await writeFile(join(run, evidence), JSON.stringify({ stateId, profileId, checks: results }, null, 2), { flag: 'wx' });
  process.stdout.write(JSON.stringify({ checks: results.length, passed: results.filter(check => check.passed).length, stateId, evidence }) + '\n');
}
process.exitCode = results.length !== 10 || results.some(check => !check.passed) ? 1 : 0;

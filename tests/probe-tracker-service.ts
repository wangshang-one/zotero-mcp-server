// Explicit three-process native-host probe; never executed by ordinary tests.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, dirname, basename } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { profileWorkspace } from '../src/profile-workspace.js';
import { validateClientProfile } from '../src/pairing-client.js';
import { TrackerPairingSocketClient } from '../src/tracker-pairing-socket-client.js';
import { validateTrackerPairingSnapshot } from '../shared/tracker-pairing.sys.mjs';
import { validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';
import { invoke } from './probe-tracker-cli.js';

const run = resolve(process.argv[2] ?? ''), phase = process.argv[3];
const artifacts = fileURLToPath(new URL('../../.artifacts/', import.meta.url));
if (process.platform !== 'win32' || process.argv.length !== 4 || dirname(run) !== resolve(artifacts) ||
    !/^tracker-native-host-[a-f0-9]{32}$/.test(basename(run)) || !['first','disabled','enabled'].includes(phase ?? '')) throw new Error('Explicit generated run and phase required');
const config = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
assert.equal(config.syntheticOnly, true); assert.equal(config.trackerSocket, true); assert.ok(config.serviceRestart === true || config.recoveryUI === true);
assert.match(config.serviceProfileId, /^[a-f0-9]{32}$/);
const native = JSON.parse(await readFile(join(run, 'profile', 'tracker-native.json'), 'utf8'));
assert.equal(native.runID, config.runID);
const workspace = profileWorkspace(config.serviceProfileId), checks: { name: string; passed: boolean }[] = [];
await mkdir(workspace.directory, { recursive: true });
const check = async (name: string, action: () => Promise<void>) => {
  try { await action(); checks.push({ name, passed: true }); } catch { checks.push({ name, passed: false }); throw new Error(name); }
};
const signal = () => AbortSignal.timeout(5000);
type ControlReply = { service: { enabled: boolean; serviceFaulted: boolean; listening: boolean }; rejected?: boolean; ui?: { readingDisabled?: boolean } };
async function send(action: string, clientId?: string): Promise<ControlReply> {
  const id = randomUUID(), file = join(run, 'profile', 'socket-control.json');
  await writeFile(file + '.tmp', JSON.stringify({ runID: config.runID, id, action, ...(clientId ? { clientId } : {}) })); await rename(file + '.tmp', file);
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    try { const result = JSON.parse(await readFile(join(run, 'profile', 'socket-control-result.json'), 'utf8'));
      if (result.runID === config.runID && result.id === id) { assert.equal(result.passed, true); return result; }
    } catch (error) { if (error instanceof assert.AssertionError) throw error; }
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('Control deadline');
}
async function control(action: string): Promise<ControlReply> {
  if (config.recoveryUI === true) {
    const aliases: Record<string, string> = { 'service-enable': 'ui-service-on', 'service-disable': 'ui-service-off', policy: 'ui-tracker-read', pause: 'ui-pause', resume: 'ui-resume' };
    if (aliases[action]) return send(aliases[action]!);
    if (action === 'open-tracker') { await send('ui-close-if-open'); return send('ui-start'); }
    if (action === 'approve') { await send('ui-review'); return send('ui-accept'); }
    if (action === 'revoke') {
      const profile = validateClientProfile(JSON.parse(await readFile(profileFile, 'utf8')));
      await send('ui-revoke', profile.clientId); return send('ui-accept');
    }
    if (action === 'service-resume-rejected') assert.equal((await send('ui-service-state')).ui?.readingDisabled, true);
  }
  return send(action);
}
const authorityFile = join(run, 'profile', 'tracker-socket-pairing.json'), serviceFile = join(run, 'profile', 'tracker-socket-service.json');
const profileFile = join(workspace.directory, 'profile.json'), connectionFile = join(workspace.directory, 'connection.json');
const baselineFile = join(run, 'service-baseline.json');
const hash = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
const fileHashes = async () => Object.fromEntries(await Promise.all([authorityFile, serviceFile, profileFile, connectionFile].map(async file => [file, await hash(file)])));
const socket = new TrackerPairingSocketClient(native.port, { instanceId: config.instanceId, bridgeVersion: 2 });
async function credential() {
  const profile = validateClientProfile(JSON.parse(await readFile(profileFile, 'utf8'))); assert.equal(profile.schemaVersion, 2); assert.equal(profile.state, 'active');
  assert.equal(profile.instanceId, config.instanceId);
  assert.deepEqual(await workspace.credentials.inspect(profile.credentialRef), { found: true, type: 1, persistence: 2 });
  const key = await workspace.credentials.get(profile.credentialRef); assert.ok(key);
  const authority = validateTrackerPairingSnapshot(JSON.parse(await readFile(authorityFile, 'utf8')), config.instanceId);
  assert.equal(authority.clients.find(c => c.id === profile.clientId)?.tokenHash, createHash('sha256').update(key).digest('hex'));
  return { key, profile };
}
async function readStdio() {
  const client = new Client({ name: 'tracker-service-restart-probe', version: '0.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'serve', '--synthetic-profile', config.serviceProfileId], stderr: 'pipe' });
  let stderr = ''; transport.stderr?.on('data', data => { stderr += String(data); });
  try {
    await client.connect(transport); assert.ok((await client.listTools()).tools.some(t => t.name === 'tracker_records'));
    let cursor: string | undefined, rows = 0, pages = 0;
    do { const result = await client.callTool({ name: 'tracker_records', arguments: { limit: 2, ...(cursor ? { cursor } : {}) } });
      assert.notEqual(result.isError, true); const page = validateTrackerPage(result.structuredContent, 2); rows += page.data.length; cursor = page.nextCursor; pages++;
    } while (cursor);
    assert.equal(rows, 7); assert.equal(pages, 4); assert.equal(stderr, '');
  } finally { await client.close(); await transport.close(); }
}
try {
  if (config.recoveryUI === true) await control('ui-open');
  if (phase === 'first') {
    await check('missing-consent-defaults-closed-with-no-listener', async () => {
      const stats = await control('stats'); assert.equal(stats.service.enabled, false); assert.equal(stats.service.listening, false);
      assert.equal(stats.service.serviceFaulted, false); await assert.rejects(socket.verify(config.instanceId));
      assert.deepEqual(JSON.parse(await readFile(serviceFile, 'utf8')), { schemaVersion: 1, instanceId: config.instanceId, enabled: false });
    });
    await check('explicit-service-enable-and-cli-pair-own-new-native-credential', async () => {
      await control('service-enable'); await control('policy'); await control('open-tracker');
      const result = await invoke(config.serviceProfileId, ['pair','--instance',config.instanceId,'--port',String(native.port),'--protocol','tracker-generated-v3'], () => control('approve'));
      assert.equal(result.code, 0); await credential(); await readStdio();
    });
    await check('disable-invalidates-pending-preserves-active-key-and-blocks-resume', async () => {
      const { key, profile } = await credential(); const page = await socket.readRecords(key, signal(), 2);
      await control('open-tracker'); const request = await socket.request('Generated unactivated'); await control('approve'); await socket.claim(request.sessionId, request.sessionSecret);
      const before = validateTrackerPairingSnapshot(JSON.parse(await readFile(authorityFile, 'utf8')), config.instanceId).clients.find(c => c.id === profile.clientId);
      await control('service-disable'); await assert.rejects(socket.verify(config.instanceId));
      assert.equal((await control('service-resume-rejected')).rejected, true);
      const after = validateTrackerPairingSnapshot(JSON.parse(await readFile(authorityFile, 'utf8')), config.instanceId);
      assert.deepEqual(after.clients.find(c => c.id === profile.clientId), before); assert.equal(after.clients.find(c => c.id === request.clientId)?.state, 'invalid');
      await credential(); await writeFile(baselineFile, JSON.stringify({ hashes: await fileHashes(), cursor: page.nextCursor }, null, 2));
    });
  } else {
    const baseline = JSON.parse(await readFile(baselineFile, 'utf8'));
    await check('restart-preserves-authority-profile-connection-consent-and-original-key', async () => {
      assert.deepEqual(await fileHashes(), baseline.hashes); await credential();
    });
    if (phase === 'disabled') await check('saved-disabled-stays-closed-and-recover-does-not-clean-key', async () => {
      const stats = await control('stats'); assert.equal(stats.service.enabled, false); assert.equal(stats.service.listening, false);
      const result = await invoke(config.serviceProfileId, ['recover']); assert.equal(result.code, 2); assert.match(result.stderr, /BRIDGE_UNAVAILABLE/);
      assert.equal((await control('service-resume-rejected')).rejected, true); assert.deepEqual(await fileHashes(), baseline.hashes); await credential();
      await control('service-enable');
    });
    await check('original-client-recovers-seven-records-and-old-runtime-cursor-is-refused', async () => {
      const { key } = await credential(); assert.equal((await invoke(config.serviceProfileId, ['doctor'])).code, 0);
      await readStdio(); assert.ok(baseline.cursor);
      await assert.rejects(socket.readRecords(key, signal(), 2, baseline.cursor), /CURSOR_EXPIRED/);
    });
    await check('session-pause-keeps-listener-and-restart-consent-separate', async () => {
      const bytes = await readFile(serviceFile, 'utf8'); await control('pause');
      const stats = await control('stats'); assert.equal(stats.service.enabled, true); assert.equal(stats.service.listening, true);
      await assert.rejects(socket.verify(config.instanceId), /SERVICE_UNAVAILABLE/); await control('resume');
      assert.equal(await readFile(serviceFile, 'utf8'), bytes);
    });
    if (phase === 'disabled') {
      const { key } = await credential(), page = await socket.readRecords(key, signal(), 2);
      await writeFile(baselineFile, JSON.stringify({ hashes: await fileHashes(), cursor: page.nextCursor }, null, 2));
    } else await check('revocation-and-cli-cleanup-after-enabled-restart', async () => {
      await control('revoke'); const result = await invoke(config.serviceProfileId, ['recover']); assert.equal(result.code, 2);
      const profile = validateClientProfile(JSON.parse(await readFile(profileFile, 'utf8'))); assert.equal(profile.state, 'invalid');
      assert.equal((await workspace.credentials.inspect(profile.credentialRef)).found, false);
      assert.equal((await invoke(config.serviceProfileId, ['reset'])).code, 0);
    });
  }
} catch { process.exitCode = 1; }
finally {
  await workspace.close();
  try { await control('stop'); } catch { checks.push({ name: 'stop-owned-host', passed: false }); process.exitCode = 1; }
  const expected = phase === 'first' ? 3 : phase === 'disabled' ? 4 : 4;
  const passed = checks.length === expected && checks.every(c => c.passed); if (!passed) process.exitCode = 1;
  await writeFile(join(run, 'service-' + phase + '-result.json'), JSON.stringify({ runID: config.runID, syntheticOnly: true, phase, checks, passed }, null, 2));
  process.stdout.write(JSON.stringify({ phase, checks: checks.length, passed }) + '\n');
}

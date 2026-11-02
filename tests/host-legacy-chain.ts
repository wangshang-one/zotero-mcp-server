import { z } from 'zod';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { readFile, writeFile, rename, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { validateClientProfile } from '../src/pairing-client.js';
import { PairingSocketClient } from '../src/pairing-socket-client.js';
import { socketRequest } from '../src/socket-probe-client.js';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';

let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const config = z.object({ port: z.number().int(), token: z.string().regex(/^[a-f0-9]{64}$/), output: z.string(), controlDir: z.string(),
  instanceId: z.string().uuid(), pairingRunId: z.string().regex(/^[a-f0-9]{32}$/), resumedAfterTarget: z.boolean().default(false) }).strict().parse(JSON.parse(input));
const directory = fileURLToPath(new URL(`../../.artifacts/pairing-${config.pairingRunId}/`, import.meta.url));
const credentials = new WindowsCredentialProbeStore(`zotero-mcp-synthetic-f4e9ddf1-${config.pairingRunId}`);
const results: { name: string; passed: boolean; control?: string }[] = [], secrets = [config.token], outputs: string[] = [];
let lastControl = '';
async function check(name: string, task: () => Promise<void>) {
  try { await task(); results.push({ name, passed: true }); }
  catch { results.push({ name, passed: false, ...(lastControl ? { control: lastControl } : {}) }); throw new Error('Legacy check failed'); }
}
async function control(operation: string): Promise<Record<string, unknown>> {
  lastControl = operation;
  const request = join(config.controlDir, 'lifecycle-request.json'), result = join(config.controlDir, 'lifecycle-result.json');
  await unlink(result).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(request + '.tmp', JSON.stringify({ operation })); await rename(request + '.tmp', request);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try { const value = JSON.parse(await readFile(result, 'utf8')); assert.equal(value.operation, operation); assert.equal(value.passed, true); return value.ui ?? {}; }
    catch (error) { if (!(error instanceof SyntaxError) && !(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
    await delay(25);
  }
  throw new Error('Legacy control timeout');
}
async function portClosed() {
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: config.port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('Connection timeout')); }, 1500);
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); reject(new Error('Reader started')); });
    socket.once('error', error => { clearTimeout(timer); socket.destroy(); if ('code' in error && error.code === 'ECONNREFUSED') resolve(); else reject(new Error('Connection uncertain')); });
  });
}
async function command(operation: string, extra: string[] = [], approve = false) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), operation, '--synthetic-profile', config.pairingRunId, ...extra], { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = '', line = '', approval: Promise<unknown> | undefined;
    const timer = setTimeout(() => child.kill(), 20000);
    child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 16384) child.kill(); });
    child.stderr.on('data', chunk => {
      stderr += String(chunk); line += String(chunk); if (stderr.length > 16384) child.kill();
      if (approve && !approval && line.includes('\n')) {
        try { assert.equal(JSON.parse(line.slice(0, line.indexOf('\n'))).state, 'waiting'); approval = control('ui-review').then(() => control('ui-accept')); approval.catch(() => child.kill()); }
        catch { child.kill(); }
      }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); void (async () => {
      try { await approval; outputs.push(stdout, stderr); assert.ok(secrets.every(secret => !stdout.includes(secret) && !stderr.includes(secret))); resolve({ code, stdout, stderr }); }
      catch { reject(new Error('CLI approval failed')); }
    })(); });
  });
}
const statePath = join(config.controlDir, 'synthetic-pairing.json');
try {
  const profile = validateClientProfile(JSON.parse(await readFile(join(directory, 'profile.json'), 'utf8')));
  const ownershipSchema = z.object({ instanceId: z.literal(config.instanceId), references: z.array(z.string().regex(/^c-[a-f0-9]{32}$/)).max(64) }).strict();
  const ownership = ownershipSchema.parse(JSON.parse(await readFile(join(directory, 'owned-targets.json'), 'utf8')));
  assert.ok(ownership.references.includes(profile.credentialRef));
  const token = await credentials.get(profile.credentialRef); assert.ok(token); secrets.push(token);
  if (!config.resumedAfterTarget) {
  const original = await readFile(statePath, 'utf8'), legacy = JSON.parse(original);
  assert.equal(legacy.schemaVersion, 1); assert.equal(legacy.instanceId, config.instanceId);
  await check('legacy-ui-has-no-reader-or-authorization-controls', async () => {
    await portClosed(); const view = await control('ui-recovery-open'); assert.equal(view.recoveryOnly, true); assert.equal(view.readerAbsent, true); assert.equal(view.groups, 2);
  });
  await check('legacy-preview-defaults-cancel-and-cancellation-preserves-file', async () => {
    const view = await control('ui-recovery-review'); assert.equal(view.defaultCancel, true); assert.equal(view.plainName, true);
    assert.match(String(view.summary), new RegExp(String(legacy.clients.length)));
    await control('ui-recovery-capture'); await control('ui-cancel');
    assert.equal(await readFile(statePath, 'utf8'), original); await portClosed();
    assert.equal((await credentials.inspect(profile.credentialRef)).found, true);
  });
  await check('legacy-confirmation-archives-exact-file-and-creates-closed-unpaired-state', async () => {
    await control('ui-recovery-review'); await control('ui-accept');
    const next = validatePairingSnapshot(JSON.parse(await readFile(statePath, 'utf8')), config.instanceId);
    assert.deepEqual(next.sources, []); assert.deepEqual(next.clients, []); assert.equal(next.policyRevision, legacy.policyRevision + 1);
    const names = (await readdir(config.controlDir)).filter(name => /^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/.test(name)); assert.equal(names.length, 1);
    assert.equal(await readFile(join(config.controlDir, names[0]!), 'utf8'), original);
    await portClosed(); assert.equal((await control('ui-recovery-state')).disabled, true);
    assert.equal((await credentials.inspect(profile.credentialRef)).found, true);
  });
  await check('explicit-reload-starts-with-all-sources-closed-and-no-old-grants', async () => {
    await control('ui-recovery-close'); await control('disable'); await control('enable');
    const transport = new PairingSocketClient(config.port, { instanceId: config.instanceId, bridgeVersion: 1 }); await transport.verify(config.instanceId);
    await assert.rejects(transport.ownStatus(token), /UNAUTHENTICATED/);
    const view = await control('ui-open'); assert.equal(view.tracker, 'off'); assert.equal(view.library, 'off');
    const snapshot = validatePairingSnapshot(JSON.parse(await readFile(statePath, 'utf8')), config.instanceId); assert.deepEqual(snapshot.clients, []);
  });
  } else await check('hard-restart-after-target-keeps-all-sources-closed-and-no-old-grants', async () => {
    const snapshot = validatePairingSnapshot(JSON.parse(await readFile(statePath, 'utf8')), config.instanceId);
    assert.deepEqual(snapshot.sources, []); assert.deepEqual(snapshot.clients, []);
    const transport = new PairingSocketClient(config.port, { instanceId: config.instanceId, bridgeVersion: 1 }); await transport.verify(config.instanceId);
    await assert.rejects(transport.ownStatus(token), /UNAUTHENTICATED/);
    const view = await control('ui-open'); assert.equal(view.tracker, 'off'); assert.equal(view.library, 'off');
  });
  await check('old-client-kept-until-explicit-repair-then-reset', async () => {
    const recovered = await command('recover'); assert.equal(recovered.code, 2); assert.equal(JSON.parse(recovered.stderr).error, 'ACTIVATION_UNCERTAIN');
    assert.equal((await credentials.inspect(profile.credentialRef)).found, true);
    const preview = await command('repair-preview'); assert.equal(preview.code, 0);
    const applied = await command('repair-apply', ['--expect', JSON.parse(preview.stdout).planId]); assert.equal(applied.code, 0);
    assert.equal((await credentials.inspect(profile.credentialRef)).found, false);
    assert.equal((await command('reset')).code, 0);
  });
  await check('manual-source-enable-and-new-trusted-pairing-are-required', async () => {
    await control('ui-tracker-read'); await control('ui-start');
    const paired = await command('pair', ['--name','Synthetic recovered client'], true); assert.equal(paired.code, 0);
    const next = validateClientProfile(JSON.parse(await readFile(join(directory, 'profile.json'), 'utf8'))); assert.notEqual(next.clientId, profile.clientId);
    const fresh = await credentials.get(next.credentialRef); assert.ok(fresh); secrets.push(fresh);
    const transport = new PairingSocketClient(config.port, { instanceId: config.instanceId, bridgeVersion: 1 });
    assert.equal((await transport.read(fresh, 'synthetic.alpha', new AbortController().signal, 50)).data.length, 7);
    await assert.rejects(transport.read(fresh, 'synthetic.beta', new AbortController().signal), /FORBIDDEN/);
    await assert.rejects(transport.ownStatus(token), /UNAUTHENTICATED/);
  });
  await check('recovered-host-can-stop-without-retaining-listener', async () => {
    assert.deepEqual(await socketRequest(config.port, config.token, 'stop'), { stopped: true }); await delay(200); await portClosed();
  });
} catch { results.push({ name: 'legacy-chain-completed', passed: false, ...(lastControl ? { control: lastControl } : {}) }); }
finally {
  try {
    const ownership = z.object({ instanceId: z.literal(config.instanceId), references: z.array(z.string().regex(/^c-[a-f0-9]{32}$/)).max(64) }).strict()
      .parse(JSON.parse(await readFile(join(directory, 'owned-targets.json'), 'utf8')));
    for (const reference of new Set(ownership.references)) {
      await credentials.remove(reference); results.push({ name: 'legacy-owned-target-confirmed-absent', passed: (await credentials.inspect(reference)).found === false });
    }
  } catch { results.push({ name: 'legacy-owned-credential-cleanup', passed: false }); }
  try {
    const metadata = [await readFile(statePath, 'utf8'), ...outputs];
    for (const name of await readdir(config.controlDir)) if (/^synthetic-pairing\.archive-.*\.json$/.test(name)) metadata.push(await readFile(join(config.controlDir, name), 'utf8'));
    results.push({ name: 'legacy-metadata-and-output-no-raw-secret', passed: secrets.every(secret => !metadata.join('').includes(secret)) });
  } catch { results.push({ name: 'legacy-metadata-and-output-no-raw-secret', passed: false }); }
  await writeFile(config.output, JSON.stringify(results, null, 2)); secrets.length = 0;
}
process.exitCode = results.some(result => !result.passed) ? 1 : 0;

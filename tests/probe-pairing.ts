import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { PairingClient, validateClientProfile, type PairingTransport } from '../src/pairing-client.js';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { syntheticPairing } from '../src/pairing.js';
import { Gateway } from '../src/gateway.js';
import { fixture } from '../src/synthetic.js';
import { supportedNodeVersion } from '../src/runtime.js';

if (process.argv[2] !== '--synthetic-pairing' || process.platform !== 'win32' || !supportedNodeVersion(process.versions.node)) {
  process.stderr.write('Explicit Windows synthetic pairing probe requires Node 24.19+ within 24.x.\n'); process.exitCode = 2;
} else {
  const runId = randomUUID().replace(/-/g, ''), instanceId = randomUUID();
  const namespace = `zotero-mcp-synthetic-f4e9ddf1-${runId}`;
  const directory = fileURLToPath(new URL(`../../.artifacts/pairing-${runId}/`, import.meta.url));
  const credentials = new WindowsCredentialProbeStore(namespace);
  const gateway = new Gateway(); gateway.register(fixture('synthetic.alpha')); gateway.register(fixture('synthetic.beta'));
  const open = () => {
    const state = new PairingFileStore(directory, 'authority', value => validatePairingSnapshot(value, instanceId));
    const profiles = new PairingFileStore(directory, 'profile', validateClientProfile);
    const authority = syntheticPairing(instanceId, state, Date.now, (id, sources, bindings) => gateway.grant(id, sources, bindings), source => gateway.getBinding(source));
    return { state, profiles, authority };
  };
  let files = open(), reference: string | undefined, owned = false;
  const secrets: string[] = [], results: { name: string; passed: boolean }[] = [];
  async function check(name: string, action: () => Promise<void>) {
    try { await action(); results.push({ name, passed: true }); }
    catch { results.push({ name, passed: false }); throw new Error('Synthetic pairing check failed'); }
  }
  async function close() { await files.authority.close(); await files.state.close(); await files.profiles.close(); }
  try {
    await files.authority.initialize(); await files.authority.openWindow(['synthetic.alpha']);
    const session = await files.authority.request('Synthetic IDE'); secrets.push(session.sessionSecret);
    reference = `c-${session.clientId.replace(/-/g, '')}`;
    await check('fresh-owned-target-absent', async () => { assert.equal((await credentials.inspect(reference!)).found, false); owned = true; });
    await check('trusted-approval-required', async () => { await assert.rejects(files.authority.claim(session.sessionId, session.sessionSecret), /NOT_APPROVED/); await files.authority.approve(session.sessionId); });
    const transport: PairingTransport = {
      claim: async (...args) => { const claim = await files.authority.claim(...args); secrets.push(claim.token); assert.throws(() => files.authority.authorize(claim.token), /NOT_ACTIVE/); return claim; },
      cancel: (...args) => files.authority.cancel(...args), ownStatus: token => files.authority.ownStatus(token),
      activate: async token => {
        const profile = validateClientProfile(await files.profiles.load());
        assert.equal(profile.state, 'pending'); assert.equal(await credentials.get(profile.credentialRef), token);
        await files.authority.activate(token); throw new Error('Injected lost activation response');
      }
    };
    await check('native-credential-saved-before-activation-and-lost-reply-retained', async () => {
      await assert.rejects(new PairingClient(instanceId, transport, credentials, files.profiles).complete(session), /ACTIVATION_UNCERTAIN/);
      assert.equal(validateClientProfile(await files.profiles.load()).state, 'pending');
      assert.deepEqual(await credentials.inspect(reference!), { found: true, type: 1, persistence: 2 });
    });
    await check('metadata-files-contain-no-raw-secret', async () => {
      const content = await readFile(files.state.path, 'utf8') + await readFile(files.profiles.path, 'utf8');
      for (const secret of secrets) assert.equal(content.includes(secret), false);
    });
    await close();
    for (const variant of ['compatible','wrong-owner']) await check(variant === 'compatible' ? 'new-process-recovers-active-status-and-scoped-synthetic-read' : 'new-process-wrong-owner-cannot-inherit-saved-source-grant', async () => {
      const child = fork(fileURLToPath(new URL('./pairing-child.js', import.meta.url)), [], { stdio: ['ignore','pipe','pipe','ipc'], execArgv: [] });
      const exited = once(child, 'exit'); let passed = false, noisy = false;
      child.stdout!.on('data', () => { noisy = true; }); child.stderr!.on('data', () => { noisy = true; });
      child.on('message', message => { passed = Boolean(message && typeof message === 'object' && 'passed' in message && message.passed === true); });
      const timer = setTimeout(() => child.kill(), 60000);
      try { child.send({ runId, instanceId, clientId: session.clientId, variant }); const [code, signal] = await exited; assert.equal(code, 0); assert.equal(signal, null); assert.equal(passed, true); assert.equal(noisy, false); }
      finally { clearTimeout(timer); if (child.exitCode === null) child.kill(); }
    });
    files = open(); await files.authority.initialize();
    await check('active-profile-survives-restart', async () => { assert.equal((await new PairingClient(instanceId, files.authority, credentials, files.profiles).recover()).state, 'active'); });
    await check('revocation-denies-read-and-recovery-removes-owned-credential', async () => {
      const token = (await credentials.get(reference!))!; await files.authority.revoke(session.clientId);
      assert.throws(() => files.authority.authorize(token), /NOT_ACTIVE/);
      await assert.rejects(new PairingClient(instanceId, files.authority, credentials, files.profiles).recover(), /PAIRING_RESTART_REQUIRED/);
      assert.equal(validateClientProfile(await files.profiles.load()).state, 'invalid'); assert.equal((await credentials.inspect(reference!)).found, false);
    });
  } catch { /* Results contain fixed check names only; cleanup still runs. */ }
  finally {
    if (owned && reference) {
      try { await credentials.remove(reference); results.push({ name: 'cleanup-own-target-confirmed-absent', passed: (await credentials.inspect(reference)).found === false }); }
      catch { results.push({ name: 'cleanup-own-target-confirmed-absent', passed: false }); }
    }
    try { await close(); results.push({ name: 'owned-metadata-locks-released', passed: true }); }
    catch { results.push({ name: 'owned-metadata-locks-released', passed: false }); }
    gateway.close();
    const report = { node: process.version, namespace, entry: reference, results };
    results.push({ name: 'report-contains-no-token-or-session-secret', passed: secrets.every(secret => !JSON.stringify(report).includes(secret)) });
    await writeFile(join(directory, 'result.json'), JSON.stringify(report, null, 2)); secrets.length = 0;
  }
  const failed = results.filter(result => !result.passed);
  process.stdout.write(JSON.stringify({ checks: results.length, failed: failed.length, evidence: directory, failedChecks: failed.map(result => result.name) }) + '\n');
  process.exitCode = failed.length ? 1 : 0;
}

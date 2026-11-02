import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { profileWorkspace, recordOwnedTarget, validateConnection } from '../src/profile-workspace.js';
import { PairingClient, validateClientProfile, type PairingTransport } from '../src/pairing-client.js';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { syntheticPairing } from '../src/pairing.js';
import { Gateway } from '../src/gateway.js';
import { fixture } from '../src/synthetic.js';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import { frame } from '../src/socket-probe-client.js';
import { supportedNodeVersion } from '../src/runtime.js';

if (process.argv.length !== 3 || process.argv[2] !== '--synthetic-client-repair' || process.platform !== 'win32' || !supportedNodeVersion(process.versions.node)) {
  process.stderr.write('Explicit Windows synthetic client repair probe requires Node 24.19+ within 24.x.\n'); process.exitCode = 2;
} else {
  const reports: { checks: number; failed: number; evidence: string }[] = [];
  for (const action of ['prune-history','archive-legacy'] as const) {
    const id = randomUUID().replace(/-/g, ''), instanceId = randomUUID(), workspace = profileWorkspace(id);
    const directory = workspace.directory, credentials = workspace.credentials, owned = new Set<string>();
    const secrets: string[] = [], results: { name: string; passed: boolean }[] = [], captured: string[] = [];
    const gateway = new Gateway(); gateway.register(fixture('synthetic.alpha'));
    const open = () => {
      const store = new PairingFileStore(directory, 'authority', value => validatePairingSnapshot(value, instanceId));
      const authority = syntheticPairing(instanceId, store, Date.now, (clientId, sources, bindings) => gateway.grant(clientId, sources, bindings), source => gateway.getBinding(source));
      return { store, authority };
    };
    let host = open(), clientFiles = workspace;
    const sockets = new Set<Socket>(), signal = new AbortController().signal;
    const server = createServer(socket => {
      sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => {});
      socket.setTimeout(2000, () => socket.destroy()); let bytes = Buffer.alloc(0), handling = false;
      socket.on('data', chunk => {
        if (handling) return; bytes = Buffer.concat([bytes, chunk]);
        if (bytes.length > 4104 || (bytes.length >= 8 && (bytes.subarray(0, 4).toString() !== 'ZMP1' || bytes.readUInt32BE(4) > 4096))) { socket.destroy(); return; }
        if (bytes.length < 8 || bytes.length < bytes.readUInt32BE(4) + 8) return;
        handling = true;
        void (async () => {
          try { socket.end(frame(await new PairingRouter(host.authority, gateway).handle(JSON.parse(bytes.subarray(8).toString()), signal))); }
          catch { socket.destroy(); }
        })();
      });
    });
    async function check(name: string, run: () => Promise<void>) {
      try { await run(); results.push({ name, passed: true }); }
      catch { results.push({ name, passed: false }); throw new Error('Synthetic repair check failed'); }
    }
    async function cli(file: 'cli' | 'authority-maintenance-cli', args: string[]) {
      const outcome = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(new URL(`../src/${file}.js`, import.meta.url)), ...args, '--synthetic-profile', id], { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
        let stdout = '', stderr = '', length = 0;
        const timer = setTimeout(() => child.kill(), 15000);
        child.stdout.on('data', chunk => { stdout += String(chunk); length += chunk.length; if (length > 16384) child.kill(); });
        child.stderr.on('data', chunk => { stderr += String(chunk); length += chunk.length; if (length > 16384) child.kill(); });
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
      });
      captured.push(outcome.stdout, outcome.stderr); return outcome;
    }
    async function pair() {
      await host.authority.openWindow(['synthetic.alpha']); const session = await host.authority.request('Synthetic repair client');
      secrets.push(session.sessionSecret); await host.authority.approve(session.sessionId);
      const reference = `c-${session.clientId.replace(/-/g, '')}`;
      assert.equal((await credentials.inspect(reference)).found, false);
      owned.add(reference); await recordOwnedTarget(directory, instanceId, reference);
      const transport: PairingTransport = { ownStatus: token => host.authority.ownStatus(token), activate: token => host.authority.activate(token),
        cancel: (...args) => host.authority.cancel(...args), claim: async (...args) => { const value = await host.authority.claim(...args); secrets.push(value.token); return value; } };
      const profile = await new PairingClient(instanceId, transport, credentials, clientFiles.profiles).complete(session);
      assert.deepEqual(await credentials.inspect(reference), { found: true, type: 1, persistence: 2 });
      await clientFiles.close(); return profile;
    }
    try {
      await host.authority.initialize(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
      const config = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId, host: '127.0.0.1', port: (server.address() as { port: number }).port, bridgeVersion: 1 });
      await clientFiles.profiles.load(); await clientFiles.connections.save(config);
      const first = await pair(), profilePath = join(directory, 'profile.json'), connectionPath = join(directory, 'connection.json');
      const originalProfile = await readFile(profilePath, 'utf8'), originalConnection = await readFile(connectionPath, 'utf8');
      await check('active-client-doctor-ready-and-repair-refused', async () => {
        const ready = await cli('cli', ['doctor']); assert.equal(ready.code, 0); assert.equal(JSON.parse(ready.stdout).state, 'ready');
        const refused = await cli('cli', ['repair-preview']); assert.equal(refused.code, 2); assert.equal(JSON.parse(refused.stderr).error, 'REPAIR_NOT_ALLOWED');
        assert.equal(await readFile(profilePath, 'utf8'), originalProfile); assert.equal((await credentials.inspect(first.credentialRef)).found, true);
      });
      await check('offline-maintenance-removes-old-record-without-touching-client-or-credential', async () => {
        if (action === 'prune-history') await host.authority.revoke(first.clientId);
        await host.authority.close(); await host.store.close();
        if (action === 'archive-legacy') {
          const current = validatePairingSnapshot(JSON.parse(await readFile(host.store.path, 'utf8')), instanceId);
          await writeFile(host.store.path, JSON.stringify({ ...current, schemaVersion: 1, clients: current.clients.map(({ bindings: _bindings, ...record }) => record) }));
        }
        const selection = action === 'prune-history' ? ['--clients', first.clientId] : [];
        const preview = await cli('authority-maintenance-cli', ['preview', action, '--instance', instanceId, ...selection]); assert.equal(preview.code, 0);
        const applied = await cli('authority-maintenance-cli', ['apply', action, '--instance', instanceId, ...selection, '--expect', JSON.parse(preview.stdout).planId]); assert.equal(applied.code, 0);
        assert.equal(await readFile(profilePath, 'utf8'), originalProfile); assert.equal((await credentials.inspect(first.credentialRef)).found, true);
        host = open(); await host.authority.initialize();
      });
      await check('recover-keeps-unknown-credential-and-profile', async () => {
        const result = await cli('cli', ['recover']); assert.equal(result.code, 2); assert.equal(JSON.parse(result.stderr).error, 'ACTIVATION_UNCERTAIN');
        assert.equal(await readFile(profilePath, 'utf8'), originalProfile); assert.equal((await credentials.inspect(first.credentialRef)).found, true);
      });
      let planId = '';
      await check('repair-preview-and-missing-or-stale-confirmation-do-not-mutate', async () => {
        const preview = await cli('cli', ['repair-preview']); assert.equal(preview.code, 0); const plan = JSON.parse(preview.stdout); planId = plan.planId;
        assert.equal(plan.applied, false); assert.equal(plan.credentialTarget, `zotero-mcp-synthetic-f4e9ddf1-${id}:${first.credentialRef}`);
        for (const args of [['repair-apply'], ['repair-apply','--expect','0'.repeat(64)]]) {
          const refused = await cli('cli', args); assert.equal(refused.code, 2);
          assert.equal(JSON.parse(refused.stderr).error, args.length === 1 ? 'CLI_USAGE' : 'REPAIR_STALE');
        }
        assert.equal(await readFile(profilePath, 'utf8'), originalProfile); assert.equal((await credentials.inspect(first.credentialRef)).found, true);
      });
      await check('explicit-repair-invalidates-profile-and-confirms-native-credential-absent', async () => {
        const result = await cli('cli', ['repair-apply','--expect',planId]); assert.equal(result.code, 0); assert.equal(JSON.parse(result.stdout).applied, true);
        assert.equal(validateClientProfile(JSON.parse(await readFile(profilePath, 'utf8'))).state, 'invalid');
        assert.equal((await credentials.inspect(first.credentialRef)).found, false); assert.equal(await readFile(connectionPath, 'utf8'), originalConnection);
      });
      await check('reset-archives-only-invalid-profile-and-fresh-approved-client-is-ready', async () => {
        const result = await cli('cli', ['reset']); assert.equal(result.code, 0);
        assert.ok((await readdir(directory)).some(name => /^profile\.invalid-.*\.json$/.test(name)));
        if (action === 'archive-legacy') await host.authority.setPolicy(['synthetic.alpha']);
        clientFiles = profileWorkspace(id); await clientFiles.profiles.load(); const next = await pair(); assert.notEqual(next.clientId, first.clientId);
        const ready = await cli('cli', ['doctor']); assert.equal(ready.code, 0);
        assert.equal((await credentials.inspect(first.credentialRef)).found, false);
      });
      results.push({ name: 'probe-completed', passed: true });
    } catch { results.push({ name: 'probe-completed', passed: false }); }
    finally {
      for (const reference of owned) {
        try { await credentials.remove(reference); results.push({ name: 'owned-target-confirmed-absent', passed: (await credentials.inspect(reference)).found === false }); }
        catch { results.push({ name: 'owned-target-confirmed-absent', passed: false }); }
      }
      try { await host.authority.close(); await host.store.close(); await clientFiles.close(); results.push({ name: 'owned-file-leases-released', passed: true }); }
      catch { results.push({ name: 'owned-file-leases-released', passed: false }); }
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); gateway.close();
      try {
        const metadata: string[] = [];
        for (const name of await readdir(directory)) if (name.endsWith('.json') && name !== 'result.json') metadata.push(await readFile(join(directory, name), 'utf8'));
        results.push({ name: 'metadata-and-cli-output-contain-no-raw-secret', passed: secrets.every(secret => !metadata.join('').includes(secret) && !captured.join('').includes(secret)) });
      } catch { results.push({ name: 'metadata-and-cli-output-contain-no-raw-secret', passed: false }); }
      const report = { node: process.version, action, results };
      await writeFile(join(directory, 'repair-result.json'), JSON.stringify(report, null, 2)); secrets.length = 0; captured.length = 0;
    }
    reports.push({ checks: results.length, failed: results.filter(result => !result.passed).length, evidence: directory });
  }
  process.stdout.write(JSON.stringify(reports) + '\n'); process.exitCode = reports.some(report => report.failed) ? 1 : 0;
}

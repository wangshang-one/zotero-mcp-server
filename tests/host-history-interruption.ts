import { z } from 'zod';
import assert from 'node:assert/strict';
import { readFile, writeFile, rename, unlink, readdir, lstat } from 'node:fs/promises';
import { resolve, dirname, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { validateClientProfile } from '../src/pairing-client.js';
import { PairingSocketClient } from '../src/pairing-socket-client.js';
import { socketRequest } from '../src/socket-probe-client.js';

let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const config = z.object({ controlDir: z.string(), instanceId: z.string().uuid(), stage: z.enum(['archive-published','target-published']),
  phase: z.enum(['pause','after-stop','after-restart']), pairingRunId: z.string().regex(/^[a-f0-9]{32}$/),
  port: z.number().int().min(1024).max(65535), token: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(JSON.parse(input));
const root = resolve(fileURLToPath(new URL('../../.artifacts/', import.meta.url))), profile = resolve(config.controlDir), run = dirname(profile);
if (basename(profile) !== 'profile' || !/^listener-[a-f0-9]{32}$/.test(basename(run)) || dirname(run).toLowerCase() !== root.toLowerCase()) throw new Error('Invalid synthetic profile');
const directory = join(root, 'pairing-' + config.pairingRunId), statePath = join(profile, 'synthetic-pairing.json');
const results: { name: string; passed: boolean; control?: string }[] = [], secrets = [config.token];
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
let lastControl: string | undefined;
async function bytes(path: string, limit = 128 * 1024) {
  const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink() || info.size > limit) throw new Error('Invalid synthetic file');
  const value = await readFile(path); if (value.length > limit) throw new Error('Invalid synthetic file'); return value;
}
async function check(name: string, action: () => Promise<void>) {
  lastControl = undefined;
  try { await action(); results.push({ name, passed: true }); }
  catch { results.push({ name, passed: false, ...(lastControl ? { control: lastControl } : {}) }); throw new Error('History interruption check failed'); }
}
async function send(operation: string, clientId?: string) {
  lastControl = operation;
  const result = join(profile, 'lifecycle-result.json'), request = join(profile, 'lifecycle-request.json');
  await unlink(result).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(request + '.tmp', JSON.stringify({ operation, ...(clientId ? { clientId } : {}) })); await rename(request + '.tmp', request);
}
async function control(operation: string, clientId?: string) {
  await send(operation, clientId); const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const result = JSON.parse((await bytes(join(profile, 'lifecycle-result.json'), 16384)).toString('utf8'));
      assert.equal(result.operation, operation); assert.equal(result.passed, true); return result.ui as Record<string, unknown>;
    } catch (error) { if (!(error instanceof SyntaxError) && !(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
    await delay(25);
  }
  throw new Error('History control timeout');
}
const proofSchema = z.object({ instanceId: z.literal(config.instanceId), stage: z.literal(config.stage), selectedId: z.string().uuid(),
  activeId: z.string().uuid(), originalHash: z.string().regex(/^[a-f0-9]{64}$/), pausedStateHash: z.string().regex(/^[a-f0-9]{64}$/),
  archiveName: z.string().regex(/^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/) }).strict();
const proofPath = join(run, 'interruption-proof.json');
try {
  const metadata = z.object({ instanceId: z.literal(config.instanceId), clientId: z.string().uuid(), pendingClientId: z.string().uuid() }).strict()
    .parse(JSON.parse((await bytes(join(directory, 'host-probe.json'), 4096)).toString('utf8')));
  if (config.phase === 'pause') {
    const original = await bytes(statePath), snapshot = validatePairingSnapshot(JSON.parse(original.toString('utf8')), config.instanceId);
    assert.equal(snapshot.clients.find(client => client.id === metadata.pendingClientId)?.state, 'invalid');
    assert.equal(snapshot.clients.find(client => client.id === metadata.clientId)?.state, 'active');
    const target = { ...snapshot, clients: snapshot.clients.filter(client => client.id !== metadata.pendingClientId) };
    await check('history-interruption-trusted-paused-review-defaults-cancel', async () => {
      await control('ui-open'); assert.equal((await control('ui-history-state', metadata.pendingClientId)).disabled, true);
      await control('ui-pause'); assert.equal((await control('ui-history', metadata.pendingClientId)).defaultCancel, true);
      assert.deepEqual(await bytes(statePath), original);
    });
    await writeFile(join(profile, 'maintenance-pause.json'), JSON.stringify({ stage: config.stage, instanceId: config.instanceId }));
    await send('ui-accept');
    await check('history-interruption-reaches-exact-native-checkpoint', async () => {
      const deadline = Date.now() + 10000; let marker: unknown;
      while (Date.now() < deadline) {
        try { marker = JSON.parse((await bytes(join(profile, 'maintenance-paused.json'), 1024)).toString('utf8')); break; }
        catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
        await delay(25);
      }
      assert.deepEqual(marker, { stage: config.stage, instanceId: config.instanceId });
    });
    await check('history-interruption-exact-archive-and-only-selected-terminal-removed-before-kill', async () => {
      const names = (await readdir(profile)).filter(name => /^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/.test(name)); assert.equal(names.length, 1);
      assert.deepEqual(await bytes(join(profile, names[0]!)), original);
      const state = await bytes(statePath);
      if (config.stage === 'archive-published') assert.deepEqual(state, original);
      else assert.deepEqual(validatePairingSnapshot(JSON.parse(state.toString('utf8')), config.instanceId), target);
      await writeFile(proofPath, JSON.stringify(proofSchema.parse({ instanceId: config.instanceId, stage: config.stage,
        selectedId: metadata.pendingClientId, activeId: metadata.clientId, originalHash: hash(original), pausedStateHash: hash(state), archiveName: names[0] }), null, 2));
    });
  } else {
    const proof = proofSchema.parse(JSON.parse((await bytes(proofPath, 4096)).toString('utf8')));
    assert.equal(proof.activeId, metadata.clientId); assert.equal(proof.selectedId, metadata.pendingClientId);
    const archived = await bytes(join(profile, proof.archiveName));
    const original = validatePairingSnapshot(JSON.parse(archived.toString('utf8')), config.instanceId);
    const target = { ...original, clients: original.clients.filter(client => client.id !== proof.selectedId) };
    await check(`history-interruption-${config.phase}-preserves-exact-bytes-and-bindings`, async () => {
      const state = await bytes(statePath); assert.equal(hash(state), proof.pausedStateHash); assert.equal(hash(archived), proof.originalHash);
      assert.deepEqual(validatePairingSnapshot(JSON.parse(state.toString('utf8')), config.instanceId), config.stage === 'archive-published' ? original : target);
    });
    if (config.phase === 'after-restart') {
      // Read only the two exact credential targets whose write intents were
      // recorded by the first round; this helper never writes OS credentials.
      const ownership = z.object({ instanceId: z.literal(config.instanceId), references: z.array(z.string().regex(/^c-[a-f0-9]{32}$/)).max(64) }).strict()
        .parse(JSON.parse((await bytes(join(directory, 'owned-targets.json'), 4096)).toString('utf8')));
      const client = validateClientProfile(JSON.parse((await bytes(join(directory, 'profile.json'), 16384)).toString('utf8')));
      assert.equal(client.clientId, proof.activeId);
      const reference = (id: string) => 'c-' + id.replace(/-/g, '');
      assert.equal(client.credentialRef, reference(proof.activeId));
      assert.ok([reference(proof.activeId), reference(proof.selectedId)].every(ref => ownership.references.includes(ref)));
      const credentials = new WindowsCredentialProbeStore('zotero-mcp-synthetic-f4e9ddf1-' + config.pairingRunId);
      const activeToken = await credentials.get(reference(proof.activeId)), invalidToken = await credentials.get(reference(proof.selectedId));
      assert.ok(activeToken && invalidToken); secrets.push(activeToken, invalidToken);
      const transport = new PairingSocketClient(config.port, { instanceId: config.instanceId, bridgeVersion: 1 });
      await check('history-restart-disk-and-live-authority-agree-with-preserved-active-grant', async () => {
        await transport.verify(config.instanceId); assert.equal((await transport.ownStatus(activeToken)).state, 'active');
        assert.equal((await transport.read(activeToken, 'synthetic.alpha', new AbortController().signal, 50)).data.length, 7);
        await assert.rejects(transport.read(activeToken, 'synthetic.beta', new AbortController().signal), /FORBIDDEN/);
        if (config.stage === 'archive-published') assert.equal((await transport.ownStatus(invalidToken)).state, 'invalid');
        else await assert.rejects(transport.ownStatus(invalidToken), /UNAUTHENTICATED/);
        await assert.rejects(transport.read(invalidToken, 'synthetic.alpha', new AbortController().signal), config.stage === 'archive-published' ? /NOT_ACTIVE/ : /UNAUTHENTICATED/);
      });
      await check('history-retry-or-committed-restart-never-restores-terminal-record', async () => {
        await control('ui-open');
        if (config.stage === 'archive-published') {
          await control('ui-pause'); assert.equal((await control('ui-history', proof.selectedId)).defaultCancel, true); await control('ui-accept');
          await assert.rejects(transport.read(activeToken, 'synthetic.alpha', new AbortController().signal), /SERVICE_UNAVAILABLE/);
          await control('ui-resume');
        }
        assert.deepEqual(validatePairingSnapshot(JSON.parse((await bytes(statePath)).toString('utf8')), config.instanceId), target);
        assert.deepEqual(await bytes(join(profile, proof.archiveName)), archived);
        assert.equal((await readdir(profile)).filter(name => /^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/.test(name)).length, 1);
        await assert.rejects(transport.ownStatus(invalidToken), /UNAUTHENTICATED/);
        assert.equal((await transport.read(activeToken, 'synthetic.alpha', new AbortController().signal, 50)).data.length, 7);
        assert.equal((await credentials.inspect(reference(proof.selectedId))).found, true);
      });
      await check('history-interruption-host-stops-after-verification', async () => {
        assert.deepEqual(await socketRequest(config.port, config.token, 'stop'), { stopped: true });
      });
    }
  }
} catch { results.push({ name: `history-interruption-${config.phase}-completed`, passed: false, ...(lastControl ? { control: lastControl } : {}) }); }
finally {
  try {
    const texts = [JSON.stringify(results), (await bytes(statePath)).toString('utf8')];
    for (const name of await readdir(profile)) if (/^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/.test(name)) texts.push((await bytes(join(profile, name))).toString('utf8'));
    for (const name of ['stdout.log','stderr.log','stdout-restart.log','stderr-restart.log','stdout-recovered.log','stderr-recovered.log']) {
      try { texts.push(await readFile(join(run, name), 'utf8')); } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error; }
    }
    results.push({ name: 'history-interruption-evidence-has-no-raw-secret', passed: secrets.every(secret => texts.every(text => !text.includes(secret))) });
  } catch { results.push({ name: 'history-interruption-evidence-has-no-raw-secret', passed: false }); }
  await writeFile(join(run, `interruption-${config.phase}-result.json`), JSON.stringify(results, null, 2)); secrets.length = 0;
}
process.exitCode = results.some(result => !result.passed) ? 1 : 0;

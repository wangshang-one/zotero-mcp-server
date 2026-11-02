// Explicit native recovery UI probe; touches only one generated profile.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, readdir, copyFile, access } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrackerPairingSocketClient } from '../src/tracker-pairing-socket-client.js';
import { prepareTrackerAuthorityUpgrade } from '../shared/tracker-authority-upgrade.sys.mjs';
import { validateTrackerPairingSnapshot } from '../shared/tracker-pairing.sys.mjs';

const run = resolve(process.argv[2] ?? ''), phase = process.argv[3];
if (process.platform !== 'win32' || process.argv.length !== 4 || dirname(run) !== resolve(fileURLToPath(new URL('../../.artifacts/', import.meta.url))) ||
    !/^tracker-native-host-[a-f0-9]{32}$/.test(basename(run)) || !['recovery-stale','recovery'].includes(phase ?? '')) throw new Error('Explicit generated recovery run required');
const config = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
assert.equal(config.syntheticOnly, true); assert.equal(config.recoveryUI, true); assert.equal(config.preferencesUI, true);
const native = JSON.parse(await readFile(join(run, 'profile', 'tracker-native.json'), 'utf8')); assert.equal(native.runID, config.runID);
const file = join(run, 'profile', 'tracker-socket-pairing.json'), serviceFile = join(run, 'profile', 'tracker-socket-service.json');
const oldService = join(run, 'profile', 'synthetic-service.json'), oldConsent = await readFile(oldService);
const source = await readFile(file), prepared = prepareTrackerAuthorityUpgrade(JSON.parse(source.toString('utf8')), config.instanceId);
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const target = Buffer.from(JSON.stringify(prepared.next)), sourceHash = hash(source), targetHash = hash(target);
const planId = hash(Buffer.from(JSON.stringify({ summary: prepared.summary, sourceHash, targetHash })));
const archiveFile = `tracker-socket-pairing.archive-${planId}.json`;
type UI = { recoveryOnly?: boolean; readerAbsent?: boolean; groups?: number; defaultCancel?: boolean; plainName?: boolean; summary?: string; instanceId?: string;
  stayedOpen?: boolean; errorVisible?: boolean; disabled?: boolean; stateKey?: string };
const observations: { action: string; ui: UI }[] = [], checks: { name: string; passed: boolean }[] = [];
async function control(action: string): Promise<{ ui?: UI; recovery?: { faulted: boolean; completed: boolean }; service?: { listening: boolean; recoveryOnly: boolean } }> {
  const id = randomUUID(), requestFile = join(run, 'profile', 'socket-control.json');
  await writeFile(requestFile + '.tmp', JSON.stringify({ runID: config.runID, id, action })); await rename(requestFile + '.tmp', requestFile);
  const until = Date.now() + (action.includes('capture') ? 20000 : 10000);
  while (Date.now() < until) {
    try { const reply = JSON.parse(await readFile(join(run, 'profile', 'socket-control-result.json'), 'utf8'));
      if (reply.runID === config.runID && reply.id === id) { assert.equal(reply.passed, true); if (reply.ui) observations.push({ action, ui: reply.ui }); return reply; }
    } catch (error) { if (error instanceof assert.AssertionError) throw error; }
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('Recovery UI deadline');
}
const ui = async (action: string) => (await control(action)).ui!;
const socket = new TrackerPairingSocketClient(native.port, { instanceId: config.instanceId, bridgeVersion: 2 });
const noListener = () => assert.rejects(socket.verify(config.instanceId), /BRIDGE_UNAVAILABLE/);
const archives = async () => (await readdir(join(run, 'profile'))).filter(name => /^tracker-socket-pairing\.archive-[a-f0-9]{64}\.json$/.test(name));
const check = async (name: string, action: () => Promise<void>) => { try { await action(); checks.push({ name, passed: true }); }
  catch { checks.push({ name, passed: false }); throw new Error(name); } };
async function state(key: string) {
  const until = Date.now() + 3000;
  while (Date.now() < until) { const result = await ui('ui-recovery-state'); if (result.disabled && result.stateKey === key) return;
    await new Promise(done => setTimeout(done, 100)); }
  throw new Error('Recovery state not confirmed');
}
async function preview() {
  const result = await ui('ui-recovery-review'); assert.equal(result.defaultCancel, true); assert.equal(result.plainName, true); assert.equal(result.instanceId, config.instanceId);
  assert.match(result.summary!, /Old connection records:\s*4|旧连接记录：\s*4/);
  for (const value of [sourceHash, targetHash, archiveFile]) assert.ok(result.summary!.includes(value));
}
try {
  await check('native-recovery-only-two-groups-no-authority-or-consent-inference', async () => {
    const view = await ui('ui-recovery-open'); assert.equal(view.recoveryOnly, true); assert.equal(view.readerAbsent, true); assert.equal(view.groups, 2);
    await noListener(); await assert.rejects(access(serviceFile)); assert.equal(JSON.parse(oldConsent.toString()).enabled, true);
    if (phase === 'recovery') assert.deepEqual(source, await readFile(join(run, 'recovery-stale-source.json')));
  });
  if (phase === 'recovery-stale') {
    await check('native-stale-file-confirmation-fails-without-archive-or-success', async () => {
      await preview(); assert.deepEqual(await readFile(file), source);
      // Controlled failure injection: change only whitespace in this owned fixture.
      const changed = Buffer.concat([source, Buffer.from(' ')]); await writeFile(file, changed);
      const result = await ui('ui-stale'); assert.equal(result.stayedOpen, true); assert.equal(result.errorVisible, true);
      await state('zmp-legacy-failed'); assert.deepEqual(await archives(), []); assert.deepEqual(await readFile(file), changed);
      await writeFile(join(run, 'recovery-stale-source.json'), changed);
    });
    await check('native-recovery-fault-requires-new-process-and-preserves-no-listener', async () => {
      const result = await control('stats'); assert.equal(result.recovery!.faulted, true); assert.equal(result.recovery!.completed, false);
      await ui('ui-recovery-capture');
      for (const name of ['preferences','confirmation']) await copyFile(join(run, `recovery-${name}.png`), join(run, `recovery-stale-${name}.png`));
      await ui('ui-cancel'); await noListener(); assert.deepEqual(await readFile(oldService), oldConsent);
    });
  } else {
    await check('native-recovery-preview-cancel-preserves-exact-source', async () => {
      await preview(); await ui('ui-cancel'); assert.deepEqual(await readFile(file), source); assert.deepEqual(await archives(), []); await noListener();
    });
    await check('native-confirmation-archives-exact-source-and-publishes-empty-schema3', async () => {
      await preview(); await ui('ui-recovery-capture'); await ui('ui-accept'); await state('zmp-legacy-completed');
      assert.deepEqual(await archives(), [archiveFile]); assert.deepEqual(await readFile(join(run, 'profile', archiveFile)), source);
      assert.deepEqual(await readFile(file), target);
      const value = validateTrackerPairingSnapshot(JSON.parse((await readFile(file)).toString()), config.instanceId);
      assert.deepEqual(value.sources, []); assert.deepEqual(value.clients, []);
      await writeFile(join(run, 'recovery-publication.json'), JSON.stringify({ planId, sourceHash, targetHash, archiveFile, removedClients: 4 }, null, 2));
    });
    await check('native-completed-recovery-stays-offline-until-explicit-restart', async () => {
      const result = await control('stats'); assert.equal(result.recovery!.completed, true); assert.equal(result.service!.listening, false); assert.equal(result.service!.recoveryOnly, true);
      await noListener(); await assert.rejects(access(serviceFile)); assert.deepEqual(await readFile(oldService), oldConsent);
      const view = await ui('ui-recovery-open'); assert.equal(view.readerAbsent, true);
    });
  }
} catch { process.exitCode = 1; }
finally {
  try { await control('stop'); } catch { checks.push({ name: 'stop-owned-native-host', passed: false }); process.exitCode = 1; }
  const passed = checks.length === (phase === 'recovery-stale' ? 3 : 4) && checks.every(c => c.passed); if (!passed) process.exitCode = 1;
  await writeFile(join(run, phase + '-result.json'), JSON.stringify({ runID: config.runID, syntheticOnly: true, checks, observations, passed }, null, 2));
  process.stdout.write(JSON.stringify({ phase, checks: checks.length, passed }) + '\n');
}

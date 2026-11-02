// Explicit native settings/confirmation probe. Generated inputs only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { resolve, join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrackerPairingSocketClient } from '../src/tracker-pairing-socket-client.js';
import { exerciseTrackerCLI } from './probe-tracker-cli.js';
import { validateTrackerPairingSnapshot } from '../shared/tracker-pairing.sys.mjs';

const run = resolve(process.argv[2] ?? '');
if (process.argv.length !== 3 || process.platform !== 'win32' || dirname(run) !== resolve(fileURLToPath(new URL('../../.artifacts/', import.meta.url))) ||
    !/^tracker-native-host-[a-f0-9]{32}$/.test(basename(run))) throw new Error('Explicit generated run required');
const config = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
assert.equal(config.syntheticOnly, true); assert.equal(config.preferencesUI, true); assert.equal(config.trackerSocket, true);
assert.match(config.settingsProfileId, /^[a-f0-9]{32}$/);
const native = JSON.parse(await readFile(join(run, 'profile', 'tracker-native.json'), 'utf8'));
assert.equal(native.runID, config.runID);
type UI = { groups?: number; headings?: number; tracker?: string; library?: string; readOnly?: boolean; trackerLabel?: string; libraryLabel?: string;
  defaultCancel?: boolean; plainName?: boolean; name?: string; sourceKeys?: string[]; codeValid?: boolean; stayedOpen?: boolean; errorVisible?: boolean;
  enabled?: boolean; readingDisabled?: boolean; interfaceState?: string; historyNote?: string; disabled?: boolean; screenshot?: boolean; horizontalOverflow?: boolean };
type StatusUI = UI & { trackerStatus: string; libraryStatus: string; trackerDisabled: boolean; feedback: string | null;
  accessState: string; clients: number; allDisabled: boolean };
const observations: { action: string; ui: UI }[] = [];
async function control(action: string, clientId?: string): Promise<{ ui: UI; cacheReads: number; service: { listening: boolean; lastAccess: number | null } }> {
  const id = randomUUID(), file = join(run, 'profile', 'socket-control.json');
  await writeFile(file + '.tmp', JSON.stringify({ runID: config.runID, id, action, ...(clientId ? { clientId } : {}) })); await rename(file + '.tmp', file);
  const end = Date.now() + (action.includes('capture') ? 30000 : 12000);
  while (Date.now() < end) {
    try { const result = JSON.parse(await readFile(join(run, 'profile', 'socket-control-result.json'), 'utf8'));
      if (result.runID === config.runID && result.id === id) { assert.equal(result.passed, true);
        if (result.ui) observations.push({ action, ui: result.ui }); return result; }
    } catch (error) { if (error instanceof assert.AssertionError) throw error; }
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('Native settings control deadline');
}
const ui = async (action: string, clientId?: string) => (await control(action, clientId)).ui;
async function status(key: string): Promise<StatusUI> {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    const view = await ui('ui-sources-state') as StatusUI;
    if (view.trackerStatus === key) return view;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error('Source status deadline');
}
const socket = new TrackerPairingSocketClient(native.port, { instanceId: config.instanceId, bridgeVersion: 2 });
const signal = () => AbortSignal.timeout(5000);
const checks: { name: string; passed: boolean }[] = [];
const check = async (name: string, action: () => Promise<void>) => { try { await action(); checks.push({ name, passed: true }); }
  catch { checks.push({ name, passed: false }); throw new Error(name); } };
const authorityFile = join(run, 'profile', 'tracker-socket-pairing.json');
const authority = async () => validateTrackerPairingSnapshot(JSON.parse(await readFile(authorityFile, 'utf8')), config.instanceId);
const request = async (name: string) => { await new Promise(done => setTimeout(done, 1050)); await ui('ui-start'); return socket.request(name); };
try {
  await check('native-three-groups-default-off-and-write-disabled', async () => {
    const view = await ui('ui-open'); assert.equal(view.groups, 3); assert.equal(view.headings, 1); assert.equal(view.readOnly, true);
    assert.equal(view.tracker, 'off'); assert.equal(view.library, 'off');
    const state = await ui('ui-service-state'); assert.equal(state.enabled, false); assert.equal(state.readingDisabled, true);
    const labels = await ui('ui-sources-state'); assert.match(labels.trackerLabel!, /Citation Tracker/); assert.match(labels.libraryLabel!, /Alpha/);
    assert.equal(labels.historyNote, 'zmp-history-unavailable'); assert.deepEqual((await authority()).sources, []);
  });
  let alpha: Awaited<ReturnType<typeof socket.claim>>;
  await check('native-alpha-confirmation-default-cancel-and-plain-request-name', async () => {
    await ui('ui-service-on'); await ui('ui-library-read'); const name = '<img src=x onerror=generated> & Generated'; const session = await request(name);
    const dialog = await ui('ui-review'); assert.equal(dialog.defaultCancel, true); assert.equal(dialog.plainName, true); assert.equal(dialog.name, name);
    assert.equal(dialog.codeValid, true); assert.deepEqual(dialog.sourceKeys, ['zmp-source-alpha']);
    await ui('ui-accept'); alpha = await socket.claim(session.sessionId, session.sessionSecret); await socket.activate(alpha.token); await ui('ui-close');
    assert.deepEqual((await authority()).clients.find(c => c.id === alpha.clientId)!.sources, ['synthetic.alpha']);
  });
  await check('native-enabling-tracker-does-not-expand-old-alpha-approval', async () => {
    await ui('ui-tracker-read'); const before = await control('stats');
    await assert.rejects(socket.readRecords(alpha!.token, signal(), 2), /FORBIDDEN/);
    const after = await control('stats'); assert.equal(after.cacheReads, before.cacheReads); assert.equal(after.service.lastAccess, before.service.lastAccess);
    assert.deepEqual((await authority()).clients.find(c => c.id === alpha!.clientId)!.sources, ['synthetic.alpha']);
    assert.equal((await socket.read(alpha!.token, 'synthetic.alpha', signal(), 2)).data.length, 2);
  });
  await check('native-new-confirmation-displays-generated-tracker-and-cancel-grants-nothing', async () => {
    const before = (await authority()).clients.length, session = await request('Generated cancellation'); const dialog = await ui('ui-review');
    assert.equal(dialog.defaultCancel, true); assert.ok(dialog.sourceKeys!.includes('zmp-source-records'));
    await ui('ui-confirm-capture'); await ui('ui-cancel');
    await assert.rejects(socket.claim(session.sessionId, session.sessionSecret), /PAIRING_INVALID|NOT_APPROVED/);
    assert.equal((await authority()).clients.length, before); await ui('ui-close');
  });
  await check('native-stale-source-confirmation-stays-open-with-error-and-no-grant', async () => {
    const session = await request('Generated stale approval'); await ui('ui-review'); await ui('ui-tracker-off');
    const result = await ui('ui-stale'); assert.equal(result.stayedOpen, true); assert.equal(result.errorVisible, true);
    await assert.rejects(socket.claim(session.sessionId, session.sessionSecret), /PAIRING_INVALID/);
    await ui('ui-cancel'); assert.equal((await ui('ui-sources-state') as UI & { closeDisabled: boolean }).closeDisabled, true);
  });
  await check('native-revoke-confirmation-and-unavailable-history-stay-separate', async () => {
    const dialog = await ui('ui-revoke', alpha!.clientId); assert.equal(dialog.defaultCancel, true); await ui('ui-accept');
    await assert.rejects(socket.read(alpha!.token, 'synthetic.alpha', signal(), 2), /NOT_ACTIVE/);
    const history = await ui('ui-history-state', alpha!.clientId); assert.equal(history.disabled, true);
  });
  let tracker: Awaited<ReturnType<typeof socket.claim>>;
  await check('native-source-errors-refuse-reads-without-changing-approval-or-success-time', async () => {
    await ui('ui-tracker-read'); const session = await request('Generated availability');
    await ui('ui-review'); await ui('ui-accept'); tracker = await socket.claim(session.sessionId, session.sessionSecret);
    await socket.activate(tracker.token); await ui('ui-close');
    await socket.readRecords(tracker.token, signal(), 2);
    const saved = await readFile(authorityFile, 'utf8');
    for (const [action, state, code] of [['source-corrupt','corrupt','SOURCE_CORRUPT'],['source-recovery-required','recovery-required','SOURCE_RECOVERY_REQUIRED']] as const) {
      const before = await control('stats'); await control(action);
      const view = await status('zmp-source-status-' + state);
      assert.equal(view.tracker, 'read'); assert.equal(view.trackerDisabled, false); assert.equal(view.libraryStatus, 'zmp-source-status-ready');
      await assert.rejects(socket.readRecords(tracker.token, signal(), 2), new RegExp(code));
      const after = await control('stats'); assert.equal(after.cacheReads, before.cacheReads); assert.equal(after.service.lastAccess, before.service.lastAccess);
      assert.equal(await readFile(authorityFile, 'utf8'), saved);
      if (state === 'corrupt') await ui('ui-error-capture');
    }
    await control('source-ready'); await status('zmp-source-status-ready');
    assert.equal((await socket.readRecords(tracker.token, signal(), 2)).data.length, 2);
  });
  await check('native-disabled-source-retains-approval-restores-same-binding-and-expires-old-cursor', async () => {
    const page = await socket.readRecords(tracker!.token, signal(), 2), saved = await readFile(authorityFile, 'utf8');
    const before = await control('stats'); await control('source-disable');
    const view = await status('zmp-source-status-unavailable'); assert.equal(view.tracker, 'read'); assert.equal(view.trackerDisabled, false);
    await assert.rejects(socket.readRecords(tracker!.token, signal(), 2), /PROVIDER_UNAVAILABLE/);
    const after = await control('stats'); assert.equal(after.cacheReads, before.cacheReads); assert.equal(after.service.lastAccess, before.service.lastAccess);
    await ui('ui-unavailable-capture');
    assert.equal((await socket.read(tracker!.token, 'synthetic.alpha', signal(), 2)).data.length, 2);
    await control('source-enable'); await status('zmp-source-status-ready');
    await assert.rejects(socket.readRecords(tracker!.token, signal(), 2, page.nextCursor), /CURSOR_EXPIRED/);
    assert.equal((await socket.readRecords(tracker!.token, signal(), 2)).data.length, 2);
    assert.equal(await readFile(authorityFile, 'utf8'), saved);
  });
  await check('native-view-failure-hides-stale-success-locks-controls-and-recovers', async () => {
    const saved = await readFile(authorityFile, 'utf8'), before = await control('stats');
    await control('settings-failure'); const view = await status('zmp-source-status-unknown');
    assert.equal(view.allDisabled, true); assert.equal(view.clients, 0); assert.equal(view.tracker, '');
    assert.equal(view.interfaceState, 'zmp-state-unknown'); assert.equal(view.accessState, 'zmp-state-unknown'); assert.equal(view.feedback, 'zmp-view-error');
    await ui('ui-view-error-capture');
    const after = await control('stats'); assert.equal(after.cacheReads, before.cacheReads); assert.equal(after.service.lastAccess, before.service.lastAccess);
    assert.equal(after.service.listening, true); assert.equal(await readFile(authorityFile, 'utf8'), saved);
    await control('settings-recover'); const recovered = await status('zmp-source-status-ready');
    assert.equal(recovered.allDisabled, false); assert.ok(recovered.clients > 0); assert.equal(recovered.feedback, null);
    assert.equal(recovered.interfaceState, 'zmp-listening');
  });
  await check('actual-cli-pair-and-revoke-use-native-settings-and-confirmation', async () => {
    // Retire the status probe's own client before the CLI-only scenario, whose
    // existing UI callback intentionally selects its sole active client.
    await ui('ui-revoke', tracker!.clientId); await ui('ui-accept');
    await ui('ui-library-off'); await ui('ui-tracker-read'); let revokedWhileOff = false;
    const report = await exerciseTrackerCLI(config.instanceId, native.port, {
      open: async () => { await ui('ui-start'); },
      approve: async () => { const dialog = await ui('ui-review'); assert.deepEqual(dialog.sourceKeys, ['zmp-source-records']); await ui('ui-accept'); },
      revoke: async () => {
        await ui('ui-service-off'); assert.equal((await control('stats')).service.listening, false);
        const dialog = await ui('ui-revoke'); assert.equal(dialog.defaultCancel, true); await ui('ui-accept'); revokedWhileOff = true;
        await ui('ui-service-on');
      }
    }, config.settingsProfileId);
    await writeFile(join(run, 'native-cli-result.json'), JSON.stringify(report, null, 2)); assert.equal(report.passed, true); assert.equal(revokedWhileOff, true);
  });
  await check('native-session-pause-keeps-persistent-consent-and-enabled-listener', async () => {
    const file = join(run, 'profile', 'tracker-socket-service.json'), before = await readFile(file, 'utf8'); await ui('ui-pause');
    assert.equal((await control('stats')).service.listening, true); await assert.rejects(socket.verify(config.instanceId), /SERVICE_UNAVAILABLE/);
    assert.equal(await readFile(file, 'utf8'), before); await ui('ui-resume'); await socket.verify(config.instanceId);
  });
  await check('native-localized-light-dark-narrow-and-host-reference-captures', async () => {
    const result = await ui('ui-capture'); assert.equal(result.screenshot, true); assert.equal(result.horizontalOverflow, false);
    await ui('ui-client-capture');
  });
} catch { process.exitCode = 1; }
finally {
  try { await control('stop'); } catch { checks.push({ name: 'stop-owned-native-host', passed: false }); process.exitCode = 1; }
  const passed = checks.length === 12 && checks.every(c => c.passed); if (!passed) process.exitCode = 1;
  await writeFile(join(run, 'settings-result.json'), JSON.stringify({ runID: config.runID, syntheticOnly: true, checks, observations, passed }, null, 2));
  process.stdout.write(JSON.stringify({ checks: checks.length, passed }) + '\n');
}

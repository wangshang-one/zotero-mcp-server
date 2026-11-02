import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { resolve, join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrackerPairingSocketClient } from '../src/tracker-pairing-socket-client.js';
const run = resolve(process.argv[2] ?? '');
if (process.argv.length !== 3 || process.platform !== 'win32' || dirname(run) !== resolve(fileURLToPath(new URL('../../.artifacts/', import.meta.url))) ||
    !/^tracker-native-host-[a-f0-9]{32}$/.test(basename(run))) throw new Error('Explicit generated audit required');
const config = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
assert.equal(config.uiAudit, true); assert.equal(config.syntheticOnly, true);
const native = JSON.parse(await readFile(join(run, 'profile/tracker-native.json'), 'utf8'));
const observations: { action: string; value: any }[] = [];
async function control(action: string): Promise<any> {
  const id = randomUUID(), file = join(run, 'profile/socket-control.json');
  await writeFile(file + '.tmp', JSON.stringify({ runID: config.runID, id, action })); await rename(file + '.tmp', file);
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    try { const result = JSON.parse(await readFile(join(run, 'profile/socket-control-result.json'), 'utf8'));
      if (result.runID === config.runID && result.id === id) { assert.equal(result.passed, true); observations.push({ action, value: result.ui ?? result }); return result.ui ?? result; }
    } catch (error) { if (error instanceof assert.AssertionError) throw error; }
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('Native UI audit deadline');
}
const checks: { name: string; passed: boolean }[] = [];
let failure: { name: string; operator?: string; actual?: unknown; expected?: unknown } | undefined;
async function check(name: string, task: () => Promise<void>) {
  try { await task(); checks.push({ name, passed: true }); }
  catch (error) { checks.push({ name, passed: false });
    // Assertions here contain only generated fixture/UI diagnostics, no credentials.
    failure = { name: error instanceof Error ? error.name : 'Error', ...(error instanceof assert.AssertionError ? { operator: error.operator, actual: error.actual, expected: error.expected } : {}) };
    throw new Error(name);
  }
}
const authorityFile = join(run, 'profile/tracker-socket-pairing.json');
try {
  await control('ui-open');
  await check('64-generated-clients-plain-long-names-and-unavailable-history', async () => {
    const view = await control('ui-audit-counts'); assert.equal(view.clients, 32); assert.equal(view.history, 32);
    assert.equal(view.textOnly, true); assert.equal(view.namesBounded, true); assert.equal(view.historyDisabled, true);
  });
  await check('trusted-native-keyboard-activation-tab-reverse-and-disabled-skip', async () => {
    const view = await control('ui-audit-keyboard'); assert.equal(view.enabled, true); assert.equal(view.trusted, true);
    assert.equal(view.afterActivation, 'zmp-service-enabled');
    for (const id of ['zmp-reading','zmp-tracker','zmp-library','zmp-open']) assert.ok(view.order.includes(id));
    assert.equal(view.clientButtons, 32); assert.equal(view.reverse, 'zmp-library'); assert.equal(view.disabledSkipped, true);
  });
  await check('native-menu-keyboard-cannot-select-unimplemented-write', async () => {
    const view = await control('ui-audit-menu'); assert.equal(view.first, 'off'); assert.equal(view.last, 'read'); assert.equal(view.writeDisabled, true);
  });
  await check('native-accessibility-names-roles-and-client-specific-description', async () => {
    const view = await control('ui-audit-a11y'); assert.equal(view.controls.length, 5);
    assert.ok(view.controls.every((c: { name: string; role: string }) => c.name.length > 0 && c.role.length > 0));
    assert.equal(view.clientDescription, view.clientName); assert.equal(view.sourceLive, 'polite'); assert.equal(view.feedbackLive, 'status');
  });
  for (const operation of ['return','escape','accept'] as const) await check('keyboard-confirmation-' + operation, async () => {
    const before = await readFile(authorityFile, 'utf8'), dialog = await control('ui-audit-open-revoke');
    assert.equal(dialog.defaultCancel, true); assert.equal(dialog.focusCancel, true); assert.equal(dialog.plainName, true);
    const result = await control('ui-audit-dialog-' + operation); assert.equal(result.returnsToCancel, true);
    assert.equal(result.remaining, operation === 'accept' ? 31 : 32);
    assert.ok(result.focusAfter.startsWith('client:') || result.focusAfter === 'zmp-open');
    if (operation !== 'accept') assert.equal(await readFile(authorityFile, 'utf8'), before);
  });
  await check('native-dpi-scaling-150-200-percent-long-list-scroll-and-no-overflow', async () => {
    const view = await control('ui-audit-zoom'); assert.equal(view.results.length, 2);
    for (const r of view.results) { assert.ok(r.scale === 1.5 || r.scale === 2); assert.ok(r.devicePixelRatio / r.baseRatio >= r.scale - 0.05);
      assert.equal(r.overflow, false); assert.equal(r.lastVisible, true); }
  });
  await check('full-history-limit-refuses-new-pairing-with-no-hidden-grant-or-source-io', async () => {
    const socket = new TrackerPairingSocketClient(native.port, { instanceId: config.instanceId, bridgeVersion: 2 });
    const before = await readFile(authorityFile, 'utf8'), stats = await control('stats');
    await control('open-alpha'); await assert.rejects(socket.request('Generated capacity'), /CLIENT_LIMIT/);
    assert.equal(await readFile(authorityFile, 'utf8'), before);
    const after = await control('stats'); assert.equal(after.cacheReads, stats.cacheReads); assert.equal(after.service.lastAccess, null);
  });
  await check('same-size-native-tracker-markup-general-account-reference-captures', async () => {
    const view = await control('ui-audit-reference-capture'); assert.equal(view.result.length, 4);
    assert.ok(view.result.every((p: { noHandlers: boolean }) => p.noHandlers));
    assert.equal(new Set(view.result.map((p: { width: number; height: number }) => p.width + ':' + p.height)).size, 1);
  });
} catch { process.exitCode = 1; }
finally {
  try { await control('stop'); } catch { process.exitCode = 1; }
  const passed = checks.length === 10 && checks.every(c => c.passed); if (!passed) process.exitCode = 1;
  await writeFile(join(run, 'ui-audit-result.json'), JSON.stringify({ syntheticOnly: true, checks, observations, failure, passed }, null, 2));
  process.stdout.write(JSON.stringify({ checks: checks.length, passed }) + '\n');
}

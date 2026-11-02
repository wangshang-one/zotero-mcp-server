import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { prepareAuthorityMaintenance } from '../shared/authority-maintenance.sys.mjs';
import { validatePairingSnapshot, type PairingSnapshot, type ClientState, type LegacyPairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { providerBinding, syntheticDescriptor } from '../shared/provider-contract.sys.mjs';
import { maintainSyntheticAuthority } from '../src/authority-maintenance.js';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { syntheticPairing } from '../src/pairing.js';

function snapshot(states: ClientState[] = ['active','invalid','revoked','pending']): PairingSnapshot {
  return { schemaVersion: 2, instanceId: randomUUID(), policyRevision: 4, sources: ['synthetic.alpha'],
    clients: states.map(state => { const id = randomUUID(); return { id, name: 'Synthetic maintenance fixture',
      tokenHash: createHash('sha256').update(id).digest('hex'), state, sources: ['synthetic.alpha'],
      bindings: [providerBinding(syntheticDescriptor('synthetic.alpha', 'synthetic-test-owner'))], policyRevision: 4,
      expiresAt: state === 'pending' ? 1 : null }; }) };
}
function legacy(): LegacyPairingSnapshot {
  const value = snapshot(); return { ...value, schemaVersion: 1, clients: value.clients.map(({ bindings: _binding, ...client }) => client) };
}
async function files(value: unknown) {
  const id = randomUUID().replace(/-/g, ''), directory = fileURLToPath(new URL(`../../.artifacts/pairing-${id}/`, import.meta.url));
  await mkdir(directory, { recursive: true });
  const path = directory + 'authority.json', original = JSON.stringify(value, null, 2) + '\n';
  await writeFile(path, original);
  return { id, directory, path, original };
}

test('legacy migration has no inferred identities or active grants and closes all sources', async () => {
  const value = legacy(), plan = prepareAuthorityMaintenance(value, value.instanceId, 'archive-legacy');
  assert.equal(plan.summary.requiresFreshApproval, true); assert.equal(plan.summary.credentialsTouched, false);
  assert.deepEqual(plan.next, { schemaVersion: 2, instanceId: value.instanceId, policyRevision: 5, sources: [], clients: [] });
  const store = { load: async () => plan.next, save: async () => {} }, authority = syntheticPairing(value.instanceId, store);
  try { await authority.initialize(); await assert.rejects(authority.openWindow(['synthetic.alpha']), /FORBIDDEN/); assert.throws(() => authority.authorize('a'.repeat(64)), /UNAUTHENTICATED/); }
  finally { await authority.close(); }
});

test('history planning accepts only exact terminal selections and preserves active, pending and binding records', () => {
  const value = snapshot(), ids = value.clients.filter(client => ['invalid','revoked'].includes(client.state)).map(client => client.id);
  const plan = prepareAuthorityMaintenance(value, value.instanceId, 'prune-history', ids);
  assert.deepEqual(plan.next, { ...value, clients: value.clients.filter(client => !ids.includes(client.id)) });
  assert.equal(plan.summary.removedClients, 2); assert.equal(plan.summary.retainedClients, 2);
  for (const selected of [[], [value.clients[0]!.id], [value.clients[3]!.id], [randomUUID()], [ids[0]!, ids[0]!]]) {
    assert.throws(() => prepareAuthorityMaintenance(value, value.instanceId, 'prune-history', selected), /INVALID_MAINTENANCE/);
  }
  assert.throws(() => prepareAuthorityMaintenance(value, randomUUID(), 'prune-history', ids), /INVALID_STATE_STORE/);
});

test('preview is read-only and public summary contains neither client names nor token digests', async () => {
  const value = legacy(), f = await files(value);
  const plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy');
  assert.equal(plan.applied, false); assert.equal(await readFile(f.path, 'utf8'), f.original);
  assert.deepEqual(await readdir(f.directory), ['authority.json']);
  for (const client of value.clients) { assert.equal(JSON.stringify(plan).includes(client.name), false); assert.equal(JSON.stringify(plan).includes(client.tokenHash), false); }
  const missing = randomUUID().replace(/-/g, ''), directory = fileURLToPath(new URL(`../../.artifacts/pairing-${missing}/`, import.meta.url));
  await assert.rejects(maintainSyntheticAuthority(missing, value.instanceId, 'archive-legacy'));
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
});

test('explicit apply archives exact bytes, leaves unrelated client metadata untouched and recognizes exact replay', async () => {
  const value = legacy(), f = await files(value), profile = '{"syntheticFixture":true}'; await writeFile(f.directory + 'profile.json', profile);
  const plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy');
  const applied = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy', [], plan.planId);
  assert.equal(applied.applied, true); assert.equal(applied.alreadyApplied, false);
  assert.equal(await readFile(f.directory + plan.archiveFile, 'utf8'), f.original);
  const next = validatePairingSnapshot(JSON.parse(await readFile(f.path, 'utf8')), value.instanceId); assert.equal(next.clients.length, 0); assert.deepEqual(next.sources, []);
  assert.equal(await readFile(f.directory + 'profile.json', 'utf8'), profile);
  assert.equal((await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy', [], plan.planId)).alreadyApplied, true);
  await writeFile(f.path, JSON.stringify({ ...next, policyRevision: 6 }));
  await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy', [], plan.planId), /MAINTENANCE_STALE/);
  assert.equal(await readFile(f.directory + plan.archiveFile, 'utf8'), f.original);
});

test('changed preview, conflicting archive, malformed, foreign and future files are never overwritten', async () => {
  const value = legacy(), f = await files(value);
  const plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy');
  await writeFile(f.path, f.original + ' ');
  await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy', [], plan.planId), /MAINTENANCE_STALE/);
  assert.deepEqual(await readdir(f.directory), ['authority.json']);
  await writeFile(f.path, f.original); await writeFile(f.directory + plan.archiveFile, 'conflicting archive');
  await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy', [], plan.planId), /MAINTENANCE_ARCHIVE_CONFLICT/);
  assert.equal(await readFile(f.path, 'utf8'), f.original); assert.equal(await readFile(f.directory + plan.archiveFile, 'utf8'), 'conflicting archive');
  const changed = await files(value), changedPlan = await maintainSyntheticAuthority(changed.id, value.instanceId, 'archive-legacy');
  await assert.rejects(maintainSyntheticAuthority(changed.id, value.instanceId, 'archive-legacy', [], changedPlan.planId, async stage => {
    if (stage === 'archive-published') await writeFile(changed.path, changed.original + ' ');
  }), /MAINTENANCE_STALE/);
  assert.equal(await readFile(changed.path, 'utf8'), changed.original + ' ');
  assert.equal(await readFile(changed.directory + changedPlan.archiveFile, 'utf8'), changed.original);
  for (const content of [Buffer.from([255]), Buffer.alloc(128 * 1024 + 1, 32), Buffer.from('{'), Buffer.from(JSON.stringify({ ...value, schemaVersion: 99 })),
    Buffer.from(JSON.stringify({ ...value, instanceId: randomUUID() })), Buffer.from(JSON.stringify({ ...value, token: 'never accepted' }))]) {
    const invalid = await files(value); await writeFile(invalid.path, content);
    await assert.rejects(maintainSyntheticAuthority(invalid.id, value.instanceId, 'archive-legacy'));
    assert.deepEqual(await readFile(invalid.path), content); assert.deepEqual(await readdir(invalid.directory), ['authority.json']);
  }
});

test('offline maintenance refuses a running authority lease and incorrect namespaces', async () => {
  const value = snapshot(), f = await files(value), store = new PairingFileStore(f.directory, 'authority', current => validatePairingSnapshot(current, value.instanceId));
  try { await store.load(); await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'prune-history', [value.clients[1]!.id]), /STATE_STORE_BUSY/); }
  finally { await store.close(); }
  assert.equal(await readFile(f.path, 'utf8'), f.original);
  await assert.rejects(maintainSyntheticAuthority('../outside', value.instanceId, 'archive-legacy'), /INVALID_PROBE_PATH/);
});

test('history apply removes only selected terminal records and preserves the full original archive', async () => {
  const value = snapshot(), f = await files(value), selected = [value.clients[1]!.id, value.clients[2]!.id];
  const plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'prune-history', selected);
  await maintainSyntheticAuthority(f.id, value.instanceId, 'prune-history', [...selected].reverse(), plan.planId);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), { ...value, clients: [value.clients[0], value.clients[3]] });
  assert.equal(await readFile(f.directory + plan.archiveFile, 'utf8'), f.original);
  assert.equal((await maintainSyntheticAuthority(f.id, value.instanceId, 'prune-history', selected, plan.planId)).alreadyApplied, true);
});

test('forced process exit before or after target publication can resume without restoring old authorization', { timeout: 20000 }, async () => {
  for (const stage of ['archive-published','target-published'] as const) {
    const value = legacy(), f = await files(value), plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy');
    const child = fork(fileURLToPath(new URL('./maintenance-crash-child.js', import.meta.url)), ['--synthetic-maintenance-test'], { stdio: ['ignore','pipe','pipe','ipc'], execArgv: [] });
    const exited = once(child, 'exit'); let noisy = false;
    child.stdout!.on('data', () => { noisy = true; }); child.stderr!.on('data', () => { noisy = true; });
    const timer = setTimeout(() => child.kill(), 7000);
    try {
      const ready = once(child, 'message'); child.send({ id: f.id, instanceId: value.instanceId, planId: plan.planId, stage });
      assert.deepEqual((await Promise.race([ready, exited.then(() => { throw new Error('Maintenance child exited early'); })]))[0], { paused: stage });
      child.kill(); await exited; assert.equal(noisy, false);
    } finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited; } }
    assert.equal(await readFile(f.directory + plan.archiveFile, 'utf8'), f.original);
    if (stage === 'archive-published') assert.equal(await readFile(f.path, 'utf8'), f.original);
    const result = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy', [], plan.planId);
    assert.equal(result.alreadyApplied, stage === 'target-published');
    const next = validatePairingSnapshot(JSON.parse(await readFile(f.path, 'utf8')), value.instanceId); assert.equal(next.clients.length, 0); assert.deepEqual(next.sources, []);
  }
});

test('maintenance CLI requires explicit plan ID for apply and outputs only safe summaries', async () => {
  const value = legacy(), f = await files(value), cli = fileURLToPath(new URL('../src/authority-maintenance-cli.js', import.meta.url));
  const invoke = (args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args, '--synthetic-profile', f.id, '--instance', value.instanceId], { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = ''; const timer = setTimeout(() => child.kill(), 7000);
    child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', error => { clearTimeout(timer); reject(error); }); child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
  const preview = await invoke(['preview','archive-legacy']); assert.equal(preview.code, 0); assert.equal(preview.stderr, '');
  const plan = JSON.parse(preview.stdout); assert.equal(plan.applied, false);
  const refused = await invoke(['apply','archive-legacy']); assert.equal(refused.code, 2); assert.equal(refused.stdout, '');
  assert.deepEqual(JSON.parse(refused.stderr), { error: 'MAINTENANCE_FAILED' }); assert.equal(await readFile(f.path, 'utf8'), f.original);
  const applied = await invoke(['apply','archive-legacy','--expect', plan.planId]); assert.equal(applied.code, 0); assert.equal(JSON.parse(applied.stdout).applied, true);
  for (const client of value.clients) assert.equal((preview.stdout + refused.stderr + applied.stdout).includes(client.tokenHash), false);
});

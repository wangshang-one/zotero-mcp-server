import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { prepareTrackerAuthorityUpgrade, TrackerAuthorityUpgrade } from '../shared/tracker-authority-upgrade.sys.mjs';
import { validatePairingSnapshot, type PairingSnapshot, type PairingRuntime } from '../shared/pairing-core.sys.mjs';
import { TrackerPairingAuthority, trackerPairingGateway, validateTrackerPairingSnapshot } from '../shared/tracker-pairing.sys.mjs';
import { providerBinding, syntheticDescriptor } from '../shared/provider-contract.sys.mjs';
import type { HostHistoryFiles } from '../shared/host-maintenance.sys.mjs';
import { maintainSyntheticAuthority } from '../src/authority-maintenance.js';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { trackerGatewayFixture } from './tracker-gateway-fixture.js';
import { deferred } from './pairing-fixture.js';

const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
function fixture() {
  const tokens = Array.from({ length: 4 }, () => randomBytes(32).toString('hex'));
  const value: PairingSnapshot = { schemaVersion: 2, instanceId: randomUUID(), policyRevision: 4, sources: ['synthetic.alpha'],
    clients: (['active','pending','invalid','revoked'] as const).map((state, i) => ({ id: randomUUID(), name: 'Generated old approval',
      tokenHash: hash(tokens[i]!), state, sources: ['synthetic.alpha'], bindings: [providerBinding(syntheticDescriptor('synthetic.alpha', 'synthetic-test-owner'))],
      policyRevision: 4, expiresAt: state === 'pending' ? Date.now() + 120000 : null })) };
  return { value, tokens };
}
function memory() {
  const { value, tokens } = fixture(); let bytes = new TextEncoder().encode(JSON.stringify(value, null, 2) + '\n');
  const original = bytes.slice(), archives = new Map<string, Uint8Array>();
  const files: HostHistoryFiles = { async readCurrent() { return bytes.slice(); }, async readArchive(id) { return archives.get(id)?.slice(); },
    async publishArchive(id, data) { if (archives.has(id)) throw new Error('Existing archive'); archives.set(id, data.slice()); },
    async replaceCurrent(data) { bytes = data.slice(); } };
  return { value, tokens, files, original, archives, controller: new TrackerAuthorityUpgrade(value.instanceId, files, hash),
    getBytes: () => bytes.slice(), setBytes: (next: Uint8Array) => { bytes = next.slice(); } };
}
async function disk(value: unknown) {
  const id = randomUUID().replaceAll('-', ''), directory = fileURLToPath(new URL(`../../.artifacts/pairing-${id}/`, import.meta.url));
  await mkdir(directory, { recursive: true }); const file = directory + 'authority.json', original = JSON.stringify(value, null, 2) + '\n';
  await writeFile(file, original); return { id, directory, file, original };
}

test('archive-v2 produces only closed schema3, preserves all old records in its input and exposes no names or token digests', () => {
  const { value } = fixture(), before = structuredClone(value), plan = prepareTrackerAuthorityUpgrade(value, value.instanceId);
  assert.deepEqual(value, before);
  assert.deepEqual(plan.next, { schemaVersion: 3, instanceId: value.instanceId, policyRevision: 5, sources: [], clients: [] });
  assert.equal(plan.summary.removedClients, 4); assert.equal(plan.summary.requiresFreshApproval, true); assert.equal(plan.summary.credentialsTouched, false);
  assert.deepEqual(plan.summary.selectedClientIds, value.clients.map(c => c.id).sort());
  for (const client of value.clients) { assert.equal(JSON.stringify(plan.summary).includes(client.name), false); assert.equal(JSON.stringify(plan.summary).includes(client.tokenHash), false); }
  for (const bad of [{ ...value, schemaVersion: 1 }, { ...value, schemaVersion: 3 }, { ...value, schemaVersion: 99 },
    { ...value, clients: [{ ...value.clients[0], bindings: [] }] }, { ...value, extra: true }]) {
    assert.throws(() => prepareTrackerAuthorityUpgrade(bad, value.instanceId), /INVALID_STATE_STORE/);
  }
  assert.throws(() => prepareTrackerAuthorityUpgrade(value, randomUUID()), /INVALID_STATE_STORE/);
  assert.throws(() => prepareTrackerAuthorityUpgrade(value, value.instanceId, [value.clients[0]!.id]), /INVALID_MAINTENANCE/);
  assert.throws(() => prepareTrackerAuthorityUpgrade({ ...value, policyRevision: Number.MAX_SAFE_INTEGER }, value.instanceId), /INVALID_MAINTENANCE/);
});

test('recovery preview and cancellation leave original bytes; exact apply archives first and never starts an authority', async () => {
  const f = memory();
  try {
    const plan = await f.controller.maintain();
    assert.equal(plan.sourceSchema, 2); assert.equal(plan.targetSchema, 3); assert.equal(plan.applied, false);
    assert.deepEqual(f.getBytes(), f.original); assert.equal(f.archives.size, 0);
    // Cancellation is withholding apply; preview owns no grant or listener.
    assert.equal((await f.controller.maintain()).planId, plan.planId); assert.deepEqual(f.getBytes(), f.original);
    await f.controller.maintain(plan.planId); assert.deepEqual(f.archives.get(plan.planId), f.original);
    const next = validateTrackerPairingSnapshot(JSON.parse(new TextDecoder().decode(f.getBytes())), f.value.instanceId);
    assert.deepEqual(next.clients, []); assert.deepEqual(next.sources, []); assert.equal(f.controller.view().completed, true);
    await assert.rejects(f.controller.maintain(), /RECOVERY_NOT_READY/);
  } finally { await f.controller.close(); }
});

test('malformed, foreign, future, already upgraded and oversized recovery files cannot be reset', async () => {
  const f = memory(); await f.controller.close();
  for (const bytes of [new Uint8Array([255]), new TextEncoder().encode('{'), new Uint8Array(128 * 1024 + 1),
    encode({ ...f.value, instanceId: randomUUID() }), encode({ ...f.value, schemaVersion: 99 }),
    encode(prepareTrackerAuthorityUpgrade(f.value, f.value.instanceId).next)]) {
    f.setBytes(bytes); const controller = new TrackerAuthorityUpgrade(f.value.instanceId, f.files, hash);
    try { await assert.rejects(controller.maintain()); assert.equal(controller.view().faulted, true); assert.deepEqual(f.getBytes(), bytes); assert.equal(f.archives.size, 0); }
    finally { await controller.close(); }
  }
});

test('changed preview, archive collision and unconfirmed writes never report completed Tracker upgrade', async () => {
  for (const kind of ['source','archive','archive-no-write','target-no-write'] as const) {
    const f = memory();
    try {
      const plan = await f.controller.maintain();
      if (kind === 'source') f.setBytes(new TextEncoder().encode(new TextDecoder().decode(f.original) + ' '));
      if (kind === 'archive') f.archives.set(plan.planId, encode({ foreign: true }));
      if (kind === 'archive-no-write') f.files.publishArchive = async () => {};
      if (kind === 'target-no-write') f.files.replaceCurrent = async () => {};
      const before = f.getBytes(); await assert.rejects(f.controller.maintain(plan.planId));
      assert.deepEqual(f.getBytes(), before); assert.equal(f.controller.view().completed, false); assert.equal(f.controller.view().faulted, true);
    } finally { await f.controller.close(); }
  }
});

test('lost archive or target write replies preserve exact evidence and never restore old grants', async () => {
  for (const kind of ['archive','target-before','target-after'] as const) {
    const f = memory(); const publish = f.files.publishArchive, replace = f.files.replaceCurrent;
    try {
      const plan = await f.controller.maintain();
      if (kind === 'archive') f.files.publishArchive = async (...args) => { await publish(...args); throw new Error('lost'); };
      else f.files.replaceCurrent = async data => { if (kind === 'target-after') await replace(data); throw new Error('lost'); };
      await assert.rejects(f.controller.maintain(plan.planId)); assert.equal(f.controller.view().completed, false); assert.deepEqual(f.archives.get(plan.planId), f.original);
      if (kind === 'target-after') {
        const next = validateTrackerPairingSnapshot(JSON.parse(new TextDecoder().decode(f.getBytes())), f.value.instanceId); assert.deepEqual(next.clients, []);
      } else {
        assert.deepEqual(f.getBytes(), f.original); await f.controller.close();
        f.files.publishArchive = async () => { throw new Error('Must reuse archive'); }; f.files.replaceCurrent = replace;
        const retry = new TrackerAuthorityUpgrade(f.value.instanceId, f.files, hash);
        try { await retry.maintain(plan.planId); assert.equal(retry.view().completed, true); }
        finally { await retry.close(); }
      }
    } finally { await f.controller.close(); }
  }
});

test('concurrent recovery and unload during archive await cannot publish a late schema3 target', async () => {
  const f = memory(), entered = deferred(), release = deferred(), publish = f.files.publishArchive;
  try {
    const plan = await f.controller.maintain();
    f.files.publishArchive = async (...args) => { entered.resolve(); await release.promise; await publish(...args); };
    const apply = f.controller.maintain(plan.planId); const rejected = assert.rejects(apply, /RECOVERY_NOT_READY/); await entered.promise;
    await assert.rejects(f.controller.maintain(), /RECOVERY_BUSY/); const closed = f.controller.close(); release.resolve();
    await rejected; await closed; assert.deepEqual(f.getBytes(), f.original); assert.deepEqual(f.archives.get(plan.planId), f.original);
  } finally { release.resolve(); await f.controller.close(); }
});

test('offline schema2 archival is read-only until explicit apply, preserves unrelated files and recognizes only exact replay', async () => {
  const { value } = fixture(), f = await disk(value);
  await writeFile(f.directory + 'profile.json', 'generated profile'); await writeFile(f.directory + 'connection.json', 'generated connection');
  const plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2');
  assert.equal(await readFile(f.file, 'utf8'), f.original); assert.deepEqual((await readdir(f.directory)).sort(), ['authority.json','connection.json','profile.json']);
  const applied = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2', [], plan.planId); assert.equal(applied.applied, true);
  assert.equal(await readFile(f.directory + plan.archiveFile, 'utf8'), f.original);
  const next = validateTrackerPairingSnapshot(JSON.parse(await readFile(f.file, 'utf8')), value.instanceId); assert.deepEqual(next.clients, []); assert.deepEqual(next.sources, []);
  assert.equal(await readFile(f.directory + 'profile.json', 'utf8'), 'generated profile'); assert.equal(await readFile(f.directory + 'connection.json', 'utf8'), 'generated connection');
  assert.equal((await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2', [], plan.planId)).alreadyApplied, true);
  await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-legacy', [], plan.planId), /MAINTENANCE_ARCHIVE_CONFLICT/);
  await writeFile(f.file, JSON.stringify({ ...next, policyRevision: next.policyRevision + 1 }));
  await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2', [], plan.planId), /MAINTENANCE_STALE/);
});

test('offline upgrade refuses a live lease, stale preview and conflicting archive without changing old authority', async () => {
  const { value } = fixture(), f = await disk(value);
  const store = new PairingFileStore(f.directory, 'authority', v => validatePairingSnapshot(v, value.instanceId));
  try { await store.load(); await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2'), /STATE_STORE_BUSY/); }
  finally { await store.close(); }
  const plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2');
  await writeFile(f.file, f.original + ' ');
  await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2', [], plan.planId), /MAINTENANCE_STALE/);
  await writeFile(f.file, f.original); await writeFile(f.directory + plan.archiveFile, 'foreign bytes');
  await assert.rejects(maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2', [], plan.planId), /MAINTENANCE_ARCHIVE_CONFLICT/);
  assert.equal(await readFile(f.file, 'utf8'), f.original);
});

test('offline Tracker upgrade resumes after either real child-process interruption without reviving old approval', { timeout: 20000 }, async () => {
  for (const stage of ['archive-published','target-published'] as const) {
    const { value } = fixture(), f = await disk(value), plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2');
    const child = fork(fileURLToPath(new URL('./maintenance-crash-child.js', import.meta.url)), ['--synthetic-maintenance-test'], { stdio: ['ignore','pipe','pipe','ipc'], execArgv: [] });
    const exited = once(child, 'exit'); let noisy = false; child.stdout!.on('data', () => { noisy = true; }); child.stderr!.on('data', () => { noisy = true; });
    const timer = setTimeout(() => child.kill(), 7000);
    try {
      const ready = once(child, 'message'); child.send({ id: f.id, instanceId: value.instanceId, planId: plan.planId, stage, action: 'archive-v2' });
      assert.deepEqual((await Promise.race([ready, exited.then(() => { throw new Error('Early exit'); })]))[0], { paused: stage });
      child.kill(); await exited; assert.equal(noisy, false);
    } finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited; } }
    assert.equal(await readFile(f.directory + plan.archiveFile, 'utf8'), f.original);
    const result = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2', [], plan.planId); assert.equal(result.alreadyApplied, stage === 'target-published');
    assert.deepEqual(validateTrackerPairingSnapshot(JSON.parse(await readFile(f.file, 'utf8')), value.instanceId).clients, []);
  }
});

test('archive-v2 CLI requires explicit exact confirmation and rejects selected-client or mismatched actions', async () => {
  const { value } = fixture(), f = await disk(value), cli = fileURLToPath(new URL('../src/authority-maintenance-cli.js', import.meta.url));
  const invoke = (args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args, '--synthetic-profile', f.id, '--instance', value.instanceId], { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = ''; const timer = setTimeout(() => child.kill(), 7000);
    child.stdout.on('data', data => { stdout += String(data); }); child.stderr.on('data', data => { stderr += String(data); });
    child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
  const preview = await invoke(['preview','archive-v2']); assert.equal(preview.code, 0); const plan = JSON.parse(preview.stdout);
  assert.equal(plan.targetSchema, 3); assert.equal(plan.applied, false);
  for (const args of [['apply','archive-v2'], ['preview','archive-v2','--clients',value.clients[0]!.id], ['apply','archive-v2','--expect','0'.repeat(64)]]) {
    const refused = await invoke(args); assert.equal(refused.code, 2); assert.equal(refused.stdout, ''); assert.equal(await readFile(f.file, 'utf8'), f.original);
  }
  const applied = await invoke(['apply','archive-v2','--expect',plan.planId]); assert.equal(applied.code, 0); assert.equal(JSON.parse(applied.stdout).applied, true);
  for (const c of value.clients) { assert.equal((preview.stdout + applied.stdout).includes(c.name), false); assert.equal((preview.stdout + applied.stdout).includes(c.tokenHash), false); }
});

test('upgraded on-disk authority rejects all old tokens and requires a new Tracker approval that survives authority reload', async () => {
  const { value, tokens } = fixture(), f = await disk(value), generated = await trackerGatewayFixture();
  const plan = await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2'); await maintainSyntheticAuthority(f.id, value.instanceId, 'archive-v2', [], plan.planId);
  const runtime: PairingRuntime = { now: Date.now, id: randomUUID, secret: () => randomBytes(32).toString('hex'), code: () => '123456', hash,
    equal: (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')) };
  const hooks = trackerPairingGateway(generated.gateway);
  const make = () => { const store = new PairingFileStore(f.directory, 'authority', v => validateTrackerPairingSnapshot(v, value.instanceId));
    return { store, authority: new TrackerPairingAuthority(value.instanceId, runtime, store, hooks.permissionsChanged, hooks.resolveBinding) }; };
  let host = make();
  try {
    await host.authority.initialize(); assert.deepEqual(host.authority.settings().sources, []);
    for (const token of tokens) assert.throws(() => host.authority.authorize(token), /UNAUTHENTICATED/);
    await assert.rejects(host.authority.openWindow(['citation-tracker']), /FORBIDDEN/); assert.equal(generated.calls.rows, 0);
    await host.authority.setPolicy(['citation-tracker']); await host.authority.openWindow(['citation-tracker']);
    const session = await host.authority.request('New generated approval'); await host.authority.approve(session.sessionId);
    const claim = await host.authority.claim(session.sessionId, session.sessionSecret); await host.authority.activate(claim.token);
    assert.equal((await generated.gateway.tracker.query(claim.clientId, 2)).data.length, 2);
    await host.authority.close(); await host.store.close(); host = make(); await host.authority.initialize();
    assert.equal(host.authority.ownStatus(claim.token).state, 'active');
    for (const token of tokens) assert.throws(() => host.authority.authorize(token), /UNAUTHENTICATED/);
    assert.equal((await generated.gateway.tracker.query(claim.clientId, 2)).data.length, 2);
  } finally { await host.authority.close(); await host.store.close(); generated.close(); }
});

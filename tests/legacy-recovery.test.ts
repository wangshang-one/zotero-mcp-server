import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { LegacyRecovery } from '../shared/legacy-recovery.sys.mjs';
import type { HostHistoryFiles } from '../shared/host-maintenance.sys.mjs';
import { validatePairingSnapshot, type PairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { pairingFixture, deferred } from './pairing-fixture.js';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
async function setup() {
  const f = await pairingFixture(); await f.client.complete(await f.approved()); await f.authority.close();
  const saved = f.store.value as PairingSnapshot;
  const legacy = { ...saved, schemaVersion: 1, clients: saved.clients.map(({ bindings: _bindings, ...client }) => client) };
  let bytes: Uint8Array = new TextEncoder().encode(JSON.stringify(legacy, null, 2) + '\n');
  const original = bytes.slice(), archives = new Map<string, Uint8Array>();
  const files: HostHistoryFiles = { readCurrent: async () => bytes.slice(), readArchive: async id => archives.get(id)?.slice(),
    publishArchive: async (id, value) => { if (archives.has(id)) throw new Error(); archives.set(id, value.slice()); }, replaceCurrent: async value => { bytes = value.slice(); } };
  return { ...f, legacy, original, files, archives, controller: new LegacyRecovery(f.instanceId, files, hash),
    getBytes: () => bytes, setBytes: (next: Uint8Array) => { bytes = next; } };
}

test('legacy recovery previews without mutation and archives all bytes before producing closed state', async () => {
  const f = await setup();
  try {
    const plan = await f.controller.maintain(); assert.equal(plan.applied, false); assert.equal(plan.removedClients, 1);
    assert.equal(plan.requiresFreshApproval, true); assert.equal(plan.credentialsTouched, false);
    assert.deepEqual(f.getBytes(), f.original); assert.equal(f.archives.size, 0);
    assert.equal(JSON.stringify(plan).includes(f.legacy.clients[0]!.tokenHash), false);
    assert.equal((await f.controller.maintain(plan.planId)).applied, true);
    assert.deepEqual(f.archives.get(plan.planId), f.original);
    assert.deepEqual(validatePairingSnapshot(JSON.parse(new TextDecoder().decode(f.getBytes())), f.instanceId), {
      schemaVersion: 2, instanceId: f.instanceId, policyRevision: f.legacy.policyRevision + 1, sources: [], clients: [] });
    assert.equal(f.controller.view().completed, true); await assert.rejects(f.controller.maintain(), /RECOVERY_NOT_READY/);
    assert.equal(f.credentials.values.size, 1);
  } finally { await f.controller.close(); }
});

test('malformed, future, foreign, current and oversized files are preserved without a reset plan', async () => {
  const f = await setup(); await f.controller.close();
  for (const bytes of [encode({ ...f.legacy, schemaVersion: 99 }), encode({ ...f.legacy, instanceId: randomUUID() }), encode(f.store.value),
    new Uint8Array([255]), new TextEncoder().encode('{'), new Uint8Array(128 * 1024 + 1)]) {
    f.setBytes(bytes); const controller = new LegacyRecovery(f.instanceId, f.files, hash);
    try { await assert.rejects(controller.maintain()); assert.deepEqual(f.getBytes(), bytes); assert.equal(f.archives.size, 0); assert.equal(controller.view().faulted, true); }
    finally { await controller.close(); }
  }
});

test('changed preview or conflicting archive never overwrites the source or existing evidence', async () => {
  for (const kind of ['source','archive','confirmation']) {
    const f = await setup();
    try {
      const plan = await f.controller.maintain();
      if (kind === 'source') f.setBytes(new TextEncoder().encode(new TextDecoder().decode(f.original) + ' '));
      if (kind === 'archive') f.archives.set(plan.planId, encode({ conflicting: true }));
      const before = f.getBytes().slice();
      await assert.rejects(f.controller.maintain(kind === 'confirmation' ? '0'.repeat(64) : plan.planId), kind === 'archive' ? /MAINTENANCE_ARCHIVE_CONFLICT/ : /MAINTENANCE_STALE/);
      assert.deepEqual(f.getBytes(), before); assert.equal(f.controller.view().faulted, true);
      if (kind === 'archive') assert.deepEqual(f.archives.get(plan.planId), encode({ conflicting: true }));
    } finally { await f.controller.close(); }
  }
});

test('interrupted archive publication can be retried by a fresh controller without replacing its archive', async () => {
  const f = await setup(), publish = f.files.publishArchive;
  try {
    const plan = await f.controller.maintain();
    f.files.publishArchive = async (...args) => { await publish(...args); throw new Error('reply lost'); };
    await assert.rejects(f.controller.maintain(plan.planId)); assert.deepEqual(f.getBytes(), f.original);
    await f.controller.close(); f.files.publishArchive = async () => { throw new Error('Must reuse archive'); };
    const restored = new LegacyRecovery(f.instanceId, f.files, hash);
    try { assert.equal((await restored.maintain()).planId, plan.planId); await restored.maintain(plan.planId); assert.equal(f.archives.size, 1); }
    finally { await restored.close(); }
  } finally { await f.controller.close(); }
});

test('uncertain target publication never restores legacy grants; a valid committed target stays closed', async () => {
  for (const committed of [false, true]) {
    const f = await setup(), replace = f.files.replaceCurrent;
    try {
      const plan = await f.controller.maintain();
      f.files.replaceCurrent = async bytes => { if (committed) await replace(bytes); throw new Error('lost write result'); };
      await assert.rejects(f.controller.maintain(plan.planId)); assert.equal(f.controller.view().faulted, true);
      assert.equal(f.controller.view().completed, false); assert.deepEqual(f.archives.get(plan.planId), f.original);
      if (committed) {
        const next = validatePairingSnapshot(JSON.parse(new TextDecoder().decode(f.getBytes())), f.instanceId);
        assert.deepEqual(next.sources, []); assert.deepEqual(next.clients, []);
      } else assert.deepEqual(f.getBytes(), f.original);
    } finally { await f.controller.close(); }
  }
});

test('controller rejects concurrent requests and unloading waits without publishing a target after close', async () => {
  const f = await setup(), entered = deferred(), release = deferred(), publish = f.files.publishArchive;
  try {
    const plan = await f.controller.maintain();
    f.files.publishArchive = async (...args) => { entered.resolve(); await release.promise; await publish(...args); };
    const apply = f.controller.maintain(plan.planId); await entered.promise;
    await assert.rejects(f.controller.maintain(), /RECOVERY_BUSY/);
    const closing = f.controller.close(); release.resolve();
    await assert.rejects(apply, /RECOVERY_NOT_READY/); await closing;
    assert.deepEqual(f.getBytes(), f.original); assert.deepEqual(f.archives.get(plan.planId), f.original);
  } finally { release.resolve(); await f.controller.close(); }
});

test('source change after archiving and unconfirmed writes are never reported as completed recovery', async () => {
  for (const kind of ['source','archive','target']) {
    const f = await setup(), publish = f.files.publishArchive;
    try {
      const plan = await f.controller.maintain();
      if (kind === 'source') f.files.publishArchive = async (...args) => { await publish(...args); f.setBytes(encode({ ...f.legacy, policyRevision: 8 })); };
      if (kind === 'archive') f.files.publishArchive = async () => {};
      if (kind === 'target') f.files.replaceCurrent = async () => {};
      await assert.rejects(f.controller.maintain(plan.planId)); assert.equal(f.controller.view().completed, false); assert.equal(f.controller.view().faulted, true);
    } finally { await f.controller.close(); }
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { maintainHostHistory, type HostHistoryFiles } from '../shared/host-maintenance.sys.mjs';
import { validatePairingSnapshot, type PairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { pairingFixture, deferred } from './pairing-fixture.js';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
async function setup() {
  const f = await pairingFixture(), profile = await f.client.complete(await f.approved());
  await f.authority.revoke(profile.clientId); await f.authority.pause();
  const original = validatePairingSnapshot(f.store.value, f.instanceId);
  let bytes: Uint8Array = encode(original); const archives = new Map<string, Uint8Array>();
  const files: HostHistoryFiles = { readCurrent: async () => bytes.slice(), readArchive: async id => archives.get(id)?.slice(),
    publishArchive: async (id, value) => { if (archives.has(id)) throw new Error(); archives.set(id, value.slice()); },
    replaceCurrent: async value => { bytes = value.slice(); f.store.value = JSON.parse(new TextDecoder().decode(bytes)); } };
  f.store.maintainHistory = (current: PairingSnapshot, ids: readonly string[], planId?: string) => maintainHostHistory(current, ids, files, hash, planId);
  return { ...f, profile, original, files, archives, getBytes: () => bytes, setBytes: (value: Uint8Array) => { bytes = value; } };
}

test('trusted host maintenance requires pause, previews without writes and removes only selected terminal history', async () => {
  const f = await setup();
  try {
    await f.authority.resume(); await assert.rejects(f.authority.maintainHistory([f.profile.clientId]), /MAINTENANCE_NOT_READY/); await f.authority.pause();
    const original = f.getBytes(), plan = await f.authority.maintainHistory([f.profile.clientId]);
    assert.deepEqual(f.getBytes(), original); assert.equal(f.archives.size, 0); assert.equal(plan.applied, false);
    assert.equal(JSON.stringify(plan).includes(f.original.clients[0]!.tokenHash), false);
    await f.authority.maintainHistory([f.profile.clientId], plan.planId);
    assert.deepEqual(f.archives.get(plan.planId), original); assert.equal(f.authority.settings().running, false);
    assert.equal(f.authority.settings().clients.length, 0); await f.authority.resume();
    assert.throws(() => f.authority.ownStatus('a'.repeat(64)), /UNAUTHENTICATED/);
    await f.authority.openWindow(['synthetic.alpha']); const session = await f.authority.request('new'); await f.authority.approve(session.sessionId);
    const claim = await f.authority.claim(session.sessionId, session.sessionSecret); await f.authority.activate(claim.token);
    assert.equal((f.store.value as PairingSnapshot).clients.some(record => record.id === f.profile.clientId), false);
  } finally { await f.authority.close(); }
});

test('host maintenance rejects active, unknown, duplicate and empty selections before file access', async () => {
  const f = await setup(); let reads = 0; const read = f.files.readCurrent;
  f.files.readCurrent = async () => { reads++; return read(); };
  try {
    await f.authority.resume(); const session = await f.approved(); const active = await f.authority.claim(session.sessionId, session.sessionSecret); await f.authority.activate(active.token); await f.authority.pause();
    for (const ids of [[], [active.clientId], ['unknown'], [f.profile.clientId, f.profile.clientId]]) await assert.rejects(f.authority.maintainHistory(ids), /INVALID_MAINTENANCE/);
    assert.equal(reads, 0);
    f.setBytes(encode(f.store.value));
    const plan = await f.authority.maintainHistory([f.profile.clientId]); await f.authority.maintainHistory([f.profile.clientId], plan.planId);
    assert.deepEqual((f.store.value as PairingSnapshot).clients.map(client => client.id), [active.clientId]);
    await f.authority.resume();
    assert.equal((await f.gateway.query(f.authority.authorize(active.token).clientId, 'synthetic.alpha')).data.length, 5);
  } finally { await f.authority.close(); }
});

test('stale preview and conflicting archive preserve files and failed apply prevents cached authority resumption', async () => {
  for (const fault of ['whitespace','state','archive','preview']) {
    const f = await setup();
    try {
      const plan = await f.authority.maintainHistory([f.profile.clientId]);
      if (fault === 'archive') f.archives.set(plan.planId, encode({ conflicting: true }));
      else f.setBytes(fault === 'whitespace' ? new TextEncoder().encode(new TextDecoder().decode(f.getBytes()) + ' ') : encode({ ...f.original, policyRevision: 9 }));
      const before = f.getBytes().slice();
      await assert.rejects(f.authority.maintainHistory([f.profile.clientId], fault === 'preview' ? undefined : plan.planId), fault === 'archive' ? /MAINTENANCE_ARCHIVE_CONFLICT/ : /MAINTENANCE_STALE/);
      assert.deepEqual(f.getBytes(), before); assert.equal(f.authority.settings().faulted, true);
      await assert.rejects(f.authority.resume(), /STATE_STORE_UNAVAILABLE/);
    } finally { await f.authority.close(); }
  }
});

test('host history failure before or after replacement never revives cached authorizations and reload resolves durable state', async () => {
  for (const committed of [false, true]) {
    const f = await setup(), replace = f.files.replaceCurrent;
    try {
      const plan = await f.authority.maintainHistory([f.profile.clientId]);
      f.files.replaceCurrent = async bytes => { if (committed) await replace(bytes); throw new Error('write result unknown'); };
      await assert.rejects(f.authority.maintainHistory([f.profile.clientId], plan.planId));
      assert.equal(f.authority.settings().running, false); await assert.rejects(f.authority.resume(), /STATE_STORE_UNAVAILABLE/);
      assert.equal(f.archives.size, 1); await f.authority.close(); const restored = f.createAuthority();
      try {
        await restored.initialize(); assert.equal(restored.settings().clients.some(client => client.clientId === f.profile.clientId), !committed);
        if (!committed) {
          f.files.replaceCurrent = replace; await restored.pause();
          const retry = await restored.maintainHistory([f.profile.clientId]); assert.equal(retry.planId, plan.planId);
          await restored.maintainHistory([f.profile.clientId], retry.planId); assert.equal(f.archives.size, 1);
          assert.equal(restored.settings().clients.length, 0);
        }
      }
      finally { await restored.close(); }
    } finally { await f.authority.close(); }
  }
});

test('paused host maintenance serializes later controls and cannot write from a stale in-memory snapshot', async () => {
  const f = await setup(), entered = deferred(), release = deferred(), publish = f.files.publishArchive;
  try {
    const plan = await f.authority.maintainHistory([f.profile.clientId]);
    f.files.publishArchive = async (...args) => { entered.resolve(); await release.promise; return publish(...args); };
    const applying = f.authority.maintainHistory([f.profile.clientId], plan.planId); await entered.promise;
    let resumed = false; const resume = f.authority.resume().then(() => { resumed = true; });
    assert.equal(resumed, false); assert.equal(f.authority.settings().running, false); release.resolve();
    await applying; await resume; assert.equal(f.authority.settings().clients.length, 0);
    assert.equal((f.store.value as PairingSnapshot).clients.length, 0);
  } finally { release.resolve(); await f.authority.close(); }
});

test('host maintenance detects source changes after archiving and preserves exact archive on interruption', async () => {
  const f = await setup(), publish = f.files.publishArchive;
  try {
    const plan = await f.authority.maintainHistory([f.profile.clientId]);
    f.files.publishArchive = async (...args) => { await publish(...args); f.setBytes(encode({ ...f.original, policyRevision: 8 })); };
    await assert.rejects(f.authority.maintainHistory([f.profile.clientId], plan.planId), /MAINTENANCE_STALE/);
    assert.deepEqual(f.archives.get(plan.planId), encode(f.original));
    assert.equal(JSON.parse(new TextDecoder().decode(f.getBytes())).policyRevision, 8);
  } finally { await f.authority.close(); }
});

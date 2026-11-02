import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { repairRejectedClient, type RepairTransport } from '../src/client-repair.js';
import { PairingClient, type ClientProfile } from '../src/pairing-client.js';
import { PairingError, type PairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { validateConnection } from '../src/profile-workspace.js';
import { prepareAuthorityMaintenance } from '../shared/authority-maintenance.sys.mjs';
import { pairingFixture } from './pairing-fixture.js';

async function rejected() {
  const f = await pairingFixture(), profile = await f.client.complete(await f.approved());
  await f.authority.revoke(profile.clientId); await f.authority.close();
  f.store.value = prepareAuthorityMaintenance(f.store.value, f.instanceId, 'prune-history', [profile.clientId]).next;
  const authority = f.createAuthority(); await authority.initialize();
  const config = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: f.instanceId, host: '127.0.0.1', port: 24119, bridgeVersion: 1 });
  const namespace = `zotero-mcp-synthetic-f4e9ddf1-${randomUUID().replace(/-/g, '')}`;
  const transport: RepairTransport = { verify: async () => authority.identity(), ownStatus: async token => authority.ownStatus(token) };
  const repair = (planId?: string) => repairRejectedClient(config, namespace, transport, f.credentials, f.profiles, planId);
  return { ...f, authority, profile, config, namespace, transport, repair };
}

test('rejected-client preview is read-only and apply durably invalidates before exact credential removal', async () => {
  const f = await rejected(), token = (await f.credentials.get(f.profile.credentialRef))!;
  try {
    const original = structuredClone(f.store.value), plan = await f.repair();
    assert.equal(plan.applied, false); assert.equal(plan.previousState, 'active');
    assert.equal(plan.credentialTarget, `${f.namespace}:${f.profile.credentialRef}`);
    assert.equal(JSON.stringify(plan).includes(token), false); assert.equal(JSON.stringify(plan).includes('tokenHash'), false);
    assert.deepEqual(f.profiles.value, f.profile); assert.equal(f.credentials.values.size, 1);
    const remove = f.credentials.remove.bind(f.credentials);
    f.credentials.remove = async reference => { assert.equal((f.profiles.value as ClientProfile).state, 'invalid'); assert.equal(reference, f.profile.credentialRef); return remove(reference); };
    const applied = await f.repair(plan.planId); assert.equal(applied.applied, true);
    assert.equal(f.credentials.values.size, 0); assert.equal((f.profiles.value as ClientProfile).state, 'invalid');
    assert.deepEqual(f.store.value, original); await assert.rejects(f.repair(plan.planId), /REPAIR_NOT_NEEDED/);
  } finally { await f.authority.close(); }
});

test('ordinary recovery keeps rejected credentials; explicit repair, reset and fresh approval restore a new client', async () => {
  const f = await rejected(), client = new PairingClient(f.instanceId, f.authority, f.credentials, f.profiles);
  try {
    await assert.rejects(client.recover(), /ACTIVATION_UNCERTAIN/); assert.equal(f.credentials.values.size, 1);
    const plan = await f.repair(); await f.repair(plan.planId);
    await client.resetInvalid(); assert.equal(f.profiles.archived.length, 1);
    await f.authority.openWindow(['synthetic.alpha']); const session = await f.authority.request('New synthetic client');
    await assert.rejects(client.complete(session), /PAIRING_RESTART_REQUIRED/);
    await f.authority.openWindow(['synthetic.alpha']); const approved = await f.authority.request('New synthetic client');
    await f.authority.approve(approved.sessionId); const next = await client.complete(approved);
    assert.equal(next.state, 'active'); assert.notEqual(next.clientId, f.profile.clientId);
    assert.equal((f.store.value as PairingSnapshot).clients.some(record => record.id === f.profile.clientId), false);
  } finally { await f.authority.close(); }
});

test('repair refuses known status, malformed status and every error except a typed remote rejection', async () => {
  const f = await rejected();
  try {
    for (const state of ['active','pending','invalid','revoked','unknown']) {
      f.transport.ownStatus = async () => ({ instanceId: f.instanceId, clientId: f.profile.clientId, state });
      await assert.rejects(f.repair(), /REPAIR_NOT_ALLOWED/);
    }
    for (const error of [new Error('offline'), { code: 'UNAUTHENTICATED' }, new PairingError('INSTANCE_MISMATCH'), new PairingError('SERVICE_UNAVAILABLE'), new PairingError('TIMEOUT'), new PairingError('INVALID_RESPONSE')]) {
      f.transport.ownStatus = async () => { throw error; }; await assert.rejects(f.repair(), /REPAIR_UNCERTAIN/);
    }
    assert.deepEqual(f.profiles.value, f.profile); assert.equal(f.credentials.values.size, 1);
  } finally { await f.authority.close(); }
});

test('repair verifies before credential reads and refuses a changed peer before local mutation', async () => {
  const f = await rejected(), get = f.credentials.get.bind(f.credentials); let reads = 0, verified = false;
  f.credentials.get = async ref => { reads++; assert.equal(verified, true); return get(ref); };
  try {
    f.transport.verify = async () => { throw new PairingError('INCOMPATIBLE_PROTOCOL'); };
    await assert.rejects(f.repair(), /INCOMPATIBLE_PROTOCOL/); assert.equal(reads, 0);
    let checks = 0;
    f.transport.verify = async () => { if (++checks === 2) throw new PairingError('INSTANCE_MISMATCH'); verified = true; };
    await assert.rejects(f.repair(), /INSTANCE_MISMATCH/); assert.equal(reads, 1);
    assert.deepEqual(f.profiles.value, f.profile); assert.equal(f.credentials.values.size, 1);
  } finally { await f.authority.close(); }
});

test('missing or foreign local profiles cannot start repair or create a missing CLI workspace', async () => {
  const f = await rejected(); let credentialReads = 0;
  f.credentials.get = async () => { credentialReads++; throw new Error(); };
  try {
    f.profiles.value = undefined; await assert.rejects(f.repair(), /PROFILE_MISSING/);
    f.profiles.value = { ...f.profile, instanceId: randomUUID() }; await assert.rejects(f.repair(), /INSTANCE_MISMATCH/);
    f.profiles.value = { ...f.profile, state: 'invalid' }; await assert.rejects(f.repair(), /REPAIR_NOT_NEEDED/);
    assert.equal(credentialReads, 0);
    const id = randomUUID().replace(/-/g, ''), directory = fileURLToPath(new URL(`../../.artifacts/pairing-${id}/`, import.meta.url));
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'repair-preview','--synthetic-profile',id], { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
      let stdout = '', stderr = ''; const timer = setTimeout(() => child.kill(), 7000);
      child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.on('data', chunk => { stderr += String(chunk); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    assert.equal(result.code, 2); assert.equal(result.stdout, ''); assert.equal(JSON.parse(result.stderr).error, 'PROFILE_MISSING');
    await assert.rejects(lstat(directory), { code: 'ENOENT' });
  } finally { await f.authority.close(); }
});

test('repair confirmation binds profile, endpoint, namespace and the exact credential without revealing it', async () => {
  const f = await rejected();
  try {
    const plan = await f.repair();
    for (const expected of ['', '0'.repeat(64)]) await assert.rejects(f.repair(expected), expected === '' ? /INVALID_REPAIR/ : /REPAIR_STALE/);
    f.profiles.value = { ...f.profile, state: 'pending' };
    await assert.rejects(f.repair(plan.planId), /REPAIR_STALE/); f.profiles.value = f.profile;
    await assert.rejects(repairRejectedClient({ ...f.config, port: 24120 }, f.namespace, f.transport, f.credentials, f.profiles, plan.planId), /REPAIR_STALE/);
    await assert.rejects(repairRejectedClient(f.config, `zotero-mcp-synthetic-f4e9ddf1-${'0'.repeat(32)}`, f.transport, f.credentials, f.profiles, plan.planId), /REPAIR_STALE/);
    f.credentials.values.set(f.profile.credentialRef, 'f'.repeat(64));
    await assert.rejects(f.repair(plan.planId), /REPAIR_STALE/);
    assert.deepEqual(f.profiles.value, f.profile); assert.equal(f.credentials.values.size, 1);
  } finally { await f.authority.close(); }
});

test('repair detects profile or credential changes while awaiting remote rejection', async () => {
  for (const variant of ['profile','credential']) {
    const f = await rejected(), remote = f.transport.ownStatus;
    try {
      f.transport.ownStatus = async token => {
        if (variant === 'profile') f.profiles.value = { ...f.profile, state: 'pending' };
        else f.credentials.values.set(f.profile.credentialRef, 'e'.repeat(64));
        return remote(token);
      };
      await assert.rejects(f.repair(), /REPAIR_STALE/); assert.equal(f.credentials.values.size, 1);
    } finally { await f.authority.close(); }
  }
});

test('lost invalidation save replies never delete credentials and recovery resumes only committed invalidation', async () => {
  for (const committed of [false, true]) {
    const f = await rejected(), save = f.profiles.save.bind(f.profiles);
    try {
      const plan = await f.repair();
      f.profiles.save = async profile => { if (committed) await save(profile); throw new Error('lost save reply'); };
      await assert.rejects(f.repair(plan.planId), /REPAIR_COMMIT_UNCERTAIN/); assert.equal(f.credentials.values.size, 1);
      f.profiles.save = save;
      const client = new PairingClient(f.instanceId, f.authority, f.credentials, f.profiles);
      await assert.rejects(client.recover(), committed ? /PAIRING_RESTART_REQUIRED/ : /ACTIVATION_UNCERTAIN/);
      assert.equal(f.credentials.values.size, committed ? 0 : 1);
    } finally { await f.authority.close(); }
  }
});

test('deletion failure or false success leaves durable invalidation and recover verifies absence before reset', async () => {
  for (const variant of ['throw','false-success','readback']) {
    const f = await rejected(), remove = f.credentials.remove.bind(f.credentials), get = f.credentials.get.bind(f.credentials);
    try {
      const plan = await f.repair(); let deleting = false;
      f.credentials.remove = async ref => {
        deleting = true;
        if (variant === 'throw') throw new Error('store locked');
        return variant === 'false-success' ? true : remove(ref);
      };
      f.credentials.get = async ref => { if (variant === 'readback' && deleting) throw new Error('readback failed'); return get(ref); };
      await assert.rejects(f.repair(plan.planId), /CLIENT_CLEANUP_REQUIRED/);
      assert.equal((f.profiles.value as ClientProfile).state, 'invalid');
      const client = new PairingClient(f.instanceId, f.authority, f.credentials, f.profiles);
      await assert.rejects(client.recover(), /CLIENT_CLEANUP_REQUIRED/);
      f.credentials.remove = remove; f.credentials.get = get;
      await assert.rejects(client.recover(), /PAIRING_RESTART_REQUIRED/); await client.resetInvalid();
      assert.equal(f.credentials.values.size, 0); assert.equal(f.profiles.value, undefined);
    } finally { await f.authority.close(); }
  }
});

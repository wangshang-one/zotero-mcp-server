import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { upgradeClientConnection, type UpgradeConnectionStore } from '../src/client-connection-upgrade.js';
import { validateConnection, type ConnectionConfig } from '../src/profile-workspace.js';
import { PairingClient, validateClientProfile, type ClientProfile } from '../src/pairing-client.js';
import { MemoryCredentials, MemoryProfileStore } from './pairing-fixture.js';
import { trackerBridgeIdentity, bridgeIdentity } from '../shared/bridge-protocol.sys.mjs';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { boundTransport, openProfileSession } from '../src/profile-session.js';
import { trackerClientHost } from './tracker-client-fixture.js';
import { repairRejectedClient } from '../src/client-repair.js';
import { spawn } from 'node:child_process';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function fixture() {
  const instanceId = randomUUID(), clientId = randomUUID(), namespace = 'zotero-mcp-synthetic-f4e9ddf1-' + randomUUID().replaceAll('-', '');
  const source = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId, host: '127.0.0.1', port: 24119, bridgeVersion: 1 });
  const target = validateConnection({ schemaVersion: 2, syntheticOnly: true, instanceId, host: '127.0.0.1', port: 24129,
    bridgeVersion: 2, providerContractVersion: 3, protocol: 'tracker-generated-v3' });
  const profile = validateClientProfile({ schemaVersion: 1, instanceId, clientId, state: 'active', credentialRef: 'c-' + clientId.replaceAll('-', '') });
  const credentials = new MemoryCredentials(), profiles = new MemoryProfileStore(); profiles.value = profile; credentials.values.set(profile.credentialRef, 'a'.repeat(64));
  const current = { config: source as ConnectionConfig, bytes: JSON.stringify(source) };
  let upgrades = 0, verifies = 0;
  const connections: UpgradeConnectionStore = { load: async () => current.config, connectionRevision: async () => hash(current.bytes),
    async upgradeConnection(expected, next, revision) {
      assert.deepEqual(expected, current.config); assert.equal(revision, hash(current.bytes));
      assert.equal((profiles.value as ClientProfile).state, 'invalid'); assert.equal(credentials.values.size, 0);
      upgrades++; current.config = next; current.bytes = JSON.stringify(next);
    } };
  const transport = { async verify() { verifies++; return trackerBridgeIdentity(instanceId); } };
  return { instanceId, source, target, namespace, profile, credentials, profiles, connections, transport, current,
    upgrade: (plan?: string) => upgradeClientConnection(target, namespace, transport, credentials, profiles, connections, plan),
    counts: () => ({ upgrades, verifies }) };
}

test('connection and client profile protocols are explicit strict formats, never inferred from capability strings', () => {
  const f = fixture(); assert.equal(f.source.schemaVersion, 1); assert.equal(f.target.schemaVersion, 2);
  for (const patch of [{ schemaVersion: 1 }, { bridgeVersion: 1 }, { providerContractVersion: 2 }, { protocol: 'future' }, { token: 'private' }, { host: 'localhost' }])
    assert.throws(() => validateConnection({ ...f.target, ...patch }));
  assert.throws(() => validateClientProfile({ ...f.profile, schemaVersion: 2 }));
  assert.equal(validateClientProfile({ ...f.profile, schemaVersion: 2, protocol: 'tracker-generated-v3' }).schemaVersion, 2);
});

test('upgrade preview is read-only and apply invalidates before credential removal and connection publication', async () => {
  const f = fixture(), token = f.credentials.values.get(f.profile.credentialRef)!;
  const get = f.credentials.get.bind(f.credentials); f.credentials.get = async ref => { assert.ok(f.counts().verifies > 0); return get(ref); };
  const plan = await f.upgrade(); assert.equal(plan.applied, false); assert.equal(plan.remoteAuthorizationChanged, false);
  assert.deepEqual(f.profiles.value, f.profile); assert.deepEqual(f.current.config, f.source); assert.equal(f.credentials.values.size, 1);
  assert.equal(JSON.stringify(plan).includes(token), false); assert.equal(JSON.stringify(plan).includes(hash(token)), false);
  const remove = f.credentials.remove.bind(f.credentials);
  f.credentials.remove = async ref => { assert.equal((f.profiles.value as ClientProfile).state, 'invalid'); return remove(ref); };
  assert.equal((await f.upgrade(plan.planId)).applied, true); assert.equal(f.counts().upgrades, 1); assert.deepEqual(f.current.config, f.target);
  await assert.rejects(f.upgrade(plan.planId), /CONNECTION_UPGRADE_NOT_NEEDED/);
});

test('wrong instance or incompatible handshake never reads an old credential', async () => {
  const f = fixture(); let reads = 0; f.credentials.get = async () => { reads++; throw new Error('Forbidden read'); };
  await assert.rejects(upgradeClientConnection({ ...f.target, instanceId: randomUUID() }, f.namespace, f.transport, f.credentials, f.profiles, f.connections), /INSTANCE_MISMATCH/);
  for (const identity of [bridgeIdentity(f.instanceId), { ...trackerBridgeIdentity(f.instanceId), capabilities: ['pairing.v1'] }, trackerBridgeIdentity(randomUUID())]) {
    await assert.rejects(upgradeClientConnection(f.target, f.namespace, { verify: async () => identity }, f.credentials, f.profiles, f.connections));
  }
  assert.equal(reads, 0); assert.equal(f.counts().upgrades, 0); assert.deepEqual(f.profiles.value, f.profile);
});

test('confirmation binds exact source bytes, target, namespace, profile and credential', async () => {
  for (const kind of ['bytes','target','namespace','profile','credential'] as const) {
    const f = fixture(), plan = await f.upgrade();
    if (kind === 'bytes') f.current.bytes += ' ';
    if (kind === 'profile') f.profiles.value = { ...f.profile, state: 'pending' };
    if (kind === 'credential') f.credentials.values.set(f.profile.credentialRef, 'b'.repeat(64));
    await assert.rejects(upgradeClientConnection(kind === 'target' ? { ...f.target, port: 24130 } : f.target,
      kind === 'namespace' ? 'zotero-mcp-synthetic-f4e9ddf1-' + '0'.repeat(32) : f.namespace,
      f.transport, f.credentials, f.profiles, f.connections, plan.planId), /CONNECTION_UPGRADE_STALE/);
    assert.equal(f.credentials.values.size, 1); assert.equal(f.counts().upgrades, 0);
  }
});

test('uncertain profile invalidation never deletes a credential and a new explicit plan can resume', async () => {
  for (const committed of [false,true]) {
    const f = fixture(), plan = await f.upgrade();
    f.profiles.save = async value => { if (committed) f.profiles.value = structuredClone(value); throw new Error('lost'); };
    await assert.rejects(f.upgrade(plan.planId), /UPGRADE_COMMIT_UNCERTAIN/); assert.equal(f.credentials.values.size, 1); assert.equal(f.current.config.schemaVersion, 1);
    f.profiles.save = async value => { f.profiles.value = structuredClone(value); };
    const retry = await f.upgrade(); await f.upgrade(retry.planId); assert.equal(f.credentials.values.size, 0); assert.equal(f.current.config.schemaVersion, 2);
  }
});

test('failed or false credential deletion keeps invalid profile and old connection', async () => {
  for (const kind of ['throw','false-success'] as const) {
    const f = fixture(), plan = await f.upgrade(); f.credentials.remove = async () => { if (kind === 'throw') throw new Error('failed'); return true; };
    await assert.rejects(f.upgrade(plan.planId), /CLIENT_CLEANUP_REQUIRED/);
    assert.equal((f.profiles.value as ClientProfile).state, 'invalid'); assert.equal(f.current.config.schemaVersion, 1); assert.equal(f.credentials.values.size, 1);
  }
});

test('connection publication uncertainty cannot retain the old key or authorize an old profile on protocol 2/3', async () => {
  for (const committed of [false,true]) {
    const f = fixture(), plan = await f.upgrade(), publish = f.connections.upgradeConnection;
    f.connections.upgradeConnection = async (...args) => { if (committed) await publish(...args); throw new Error('lost'); };
    await assert.rejects(f.upgrade(plan.planId), /CONNECTION_UPGRADE_UNCERTAIN/);
    assert.equal(f.credentials.values.size, 0); assert.equal((f.profiles.value as ClientProfile).state, 'invalid');
    assert.equal(f.current.config.schemaVersion, committed ? 2 : 1);
  }
});

test('on-disk connection upgrade archives exact original bytes and refuses whitespace changes or archive conflicts', async () => {
  for (const kind of ['ok','stale','archive'] as const) {
    const f = fixture(), id = randomUUID().replaceAll('-', ''), directory = fileURLToPath(new URL(`../../.artifacts/pairing-${id}/`, import.meta.url));
    await mkdir(directory, { recursive: true }); const file = directory + 'connection.json', original = JSON.stringify(f.source, null, 2) + '\n'; await writeFile(file, original);
    const store = new PairingFileStore(directory, 'connection', validateConnection);
    try {
      const revision = await store.connectionRevision();
      if (kind === 'stale') await writeFile(file, original + ' ');
      if (kind === 'archive') await writeFile(directory + `connection.legacy-${revision}.json`, 'foreign');
      if (kind === 'ok') {
        await store.upgradeConnection(f.source, f.target, revision); assert.equal(await readFile(directory + `connection.legacy-${revision}.json`, 'utf8'), original);
        assert.deepEqual(await store.load(), f.target); assert.equal((await readdir(directory)).filter(n => n.startsWith('connection.legacy-')).length, 1);
      } else { await assert.rejects(store.upgradeConnection(f.source, f.target, revision)); assert.equal(await readFile(file, 'utf8'), original + (kind === 'stale' ? ' ' : '')); }
    } finally { await store.close(); }
  }
});

test('new protocol pairing saves a bound profile; swapped old profiles fail before any credential read or token transmission', async () => {
  const f = await trackerClientHost(), credentials = new MemoryCredentials(), profiles = new MemoryProfileStore();
  const config = validateConnection({ schemaVersion: 2, syntheticOnly: true, instanceId: f.instanceId, host: '127.0.0.1', port: f.port,
    bridgeVersion: 2, providerContractVersion: 3, protocol: 'tracker-generated-v3' });
  try {
    await f.enable(); await f.open('citation-tracker'); const transport = boundTransport(config); await transport.verify(f.instanceId);
    const session = await transport.request('New protocol'); await f.approve();
    const client = new PairingClient(f.instanceId, transport, credentials, profiles, 'tracker-generated-v3'), profile = await client.complete(session);
    assert.equal(profile.schemaVersion, 2);
    const reader = await openProfileSession(config, profile, credentials); assert.ok(reader.tracker);
    assert.equal((await reader.tracker.read(new AbortController().signal, 2) as { data: unknown[] }).data.length, 2);
    const old = validateClientProfile({ schemaVersion: 1, instanceId: profile.instanceId, clientId: profile.clientId,
      credentialRef: profile.credentialRef, state: profile.state });
    let reads = 0; credentials.get = async () => { reads++; throw new Error('Must not read'); }; const before = f.requests.length;
    await assert.rejects(openProfileSession(config, old, credentials), /PROFILE_PROTOCOL_MISMATCH/);
    profiles.value = old; await assert.rejects(client.recover(), /PROFILE_PROTOCOL_MISMATCH/);
    await assert.rejects(repairRejectedClient(config, 'zotero-mcp-synthetic-f4e9ddf1-' + '0'.repeat(32), transport, credentials, profiles), /PROFILE_PROTOCOL_MISMATCH/);
    assert.equal(reads, 0); assert.equal(f.requests.length, before);
  } finally { await f.cleanup(); }
});

test('offline CLI configuration refuses mismatched profile protocol and protocol flags require explicit endpoints', async () => {
  const f = fixture(), id = randomUUID().replaceAll('-', ''), directory = fileURLToPath(new URL(`../../.artifacts/pairing-${id}/`, import.meta.url));
  await mkdir(directory, { recursive: true }); await writeFile(directory + 'profile.json', JSON.stringify(f.profile)); await writeFile(directory + 'connection.json', JSON.stringify(f.target));
  const invoke = (args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...args, '--synthetic-profile',id], { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = ''; const timer = setTimeout(() => child.kill(), 7000);
    child.stdout.on('data', b => { stdout += String(b); }); child.stderr.on('data', b => { stderr += String(b); });
    child.once('error', e => { clearTimeout(timer); reject(e); }); child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
  const mismatch = await invoke(['config']); assert.equal(mismatch.code, 2); assert.equal(mismatch.stdout, ''); assert.equal(JSON.parse(mismatch.stderr).error, 'PROFILE_PROTOCOL_MISMATCH');
  for (const args of [['pair','--protocol','tracker-generated-v3'], ['upgrade-preview'], ['doctor','--protocol','tracker-generated-v3'],
    ['pair','--instance',f.instanceId,'--port','24129','--protocol','future']]) {
    const outcome = await invoke(args); assert.equal(outcome.code, 2); assert.equal(outcome.stdout, ''); assert.equal(JSON.parse(outcome.stderr).error, 'CLI_USAGE');
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { syntheticPairing } from '../src/pairing.js';
import { PairingClient, validateClientProfile } from '../src/pairing-client.js';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { MemoryCredentials } from './pairing-fixture.js';

const directory = () => fileURLToPath(new URL(`../../.artifacts/pairing-${randomUUID().replace(/-/g, '')}/`, import.meta.url));

test('legacy authority file is preserved byte-for-byte and is never auto-bound to the current owner', async () => {
  const path = directory(), instanceId = randomUUID(); await mkdir(path, { recursive: true });
  const legacy = JSON.stringify({ schemaVersion: 1, instanceId, policyRevision: 1, sources: ['synthetic.alpha'], clients: [] });
  await writeFile(join(path, 'authority.json'), legacy);
  const store = new PairingFileStore(path, 'authority', value => validatePairingSnapshot(value, instanceId));
  const authority = syntheticPairing(instanceId, store);
  try { await assert.rejects(authority.initialize(), /STATE_STORE_UNAVAILABLE/); assert.equal(await readFile(store.path, 'utf8'), legacy); }
  finally { await authority.close(); await store.close(); }
});

test('file-backed pairing restores active clients after all handles are reopened', async () => {
  const path = directory(), instanceId = randomUUID(), credentials = new MemoryCredentials();
  const stores = () => ({ authority: new PairingFileStore(path, 'authority', value => validatePairingSnapshot(value, instanceId)), profile: new PairingFileStore(path, 'profile', validateClientProfile) });
  let files = stores(), authority = syntheticPairing(instanceId, files.authority);
  try {
    await authority.initialize(); await authority.openWindow(['synthetic.alpha']);
    const session = await authority.request('IDE'); await authority.approve(session.sessionId);
    const profile = await new PairingClient(instanceId, authority, credentials, files.profile).complete(session);
    const token = (await credentials.get(profile.credentialRef))!;
    const disk = await readFile(files.authority.path, 'utf8') + await readFile(files.profile.path, 'utf8');
    assert.equal(disk.includes(token), false); assert.equal(disk.includes(session.sessionSecret), false);
    await authority.close(); await files.authority.close(); await files.profile.close();
    files = stores(); authority = syntheticPairing(instanceId, files.authority); await authority.initialize();
    const recovered = await new PairingClient(instanceId, authority, credentials, files.profile).recover();
    assert.equal(recovered.state, 'active'); assert.equal(authority.authorize(token).clientId, recovered.clientId);
    assert.deepEqual((await readdir(path)).sort(), ['authority.json','profile.json']);
  } finally { await authority.close(); await files.authority.close(); await files.profile.close(); }
  assert.deepEqual((await readdir(path)).sort(), ['authority.json','profile.json']);
});

test('independent writers cannot acquire one profile, and closing releases only its own lock', async () => {
  const path = directory(), first = new PairingFileStore(path, 'profile', validateClientProfile), second = new PairingFileStore(path, 'profile', validateClientProfile);
  const competing = new PairingFileStore(path, 'profile', validateClientProfile);
  try { await first.load(); await assert.rejects(second.load(), /STATE_STORE_BUSY/); await second.close(); await assert.rejects(competing.load(), /STATE_STORE_BUSY/); }
  finally { await first.close(); await competing.close(); }
  const third = new PairingFileStore(path, 'profile', validateClientProfile);
  try { assert.equal(await third.load(), undefined); } finally { await third.close(); }
  await assert.rejects(first.load(), /STATE_STORE_UNAVAILABLE/);
});

test('malformed, future and oversized files fail closed without overwrite or backup restoration', async () => {
  for (const content of ['{', JSON.stringify({ schemaVersion: 99 }), ' '.repeat(128 * 1024 + 1)]) {
    const path = directory(); await mkdir(path, { recursive: true });
    await writeFile(join(path, 'profile.json'), content); await writeFile(join(path, 'profile.json.bak'), '{}');
    const store = new PairingFileStore(path, 'profile', validateClientProfile);
    const id = randomUUID(), profile = validateClientProfile({ schemaVersion: 1, instanceId: randomUUID(), clientId: id, credentialRef: `c-${id.replace(/-/g, '')}`, state: 'pending' });
    try { await assert.rejects(store.load(), /INVALID_STATE_STORE/); await assert.rejects(store.save(profile), /INVALID_STATE_STORE/); assert.equal(await readFile(store.path, 'utf8'), content); }
    finally { await store.close(); }
  }
});

test('unreleased locks and paths outside generated probes are never taken over', async () => {
  const path = directory(); await mkdir(path, { recursive: true }); await writeFile(join(path, 'profile.json.lock'), 'previous owner');
  const store = new PairingFileStore(path, 'profile', validateClientProfile);
  try { await assert.rejects(store.load(), /STATE_STORE_BUSY/); } finally { await store.close(); }
  assert.equal(await readFile(join(path, 'profile.json.lock'), 'utf8'), 'previous owner');
  assert.throws(() => new PairingFileStore(join(path, 'nested'), 'profile', validateClientProfile), /INVALID_PROBE_PATH/);
});

test('a live independent process excludes writers and forced exit releases the OS lease without state loss', async () => {
  const path = directory(), id = randomUUID();
  const profile = validateClientProfile({ schemaVersion: 1, instanceId: randomUUID(), clientId: id, credentialRef: `c-${id.replace(/-/g, '')}`, state: 'pending' });
  const child = fork(fileURLToPath(new URL('./pairing-lock-child.js', import.meta.url)), [], { stdio: ['ignore','pipe','pipe','ipc'], execArgv: [] });
  const exited = once(child, 'exit'); let noisy = false;
  child.stdout!.on('data', () => { noisy = true; }); child.stderr!.on('data', () => { noisy = true; });
  const timeout = setTimeout(() => child.kill(), 5000);
  try {
    const message = once(child, 'message'); child.send({ directory: path, profile });
    const [ready] = await message; assert.deepEqual(ready, { locked: true });
    const contender = new PairingFileStore(path, 'profile', validateClientProfile);
    try { await assert.rejects(contender.load(), /STATE_STORE_BUSY/); } finally { await contender.close(); }
    child.kill(); await exited; assert.equal(noisy, false);
    const reopened = new PairingFileStore(path, 'profile', validateClientProfile);
    try { assert.deepEqual(await reopened.load(), profile); assert.deepEqual(await readdir(path), ['profile.json']); }
    finally { await reopened.close(); }
  } finally { clearTimeout(timeout); if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited; } }
});

test('explicit invalid-profile reset archives evidence and refuses active or changed profiles', async () => {
  const path = directory(), store = new PairingFileStore(path, 'profile', validateClientProfile), id = randomUUID();
  const profile = validateClientProfile({ schemaVersion: 1, instanceId: randomUUID(), clientId: id, credentialRef: `c-${id.replace(/-/g, '')}`, state: 'active' });
  try {
    await store.save(profile); await assert.rejects(store.resetInvalid(profile), /INVALID_PROFILE/);
    const invalid = { ...profile, state: 'invalid' as const }; await store.save(invalid);
    await assert.rejects(store.resetInvalid({ ...invalid, instanceId: randomUUID() }), /INVALID_PROFILE/);
    await store.resetInvalid(invalid); assert.equal(await store.load(), undefined);
    const archive = (await readdir(path)).filter(name => /^profile\.invalid-.*\.json$/.test(name)); assert.equal(archive.length, 1);
    assert.deepEqual(JSON.parse(await readFile(join(path, archive[0]!), 'utf8')), invalid);
    await store.save(profile); assert.deepEqual(await store.load(), profile);
  } finally { await store.close(); }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { ServiceControl, type ServiceConfig } from '../shared/service-control.sys.mjs';
import { serviceConfigStore } from '../shared/service-config-store.sys.mjs';
import { TrackerPairingAuthority, trackerPairingGateway, type TrackerPairingSnapshot } from '../shared/tracker-pairing.sys.mjs';
import { trackerGatewayFixture } from './tracker-gateway-fixture.js';

test('bounded service files preserve malformed bytes and refuse changed source or unconfirmed replacement', async () => {
  const instance = randomUUID(), config: ServiceConfig = { schemaVersion: 1, instanceId: instance, enabled: true };
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  for (const initial of [new Uint8Array(2049), Uint8Array.of(255), encode({ ...config, schemaVersion: 2 }), encode({ ...config, extra: true }), encode({ ...config, instanceId: randomUUID() })]) {
    let writes = 0;
    const store = serviceConfigStore(instance, { async read() { return initial; }, async replace() { writes++; } });
    await assert.rejects(store.load(), /SERVICE_CONTROL_UNAVAILABLE/); assert.equal(writes, 0);
  }
  let bytes: Uint8Array | undefined, writes = 0;
  const files = { async read() { return bytes; }, async replace(next: Uint8Array) { writes++; bytes = next; } };
  const store = serviceConfigStore(instance, files);
  await assert.rejects(store.save(config), /SERVICE_CONTROL_UNAVAILABLE/);
  assert.equal(await store.load(), undefined); bytes = encode(config);
  await assert.rejects(store.save(config), /SERVICE_CONTROL_UNAVAILABLE/); assert.equal(writes, 0);
  await store.load(); files.replace = async () => { writes++; };
  await assert.rejects(store.save({ ...config, enabled: false }), /SERVICE_CONTROL_UNAVAILABLE/); assert.equal(writes, 1);
});

test('service file write-after-commit failure remains faulted until a new control independently loads saved consent', async () => {
  const instance = randomUUID(); let bytes: Uint8Array | undefined, listening = false, fail = false;
  const files = { async read() { return bytes; }, async replace(next: Uint8Array) { bytes = next; if (fail) throw new Error('unknown write result'); } };
  const ports = { async pause() {}, async resume() {}, startListening() { listening = true; }, stopListening() { listening = false; } };
  const control = new ServiceControl(instance, serviceConfigStore(instance, files), ports); await control.initialize();
  fail = true; await assert.rejects(control.setEnabled(true), /SERVICE_CONTROL_UNAVAILABLE/);
  assert.equal(listening, false); await assert.rejects(control.resume(), /SERVICE_CONTROL_UNAVAILABLE/); await control.close();
  fail = false; const restarted = new ServiceControl(instance, serviceConfigStore(instance, files), ports);
  await restarted.initialize(); assert.equal(listening, true); await restarted.close();
});

test('Tracker schema3 restart checks separate consent before grants, invalidates pending, and preserves exact active bindings', async () => {
  const fixture = await trackerGatewayFixture(), instanceId = randomUUID(), hooks = trackerPairingGateway(fixture.gateway);
  let saved: TrackerPairingSnapshot | undefined, bytes: Uint8Array | undefined, listening = false;
  const runtime = { now: Date.now, id: randomUUID, secret: () => randomBytes(32).toString('hex'), code: () => '123456',
    hash: (value: string) => createHash('sha256').update(value).digest('hex'), equal: (a: string, b: string) => a === b };
  const makeAuthority = () => new TrackerPairingAuthority(instanceId, runtime, {
    async load() { return structuredClone(saved); }, async save(next) { saved = structuredClone(next); }
  }, hooks.permissionsChanged, hooks.resolveBinding);
  const makeService = (authority: TrackerPairingAuthority) => new ServiceControl(instanceId, serviceConfigStore(instanceId, {
    async read() { return bytes; }, async replace(next) { bytes = next; }
  }), { pause: () => authority.pause(), resume: () => authority.resume(), startListening() { listening = true; }, stopListening() { listening = false; } });
  let authority = makeAuthority(); await authority.initialize(true); let service = makeService(authority); await service.initialize();
  assert.equal(listening, false); await service.setEnabled(true); await authority.setPolicy(['citation-tracker']);
  const claim = async () => { await authority.openWindow(['citation-tracker']); const request = await authority.request('Generated');
    await authority.approve(request.sessionId); return authority.claim(request.sessionId, request.sessionSecret); };
  const active = await claim(); await authority.activate(active.token); const pending = await claim();
  const original = structuredClone(saved!.clients.find(c => c.id === active.clientId));
  await service.setEnabled(false); assert.equal(listening, false);
  assert.deepEqual(saved!.clients.find(c => c.id === active.clientId), original);
  assert.equal(saved!.clients.find(c => c.id === pending.clientId)!.state, 'invalid');
  await service.close(); await authority.close();
  authority = makeAuthority(); await authority.initialize(true); service = makeService(authority); await service.initialize();
  assert.equal(listening, false); assert.throws(() => authority.authorize(active.token), /SERVICE_UNAVAILABLE/);
  await assert.rejects(service.resume(), /SERVICE_CONTROL_UNAVAILABLE/);
  await service.setEnabled(true); assert.equal(authority.authorize(active.token).clientId, active.clientId);
  assert.equal((await fixture.gateway.tracker.query(active.clientId, 2)).data.length, 2);
  await assert.rejects(authority.activate(pending.token), /NOT_ACTIVE|PAIRING_INVALID/);
  await authority.pause(); assert.equal(listening, true); await service.resume();
  const exact = structuredClone(saved); await service.close(); await authority.close();
  authority = makeAuthority(); await authority.initialize(true); service = makeService(authority); await service.initialize();
  assert.equal(listening, true); assert.deepEqual(saved, exact); assert.equal(authority.authorize(active.token).clientId, active.clientId);
  await authority.revoke(active.clientId); await service.close(); await authority.close();
  authority = makeAuthority(); await authority.initialize(true); service = makeService(authority); await service.initialize();
  assert.throws(() => authority.authorize(active.token), /NOT_ACTIVE/);
  await service.close(); await authority.close(); fixture.close();
});

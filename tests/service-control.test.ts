import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  ServiceControl,
  validateServiceConfig,
  type ServiceConfig,
  type ServicePorts,
} from '../shared/service-control.sys.mjs';
import { pairingFixture, deferred } from './pairing-fixture.js';

function fixture(value?: unknown) {
  const instanceId = randomUUID();
  let saved: unknown = value,
    listening = false,
    reading = false,
    starts = 0;
  const store = {
    async load() {
      return structuredClone(saved);
    },
    async save(next: ServiceConfig) {
      saved = structuredClone(next);
    },
  };
  const ports: ServicePorts = {
    async pause() {
      reading = false;
    },
    async resume() {
      reading = true;
    },
    startListening() {
      listening = true;
      starts++;
    },
    stopListening() {
      listening = false;
    },
  };
  const create = () => new ServiceControl(instanceId, store, ports);
  return {
    instanceId,
    store,
    ports,
    create,
    state: () => ({ listening, reading, starts }),
    saved: () => structuredClone(saved),
  };
}

test('new service consent defaults off, persists across reload and never changes on session pause or shutdown', async () => {
  const f = fixture(),
    service = f.create();
  await service.initialize();
  assert.deepEqual(f.saved(), { schemaVersion: 1, instanceId: f.instanceId, enabled: false });
  assert.deepEqual(f.state(), { listening: false, reading: false, starts: 0 });
  await assert.rejects(service.resume(), /SERVICE_CONTROL_UNAVAILABLE/);
  await service.setEnabled(true);
  const saved = f.saved();
  await f.ports.pause();
  assert.equal(f.state().listening, true);
  await service.resume();
  assert.equal(f.state().reading, true);
  await service.close();
  assert.deepEqual(f.saved(), saved);
  const enabled = f.create();
  await enabled.initialize();
  assert.equal(f.state().listening, true);
  await enabled.setEnabled(false);
  await enabled.close();
  const disabled = f.create();
  await disabled.initialize();
  assert.equal(f.state().listening, false);
  assert.equal(disabled.view().enabled, false);
  await disabled.close();
});

test('malformed, future, foreign and expanded configuration is retained without ever opening a listener', async () => {
  for (const change of [
    () => null,
    () => [],
    () => 'bad JSON shape',
    (valid: ServiceConfig) => ({ ...valid, schemaVersion: 2 }),
    ({ schemaVersion: _schemaVersion, ...valid }: ServiceConfig) => valid,
    (valid: ServiceConfig) => ({ ...valid, instanceId: randomUUID() }),
    (valid: ServiceConfig) => ({ ...valid, enabled: 'true' }),
    (valid: ServiceConfig) => ({ ...valid, token: 'untrusted' }),
  ]) {
    const f = fixture();
    const invalid = change({ schemaVersion: 1, instanceId: f.instanceId, enabled: true });
    let writes = 0;
    f.store.load = async () => invalid;
    f.store.save = async () => {
      writes++;
    };
    const service = f.create();
    const expected =
      invalid &&
      typeof invalid === 'object' &&
      !Array.isArray(invalid) &&
      (!('schemaVersion' in invalid) || invalid.schemaVersion !== 1)
        ? /RE_PAIR_REQUIRED/
        : /SERVICE_CONTROL_UNAVAILABLE/;
    await assert.rejects(service.initialize(), expected);
    assert.equal(writes, 0);
    assert.equal(f.state().starts, 0);
    assert.equal(service.view().serviceFaulted, true);
    await assert.rejects(service.setEnabled(true), /SERVICE_CONTROL_UNAVAILABLE/);
    await service.close();
  }
  assert.throws(() => validateServiceConfig({}, randomUUID()), /RE_PAIR_REQUIRED/);
});

test('configuration load, write-before/after and readback failures stop access until explicit reload', async () => {
  for (const mode of ['load', 'before', 'after', 'readback']) {
    const f = fixture(),
      service = f.create(),
      originalSave = f.store.save;
    if (mode === 'load') {
      f.store.load = async () => {
        throw new Error('private path');
      };
      await assert.rejects(service.initialize(), /SERVICE_CONTROL_UNAVAILABLE/);
    } else {
      await service.initialize();
      f.store.save = async (next) => {
        if (mode === 'before') throw new Error('private path');
        await originalSave(next);
        if (mode === 'after') throw new Error('private path');
      };
      if (mode === 'readback')
        f.store.load = async () => ({ schemaVersion: 1, instanceId: f.instanceId, enabled: false });
      await assert.rejects(service.setEnabled(true), /SERVICE_CONTROL_UNAVAILABLE/);
    }
    assert.equal(f.state().starts, 0);
    assert.equal(f.state().reading, false);
    await assert.rejects(service.resume(), /SERVICE_CONTROL_UNAVAILABLE/);
    await service.close();
  }
});

test('disable restricts immediately before slow persistence and a superseded enable cannot reopen the service', async () => {
  const f = fixture(),
    service = f.create();
  await service.initialize();
  await service.setEnabled(true);
  const blocked = deferred(),
    entered = deferred(),
    originalSave = f.store.save;
  f.store.save = async (next) => {
    entered.resolve();
    await blocked.promise;
    await originalSave(next);
  };
  const enabling = service.setEnabled(true);
  await entered.promise;
  const disabling = service.setEnabled(false);
  assert.equal(f.state().reading, false);
  assert.equal(f.state().listening, false);
  blocked.resolve();
  await enabling;
  await disabling;
  assert.equal(f.state().starts, 1);
  assert.equal(service.view().enabled, false);
  await service.close();
});

test('shutdown during an awaited enable never opens a late listener', async () => {
  const f = fixture(),
    service = f.create();
  await service.initialize();
  const blocked = deferred(),
    entered = deferred();
  f.ports.resume = async () => {
    entered.resolve();
    await blocked.promise;
  };
  const enabling = service.setEnabled(true);
  await entered.promise;
  const closing = service.close();
  blocked.resolve();
  await enabling;
  await closing;
  assert.equal(f.state().starts, 0);
  assert.equal(f.state().reading, false);
  await assert.rejects(service.setEnabled(true), /SERVICE_CONTROL_UNAVAILABLE/);
});

test('bind failure retains saved intent but stays paused, closes partial transport and requires reload', async () => {
  const f = fixture(),
    service = f.create();
  await service.initialize();
  f.ports.startListening = () => {
    throw new Error('private bind details');
  };
  await assert.rejects(service.setEnabled(true), /SERVICE_CONTROL_UNAVAILABLE/);
  assert.equal((f.saved() as ServiceConfig).enabled, true);
  assert.equal(service.view().serviceFaulted, true);
  assert.equal(f.state().reading, false);
  assert.equal(f.state().listening, false);
  await assert.rejects(service.resume(), /SERVICE_CONTROL_UNAVAILABLE/);
  await service.close();
});

test('a failed disable never reports success or reopens reads even if the previous saved flag is enabled', async () => {
  for (const after of [false, true]) {
    const f = fixture(),
      service = f.create();
    await service.initialize();
    await service.setEnabled(true);
    const originalSave = f.store.save;
    f.store.save = async (next) => {
      if (after) await originalSave(next);
      throw new Error('private write failure');
    };
    const disabling = service.setEnabled(false);
    assert.equal(f.state().listening, false);
    assert.equal(f.state().reading, false);
    await assert.rejects(disabling, /SERVICE_CONTROL_UNAVAILABLE/);
    assert.equal((f.saved() as ServiceConfig).enabled, !after);
    assert.equal(service.view().serviceFaulted, true);
    await assert.rejects(service.resume(), /SERVICE_CONTROL_UNAVAILABLE/);
    await service.close();
  }
});

test('a disable during awaited resume wins without a late listener or automatic retry', async () => {
  const f = fixture(),
    service = f.create();
  await service.initialize();
  await service.setEnabled(true);
  const entered = deferred(),
    blocked = deferred();
  f.ports.resume = async () => {
    entered.resolve();
    await blocked.promise;
  };
  const resuming = service.resume();
  await entered.promise;
  const disabling = service.setEnabled(false);
  blocked.resolve();
  await resuming;
  await disabling;
  assert.equal(f.state().starts, 1);
  assert.equal(f.state().reading, false);
  assert.equal(service.view().enabled, false);
  await service.close();
});

test('shutdown releases the listener even when pending-invalidation persistence fails', async () => {
  const f = fixture(),
    service = f.create();
  await service.initialize();
  await service.setEnabled(true);
  f.ports.pause = async () => {
    throw new Error('failed invalidation write');
  };
  await service.close();
  assert.equal(f.state().listening, false);
  await assert.rejects(service.resume(), /SERVICE_CONTROL_UNAVAILABLE/);
});

test('stopping service invalidates pending approvals, cancels active reads and preserves active source bindings', async () => {
  const f = await pairingFixture(),
    session = await f.approved(),
    profile = await f.client.complete(session);
  const token = (await f.credentials.get(profile.credentialRef))!;
  let config: unknown;
  const store = {
    async load() {
      return config;
    },
    async save(next: ServiceConfig) {
      config = structuredClone(next);
    },
  };
  const service = new ServiceControl(f.instanceId, store, {
    pause: () => f.authority.pause(),
    resume: () => f.authority.resume(),
    startListening() {},
    stopListening() {},
  });
  await service.initialize();
  await service.setEnabled(true);
  const original = structuredClone(f.store.value) as { clients: unknown[] };
  const waiting = await f.authority
    .openWindow(['zotero-library'])
    .then(() => f.authority.request('not yet approved'));
  // A source that ignores cancellation must still lose its late result.
  const entered = deferred(),
    complete = deferred();
  f.library.block(async () => {
    entered.resolve();
    await complete.promise;
  });
  const reading = f.readItem(profile.clientId);
  const rejected = assert.rejects(reading, /FORBIDDEN|CANCELLED/);
  await entered.promise;
  await service.setEnabled(false);
  await assert.rejects(f.authority.approve(waiting.sessionId), /SERVICE_UNAVAILABLE|PAIRING_INVALID/);
  complete.resolve();
  await rejected;
  f.library.block();
  assert.deepEqual((f.store.value as { clients: unknown[] }).clients, original.clients);
  assert.equal(f.credentials.values.size, 1);
  await service.setEnabled(true);
  assert.equal(f.authority.authorize(token).clientId, profile.clientId);
  assert.equal((await f.read(profile.clientId)).data.state, 'page');
  await assert.rejects(f.readTracker(profile.clientId), /FORBIDDEN/);
  await service.close();
  await f.authority.close();
  f.gateway.close();
});

test('restoring authority in paused mode publishes no active access before checking persistent service consent', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  await f.authority.activate(claim.token);
  await f.authority.close();
  const restarted = f.createAuthority();
  await restarted.initialize(true);
  assert.throws(() => restarted.authorize(claim.token), /SERVICE_UNAVAILABLE/);
  await assert.rejects(f.read(claim.clientId), /FORBIDDEN/);
  await restarted.resume();
  assert.equal(restarted.authorize(claim.token).clientId, claim.clientId);
  await restarted.close();
  f.gateway.close();
});

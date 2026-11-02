import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gateway } from '../src/gateway.js';
import { fixture } from '../src/synthetic.js';
import { syntheticPairing } from '../src/pairing.js';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { providerBinding, syntheticDescriptor } from '../shared/provider-contract.sys.mjs';
import { pairingFixture, MemoryPairingStore } from './pairing-fixture.js';
import { randomUUID } from 'node:crypto';

test('approved source bindings are persisted without credentials and restored with compatible plugin updates', async () => {
  const f = await pairingFixture(), { session, claim } = await f.claim(); await f.authority.activate(claim.token);
  const before = JSON.stringify(f.store.value), saved = validatePairingSnapshot(f.store.value, f.instanceId);
  assert.equal(saved.schemaVersion, 2); assert.equal(saved.clients[0]?.bindings[0]?.owner, 'synthetic-test-owner');
  assert.equal(before.includes(claim.token), false); assert.equal(before.includes(session.sessionSecret), false);
  await f.authority.close(); f.gateway.close();
  const gateway = new Gateway(); gateway.register({ ...fixture('synthetic.alpha'), displayName: 'Updated label', pluginVersion: '0.0.1' });
  const authority = syntheticPairing(f.instanceId, f.store, Date.now, (id, sources, bindings) => gateway.grant(id, sources, bindings), source => gateway.getBinding(source));
  try {
    await authority.initialize(); const principal = authority.authorize(claim.token);
    assert.equal((await gateway.query(principal.clientId, 'synthetic.alpha')).data.length, 5);
    assert.equal(JSON.stringify(f.store.value), before);
  } finally { await authority.close(); gateway.close(); }
});

test('fresh gateway cannot inherit another owner binding and compatible sources remain readable', async () => {
  const f = await pairingFixture(); await f.authority.setPolicy(['synthetic.alpha','synthetic.beta']); await f.authority.openWindow(['synthetic.alpha','synthetic.beta']);
  const session = await f.authority.request('IDE'); await f.authority.approve(session.sessionId); const claim = await f.authority.claim(session.sessionId, session.sessionSecret); await f.authority.activate(claim.token);
  const before = JSON.stringify(f.store.value); await f.authority.close(); f.gateway.close();
  const gateway = new Gateway(); let reads = 0;
  gateway.register({ ...fixture('synthetic.alpha'), owner: 'different-owner', async read() { reads++; return []; } }, 'different-owner');
  gateway.register(fixture('synthetic.beta'));
  const authority = syntheticPairing(f.instanceId, f.store, Date.now, (id, sources, bindings) => gateway.grant(id, sources, bindings), source => gateway.getBinding(source));
  try {
    await authority.initialize(); const principal = authority.authorize(claim.token);
    assert.equal(authority.ownStatus(claim.token).state, 'active');
    await assert.rejects(gateway.query(principal.clientId, 'synthetic.alpha'), /FORBIDDEN/); assert.equal(reads, 0);
    assert.equal((await gateway.query(principal.clientId, 'synthetic.beta')).data.length, 5);
    assert.equal(JSON.stringify(f.store.value), before);
  } finally { await authority.close(); gateway.close(); }
});

test('missing source on restart preserves its frozen grant and late matching registration restores only that source', async () => {
  const f = await pairingFixture(), { claim } = await f.claim(); await f.authority.activate(claim.token);
  const before = JSON.stringify(f.store.value); await f.authority.close(); f.gateway.close();
  const gateway = new Gateway();
  const authority = syntheticPairing(f.instanceId, f.store, Date.now, (id, sources, bindings) => gateway.grant(id, sources, bindings), source => gateway.getBinding(source));
  try {
    await authority.initialize(); const principal = authority.authorize(claim.token);
    await assert.rejects(gateway.query(principal.clientId, 'synthetic.alpha'), /PROVIDER_UNAVAILABLE/);
    gateway.register(fixture('synthetic.alpha')); gateway.register(fixture('synthetic.beta'));
    assert.equal((await gateway.query(principal.clientId, 'synthetic.alpha')).data.length, 5);
    await assert.rejects(gateway.query(principal.clientId, 'synthetic.beta'), /FORBIDDEN/);
    assert.equal(JSON.stringify(f.store.value), before);
  } finally { await authority.close(); gateway.close(); }
});

test('binding changes invalidate request, approval, claim and activation without signing a new source identity', async () => {
  for (const stage of ['request','approve','claim','activate']) for (const fault of ['owner','capability','contract']) {
    const store = new MemoryPairingStore(), original = providerBinding(syntheticDescriptor('synthetic.alpha', 'synthetic-test-owner'));
    let current: unknown = original;
    const authority = syntheticPairing(randomUUID(), store, Date.now, undefined, () => current as SyntheticBridge.ProviderBinding);
    try {
      await authority.initialize(); await authority.openWindow(['synthetic.alpha']);
      let session: Awaited<ReturnType<typeof authority.request>> | undefined, claim: Awaited<ReturnType<typeof authority.claim>> | undefined;
      if (stage !== 'request') session = await authority.request('IDE');
      if (stage === 'claim' || stage === 'activate') await authority.approve(session!.sessionId);
      if (stage === 'activate') claim = await authority.claim(session!.sessionId, session!.sessionSecret);
      current = fault === 'owner' ? { ...original, owner: 'different-owner' } : fault === 'contract' ? { ...original, contractVersion: 3 } :
        { ...original, capabilities: [{ ...original.capabilities[0], version: 2 }] };
      const action = stage === 'request' ? () => authority.request('IDE') : stage === 'approve' ? () => authority.approve(session!.sessionId) :
        stage === 'claim' ? () => authority.claim(session!.sessionId, session!.sessionSecret) : () => authority.activate(claim!.token);
      await assert.rejects(action(), /PAIRING_INVALID/);
      if (claim) assert.throws(() => authority.authorize(claim!.token), /NOT_ACTIVE/);
    } finally { await authority.close(); }
  }
});

test('source must have a reviewed binding before opening a fresh pairing window', async () => {
  const authority = syntheticPairing(randomUUID(), new MemoryPairingStore(), Date.now, undefined, () => undefined);
  try { await authority.initialize(); await assert.rejects(authority.openWindow(['synthetic.alpha']), /PROVIDER_UNAVAILABLE/); }
  finally { await authority.close(); }
});

test('old, incomplete, foreign and unreviewed binding snapshots fail without being repaired or overwritten', async () => {
  const f = await pairingFixture(), { claim } = await f.claim(); await f.authority.activate(claim.token); await f.authority.close(); f.gateway.close();
  const good = validatePairingSnapshot(f.store.value, f.instanceId);
  const cases = [
    { ...good, schemaVersion: 1 },
    { ...good, clients: good.clients.map(({ bindings: _bindings, ...client }) => client) },
    { ...good, clients: good.clients.map(client => ({ ...client, bindings: [] })) },
    { ...good, clients: good.clients.map(client => ({ ...client, bindings: [{ ...client.bindings[0], providerId: 'synthetic.beta' }] })) },
    { ...good, clients: good.clients.map(client => ({ ...client, bindings: [{ ...client.bindings[0], capabilities: [{ ...client.bindings[0]!.capabilities[0], version: 2 }] }] })) },
    { ...good, clients: good.clients.map(client => ({ ...client, bindings: [{ ...client.bindings[0], extra: true }] })) }
  ];
  for (const value of cases) {
    const store = new MemoryPairingStore(); store.value = structuredClone(value); const before = JSON.stringify(store.value);
    const authority = syntheticPairing(f.instanceId, store);
    try { await assert.rejects(authority.initialize(), /INVALID_STATE_STORE/); assert.equal(JSON.stringify(store.value), before); }
    finally { await authority.close(); }
  }
});

test('bound grants are copied, checked before provider access and never become unbound on invalid input', async () => {
  const gateway = new Gateway(); gateway.register(fixture('synthetic.alpha'));
  const binding = structuredClone(gateway.getBinding('synthetic.alpha')!);
  gateway.grant('client', ['synthetic.alpha'], [binding]);
  (binding as { owner: string }).owner = 'wrong-owner';
  assert.equal((await gateway.query('client', 'synthetic.alpha')).data.length, 5);
  assert.throws(() => gateway.grant('client', ['synthetic.alpha'], []), /INVALID_INPUT/);
  assert.throws(() => gateway.grant('client', ['synthetic.alpha']), /INVALID_INPUT/);
  assert.equal((await gateway.query('client', 'synthetic.alpha')).data.length, 5);
  gateway.grant('client', ['synthetic.alpha'], [binding]);
  await assert.rejects(gateway.query('client', 'synthetic.alpha'), /FORBIDDEN/); gateway.close();
});

test('claim commit delayed across an owner change never delivers a credential', async () => {
  const store = new MemoryPairingStore(), binding = providerBinding(syntheticDescriptor('synthetic.alpha', 'synthetic-test-owner'));
  let current = binding;
  const instanceId = randomUUID(), create = () => syntheticPairing(instanceId, store, Date.now, undefined, () => current);
  const authority = create();
  try {
    await authority.initialize(); await authority.openWindow(['synthetic.alpha']); const session = await authority.request('IDE'); await authority.approve(session.sessionId);
    store.beforeSave = async snapshot => { if (snapshot.clients.some(client => client.state === 'pending')) current = { ...binding, owner: 'different-owner' }; };
    await assert.rejects(authority.claim(session.sessionId, session.sessionSecret), /PAIRING_INVALID/);
    const saved = validatePairingSnapshot(store.value, authority.identity().instanceId);
    assert.equal(saved.clients[0]?.state, 'invalid'); assert.equal(saved.clients[0]?.bindings[0]?.owner, 'synthetic-test-owner');
    current = binding; await authority.close(); const restored = create();
    try { await restored.initialize(); assert.equal(restored.clients()[0]?.state, 'invalid'); }
    finally { await restored.close(); }
  } finally { await authority.close(); }
});

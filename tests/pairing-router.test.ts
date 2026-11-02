import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import { pairingFixture } from './pairing-fixture.js';
import { PairingError } from '../src/pairing.js';

test('pairing routes never expose trusted approval, policies, client lists or revocation', async () => {
  const f = await pairingFixture(), router = new PairingRouter(f.authority, f.gateway), signal = new AbortController().signal;
  for (const operation of ['pair.open','pair.approve','client.revoke','clients','setPolicy','stop','alpha']) {
    assert.deepEqual(await router.handle({ operation }, signal), { error: 'INVALID_OPERATION' });
  }
  await f.authority.openWindow(['synthetic.alpha']);
  const session = await f.authority.request('IDE'), confirmation = f.authority.pendingConfirmation()!;
  assert.equal(confirmation.sessionId, session.sessionId); assert.equal('sessionSecret' in confirmation, false);
  assert.equal(JSON.stringify(f.authority.clients()).includes('tokenHash'), false);
  assert.deepEqual(await router.handle({ operation: 'pair.claim', sessionId: session.sessionId, sessionSecret: session.sessionSecret, sources: ['synthetic.beta'] }, signal), { error: 'INVALID_INPUT' });
  assert.deepEqual(await router.handle({ operation: 'pair.claim', sessionId: session.sessionId, sessionSecret: session.verificationCode }, signal), { error: 'UNAUTHENTICATED' });
});

test('network application routes enforce pending denial, frozen grants and revocation', async () => {
  const f = await pairingFixture(), router = new PairingRouter(f.authority, f.gateway), signal = new AbortController().signal;
  const session = await f.approved(), claim = await f.authority.claim(session.sessionId, session.sessionSecret);
  const query = { operation: 'query', token: claim.token, provider: 'synthetic.alpha' };
  assert.deepEqual(await router.handle(query, signal), { error: 'NOT_ACTIVE' });
  assert.equal((await router.handle({ operation: 'client.activate', token: claim.token }, signal) as { state: string }).state, 'active');
  assert.equal((await router.handle(query, signal) as { synthetic: boolean }).synthetic, true);
  await f.authority.setPolicy(['synthetic.alpha','synthetic.beta']);
  assert.deepEqual(await router.handle({ ...query, provider: 'synthetic.beta' }, signal), { error: 'FORBIDDEN' });
  await f.authority.revoke(claim.clientId); assert.deepEqual(await router.handle(query, signal), { error: 'NOT_ACTIVE' });
});

test('profile-bound requests check instance and protocol before dispatch, and cannot nest bindings', async () => {
  const f = await pairingFixture(), router = new PairingRouter(f.authority, f.gateway), signal = new AbortController().signal;
  const binding = { instanceId: f.instanceId, bridgeVersion: 1 };
  const hello = await router.handle({ operation: 'bridge.hello', ...binding }, signal);
  assert.deepEqual(hello, { synthetic: true, ...binding, providerContractVersion: 2, capabilities: ['pairing.v1','synthetic.read','source-binding.v1'] });
  assert.deepEqual(await router.handle({ operation: 'bridge.call', ...binding, bridgeVersion: 2, request: { operation: 'pair.request', name: 'IDE' } }, signal), { error: 'INCOMPATIBLE_PROTOCOL' });
  assert.deepEqual(await router.handle({ operation: 'bridge.call', ...binding, instanceId: 'wrong', request: { operation: 'query', token: 'secret' } }, signal), { error: 'INSTANCE_MISMATCH' });
  assert.deepEqual(await router.handle({ operation: 'bridge.call', ...binding, request: { operation: 'bridge.hello', ...binding } }, signal), { error: 'INVALID_INPUT' });
  assert.equal(f.authority.clients().length, 0);
});

test('router sanitizes even typed exceptions with an unknown code', async () => {
  const f = await pairingFixture(), router = new PairingRouter(f.authority, f.gateway);
  f.authority.identity = () => { throw new PairingError('PRIVATE_TOKEN_OR_PATH'); };
  assert.deepEqual(await router.handle({ operation: 'bridge.hello', instanceId: f.instanceId, bridgeVersion: 1 }, new AbortController().signal), { error: 'INTERNAL_ERROR' });
});

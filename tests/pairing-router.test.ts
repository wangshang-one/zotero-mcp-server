import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import { PairingError } from '../shared/pairing-error.sys.mjs';
import { libraryBridgeIdentity } from '../shared/bridge-protocol.sys.mjs';
import { pairingFixture } from './pairing-fixture.js';

async function routed() {
  const f = await pairingFixture(),
    signal = new AbortController().signal;
  const router = new PairingRouter(
    f.authority,
    () => {},
    (client, query, readSignal) => f.gateway.trackerRead.query(client, query, readSignal),
    (client, query, readSignal) => f.gateway.libraryRead.query(client, query, readSignal),
  );
  const call = (request: object) =>
    router.handle({ operation: 'bridge.call', instanceId: f.instanceId, bridgeVersion: 1, request }, signal);
  return { f, router, signal, call };
}

test('pairing routes never expose trusted approval, policies, client lists or revocation', async () => {
  const { f, router, signal, call } = await routed();
  for (const operation of [
    'pair.open',
    'pair.approve',
    'client.revoke',
    'client.setWrite',
    'clients',
    'setPolicy',
    'stop',
    'tracker.records',
    'alpha',
  ]) {
    assert.deepEqual(await call({ operation }), { error: 'INVALID_OPERATION' });
    assert.deepEqual(await router.handle({ operation }, signal), { error: 'INCOMPATIBLE_PROTOCOL' });
  }
  await f.authority.openWindow(['zotero-library']);
  const session = await f.authority.request('IDE'),
    confirmation = f.authority.pendingConfirmation()!;
  assert.equal(confirmation.sessionId, session.sessionId);
  assert.equal('sessionSecret' in confirmation, false);
  assert.equal(JSON.stringify(f.authority.clients()).includes('tokenHash'), false);
  assert.deepEqual(
    await call({
      operation: 'pair.claim',
      sessionId: session.sessionId,
      sessionSecret: session.sessionSecret,
      sources: ['citation-tracker'],
    }),
    { error: 'INVALID_INPUT' },
  );
  assert.deepEqual(
    await call({
      operation: 'pair.claim',
      sessionId: session.sessionId,
      sessionSecret: session.verificationCode,
    }),
    { error: 'UNAUTHENTICATED' },
  );
});

test('network application routes enforce pending denial, frozen grants and revocation', async () => {
  const { f, call } = await routed();
  const session = await f.approved(),
    claim = await f.authority.claim(session.sessionId, session.sessionSecret);
  const read = { operation: 'library.read', token: claim.token, query: { kind: 'libraries', limit: 2 } };
  assert.deepEqual(await call(read), { error: 'NOT_ACTIVE' });
  assert.equal(
    ((await call({ operation: 'client.activate', token: claim.token })) as { state: string }).state,
    'active',
  );
  assert.equal(((await call(read)) as { providerId: string }).providerId, 'zotero-library');
  await f.authority.setPolicy(['zotero-library', 'citation-tracker']);
  assert.deepEqual(
    await call({ operation: 'tracker.read', token: claim.token, query: { kind: 'records', limit: 2 } }),
    { error: 'FORBIDDEN' },
  );
  assert.deepEqual(await call({ ...read, query: { kind: 'libraries', limit: 2, extra: true } }), {
    error: 'INVALID_INPUT',
  });
  await f.authority.revoke(claim.clientId);
  assert.deepEqual(await call(read), { error: 'NOT_ACTIVE' });
});

test('the retired query operation is no longer routed', async () => {
  const { call } = await routed();
  assert.deepEqual(await call({ operation: 'query' }), { error: 'INVALID_OPERATION' });
});

test('profile-bound requests check instance and protocol before dispatch, and cannot nest bindings', async () => {
  const { f, router, signal } = await routed();
  const binding = { instanceId: f.instanceId, bridgeVersion: 1 };
  assert.deepEqual(
    await router.handle({ operation: 'bridge.hello', ...binding }, signal),
    libraryBridgeIdentity(f.instanceId),
  );
  for (const bridgeVersion of [2, 3, 4, 5]) {
    assert.deepEqual(await router.handle({ operation: 'bridge.hello', ...binding, bridgeVersion }, signal), {
      error: 'INCOMPATIBLE_PROTOCOL',
    });
    assert.deepEqual(
      await router.handle(
        {
          operation: 'bridge.call',
          ...binding,
          bridgeVersion,
          request: { operation: 'pair.request', name: 'IDE' },
        },
        signal,
      ),
      { error: 'INCOMPATIBLE_PROTOCOL' },
    );
  }
  assert.deepEqual(
    await router.handle(
      {
        operation: 'bridge.call',
        ...binding,
        instanceId: 'wrong',
        request: { operation: 'library.read', token: 'secret' },
      },
      signal,
    ),
    { error: 'INSTANCE_MISMATCH' },
  );
  assert.deepEqual(
    await router.handle(
      { operation: 'bridge.call', ...binding, request: { operation: 'bridge.hello', ...binding } },
      signal,
    ),
    { error: 'INVALID_INPUT' },
  );
  assert.equal(f.authority.clients().length, 0);
});

test('router sanitizes even typed exceptions with an unknown code', async () => {
  const { f, router, signal } = await routed();
  f.authority.identity = () => {
    throw new PairingError('PRIVATE_TOKEN_OR_PATH');
  };
  assert.deepEqual(
    await router.handle({ operation: 'bridge.hello', instanceId: f.instanceId, bridgeVersion: 1 }, signal),
    { error: 'INTERNAL_ERROR' },
  );
});

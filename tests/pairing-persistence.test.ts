import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairingFixture, type PairingSnapshot } from './pairing-fixture.js';
import { hostFixture } from './library-fixture.js';

test('the version 1 host refuses an unconfirmed activation and blocks Library reads', async () => {
  const f = hostFixture();
  try {
    await f.host.initialize();
    await f.host.backend.setServiceEnabled(true);
    await f.host.backend.setSources(['zotero-library']);
    await f.host.backend.openPairing();
    const session = await f.host.authority.request('Generated persistence check');
    await f.host.backend.approve(session.sessionId);
    const claim = await f.host.authority.claim(session.sessionId, session.sessionSecret);
    f.pairingStore.save = async () => {
      throw new Error('generated save failure');
    };
    await assert.rejects(f.host.authority.activate(claim.token), /STATE_STORE_UNAVAILABLE/);
    await assert.rejects(
      f.host.gateway.libraryRead.query(
        claim.clientId,
        { kind: 'libraries', limit: 1 },
        new AbortController().signal,
      ),
      /FORBIDDEN/,
    );
    assert.equal(f.host.backend.view().faulted, true);
  } finally {
    await f.host.close();
  }
});

test('a failed claim save never releases a token', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  f.store.save = async () => {
    throw new Error('generated save failure');
  };
  await assert.rejects(
    f.authority.claim(session.sessionId, session.sessionSecret),
    /STATE_STORE_UNAVAILABLE/,
  );
  assert.equal((f.store.value as PairingSnapshot).clients.length, 0);
  assert.equal(f.authority.settings().faulted, true);
  await assert.rejects(f.authority.resume(), /STATE_STORE_UNAVAILABLE/);
});

test('a failed activation save never grants gateway access', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  f.store.save = async () => {
    throw new Error('generated save failure');
  };
  await assert.rejects(f.authority.activate(claim.token), /STATE_STORE_UNAVAILABLE/);
  assert.equal((f.store.value as PairingSnapshot).clients[0]?.state, 'pending');
  assert.throws(() => f.authority.authorize(claim.token), /SERVICE_UNAVAILABLE/);
  await assert.rejects(f.read(claim.clientId), /FORBIDDEN/);
});

test('an unconfirmed policy reduction revokes access and stays faulted', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  await f.authority.activate(claim.token);
  f.store.save = async () => {
    throw new Error('generated save failure');
  };
  const change = f.authority.setPolicy([]);
  await assert.rejects(f.read(claim.clientId), /FORBIDDEN/);
  await assert.rejects(change, /STATE_STORE_UNAVAILABLE/);
  assert.throws(() => f.authority.authorize(claim.token), /SERVICE_UNAVAILABLE/);
  await assert.rejects(f.authority.resume(), /STATE_STORE_UNAVAILABLE/);
});

test('a transient read failure after initialization does not lock out a committed activation', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  f.store.load = async () => {
    throw new Error('private disk detail');
  };
  await f.authority.activate(claim.token);
  assert.equal((f.store.value as PairingSnapshot).clients[0]?.state, 'active');
  assert.equal(f.authority.authorize(claim.token).clientId, claim.clientId);
  await f.read(claim.clientId);
  assert.equal(f.authority.settings().faulted, false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  pairingFixture,
  MemoryPairingStore,
  deferred,
  libraryPairing,
  bindingGateway,
  type PairingSnapshot,
} from './pairing-fixture.js';

test('pairing needs a trusted window, confirmation and full session proof', async () => {
  const f = await pairingFixture();
  await assert.rejects(f.authority.request('IDE'), /PAIRING_CLOSED/);
  await f.authority.openWindow(['zotero-library']);
  const session = await f.authority.request('IDE');
  await assert.rejects(f.authority.claim(session.sessionId, session.sessionSecret), /NOT_APPROVED/);
  await assert.rejects(f.authority.request('same name'), /PAIRING_BUSY/);
  await f.authority.approve(session.sessionId);
  for (const proof of [session.verificationCode, '0'.repeat(64), undefined]) {
    await assert.rejects(f.authority.claim(session.sessionId, proof as string), /UNAUTHENTICATED/);
  }
  assert.throws(
    () => f.authority.sessionStatus(session.sessionId, undefined as unknown as string),
    /UNAUTHENTICATED/,
  );
  const claim = await f.authority.claim(session.sessionId, session.sessionSecret);
  assert.notEqual(claim.token, session.sessionSecret);
  assert.throws(() => f.authority.authorize(claim.token), /NOT_ACTIVE/);
  assert.equal(f.authority.ownStatus(claim.token).state, 'pending');
});

test('concurrent claims deliver a token once and persistence never contains raw secrets', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  const attempts = await Promise.allSettled([
    f.authority.claim(session.sessionId, session.sessionSecret),
    f.authority.claim(session.sessionId, session.sessionSecret),
  ]);
  assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1);
  const success = attempts.find((result) => result.status === 'fulfilled');
  assert.ok(success?.status === 'fulfilled');
  const dump = JSON.stringify(f.store.value);
  assert.equal(dump.includes(success.value.token), false);
  assert.equal(dump.includes(session.sessionSecret), false);
  assert.equal(dump.includes('verificationCode'), false);
  assert.equal(dump.includes('"code"'), false);
  assert.throws(() => f.authority.authorize(success.value.token), /NOT_ACTIVE/);
  await f.authority.activate(success.value.token);
  await f.authority.activate(success.value.token);
  assert.deepEqual(f.authority.authorize(success.value.token).sources, ['zotero-library']);
});

test('approved and pending expiry are independent of the original window', async () => {
  const f = await pairingFixture();
  await f.authority.openWindow(['zotero-library']);
  f.setTime(119_000);
  const session = await f.authority.request('IDE');
  await f.authority.approve(session.sessionId);
  f.setTime(121_000);
  await assert.rejects(f.authority.request('later'), /PAIRING_CLOSED/);
  const claim = await f.authority.claim(session.sessionId, session.sessionSecret);
  f.setTime(claim.expiresAt);
  assert.equal(f.authority.ownStatus(claim.token).state, 'invalid');
  await assert.rejects(f.authority.activate(claim.token), /PAIRING_INVALID/);
  assert.throws(() => f.authority.authorize(claim.token), /NOT_ACTIVE/);
  const next = await pairingFixture(),
    approved = await next.approved();
  next.setTime(120_000);
  await assert.rejects(next.authority.claim(approved.sessionId, approved.sessionSecret), /PAIRING_INVALID/);
});

test('window attempts and status polling are bounded', async () => {
  const f = await pairingFixture();
  await f.authority.openWindow(['zotero-library']);
  for (let index = 0; index < 5; index++) {
    const session = await f.authority.request('IDE');
    assert.equal(f.authority.sessionStatus(session.sessionId, session.sessionSecret).state, 'waiting');
    assert.throws(() => f.authority.sessionStatus(session.sessionId, session.sessionSecret), /RATE_LIMIT/);
    await f.authority.cancel(session.sessionId, session.sessionSecret);
  }
  await assert.rejects(f.authority.request('IDE'), /RATE_LIMIT/);
});

test('policy changes invalidate transient grants and never expand active clients', async () => {
  const f = await pairingFixture(),
    old = await f.approved();
  await f.authority.setPolicy(['zotero-library', 'citation-tracker']);
  await assert.rejects(f.authority.claim(old.sessionId, old.sessionSecret), /PAIRING_INVALID/);
  const { claim } = await f.claim();
  await f.authority.activate(claim.token);
  await f.authority.setPolicy(['zotero-library', 'citation-tracker']);
  const principal = f.authority.authorize(claim.token);
  assert.deepEqual(principal.sources, ['zotero-library']);
  await assert.rejects(f.readTracker(principal.clientId), /FORBIDDEN/);
  await f.authority.closeWindow();
  assert.equal(f.authority.ownStatus(claim.token).state, 'active');
});

test('pending records become invalid on restart while active clients survive', async () => {
  const f = await pairingFixture(),
    pending = await f.claim();
  await f.authority.close();
  const restarted = f.createAuthority();
  await restarted.initialize();
  assert.equal(restarted.ownStatus(pending.claim.token).state, 'invalid');
  await assert.rejects(restarted.activate(pending.claim.token), /PAIRING_INVALID/);
  await restarted.openWindow(['zotero-library']);
  const session = await restarted.request('IDE');
  await restarted.approve(session.sessionId);
  const claim = await restarted.claim(session.sessionId, session.sessionSecret);
  await restarted.activate(claim.token);
  await restarted.close();
  const active = f.createAuthority();
  await active.initialize();
  assert.equal(active.authorize(claim.token).clientId, claim.clientId);
});

test('claim commit failure never delivers a token and requires reload before resume', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  f.store.fault = (next) => (next.clients.some((client) => client.state === 'pending') ? 'after' : undefined);
  await assert.rejects(
    f.authority.claim(session.sessionId, session.sessionSecret),
    /STATE_STORE_UNAVAILABLE/,
  );
  await assert.rejects(f.authority.resume(), /STATE_STORE_UNAVAILABLE/);
  f.store.fault = undefined;
  await f.authority.close();
  const restarted = f.createAuthority();
  await restarted.initialize();
  assert.equal((f.store.value as PairingSnapshot).clients[0]?.state, 'invalid');
});

test('closing during an outstanding claim blocks its late result', async () => {
  const f = await pairingFixture(),
    session = await f.approved(),
    entered = deferred(),
    release = deferred();
  f.store.beforeSave = async (next) => {
    if (next.clients.length) {
      entered.resolve();
      await release.promise;
    }
  };
  const claiming = f.authority.claim(session.sessionId, session.sessionSecret);
  await entered.promise;
  const closed = f.authority.close();
  release.resolve();
  await assert.rejects(claiming, /SERVICE_UNAVAILABLE/);
  await closed;
  const restarted = f.createAuthority();
  await restarted.initialize();
  assert.equal((f.store.value as PairingSnapshot).clients[0]?.state, 'invalid');
});

test('revocation cancels gateway reads immediately even if saving revocation fails', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  await f.authority.activate(claim.token);
  const entered = deferred(),
    release = deferred();
  f.library.block(async () => {
    entered.resolve();
    await release.promise;
  });
  const principal = f.authority.authorize(claim.token);
  const result = f.readItem(principal.clientId);
  await entered.promise;
  f.store.fault = () => 'before';
  const revoked = f.authority.revoke(claim.clientId);
  assert.throws(() => f.authority.authorize(claim.token), /NOT_ACTIVE/);
  await assert.rejects(result, /FORBIDDEN/);
  await assert.rejects(revoked, /STATE_STORE_UNAVAILABLE/);
  assert.throws(() => f.authority.authorize(claim.token), /SERVICE_UNAVAILABLE/);
  await assert.rejects(f.authority.resume(), /STATE_STORE_UNAVAILABLE/);
  release.resolve();
  f.library.block();
});

test('pausing keeps active authorization but cancels unactivated pairing', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  await f.authority.activate(claim.token);
  await f.authority.pause();
  assert.throws(() => f.authority.authorize(claim.token), /SERVICE_UNAVAILABLE/);
  await f.authority.resume();
  assert.equal(f.authority.ownStatus(claim.token).state, 'active');
  const session = await f.approved();
  await f.authority.closeWindow();
  await assert.rejects(f.authority.claim(session.sessionId, session.sessionSecret), /PAIRING_INVALID/);
  assert.equal(f.authority.ownStatus(claim.token).state, 'active');
});

test('corrupt, foreign-instance and future state files never become an empty valid store', async () => {
  for (const value of [
    { schemaVersion: 99 },
    {
      schemaVersion: 4,
      instanceId: randomUUID(),
      policyRevision: 1,
      sources: ['citation-tracker'],
      clients: [],
    },
  ]) {
    const store = new MemoryPairingStore();
    store.value = value;
    const authority = libraryPairing(randomUUID(), store, bindingGateway(() => undefined).gateway);
    await assert.rejects(authority.initialize(), /INVALID_STATE_STORE/);
    assert.deepEqual(store.value, value);
    assert.throws(() => authority.authorize('a'.repeat(64)), /SERVICE_UNAVAILABLE/);
  }
});

test('trusted settings remain inspectable while paused without exposing secrets or mutable state', async () => {
  const f = await pairingFixture(),
    { session, claim } = await f.claim();
  await f.authority.activate(claim.token);
  const view = f.authority.settings(),
    text = JSON.stringify(view);
  assert.equal(text.includes(claim.token), false);
  assert.equal(text.includes(session.sessionSecret), false);
  assert.equal(text.includes('tokenHash'), false);
  assert.equal(text.includes('proofHash'), false);
  view.sources.length = 0;
  view.clients[0]!.sources.length = 0;
  assert.deepEqual(f.authority.settings().sources, ['zotero-library']);
  await f.authority.pause();
  assert.equal(f.authority.settings().running, false);
  assert.equal(f.authority.settings().clients[0]?.state, 'active');
  await f.authority.revoke(claim.clientId);
  assert.equal(f.authority.settings().clients[0]?.state, 'revoked');
  await f.authority.resume();
  assert.throws(() => f.authority.authorize(claim.token), /NOT_ACTIVE/);
});

test('a trusted dialog rejection or approval cannot apply to a replacement session', async () => {
  const f = await pairingFixture();
  await f.authority.openWindow(['zotero-library']);
  const first = await f.authority.request('first'),
    shown = f.authority.pendingConfirmation()!;
  await f.authority.reject(shown.sessionId);
  assert.equal(f.authority.pendingConfirmation(), undefined);
  const second = await f.authority.request('second');
  assert.throws(() => f.authority.reject(first.sessionId), /PAIRING_INVALID/);
  await assert.rejects(f.authority.approve(first.sessionId), /PAIRING_INVALID/);
  assert.equal(f.authority.pendingConfirmation()?.sessionId, second.sessionId);
  await f.authority.setPolicy(['zotero-library', 'citation-tracker']);
  await assert.rejects(f.authority.approve(second.sessionId), /PAIRING_INVALID/);
});

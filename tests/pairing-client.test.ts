import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PairingClient, type ClientProfile, type PairingTransport } from '../src/pairing-client.js';
import { pairingFixture, deferred, MemoryProfileStore } from './pairing-fixture.js';

test('client persists a verified credential and pending profile before activating', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  let activated = false;
  const client = new PairingClient(
    f.instanceId,
    {
      claim: (...args) => f.authority.claim(...args),
      cancel: (...args) => f.authority.cancel(...args),
      ownStatus: (token) => f.authority.ownStatus(token),
      activate: async (token) => {
        const profile = f.profiles.value as ClientProfile;
        assert.equal(profile.state, 'pending');
        assert.equal(await f.credentials.get(profile.credentialRef), token);
        assert.throws(() => f.authority.authorize(token), /NOT_ACTIVE/);
        activated = true;
        return f.authority.activate(token);
      },
    },
    f.credentials,
    f.profiles,
  );
  const profile = await client.complete(session);
  assert.equal(activated, true);
  assert.equal(profile.state, 'active');
  const token = (await f.credentials.get(profile.credentialRef))!;
  assert.equal(f.authority.authorize(token).clientId, profile.clientId);
  assert.equal(JSON.stringify(f.profiles.value).includes(token), false);
});

test('lost claim delivery cancels pending authorization without asking for the token again', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  let claims = 0;
  const transport: PairingTransport = {
    claim: async (...args) => {
      claims++;
      await f.authority.claim(...args);
      throw new Error('lost delivery');
    },
    cancel: (...args) => f.authority.cancel(...args),
    activate: (token) => f.authority.activate(token),
    ownStatus: (token) => f.authority.ownStatus(token),
  };
  await assert.rejects(
    new PairingClient(f.instanceId, transport, f.credentials, f.profiles).complete(session),
    /PAIRING_RESTART_REQUIRED/,
  );
  assert.equal(claims, 1);
  assert.equal(f.credentials.values.size, 0);
  assert.equal(f.profiles.value, undefined);
  assert.equal((f.store.value as { clients: { state: string }[] }).clients[0]?.state, 'invalid');
});

test('credential write, readback and pending-profile failures cancel without activation', async () => {
  for (const fault of ['write', 'readback', 'profile']) {
    const f = await pairingFixture(),
      session = await f.approved();
    const put = f.credentials.put.bind(f.credentials);
    f.credentials.put = async (ref, value) => {
      await put(ref, fault === 'readback' ? '0'.repeat(64) : value);
      if (fault === 'write') throw new Error('uncertain write');
    };
    f.profiles.beforeSave = async (profile) => {
      if (fault === 'profile' && profile.state === 'pending') throw new Error('disk full');
    };
    await assert.rejects(f.client.complete(session), /CLIENT_SETUP_FAILED/);
    assert.equal(f.credentials.values.size, 0);
    assert.equal(
      (f.profiles.value as ClientProfile | undefined)?.state,
      fault === 'profile' ? 'invalid' : undefined,
    );
    assert.equal((f.store.value as { clients: { state: string }[] }).clients[0]?.state, 'invalid');
    if (fault !== 'profile') {
      f.credentials.put = put;
      assert.equal((await f.client.complete(await f.approved())).state, 'active');
    }
  }
});

test('a credential-reference collision is neither overwritten nor deleted', async () => {
  const f = await pairingFixture(),
    session = await f.approved(),
    ref = `c-${session.clientId.replace(/-/g, '')}`;
  f.credentials.values.set(ref, '1'.repeat(64));
  await assert.rejects(f.client.complete(session), /CLIENT_SETUP_FAILED/);
  assert.equal(f.credentials.values.get(ref), '1'.repeat(64));
  assert.equal(f.profiles.value, undefined);
});

test('cleanup failure is explicit and invalid profile recovery retries credential deletion', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  const remove = f.credentials.remove.bind(f.credentials);
  f.profiles.beforeSave = async (profile) => {
    if (profile.state === 'pending') throw new Error('disk full');
  };
  f.credentials.remove = async () => {
    throw new Error('locked store');
  };
  await assert.rejects(f.client.complete(session), /CLIENT_CLEANUP_REQUIRED/);
  assert.equal((f.profiles.value as ClientProfile).state, 'invalid');
  assert.equal(f.credentials.values.size, 1);
  f.credentials.remove = remove;
  await assert.rejects(f.client.recover(), /PAIRING_RESTART_REQUIRED/);
  assert.equal(f.credentials.values.size, 0);
});

test('lost activation reply recovers active status without reissuing or deleting credentials', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  let activations = 0;
  const transport: PairingTransport = {
    claim: (...args) => f.authority.claim(...args),
    cancel: (...args) => f.authority.cancel(...args),
    ownStatus: (token) => f.authority.ownStatus(token),
    activate: async (token) => {
      activations++;
      await f.authority.activate(token);
      throw new Error('reply lost');
    },
  };
  const client = new PairingClient(f.instanceId, transport, f.credentials, f.profiles);
  await assert.rejects(client.complete(session), /ACTIVATION_UNCERTAIN/);
  assert.equal((f.profiles.value as ClientProfile).state, 'pending');
  assert.equal(f.credentials.values.size, 1);
  const active = await client.recover();
  assert.equal(active.state, 'active');
  assert.equal(activations, 1);
});

test('activation not received can be retried with the saved pending credential', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  let offline = true;
  const transport: PairingTransport = {
    claim: (...args) => f.authority.claim(...args),
    cancel: (...args) => f.authority.cancel(...args),
    ownStatus: (token) => f.authority.ownStatus(token),
    activate: (token) => {
      if (offline) return Promise.reject(new Error('offline'));
      return f.authority.activate(token);
    },
  };
  const client = new PairingClient(f.instanceId, transport, f.credentials, f.profiles);
  await assert.rejects(client.complete(session), /ACTIVATION_UNCERTAIN/);
  offline = false;
  assert.equal((await client.recover()).state, 'active');
});

test('active-profile save failure retains pending profile for status recovery', async () => {
  const f = await pairingFixture(),
    session = await f.approved();
  f.profiles.beforeSave = async (profile) => {
    if (profile.state === 'active') throw new Error('disk full');
  };
  await assert.rejects(f.client.complete(session), /ACTIVATION_UNCERTAIN/);
  assert.equal((f.profiles.value as ClientProfile).state, 'pending');
  assert.equal(f.credentials.values.size, 1);
  f.profiles.beforeSave = undefined;
  assert.equal((await f.client.recover()).state, 'active');
});

test('uncertain activation persistence is resolved by reload, without discarding a possibly active credential', async () => {
  for (const fault of ['before', 'after'] as const) {
    const f = await pairingFixture(),
      session = await f.approved();
    f.store.fault = (next) => (next.clients.some((client) => client.state === 'active') ? fault : undefined);
    await assert.rejects(f.client.complete(session), /ACTIVATION_UNCERTAIN/);
    assert.equal((f.profiles.value as ClientProfile).state, 'pending');
    assert.equal(f.credentials.values.size, 1);
    await assert.rejects(f.authority.resume(), /STATE_STORE_UNAVAILABLE/);
    await assert.rejects(f.client.recover(), /ACTIVATION_UNCERTAIN/);
    assert.equal(f.credentials.values.size, 1);
    f.store.fault = undefined;
    await f.authority.close();
    const authority = f.createAuthority();
    await authority.initialize();
    const recovering = new PairingClient(f.instanceId, authority, f.credentials, f.profiles);
    if (fault === 'before') {
      await assert.rejects(recovering.recover(), /PAIRING_RESTART_REQUIRED/);
      assert.equal(f.credentials.values.size, 0);
    } else {
      assert.equal((await recovering.recover()).state, 'active');
      assert.equal(f.credentials.values.size, 1);
    }
  }
});

test('recovery during transport failure or identity mismatch preserves local evidence', async () => {
  for (const fault of ['offline', 'identity']) {
    const f = await pairingFixture(),
      session = await f.approved(),
      profile = await f.client.complete(session);
    const transport: PairingTransport = {
      claim: (...args) => f.authority.claim(...args),
      cancel: (...args) => f.authority.cancel(...args),
      activate: (token) => f.authority.activate(token),
      ownStatus: (token) => {
        if (fault === 'offline') throw new Error('offline');
        return { ...f.authority.ownStatus(token), instanceId: randomUUID() };
      },
    };
    await assert.rejects(
      new PairingClient(f.instanceId, transport, f.credentials, f.profiles).recover(),
      /ACTIVATION_UNCERTAIN/,
    );
    assert.deepEqual(f.profiles.value, profile);
    assert.equal(f.credentials.values.size, 1);
  }
});

test('revoked, expired or restart-invalid pending clients discard only their saved credential', async () => {
  for (const fault of ['revoked', 'expired', 'restart']) {
    const f = await pairingFixture(),
      session = await f.approved();
    const transport: PairingTransport = {
      claim: (...args) => f.authority.claim(...args),
      cancel: (...args) => f.authority.cancel(...args),
      ownStatus: (token) => f.authority.ownStatus(token),
      activate: async () => {
        throw new Error('offline before activation');
      },
    };
    const client = new PairingClient(f.instanceId, transport, f.credentials, f.profiles);
    await assert.rejects(client.complete(session), /ACTIVATION_UNCERTAIN/);
    if (fault === 'revoked') await f.authority.revoke(session.clientId);
    if (fault === 'expired') f.setTime(120_000);
    let recovering = client;
    if (fault === 'restart') {
      await f.authority.close();
      const authority = f.createAuthority();
      await authority.initialize();
      recovering = new PairingClient(f.instanceId, authority, f.credentials, f.profiles);
    }
    await assert.rejects(recovering.recover(), /PAIRING_RESTART_REQUIRED/);
    assert.equal(f.credentials.values.size, 0);
    assert.equal((f.profiles.value as ClientProfile).state, 'invalid');
  }
});

test('invalid or foreign profiles are preserved, and missing credentials require pairing again', async () => {
  const f = await pairingFixture(),
    session = await f.approved(),
    profile = await f.client.complete(session);
  for (const invalid of [
    { ...profile, schemaVersion: 99 },
    { ...profile, instanceId: randomUUID() },
    { ...profile, credentialRef: 'c-' + '0'.repeat(32) },
  ]) {
    f.profiles.value = invalid;
    await assert.rejects(f.client.recover(), {
      message: invalid.schemaVersion === 99 ? 'RE_PAIR_REQUIRED' : 'INVALID_PROFILE',
    });
    assert.deepEqual(f.profiles.value, invalid);
  }
  f.profiles.value = profile;
  f.credentials.values.clear();
  await assert.rejects(f.client.recover(), /PAIRING_RESTART_REQUIRED/);
  assert.equal((f.profiles.value as ClientProfile).state, 'invalid');
});

test('one client setup cannot interleave with another setup or recovery', async () => {
  const f = await pairingFixture(),
    session = await f.approved(),
    entered = deferred(),
    release = deferred();
  f.profiles.beforeSave = async (profile) => {
    if (profile.state === 'pending') {
      entered.resolve();
      await release.promise;
    }
  };
  const completing = f.client.complete(session);
  await entered.promise;
  await assert.rejects(f.client.complete(session), /CLIENT_BUSY/);
  await assert.rejects(f.client.recover(), /CLIENT_BUSY/);
  release.resolve();
  await completing;
});

test('explicit reset requires invalid status and absent credential, then allows a new independently approved pairing', async () => {
  const f = await pairingFixture(),
    first = await f.approved(),
    profile = await f.client.complete(first);
  await assert.rejects(f.client.resetInvalid(), /INVALID_PROFILE/);
  f.profiles.value = { ...profile, state: 'invalid' };
  await assert.rejects(f.client.resetInvalid(), /CLIENT_CLEANUP_REQUIRED/);
  assert.equal(f.credentials.values.size, 1);
  await f.authority.revoke(profile.clientId);
  await assert.rejects(f.client.recover(), /PAIRING_RESTART_REQUIRED/);
  await f.client.resetInvalid();
  assert.equal(f.profiles.value, undefined);
  assert.equal(f.profiles.archived.length, 1);
  const second = await f.approved(),
    paired = await f.client.complete(second);
  assert.notEqual(paired.clientId, profile.clientId);
  assert.equal(paired.state, 'active');
  assert.equal(f.profiles.archived[0]?.state, 'invalid');
});

test('replacing a revoked credential needs new approval, preserves other clients and never reactivates the old token', async () => {
  const f = await pairingFixture(),
    first = await f.approved(),
    oldProfile = await f.client.complete(first);
  const oldToken = (await f.credentials.get(oldProfile.credentialRef))!;
  const otherProfiles = new MemoryProfileStore(),
    other = new PairingClient(f.instanceId, f.authority, f.credentials, otherProfiles);
  const otherSession = await f.approved(),
    otherProfile = await other.complete(otherSession);
  const otherToken = (await f.credentials.get(otherProfile.credentialRef))!;
  await f.authority.revoke(oldProfile.clientId);
  assert.equal(f.authority.ownStatus(oldToken).state, 'revoked');
  assert.throws(() => f.authority.authorize(oldToken), /NOT_ACTIVE/);
  await assert.rejects(f.client.recover(), /PAIRING_RESTART_REQUIRED/);
  await f.client.resetInvalid();
  await f.authority.openWindow(['zotero-library']);
  const waiting = await f.authority.request('replacement');
  await assert.rejects(f.authority.claim(waiting.sessionId, waiting.sessionSecret), /NOT_APPROVED/);
  await f.authority.approve(waiting.sessionId);
  // Failed storage of the replacement must not restore the revoked connection.
  const put = f.credentials.put.bind(f.credentials);
  f.credentials.put = async () => {
    throw new Error('storage unavailable');
  };
  await assert.rejects(f.client.complete(waiting), /CLIENT_SETUP_FAILED/);
  f.credentials.put = put;
  assert.equal(f.authority.ownStatus(oldToken).state, 'revoked');
  assert.equal(f.authority.authorize(otherToken).clientId, otherProfile.clientId);
  assert.equal(f.profiles.value, undefined);
  const approved = await f.approved(),
    replacement = await f.client.complete(approved);
  const freshToken = (await f.credentials.get(replacement.credentialRef))!;
  assert.notEqual(freshToken, oldToken);
  assert.notEqual(replacement.clientId, oldProfile.clientId);
  assert.deepEqual(f.authority.authorize(freshToken).sources, ['zotero-library']);
  await assert.rejects(f.readTracker(replacement.clientId), /FORBIDDEN/);
  assert.throws(() => f.authority.authorize(oldToken), /NOT_ACTIVE/);
  assert.equal(f.authority.authorize(otherToken).clientId, otherProfile.clientId);
  await f.authority.close();
  f.library.close();
});

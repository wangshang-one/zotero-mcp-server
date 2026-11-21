import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateLibraryPairingSnapshot } from '../shared/library-read-pairing.sys.mjs';
import { libraryBinding, libraryOwner, type LibraryBinding } from '../shared/library-read-contract.sys.mjs';
import { pairingFixture, MemoryPairingStore, libraryPairing, bindingGateway } from './pairing-fixture.js';
import { libraryFixture, runtime } from './library-fixture.js';
import { Gateway } from '../shared/gateway-core.sys.mjs';

const signal = () => new AbortController().signal;
const original = libraryBinding({ libraries: [1], notes: false, text: false }, [
  { libraryID: 1, type: 'user', groupID: null },
]);
/** Restart the saved authority on a fresh generated Library gateway. */
async function restart(
  f: Awaited<ReturnType<typeof pairingFixture>>,
  prepare: (library: ReturnType<typeof libraryFixture>) => void = (library) =>
    library.gateway.libraryRead.setPolicy(true, library.scope),
) {
  await f.authority.close();
  f.library.close();
  const library = libraryFixture();
  prepare(library);
  const authority = libraryPairing(f.instanceId, f.store, library.gateway);
  await authority.initialize();
  return {
    library,
    authority,
    close: async () => {
      await authority.close();
      library.close();
    },
  };
}

test('approved source bindings are persisted without credentials and restored after a restart', async () => {
  const f = await pairingFixture(),
    { session, claim } = await f.claim();
  await f.authority.activate(claim.token);
  const before = JSON.stringify(f.store.value),
    saved = validateLibraryPairingSnapshot(f.store.value, f.instanceId);
  assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.clients[0]?.bindings[0]?.owner, libraryOwner);
  assert.equal(before.includes(claim.token), false);
  assert.equal(before.includes(session.sessionSecret), false);
  const restarted = await restart(f);
  try {
    const principal = restarted.authority.authorize(claim.token);
    assert.equal(
      (
        await restarted.library.gateway.libraryRead.query(
          principal.clientId,
          { kind: 'libraries', limit: 2 },
          signal(),
        )
      ).data.state,
      'page',
    );
    assert.equal(JSON.stringify(f.store.value), before);
  } finally {
    await restarted.close();
  }
});

test('a restored grant keeps its frozen Library scope when the current scope is wider', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  await f.authority.activate(claim.token);
  const before = JSON.stringify(f.store.value);
  const restarted = await restart(f, (library) =>
    library.gateway.libraryRead.setPolicy(true, { libraries: [1, 2], notes: true, text: true }),
  );
  try {
    const principal = restarted.authority.authorize(claim.token),
      gateway = restarted.library.gateway.libraryRead;
    assert.equal(restarted.authority.ownStatus(claim.token).state, 'active');
    await assert.rejects(
      gateway.query(principal.clientId, { kind: 'items', libraryID: 2, limit: 2 }, signal()),
      /FORBIDDEN/,
    );
    await assert.rejects(
      gateway.query(
        principal.clientId,
        { kind: 'children', item: { libraryID: 1, key: 'I0000001' }, content: 'notes', limit: 2 },
        signal(),
      ),
      /FORBIDDEN/,
    );
    assert.equal(
      (await gateway.query(principal.clientId, { kind: 'items', libraryID: 1, limit: 2 }, signal())).data
        .state,
      'page',
    );
    assert.equal(JSON.stringify(f.store.value), before);
  } finally {
    await restarted.close();
  }
});

test('missing source on restart preserves its frozen grant and late registration restores only that source', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  await f.authority.activate(claim.token);
  const before = JSON.stringify(f.store.value);
  await f.authority.close();
  f.library.close();
  // The Library source has not registered yet; the consented scope and identity pins are already known.
  const gateway = new Gateway(runtime, { timeoutMs: 1000, maxResultBytes: 256 * 1024 }, () => f.instanceId);
  gateway.libraryRead.setPolicy(true, original.scope, original.identities);
  const authority = libraryPairing(f.instanceId, f.store, gateway),
    late = libraryFixture();
  try {
    await authority.initialize();
    const principal = authority.authorize(claim.token);
    await assert.rejects(
      gateway.libraryRead.query(principal.clientId, { kind: 'libraries', limit: 2 }, signal()),
      /PROVIDER_UNAVAILABLE/,
    );
    gateway.libraryRead.register(late.source);
    assert.equal(
      (await gateway.libraryRead.query(principal.clientId, { kind: 'libraries', limit: 2 }, signal())).data
        .state,
      'page',
    );
    await assert.rejects(
      gateway.trackerRead.query(principal.clientId, { kind: 'records', limit: 2 }, signal()),
      /FORBIDDEN/,
    );
    assert.equal(JSON.stringify(f.store.value), before);
  } finally {
    await authority.close();
    gateway.close();
    late.close();
  }
});

test('binding changes invalidate request, approval, claim and activation without signing a new source identity', async () => {
  for (const stage of ['request', 'approve', 'claim', 'activate'])
    for (const fault of ['owner', 'capability', 'contract', 'scope']) {
      let current: unknown = original;
      const authority = libraryPairing(
        randomUUID(),
        new MemoryPairingStore(),
        bindingGateway(() => current as LibraryBinding).gateway,
      );
      try {
        await authority.initialize();
        await authority.setPolicy(['zotero-library']);
        await authority.openWindow(['zotero-library']);
        let session: Awaited<ReturnType<typeof authority.request>> | undefined,
          claim: Awaited<ReturnType<typeof authority.claim>> | undefined;
        if (stage !== 'request') session = await authority.request('IDE');
        if (stage === 'claim' || stage === 'activate') await authority.approve(session!.sessionId);
        if (stage === 'activate') claim = await authority.claim(session!.sessionId, session!.sessionSecret);
        current =
          fault === 'owner'
            ? { ...original, owner: 'different-owner' }
            : fault === 'contract'
              ? { ...original, contractVersion: 2 }
              : fault === 'scope'
                ? libraryBinding({ ...original.scope, notes: true }, original.identities)
                : { ...original, capabilities: ['library.metadata.read'] };
        const action =
          stage === 'request'
            ? () => authority.request('IDE')
            : stage === 'approve'
              ? () => authority.approve(session!.sessionId)
              : stage === 'claim'
                ? () => authority.claim(session!.sessionId, session!.sessionSecret)
                : () => authority.activate(claim!.token);
        await assert.rejects(action(), /PAIRING_INVALID/);
        if (claim) assert.throws(() => authority.authorize(claim!.token), /NOT_ACTIVE/);
      } finally {
        await authority.close();
      }
    }
});

test('source must have a reviewed binding before opening a fresh pairing window', async () => {
  const authority = libraryPairing(
    randomUUID(),
    new MemoryPairingStore(),
    bindingGateway(() => undefined).gateway,
  );
  try {
    await authority.initialize();
    await authority.setPolicy(['zotero-library', 'citation-tracker']);
    await assert.rejects(authority.openWindow(['zotero-library']), /PROVIDER_UNAVAILABLE/);
    await assert.rejects(authority.openWindow(['citation-tracker']), /PROVIDER_UNAVAILABLE/);
  } finally {
    await authority.close();
  }
});

test('old, incomplete, foreign and unreviewed binding snapshots fail without being repaired or overwritten', async () => {
  const f = await pairingFixture(),
    { claim } = await f.claim();
  await f.authority.activate(claim.token);
  await f.authority.close();
  f.library.close();
  const good = validateLibraryPairingSnapshot(f.store.value, f.instanceId);
  const cases = [
    { ...good, schemaVersion: 4 },
    { ...good, clients: good.clients.map(({ bindings: _bindings, ...client }) => client) },
    { ...good, clients: good.clients.map((client) => ({ ...client, bindings: [] })) },
    {
      ...good,
      clients: good.clients.map((client) => ({
        ...client,
        bindings: [{ ...client.bindings[0], providerId: 'citation-tracker' }],
      })),
    },
    {
      ...good,
      clients: good.clients.map((client) => ({
        ...client,
        bindings: [{ ...client.bindings[0], capabilities: ['library.metadata.read'] }],
      })),
    },
    {
      ...good,
      clients: good.clients.map((client) => ({
        ...client,
        bindings: [{ ...client.bindings[0], extra: true }],
      })),
    },
    { ...good, clients: good.clients.map((client) => ({ ...client, sources: ['synthetic.alpha'] })) },
  ];
  for (const value of cases) {
    const store = new MemoryPairingStore();
    store.value = structuredClone(value);
    const before = JSON.stringify(store.value);
    const authority = libraryPairing(f.instanceId, store, bindingGateway(() => original).gateway);
    try {
      await assert.rejects(
        authority.initialize(),
        value.schemaVersion === 4 ? /RE_PAIR_REQUIRED/ : /INVALID_STATE_STORE/,
      );
      assert.equal(JSON.stringify(store.value), before);
    } finally {
      await authority.close();
    }
  }
});

test('bound grants are copied, checked before provider access and never become unbound on invalid input', async () => {
  const f = libraryFixture();
  f.gateway.libraryRead.setPolicy(true, f.scope);
  try {
    const binding = structuredClone(f.gateway.libraryRead.getBinding()!) as LibraryBinding;
    f.gateway.libraryRead.grant('client', binding);
    (binding as { owner: string }).owner = 'wrong-owner';
    const items = () =>
      f.gateway.libraryRead.query('client', { kind: 'items', libraryID: 1, limit: 2 }, signal());
    assert.equal((await items()).data.state, 'page');
    assert.throws(() => f.gateway.libraryRead.grant('client', binding), /INVALID_PROVIDER/);
    assert.throws(() => f.gateway.libraryRead.grant('client', undefined), /INVALID_PROVIDER/);
    assert.equal((await items()).data.state, 'page');
    f.gateway.libraryRead.grant(
      'client',
      libraryBinding(f.scope, [{ libraryID: 1, type: 'group', groupID: 100 }]),
    );
    await assert.rejects(items(), /FORBIDDEN/);
  } finally {
    f.close();
  }
});

test('claim commit delayed across an owner change never delivers a credential', async () => {
  const store = new MemoryPairingStore(),
    instanceId = randomUUID();
  let current: unknown = original;
  const create = () =>
    libraryPairing(instanceId, store, bindingGateway(() => current as LibraryBinding).gateway);
  const authority = create();
  try {
    await authority.initialize();
    await authority.setPolicy(['zotero-library']);
    await authority.openWindow(['zotero-library']);
    const session = await authority.request('IDE');
    await authority.approve(session.sessionId);
    store.beforeSave = async (snapshot) => {
      if (snapshot.clients.some((client) => client.state === 'pending'))
        current = { ...original, owner: 'different-owner' };
    };
    await assert.rejects(authority.claim(session.sessionId, session.sessionSecret), /PAIRING_INVALID/);
    const saved = validateLibraryPairingSnapshot(store.value, authority.identity().instanceId);
    assert.equal(saved.clients[0]?.state, 'invalid');
    assert.equal(saved.clients[0]?.bindings[0]?.owner, libraryOwner);
    current = original;
    await authority.close();
    const restored = create();
    try {
      await restored.initialize();
      assert.equal(restored.clients()[0]?.state, 'invalid');
    } finally {
      await restored.close();
    }
  } finally {
    await authority.close();
  }
});

test('a source lost while activation is being persisted never activates the client', async () => {
  const store = new MemoryPairingStore(),
    instanceId = randomUUID();
  let current: unknown = original;
  const { gateway, grants } = bindingGateway(() => current as LibraryBinding);
  const authority = libraryPairing(instanceId, store, gateway);
  try {
    await authority.initialize();
    await authority.setPolicy(['zotero-library']);
    await authority.openWindow(['zotero-library']);
    const session = await authority.request('IDE');
    await authority.approve(session.sessionId);
    const claim = await authority.claim(session.sessionId, session.sessionSecret);
    store.beforeSave = async (snapshot) => {
      if (snapshot.clients.some((client) => client.state === 'active')) current = undefined;
    };
    await assert.rejects(authority.activate(claim.token), /PAIRING_INVALID/);
    assert.equal(validateLibraryPairingSnapshot(store.value, instanceId).clients[0]?.state, 'invalid');
    assert.throws(() => authority.authorize(claim.token), /NOT_ACTIVE/);
    assert.deepEqual(
      grants.filter((grant) => grant.client === claim.clientId),
      [],
    );
    store.beforeSave = undefined;
    current = original;
    await authority.close();
    const restored = libraryPairing(instanceId, store, gateway);
    try {
      await restored.initialize();
      assert.equal(restored.clients()[0]?.state, 'invalid');
    } finally {
      await restored.close();
    }
  } finally {
    await authority.close();
  }
});

import { randomUUID, randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import {
  LibraryPairingAuthority,
  type ReadSource,
  type ReadBinding,
} from '../shared/library-read-pairing.sys.mjs';
import type { BoundPairingStore, BoundSnapshot, PairingRuntime } from '../shared/pairing-core.sys.mjs';
import type { Gateway } from '../shared/gateway-core.sys.mjs';
import {
  PairingClient,
  type ClientProfile,
  type ClientCredentials,
  type ClientProfileStore,
} from '../src/pairing-client.js';
import { libraryFixture } from './library-fixture.js';

/** Product schema 5 authority snapshot (Library and Tracker read sources). */
export type PairingSnapshot = BoundSnapshot<ReadSource, ReadBinding, 5>;
export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export class MemoryPairingStore implements BoundPairingStore<ReadSource, ReadBinding, 5> {
  value: unknown;
  fault?: (next: PairingSnapshot) => 'before' | 'after' | undefined;
  beforeSave?: (next: PairingSnapshot) => Promise<void>;
  async load() {
    return structuredClone(this.value);
  }
  async save(next: PairingSnapshot) {
    const fault = this.fault?.(next);
    if (fault === 'before') throw new Error('private state store detail');
    await this.beforeSave?.(next);
    this.value = structuredClone(next);
    if (fault === 'after') throw new Error('reply lost after state commit');
  }
}
export class MemoryProfileStore implements ClientProfileStore {
  value: unknown;
  archived: ClientProfile[] = [];
  beforeSave?: (next: ClientProfile) => Promise<void>;
  async load() {
    return structuredClone(this.value);
  }
  async save(next: ClientProfile) {
    await this.beforeSave?.(next);
    this.value = structuredClone(next);
  }
  async resetInvalid(expected: ClientProfile) {
    if (expected.state !== 'invalid' || JSON.stringify(this.value) !== JSON.stringify(expected))
      throw new Error('Invalid reset');
    this.archived.push(structuredClone(expected));
    this.value = undefined;
  }
}
export class MemoryCredentials implements ClientCredentials {
  values = new Map<string, string>();
  async put(reference: string, value: string) {
    this.values.set(reference, value);
  }
  async get(reference: string) {
    return this.values.get(reference);
  }
  async remove(reference: string) {
    return this.values.delete(reference);
  }
}
export function testPairingRuntime(now: () => number = Date.now): PairingRuntime {
  return {
    now,
    id: randomUUID,
    secret: () => randomBytes(32).toString('hex'),
    code: () => randomInt(1_000_000).toString().padStart(6, '0'),
    hash: (value) => createHash('sha256').update(value).digest('hex'),
    equal: (first, second) =>
      first.length === second.length &&
      timingSafeEqual(Buffer.from(first, 'hex'), Buffer.from(second, 'hex')),
  };
}
/** Gateway stand-in whose bindings the test controls; grants are recorded, never served. */
export function bindingGateway(resolve: (source: ReadSource) => unknown) {
  const grants: { client: string; binding: unknown }[] = [];
  const gateway = {
    revokeClient() {},
    libraryRead: {
      getBinding: () => resolve('zotero-library'),
      grant(client: string, binding: unknown) {
        grants.push({ client, binding });
      },
      revoke() {},
    },
    trackerRead: {
      getBinding: () => resolve('citation-tracker'),
      grant(client: string, binding: unknown) {
        grants.push({ client, binding });
      },
      revoke() {},
    },
  };
  return { gateway: gateway as unknown as Gateway, grants };
}
export function libraryPairing(
  instanceId: string,
  store: BoundPairingStore<ReadSource, ReadBinding, 5>,
  gateway: Gateway,
  now: () => number = Date.now,
) {
  return new LibraryPairingAuthority(instanceId, testPairingRuntime(now), store, gateway);
}
/** Live schema 5 authority over a generated Library source, with the Library source enabled. */
export async function pairingFixture() {
  let now = 0;
  const instanceId = randomUUID(),
    store = new MemoryPairingStore(),
    profiles = new MemoryProfileStore(),
    credentials = new MemoryCredentials();
  const library = libraryFixture(),
    gateway = library.gateway;
  gateway.libraryRead.setPolicy(true, library.scope);
  const createAuthority = () => libraryPairing(instanceId, store, gateway, () => now);
  const authority = createAuthority();
  await authority.initialize();
  await authority.setPolicy(['zotero-library']);
  const client = new PairingClient(instanceId, authority, credentials, profiles, 'library-read-v5');
  const approved = async () => {
    await authority.openWindow(['zotero-library']);
    const session = await authority.request('IDE');
    await authority.approve(session.sessionId);
    return session;
  };
  const claim = async () => {
    const session = await approved();
    return { session, claim: await authority.claim(session.sessionId, session.sessionSecret) };
  };
  const read = (clientId: string, signal = new AbortController().signal) =>
    gateway.libraryRead.query(clientId, { kind: 'libraries', limit: 2 }, signal);
  /** A detail read reaches the source item loader, so a test can hold it open with library.block(). */
  const readItem = (clientId: string) =>
    gateway.libraryRead.query(
      clientId,
      { kind: 'detail', item: { libraryID: 1, key: 'I0000001' } },
      new AbortController().signal,
    );
  const readTracker = (clientId: string) =>
    gateway.trackerRead.query(clientId, { kind: 'records', limit: 2 }, new AbortController().signal);
  return {
    instanceId,
    store,
    profiles,
    credentials,
    gateway,
    library,
    authority,
    client,
    createAuthority,
    approved,
    claim,
    read,
    readItem,
    readTracker,
    setTime(value: number) {
      now = value;
    },
  };
}

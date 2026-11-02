import { randomUUID } from 'node:crypto';
import { syntheticPairing } from '../src/pairing.js';
import { Gateway } from '../src/gateway.js';
import { fixture } from '../src/synthetic.js';
import { PairingClient, type ClientProfile, type ClientCredentials, type ClientProfileStore } from '../src/pairing-client.js';
import type { PairingSnapshot, PairingStore } from '../shared/pairing-core.sys.mjs';

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve };
}
export class MemoryPairingStore implements PairingStore {
  maintainHistory?: NonNullable<PairingStore['maintainHistory']>;
  value: unknown;
  fault?: (next: PairingSnapshot) => 'before' | 'after' | undefined;
  beforeSave?: (next: PairingSnapshot) => Promise<void>;
  async load() { return structuredClone(this.value); }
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
  async load() { return structuredClone(this.value); }
  async save(next: ClientProfile) { await this.beforeSave?.(next); this.value = structuredClone(next); }
  async resetInvalid(expected: ClientProfile) {
    if (expected.state !== 'invalid' || JSON.stringify(this.value) !== JSON.stringify(expected)) throw new Error('Invalid reset');
    this.archived.push(structuredClone(expected)); this.value = undefined;
  }
}
export class MemoryCredentials implements ClientCredentials {
  values = new Map<string, string>();
  async put(reference: string, value: string) { this.values.set(reference, value); }
  async get(reference: string) { return this.values.get(reference); }
  async remove(reference: string) { return this.values.delete(reference); }
}
export async function pairingFixture() {
  let now = 0;
  const instanceId = randomUUID(), store = new MemoryPairingStore(), profiles = new MemoryProfileStore(), credentials = new MemoryCredentials();
  const gateway = new Gateway(); const disposeAlpha = gateway.register(fixture('synthetic.alpha'));
  gateway.register(fixture('synthetic.beta'));
  const createAuthority = () => syntheticPairing(instanceId, store, () => now,
    (clientId, scope, bindings) => gateway.grant(clientId, scope, bindings), source => gateway.getBinding(source));
  const authority = createAuthority(); await authority.initialize();
  const client = new PairingClient(instanceId, authority, credentials, profiles);
  const approved = async () => {
    await authority.openWindow(['synthetic.alpha']); const session = await authority.request('IDE'); await authority.approve(session.sessionId); return session;
  };
  const claim = async () => { const session = await approved(); return { session, claim: await authority.claim(session.sessionId, session.sessionSecret) }; };
  return { instanceId, store, profiles, credentials, gateway, disposeAlpha, authority, client, createAuthority, approved, claim,
    setTime(value: number) { now = value; } };
}

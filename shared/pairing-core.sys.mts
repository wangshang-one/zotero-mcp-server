import { bridgeIdentity, type BridgeIdentity } from './bridge-protocol.sys.mjs';
import { validateProviderBinding, sameBinding } from './provider-contract.sys.mjs';
import type { HostHistoryPlan } from './host-maintenance.sys.mjs';
import { PairingError } from './pairing-error.sys.mjs';
export { PairingError } from './pairing-error.sys.mjs';
/** Shared pairing authority; each entry fixes its own schema and binding rules.
 * Trusted controls are never MCP tools. */
export type Source = 'synthetic.alpha' | 'synthetic.beta';
export type ClientState = 'pending' | 'active' | 'invalid' | 'revoked';
export type BoundClient<S extends string, B> = { id: string; name: string; tokenHash: string; state: ClientState;
  sources: S[]; bindings: B[]; policyRevision: number; expiresAt: number | null };
export type BoundSnapshot<S extends string, B, V extends 2 | 3 | 4 | 5> = { schemaVersion: V; instanceId: string; policyRevision: number;
  sources: S[]; clients: BoundClient<S, B>[] };
export type ClientRecord = BoundClient<Source, SyntheticBridge.ProviderBinding>;
export type PairingSnapshot = BoundSnapshot<Source, SyntheticBridge.ProviderBinding, 2>;
export type LegacyPairingSnapshot = { schemaVersion: 1; instanceId: string; policyRevision: number;
  sources: Source[]; clients: Omit<ClientRecord, 'bindings'>[] };
export interface BoundPairingStore<S extends string, B, V extends 2 | 3 | 4 | 5> { load(): Promise<unknown>; save(snapshot: BoundSnapshot<S, B, V>): Promise<void>;
  maintainHistory?(current: BoundSnapshot<S, B, V>, selected: readonly string[], expectedPlanId?: string): Promise<{ next: BoundSnapshot<S, B, V>; plan: HostHistoryPlan }> }
export type PairingStore = BoundPairingStore<Source, SyntheticBridge.ProviderBinding, 2>;
export type PairingRuntime = { now(): number; id(): string; secret(): string; code(): string;
  hash(value: string): string; equal(first: string, second: string): boolean };
export type Claim = { instanceId: string; clientId: string; token: string; expiresAt: number };
export type OwnStatus = { instanceId: string; clientId: string; state: ClientState };
type Session<S extends string, B> = { id: string; clientId: string; name: string; proofHash: string; code: string;
  state: 'waiting' | 'approved' | 'pending'; sources: S[]; bindings: B[]; policyRevision: number; expiresAt: number; lastPoll: number };
export interface PairingRules<S extends string, B extends { readonly providerId: string }, V extends 2 | 3 | 4 | 5> {
  readonly schemaVersion: V;
  readonly defaultSources: readonly S[];
  sources(value: unknown, allowEmpty?: boolean): value is S[];
  binding(value: unknown): B;
  sameBinding(first: B, second: B): boolean;
  identity(instanceId: string): BridgeIdentity;
}
const ttl = 120_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const secret = /^[a-f0-9]{64}$/;
function object(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)); }
function keys(value: Record<string, unknown>, expected: string) { return Object.keys(value).sort().join(',') === expected.split(',').sort().join(','); }
function sources(value: unknown, allowEmpty = false): value is Source[] {
  return Array.isArray(value) && (allowEmpty || value.length > 0) && value.length <= 2 && new Set(value).size === value.length &&
    value.every(source => source === 'synthetic.alpha' || source === 'synthetic.beta');
}
function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function snapshotContents(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => object(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : entry);
}
function validateSnapshot(value: unknown, instanceId: string, legacy: boolean,
  rules: Pick<PairingRules<string, { readonly providerId: string }, 2 | 3 | 4 | 5>, 'schemaVersion' | 'sources' | 'binding'> = legacyRules): unknown {
  const invalid = () => { throw new PairingError('INVALID_STATE_STORE'); };
  if (!object(value) || !keys(value, 'schemaVersion,instanceId,policyRevision,sources,clients') || value.schemaVersion !== (legacy ? 1 : rules.schemaVersion) ||
      value.instanceId !== instanceId || !uuid.test(instanceId) || !Number.isSafeInteger(value.policyRevision) ||
      (value.policyRevision as number) < 1 || !rules.sources(value.sources, true) || !Array.isArray(value.clients) || value.clients.length > 64) return invalid();
  const ids = new Set<string>(), hashes = new Set<string>();
  for (const client of value.clients) {
    if (!object(client) || !keys(client, legacy ? 'id,name,tokenHash,state,sources,policyRevision,expiresAt' : 'id,name,tokenHash,state,sources,bindings,policyRevision,expiresAt') ||
        typeof client.id !== 'string' || !uuid.test(client.id) || ids.has(client.id) || typeof client.name !== 'string' ||
        client.name.length < 1 || client.name.length > 64 || typeof client.tokenHash !== 'string' || !secret.test(client.tokenHash) || hashes.has(client.tokenHash) ||
        !['pending','active','invalid','revoked'].includes(client.state as string) || !rules.sources(client.sources) ||
        !Number.isSafeInteger(client.policyRevision) || (client.policyRevision as number) < 1 || (client.policyRevision as number) > (value.policyRevision as number) ||
        (client.expiresAt !== null && (!Number.isSafeInteger(client.expiresAt) || (client.expiresAt as number) < 0)) ||
        (client.state === 'pending' && client.expiresAt === null)) return invalid();
    if (!legacy) {
      if (!Array.isArray(client.bindings) || client.bindings.length !== client.sources.length) return invalid();
      try {
        const bindings = client.bindings.map(binding => rules.binding(binding));
        if (new Set(bindings.map(binding => binding.providerId)).size !== bindings.length ||
            client.sources.some(source => !bindings.some(binding => binding.providerId === source))) return invalid();
      } catch { return invalid(); }
    }
    ids.add(client.id); hashes.add(client.tokenHash);
  }
  return copy(value);
}
const legacyRules: PairingRules<Source, SyntheticBridge.ProviderBinding, 2> = Object.freeze({
  schemaVersion: 2, defaultSources: Object.freeze(['synthetic.alpha'] as Source[]), sources,
  binding: validateProviderBinding, sameBinding, identity: bridgeIdentity
});
export function validateBoundPairingSnapshot<S extends string, B extends { readonly providerId: string }, V extends 2 | 3 | 4 | 5>(
  value: unknown, instanceId: string, rules: PairingRules<S, B, V>): BoundSnapshot<S, B, V> {
  return validateSnapshot(value, instanceId, false, rules) as BoundSnapshot<S, B, V>;
}
export function validatePairingSnapshot(value: unknown, instanceId: string): PairingSnapshot {
  return validateSnapshot(value, instanceId, false) as PairingSnapshot;
}
/** Explicit offline maintenance only. Runtime initialize still accepts exclusively schema 2. */
export function validateLegacyPairingSnapshot(value: unknown, instanceId: string): LegacyPairingSnapshot {
  return validateSnapshot(value, instanceId, true) as LegacyPairingSnapshot;
}

export class VersionedPairingAuthority<S extends string, B extends { readonly providerId: string }, V extends 2 | 3 | 4 | 5> {
  private state!: BoundSnapshot<S, B, V>;
  private initialized = false;
  private paused = true;
  private closed = false;
  private storeFaulted = false;
  private controlEpoch = 0;
  private window?: { expiresAt: number; attempts: number; sources: S[]; bindings: B[]; policyRevision: number };
  private session?: Session<S, B>;
  private invalidated = new Set<string>();
  private blocked = new Set<string>();
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly instanceId: string, private readonly runtime: PairingRuntime, private readonly store: BoundPairingStore<S, B, V>,
    private readonly permissionsChanged: (clientId: string, sources: S[], bindings: readonly B[]) => void,
    private readonly resolveBinding: (source: S) => B | undefined, private readonly rules: PairingRules<S, B, V>) {
    if (!uuid.test(instanceId)) throw new PairingError('INVALID_INPUT');
  }
  private queue<T>(action: () => Promise<T>): Promise<T> {
    const result = this.tail.then(action); this.tail = result.then(() => {}, () => {}); return result;
  }
  private running() { if (!this.initialized || this.paused || this.closed) throw new PairingError('SERVICE_UNAVAILABLE'); }
  private publish(client: BoundClient<S, B>) {
    this.permissionsChanged(client.id, client.state === 'active' && !this.paused && !this.closed &&
      !this.invalidated.has(client.id) && !this.blocked.has(client.id) ? client.sources.filter(source => this.state.sources.includes(source)) : [],
      Object.freeze(client.bindings.map(binding => this.rules.binding(binding))));
  }
  private captureBindings(allowed: S[]): B[] {
    try {
      return allowed.map(source => {
        const binding = this.rules.binding(this.resolveBinding(source));
        if (binding.providerId !== source) throw new Error(); return binding;
      });
    } catch { throw new PairingError('PROVIDER_UNAVAILABLE'); }
  }
  private bindingsCurrent(bindings: readonly B[]): boolean {
    try { return bindings.every(binding => { const current = this.resolveBinding(binding.providerId as S); return current !== undefined && this.rules.sameBinding(binding, current); }); }
    catch { return false; }
  }
  private failClosed() {
    this.paused = true; this.window = undefined; this.session = undefined;
    if (this.state) for (const client of this.state.clients) this.publish(client);
  }
  private async commit(next: BoundSnapshot<S, B, V>) {
    const checked = validateBoundPairingSnapshot(next, this.instanceId, this.rules);
    try {
      await this.store.save(copy(checked));
      const persisted = validateBoundPairingSnapshot(await this.store.load(), this.instanceId, this.rules);
      if (snapshotContents(persisted) !== snapshotContents(checked)) throw new PairingError('INVALID_STATE_STORE');
      this.state = checked;
    }
    catch { this.storeFaulted = true; this.failClosed(); throw new PairingError('STATE_STORE_UNAVAILABLE'); }
  }
  initialize(startPaused = false): Promise<void> {
    return this.queue(async () => {
      if (this.initialized || this.closed) throw new PairingError('SERVICE_UNAVAILABLE');
      let loaded: unknown;
      try { loaded = await this.store.load(); } catch { throw new PairingError('STATE_STORE_UNAVAILABLE'); }
      const next = loaded === undefined ? { schemaVersion: this.rules.schemaVersion, instanceId: this.instanceId, policyRevision: 1,
        sources: [...this.rules.defaultSources], clients: [] } : validateBoundPairingSnapshot(loaded, this.instanceId, this.rules);
      let changed = loaded === undefined;
      for (const client of next.clients) if (client.state === 'pending') { client.state = 'invalid'; changed = true; }
      if (changed) await this.commit(next); else this.state = next;
      this.initialized = true; this.paused = startPaused;
      for (const client of this.state.clients) this.publish(client);
    });
  }
  private invalidateTransient() {
    if (this.session) this.invalidated.add(this.session.clientId);
    this.session = undefined;
    if (this.state) for (const client of this.state.clients) if (client.state === 'pending') this.invalidated.add(client.id);
  }
  private async flushInvalidations() {
    const next = copy(this.state); let changed = false;
    for (const client of next.clients) if (this.invalidated.has(client.id) && client.state !== 'invalid' && client.state !== 'revoked') {
      client.state = 'invalid'; changed = true;
    }
    if (changed) await this.commit(next);
    for (const id of this.invalidated) if (!this.state.clients.some(client => client.id === id)) this.invalidated.delete(id);
  }
  private async invalidateFailedCompletion(clientId: string): Promise<never> {
    // A source can disappear while save commits. A failed completion must not
    // become a usable grant after that source returns or the host restarts.
    this.invalidated.add(clientId);
    const client = this.state.clients.find(candidate => candidate.id === clientId);
    if (client) this.publish(client);
    await this.flushInvalidations();
    throw new PairingError('PAIRING_INVALID');
  }
  /** Trusted Zotero UI or synthetic harness only. */
  openWindow(allowed: S[]): Promise<{ expiresAt: number }> {
    const epoch = ++this.controlEpoch;
    return this.queue(async () => {
      this.running();
      if (!this.rules.sources(allowed) || allowed.some(source => !this.state.sources.includes(source))) throw new PairingError('FORBIDDEN');
      const bindings = this.captureBindings(allowed);
      this.invalidateTransient(); await this.flushInvalidations(); this.running();
      if (epoch !== this.controlEpoch) throw new PairingError('PAIRING_INVALID');
      this.window = { expiresAt: this.runtime.now() + ttl, attempts: 0, sources: [...allowed], bindings, policyRevision: this.state.policyRevision };
      return { expiresAt: this.window.expiresAt };
    });
  }
  request(name: string): Promise<{ sessionId: string; clientId: string; sessionSecret: string; verificationCode: string; expiresAt: number }> {
    return this.queue(async () => {
      this.running(); const now = this.runtime.now();
      if (typeof name !== 'string' || name.length < 1 || name.length > 64) throw new PairingError('INVALID_INPUT');
      const window = this.window, epoch = this.controlEpoch;
      if (!window || now >= window.expiresAt) throw new PairingError('PAIRING_CLOSED');
      if (window.attempts >= 5) throw new PairingError('RATE_LIMIT');
      window.attempts++;
      if (this.session && now < this.session.expiresAt && !this.invalidated.has(this.session.clientId)) throw new PairingError('PAIRING_BUSY');
      this.invalidateTransient(); await this.flushInvalidations(); this.running();
      if (this.window !== window || epoch !== this.controlEpoch || this.runtime.now() >= window.expiresAt || !this.bindingsCurrent(window.bindings)) throw new PairingError('PAIRING_INVALID');
      if (this.state.clients.length >= 64) throw new PairingError('CLIENT_LIMIT');
      const sessionSecret = this.runtime.secret();
      const session: Session<S, B> = { id: this.runtime.id(), clientId: this.runtime.id(), name, proofHash: this.runtime.hash(sessionSecret),
        code: this.runtime.code(), state: 'waiting', sources: [...window.sources], bindings: copy(window.bindings), policyRevision: window.policyRevision,
        expiresAt: window.expiresAt, lastPoll: now - 1000 };
      if (this.state.clients.some(client => client.id === session.clientId)) throw new PairingError('INVALID_INPUT');
      this.session = session;
      return { sessionId: session.id, clientId: session.clientId, sessionSecret, verificationCode: session.code, expiresAt: session.expiresAt };
    });
  }
  private findSession(id: string): Session<S, B> {
    this.running(); const session = this.session;
    if (!session || id !== session.id || this.runtime.now() >= session.expiresAt || this.invalidated.has(session.clientId) ||
        session.policyRevision !== this.state.policyRevision) throw new PairingError('PAIRING_INVALID');
    return session;
  }
  private proveSession(id: string, proof: unknown): Session<S, B> {
    const session = this.findSession(id);
    if (typeof proof !== 'string' || !secret.test(proof) || !this.runtime.equal(this.runtime.hash(proof), session.proofHash)) throw new PairingError('UNAUTHENTICATED');
    return session;
  }
  sessionStatus(id: string, proof: string): { state: Session<S, B>['state']; verificationCode: string; expiresAt: number } {
    const session = this.proveSession(id, proof);
    if (this.runtime.now() - session.lastPoll < 1000) throw new PairingError('RATE_LIMIT');
    session.lastPoll = this.runtime.now(); return { state: session.state, verificationCode: session.code, expiresAt: session.expiresAt };
  }
  /** Trusted confirmation, never inferred from client name or a model message. */
  pendingConfirmation(): { sessionId: string; clientId: string; name: string; verificationCode: string; sources: S[]; expiresAt: number } | undefined {
    this.running(); const session = this.session;
    if (!session || session.state !== 'waiting' || this.runtime.now() >= session.expiresAt) return undefined;
    return { sessionId: session.id, clientId: session.clientId, name: session.name, verificationCode: session.code,
      sources: [...session.sources], expiresAt: session.expiresAt };
  }
  /** Trusted management view; token digests and session proofs are excluded. */
  settings() {
    if (!this.initialized || this.closed) throw new PairingError('SERVICE_UNAVAILABLE');
    const now = this.runtime.now(), session = this.session;
    return { running: !this.paused, faulted: this.storeFaulted, sources: [...this.state.sources],
      windowExpiresAt: this.window && now < this.window.expiresAt ? this.window.expiresAt : null,
      session: session && now < session.expiresAt && !this.invalidated.has(session.clientId) ?
        { state: session.state, expiresAt: session.expiresAt } : null,
      clients: this.state.clients.map(client => ({ clientId: client.id, name: client.name, state: this.effectiveState(client),
        sources: client.sources.filter(source => this.state.sources.includes(source)) })) };
  }
  /** Trusted local settings only; no token/proof/digest and no remote route. */
  approvedBindings(clientId:string):readonly B[] {
    if(!this.initialized||this.closed)throw new PairingError('SERVICE_UNAVAILABLE');
    return Object.freeze((this.state.clients.find(client=>client.id===clientId)?.bindings??[]).map(binding=>this.rules.binding(binding)));
  }
  /** Trusted rejection is bound to the displayed session, never the next one. */
  reject(id: string): Promise<void> {
    const session = this.findSession(id); this.invalidated.add(session.clientId); this.session = undefined;
    return this.queue(() => this.flushInvalidations());
  }
  identity(): BridgeIdentity {
    this.running(); return this.rules.identity(this.instanceId);
  }
  clients(): { clientId: string; name: string; state: ClientState; sources: S[] }[] {
    this.running(); return this.state.clients.map(client => ({ clientId: client.id, name: client.name,
      state: this.effectiveState(client), sources: [...client.sources] }));
  }
  approve(id: string): Promise<void> {
    return this.queue(async () => {
      const session = this.findSession(id);
      if (!this.window || this.runtime.now() >= this.window.expiresAt || session.state !== 'waiting' || !this.bindingsCurrent(session.bindings)) throw new PairingError('PAIRING_INVALID');
      session.state = 'approved'; session.expiresAt = this.runtime.now() + ttl;
    });
  }
  claim(id: string, proof: string): Promise<Claim> {
    return this.queue(async () => {
      const session = this.proveSession(id, proof);
      if (session.state === 'pending') throw new PairingError('ALREADY_CLAIMED');
      if (session.state !== 'approved') throw new PairingError('NOT_APPROVED');
      if (!this.bindingsCurrent(session.bindings)) throw new PairingError('PAIRING_INVALID');
      const token = this.runtime.secret(), expiresAt = this.runtime.now() + ttl;
      const next = copy(this.state);
      next.clients.push({ id: session.clientId, name: session.name, tokenHash: this.runtime.hash(token), state: 'pending',
        sources: [...session.sources], bindings: copy(session.bindings), policyRevision: session.policyRevision, expiresAt });
      await this.commit(next); this.running();
      if (this.session !== session || this.invalidated.has(session.clientId) || !this.bindingsCurrent(session.bindings)) return this.invalidateFailedCompletion(session.clientId);
      session.state = 'pending'; session.expiresAt = expiresAt;
      return { instanceId: this.instanceId, clientId: session.clientId, token, expiresAt };
    });
  }
  private byToken(token: string): BoundClient<S, B> {
    this.running();
    if (typeof token !== 'string' || !secret.test(token)) throw new PairingError('UNAUTHENTICATED');
    const hash = this.runtime.hash(token);
    const client = this.state.clients.find(candidate => this.runtime.equal(candidate.tokenHash, hash));
    if (!client) throw new PairingError('UNAUTHENTICATED'); return client;
  }
  private effectiveState(client: BoundClient<S, B>): ClientState {
    if (this.blocked.has(client.id)) return 'revoked';
    if (this.invalidated.has(client.id) || (client.state === 'pending' && this.runtime.now() >= client.expiresAt!)) return 'invalid';
    return client.state;
  }
  ownStatus(token: string): OwnStatus {
    const client = this.byToken(token); return { instanceId: this.instanceId, clientId: client.id, state: this.effectiveState(client) };
  }
  activate(token: string): Promise<OwnStatus> {
    return this.queue(async () => {
      const client = this.byToken(token), state = this.effectiveState(client);
      if (state === 'active') return this.ownStatus(token);
      if (state !== 'pending' || client.policyRevision !== this.state.policyRevision || client.sources.some(source => !this.state.sources.includes(source)) || !this.bindingsCurrent(client.bindings)) throw new PairingError('PAIRING_INVALID');
      const next = copy(this.state), activated = next.clients.find(candidate => candidate.id === client.id)!;
      activated.state = 'active'; activated.expiresAt = null;
      await this.commit(next); this.running();
      if (this.invalidated.has(client.id) || this.blocked.has(client.id) || !this.bindingsCurrent(client.bindings)) return this.invalidateFailedCompletion(client.id);
      if (this.session?.clientId === client.id) this.session = undefined;
      this.publish(activated); return this.ownStatus(token);
    });
  }
  authorize(token: string): { clientId: string; sources: S[] } {
    const client = this.byToken(token);
    if (this.effectiveState(client) !== 'active') throw new PairingError('NOT_ACTIVE');
    return { clientId: client.id, sources: client.sources.filter(source => this.state.sources.includes(source)) };
  }
  cancel(id: string, proof: string): Promise<void> {
    const session = this.proveSession(id, proof);
    this.invalidated.add(session.clientId); this.session = undefined;
    return this.queue(() => this.flushInvalidations());
  }
  /** Trusted controls immediately restrict access, then confirm persistence. */
  closeWindow(): Promise<void> {
    this.running(); this.controlEpoch++; this.window = undefined; this.invalidateTransient();
    return this.queue(() => this.flushInvalidations());
  }
  revoke(clientId: string): Promise<void> {
    if (!this.initialized || this.closed || !uuid.test(clientId)) throw new PairingError('INVALID_INPUT');
    const current = this.state.clients.find(client => client.id === clientId);
    if (!current) throw new PairingError('UNAUTHENTICATED');
    this.blocked.add(clientId);
    this.publish(current);
    if (this.session?.clientId === clientId) { this.invalidated.add(clientId); this.session = undefined; }
    return this.queue(async () => {
      const next = copy(this.state), client = next.clients.find(candidate => candidate.id === clientId);
      if (!client) throw new PairingError('UNAUTHENTICATED'); client.state = 'revoked'; await this.commit(next);
    });
  }
  setPolicy(allowed: S[]): Promise<void> {
    this.running(); if (!this.rules.sources(allowed, true)) throw new PairingError('INVALID_INPUT');
    const epoch = ++this.controlEpoch;
    this.paused = true; this.window = undefined; this.invalidateTransient();
    for (const client of this.state.clients) this.publish(client);
    return this.queue(async () => {
      const next = copy(this.state); next.sources = [...allowed]; next.policyRevision++;
      for (const client of next.clients) if (this.invalidated.has(client.id) && client.state !== 'revoked') client.state = 'invalid';
      await this.commit(next);
      if (!this.closed && epoch === this.controlEpoch) { this.paused = false; for (const client of this.state.clients) this.publish(client); }
    });
  }
  pause(): Promise<void> {
    if (!this.initialized || this.closed) throw new PairingError('SERVICE_UNAVAILABLE');
    this.controlEpoch++;
    this.paused = true; this.window = undefined; this.invalidateTransient();
    for (const client of this.state.clients) this.publish(client);
    return this.queue(() => this.flushInvalidations());
  }
  /** Trusted local maintenance only; never exposed by PairingRouter. */
  maintainHistory(selected: readonly string[], expectedPlanId?: string): Promise<HostHistoryPlan> {
    return this.queue(async () => {
      if (!this.initialized || this.closed || !this.paused || this.storeFaulted || !this.store.maintainHistory) throw new PairingError('MAINTENANCE_NOT_READY');
      if (!Array.isArray(selected) || selected.length < 1 || new Set(selected).size !== selected.length ||
          selected.some(id => !this.state.clients.some(client => client.id === id && (client.state === 'invalid' || client.state === 'revoked'))) ||
          (expectedPlanId !== undefined && !/^[a-f0-9]{64}$/.test(expectedPlanId))) throw new PairingError('INVALID_MAINTENANCE');
      try {
        const { next, plan } = await this.store.maintainHistory(copy(this.state), [...selected], expectedPlanId);
        if (expectedPlanId !== undefined) {
          const checked = validateBoundPairingSnapshot(next, this.instanceId, this.rules);
          const expected = { ...this.state, clients: this.state.clients.filter(client => !selected.includes(client.id)) };
          if (!plan.applied || plan.planId !== expectedPlanId || JSON.stringify(checked) !== JSON.stringify(expected)) throw new PairingError('INVALID_STATE_STORE');
          this.state = checked;
          for (const id of selected) { this.invalidated.delete(id); this.blocked.delete(id); }
        } else if (plan.applied) throw new PairingError('INVALID_STATE_STORE');
        return copy(plan);
      } catch (error) {
        // A read can discover a divergent file; apply may also have committed
        // before a lost reply. Reload instead of resuming a cached snapshot.
        this.storeFaulted = true; this.failClosed();
        throw error;
      }
    });
  }
  resume(): Promise<void> {
    const epoch = ++this.controlEpoch;
    return this.queue(async () => {
      if (!this.initialized || this.closed) throw new PairingError('SERVICE_UNAVAILABLE');
      if (this.storeFaulted) throw new PairingError('STATE_STORE_UNAVAILABLE');
      await this.flushInvalidations();
      if (this.closed || epoch !== this.controlEpoch) throw new PairingError('SERVICE_UNAVAILABLE');
      this.paused = false;
      for (const client of this.state.clients) this.publish(client);
    });
  }
  close(): Promise<void> {
    if (!this.closed) { this.controlEpoch++; this.closed = true; this.failClosed(); }
    return this.tail;
  }
}

/** Existing Socket host: schema 2 remains strict and never gains Tracker authority. */
export class PairingAuthority extends VersionedPairingAuthority<Source, SyntheticBridge.ProviderBinding, 2> {
  constructor(instanceId: string, runtime: PairingRuntime, store: PairingStore,
    permissionsChanged: (clientId: string, sources: Source[], bindings: readonly SyntheticBridge.ProviderBinding[]) => void,
    resolveBinding: (source: Source) => SyntheticBridge.ProviderBinding | undefined) {
    super(instanceId, runtime, store, permissionsChanged, resolveBinding, legacyRules);
  }
}

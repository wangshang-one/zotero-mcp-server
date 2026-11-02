/** Dormant generated-data lifecycle probe. No AddonManager, Gateway, host or
 * published capability integration. The injected inventory is the trust root;
 * an API's self-description alone never proves ownership. */
import { TrackerFixtureError, TrackerFixtureReader, readTrackerFixtureRevision, type TrackerFixtureStamp, type TrackerFixturePort,
  type TrackerFixtureQuery, type TrackerFixturePage } from './tracker-read-probe.sys.mjs';

export const TRACKER_FIXTURE_OWNER = 'zotero-citation-tracker@wangshang-one';
const CONTRACT = 'tracker.fixture.api.v1';
const CAPABILITY = 'tracker.fixture.records.read';
// A generated compatibility fixture, not a promise about native plugin versions.
const PLUGIN_VERSION = '0.20.1';
type Runtime = { now(): number; schedule(callback: () => void, milliseconds: number): () => void };
export interface SyntheticTrackerAPI {
  readonly syntheticOnly: true;
  readonly contract: string;
  readonly capabilities: readonly string[];
  readonly runtimeEpoch: string;
  readonly port: TrackerFixturePort;
  readonly disposed: boolean;
  onDispose(listener: () => void): () => void;
}
export type SyntheticPluginDescriptor = { id: string; active: boolean; version: string; instance: object };
export type SyntheticTrackerBinding = { plugin: SyntheticPluginDescriptor; api: SyntheticTrackerAPI };
export type SyntheticTrackerEvent = { id: string; kind: 'ready' | 'changed' } |
  { id: string; kind: 'invalidating'; api: SyntheticTrackerAPI };
export interface SyntheticTrackerInventory {
  readonly syntheticOnly: true;
  inspect(id: string, signal: AbortSignal): Promise<SyntheticPluginDescriptor | undefined>;
  /** Atomic, synchronous association supplied by the trusted local adapter. */
  peek(): SyntheticTrackerBinding | undefined;
  subscribe(listener: (event: SyntheticTrackerEvent) => void): () => void;
}
export interface SyntheticTrackerRegistration {
  readonly owner: typeof TRACKER_FIXTURE_OWNER;
  readonly pluginVersion: string;
  readonly runtimeEpoch: string;
  readonly generation: number;
  revision(): TrackerFixtureStamp;
  onDispose(listener: () => void): () => void;
  read(query: TrackerFixtureQuery, signal: AbortSignal, assertAuthorized: () => void, retainUntilSourceSettles?: true): Promise<TrackerFixturePage>;
  dispose(): void;
}

/** Source-side one-way handle; callers dispose at shutdown START, before other
 * asynchronous cleanup. Disposing the handle never stops Tracker business work. */
export function createSyntheticTrackerAPI(port: TrackerFixturePort, runtimeEpoch: string): SyntheticTrackerAPI & { dispose(): void } {
  if (port.syntheticOnly !== true || !/^[a-f0-9]{32}$/.test(runtimeEpoch)) throw new TrackerFixtureError('INVALID_INPUT');
  let disposed = false;
  const listeners = new Set<() => void>();
  return Object.freeze({ syntheticOnly: true as const, contract: CONTRACT,
    capabilities: Object.freeze([CAPABILITY]), runtimeEpoch, port,
    get disposed() { return disposed; },
    onDispose(listener: () => void) {
      if (disposed) { listener(); return () => {}; }
      listeners.add(listener); return () => { listeners.delete(listener); };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const listener of [...listeners]) { try { listener(); } catch { /* Notify every consumer even if one fails. */ } }
      listeners.clear();
    }
  });
}

function validPlugin(plugin: SyntheticPluginDescriptor | undefined): plugin is SyntheticPluginDescriptor {
  return !!plugin && plugin.id === TRACKER_FIXTURE_OWNER && plugin.active === true && plugin.version === PLUGIN_VERSION &&
    !!plugin.instance && typeof plugin.instance === 'object';
}
function samePlugin(left: SyntheticPluginDescriptor, right: SyntheticPluginDescriptor | undefined): boolean {
  return validPlugin(right) && left.id === right.id && left.version === right.version && left.instance === right.instance;
}
function validAPI(api: SyntheticTrackerAPI): boolean {
  return !!api && api.syntheticOnly === true && api.disposed === false && api.contract === CONTRACT &&
    Array.isArray(api.capabilities) && api.capabilities.length === 1 && api.capabilities[0] === CAPABILITY &&
    typeof api.runtimeEpoch === 'string' && /^[a-f0-9]{32}$/.test(api.runtimeEpoch) && api.port?.syntheticOnly === true &&
    typeof api.onDispose === 'function' && typeof api.port.stamp === 'function' &&
    typeof api.port.rows === 'function' && typeof api.port.cache === 'function';
}

export class SyntheticTrackerRegistrationProbe {
  private running = false;
  private lifecycle = 0;
  private serial = 0;
  private generation = 0;
  private unsubscribe?: () => void;
  private discovery?: AbortController;
  private task: Promise<void> = Promise.resolve();
  private active?: { registration: SyntheticTrackerRegistration; binding: SyntheticTrackerBinding; port: TrackerFixturePort; revoke(): void };
  private readonly invalidated = new WeakSet<SyntheticTrackerAPI>();
  private state: 'stopped' | 'checking' | 'absent' | 'incompatible' | 'unavailable' | 'registered' = 'stopped';

  constructor(private readonly inventory: SyntheticTrackerInventory, private readonly runtime: Runtime,
    private readonly limits = { discoveryMs: 1000, timeoutMs: 1000, maxBytes: 4000 }) {
    if (inventory.syntheticOnly !== true || Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1))
      throw new TrackerFixtureError('INVALID_INPUT');
    this.limits = Object.freeze({ ...limits });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const lifecycle = ++this.lifecycle;
    try {
      // Subscribe BEFORE inspecting current state, including synchronous notifications.
      const unsubscribe = this.inventory.subscribe(event => {
        if (!this.running || lifecycle !== this.lifecycle || event.id !== TRACKER_FIXTURE_OWNER) return;
        if (event.kind === 'invalidating') {
          // The trusted adapter captures the exact retiring API at shutdown
          // start. A delayed old-instance event must not retire its successor.
          this.invalidated.add(event.api);
          if (this.active?.binding.api === event.api) this.revoke();
        }
        this.refresh();
      });
      if (!this.running || lifecycle !== this.lifecycle) { unsubscribe(); return; }
      this.unsubscribe = unsubscribe;
      this.refresh();
    } catch { this.stop(); this.state = 'unavailable'; }
  }

  stop(): void {
    this.running = false; this.serial++; this.lifecycle++;
    // Clear owned state before invoking any external abort/cleanup callbacks;
    // one of them may synchronously start a new center lifecycle.
    const discovery = this.discovery; this.discovery = undefined;
    const unsubscribe = this.unsubscribe; this.unsubscribe = undefined;
    const active = this.active; this.active = undefined;
    this.state = 'stopped';
    discovery?.abort(); active?.revoke();
    try { unsubscribe?.(); } catch { /* Already revoked; adapter failure cannot restore it. */ }
  }

  get status(): string { this.current(); return this.state; }
  current(): SyntheticTrackerRegistration | undefined {
    if (this.active && (!this.matches(this.active.binding) || this.active.binding.api.runtimeEpoch !== this.active.registration.runtimeEpoch ||
      this.active.binding.api.port !== this.active.port)) { this.revoke(); this.state = this.running ? 'unavailable' : 'stopped'; }
    return this.active?.registration;
  }
  /** Testing/manual reconciliation only; no polling loop. All failures are contained. */
  refresh(): void {
    if (!this.running) return;
    const lifecycle = this.lifecycle;
    this.current();
    if (!this.running || lifecycle !== this.lifecycle) return;
    const serial = ++this.serial;
    const previous = this.discovery;
    const abort = new AbortController(); this.discovery = abort;
    this.state = this.active ? 'registered' : 'checking';
    this.task = this.scan(serial, abort);
    previous?.abort();
  }
  async whenIdle(): Promise<void> {
    let task: Promise<void>;
    do { task = this.task; await task; } while (task !== this.task);
  }
  private revoke(): void {
    const active = this.active; this.active = undefined; active?.revoke();
  }
  private matches(binding: SyntheticTrackerBinding): boolean {
    try {
      const lifecycle = this.lifecycle;
      const current = this.inventory.peek();
      return this.running && lifecycle === this.lifecycle && !!current && samePlugin(binding.plugin, current.plugin) && current.api === binding.api &&
        validAPI(current.api) && !this.invalidated.has(current.api);
    } catch { return false; }
  }

  private async scan(serial: number, abort: AbortController): Promise<void> {
    let removeSourceListener: (() => void) | undefined, cancelTimer: (() => void) | undefined;
    const stopped = () => !this.running || serial !== this.serial || abort.signal.aborted;
    let reject!: (error: Error) => void;
    const cancelled = new Promise<never>((_, no) => { reject = no; });
    const onAbort = () => { reject(new Error('Discovery cancelled')); };
    abort.signal.addEventListener('abort', onAbort, { once: true });
    const inspect = () => Promise.race([Promise.resolve().then(() => {
      if (stopped()) throw new Error('Discovery cancelled');
      return this.inventory.inspect(TRACKER_FIXTURE_OWNER, abort.signal);
    }), cancelled]);
    try {
      cancelTimer = this.runtime.schedule(() => abort.abort(), this.limits.discoveryMs);
      const first = await inspect();
      if (stopped()) return;
      if (!validPlugin(first)) { this.revoke(); if (!stopped()) this.state = first ? 'incompatible' : 'absent'; return; }
      // Copy descriptor fields: the adapter must not rewrite an awaited snapshot.
      const plugin = Object.freeze({ ...first });
      const found = this.inventory.peek();
      if (!found || !samePlugin(plugin, found.plugin) || !validAPI(found.api) || this.invalidated.has(found.api)) {
        this.revoke(); if (!stopped()) this.state = 'incompatible'; return;
      }
      const binding = Object.freeze({ plugin, api: found.api });
      const epoch = binding.api.runtimeEpoch, port = binding.api.port;
      removeSourceListener = binding.api.onDispose(() => {
        this.invalidated.add(binding.api); abort.abort();
        if (this.active?.binding.api === binding.api) { this.revoke(); this.state = this.running ? 'unavailable' : 'stopped'; }
        else if (this.running && serial === this.serial) this.state = 'unavailable';
      });
      if (typeof removeSourceListener !== 'function') throw new Error('Invalid disposal subscription');
      if (stopped()) return;
      const second = await inspect();
      if (stopped()) return;
      if (!samePlugin(plugin, second) || !this.matches(binding) || binding.api.runtimeEpoch !== epoch || binding.api.port !== port) {
        this.revoke(); if (!stopped()) this.state = 'incompatible'; return;
      }
      if (stopped()) return;
      if (this.active?.binding.api === binding.api && samePlugin(plugin, this.active.binding.plugin)) { this.state = 'registered'; return; }
      this.revoke();
      if (stopped()) return;
      const lifetime = new AbortController();
      const disposalListeners = new Set<() => void>();
      // Object-bound local continuations only. The real Gateway must supply its
      // own authenticated opaque cursors; these never cross a wire boundary.
      const continuations = new WeakMap<object, string>();
      let live = true;
      const detach = removeSourceListener; removeSourceListener = undefined;
      const check = () => {
        const matches = this.matches(binding);
        if (!live || !matches || binding.api.runtimeEpoch !== epoch || binding.api.port !== port) {
          if (this.active?.registration === registration) { this.revoke(); this.state = this.running ? 'unavailable' : 'stopped'; }
          throw new TrackerFixtureError('PROVIDER_UNAVAILABLE');
        }
      };
      const registration: SyntheticTrackerRegistration = Object.freeze({ owner: TRACKER_FIXTURE_OWNER, pluginVersion: plugin.version,
        runtimeEpoch: epoch, generation: ++this.generation,
        revision: () => {
          check(); const revision = readTrackerFixtureRevision(port); check();
          if (revision.runtimeEpoch !== epoch) throw new TrackerFixtureError('PROVIDER_UNAVAILABLE');
          return Object.freeze(revision);
        },
        onDispose: (listener: () => void) => {
          if (!live) { listener(); return () => {}; }
          disposalListeners.add(listener); return () => { disposalListeners.delete(listener); };
        },
        read: async (query: TrackerFixtureQuery, signal: AbortSignal, assertAuthorized: () => void, retainUntilSourceSettles?: true) => {
          // No stored grant and no default authorization. Every request supplies its own check.
          assertAuthorized(); check();
          if (!query || typeof query !== 'object' || Array.isArray(query)) throw new TrackerFixtureError('INVALID_INPUT');
          if (query.continuation !== undefined && continuations.get(query.continuation) !== JSON.stringify(query.continuation))
            throw new TrackerFixtureError('STATE_CHANGED');
          const combined = AbortSignal.any([signal, lifetime.signal]);
          const guardedPort: TrackerFixturePort = { syntheticOnly: true, stamp() {
            const value = port.stamp();
            if (value.state === 'ready' && value.revision.runtimeEpoch !== epoch) throw new TrackerFixtureError('PROVIDER_UNAVAILABLE');
            return value;
          }, rows: (...args) => port.rows(...args), cache: (...args) => port.cache(...args) };
          let physicalTask: Promise<unknown> | undefined;
          try {
            const page = await new TrackerFixtureReader(guardedPort, () => { assertAuthorized(); check(); }, this.runtime,
              { timeoutMs: this.limits.timeoutMs, maxBytes: this.limits.maxBytes }).read(query, combined, task => { physicalTask = task; });
            assertAuthorized(); check();
            if (page.next) continuations.set(page.next, JSON.stringify(page.next));
            return page;
          } finally {
            if (retainUntilSourceSettles) await physicalTask?.catch(() => {});
          }
        },
        dispose: () => { if (this.active?.registration === registration) { this.revoke(); this.state = this.running ? 'unavailable' : 'stopped'; } }
      });
      this.active = { binding, port, registration, revoke() {
        if (!live) return; live = false; lifetime.abort();
        for (const listener of [...disposalListeners]) { try { listener(); } catch { /* Notify all consumers. */ } }
        disposalListeners.clear(); try { detach(); } catch { /* One-way revocation. */ }
      } };
      this.state = 'registered';
    } catch {
      if (this.running && serial === this.serial) { this.revoke(); if (this.running && serial === this.serial) this.state = 'unavailable'; }
    } finally {
      if (serial === this.serial) {
        if (abort.signal.aborted && this.running && this.state === 'checking') this.state = 'unavailable';
      }
      abort.signal.removeEventListener('abort', onAbort);
      try { cancelTimer?.(); } catch { /* Adapter timer cleanup cannot re-enable a source. */ }
      try { removeSourceListener?.(); } catch { /* No active lease was created. */ }
    }
  }
}

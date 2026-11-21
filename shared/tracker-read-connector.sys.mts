/** Native fixed-ID association for the real source contract. Discovery reads
 * inventory/API metadata only, never stamp(), state, rows, files or caches. */
import { BridgeError } from './gateway-error.sys.mjs';
import {
  trackerReadOwner,
  validateTrackerReadAPI,
  type TrackerReadAPI,
} from './tracker-read-contract.sys.mjs';
import type { TrackerReadGateway } from './tracker-read-gateway.sys.mjs';
export interface NativeAddonRecord {
  readonly id: string;
  readonly version: string;
  readonly isActive: boolean;
}
type AddonListener = Partial<
  Record<
    | 'onEnabling'
    | 'onEnabled'
    | 'onDisabling'
    | 'onDisabled'
    | 'onInstalling'
    | 'onInstalled'
    | 'onUninstalling'
    | 'onUninstalled'
    | 'onOperationCancelled',
    (addon: NativeAddonRecord) => void
  >
>;
/** Zotero's AddonManager subset used for the fixed-ID Tracker association. */
export interface NativeAddonManager {
  getAddonByID(id: string): Promise<NativeAddonRecord | null>;
  addAddonListener(listener: AddonListener): void;
  removeAddonListener(listener: AddonListener): void;
}
type Observer = {
  observe(subject: { wrappedJSObject?: unknown } | null, topic: string, data: string | null): void;
};
export interface NativeTrackerObservers {
  addObserver(observer: Observer, topic: string): void;
  removeObserver(observer: Observer, topic: string): void;
  notifyObservers(subject: object, topic: string, data: string): void;
}
export const trackerReadTopic = 'zotero-citation-tracker-read-lifecycle';
export interface TrackerReadInstance {
  data: { alive: boolean; initialized: boolean; config: { addonID: string } };
  api: { trackerRead?: TrackerReadAPI };
}
export class TrackerReadConnector {
  private serial = 0;
  private running = false;
  private detach?: () => void;
  private discovery?: AbortController;
  private registration?: { instance: TrackerReadInstance; api: TrackerReadAPI; stop(): void };
  private task: Promise<void> = Promise.resolve();
  private state: 'stopped' | 'checking' | 'absent' | 'incompatible' | 'unavailable' | 'registered' =
    'stopped';
  private failure: string | null = null;
  get failureCode() {
    return this.failure;
  }
  constructor(
    private readonly manager: NativeAddonManager,
    private readonly observers: NativeTrackerObservers,
    private readonly currentInstance: () => TrackerReadInstance | undefined,
    private readonly gateway: TrackerReadGateway,
    private readonly schedule: (callback: () => void, ms: number) => () => void,
    private readonly discoveryMs = 3000,
  ) {
    if (!Number.isSafeInteger(discoveryMs) || discoveryMs < 1) throw new BridgeError('INVALID_INPUT');
  }
  get status() {
    if (this.registration) {
      try {
        this.check(this.registration.instance, this.registration.api);
      } catch {
        this.failure = 'ASSOCIATION_CHANGED';
        this.revoke();
        this.state = 'unavailable';
      }
    }
    return this.state;
  }
  private check(instance: TrackerReadInstance, api: TrackerReadAPI) {
    if (
      !this.running ||
      this.currentInstance() !== instance ||
      instance.data.alive !== true ||
      instance.data.initialized !== true ||
      instance.data.config.addonID !== trackerReadOwner ||
      instance.api.trackerRead !== api
    )
      throw new BridgeError('PROVIDER_UNAVAILABLE');
    validateTrackerReadAPI(api);
  }
  private revoke() {
    const registration = this.registration;
    this.registration = undefined;
    registration?.stop();
  }
  start() {
    if (this.running) return;
    this.running = true;
    let managerAttached = false,
      observerAttached = false;
    const changed = (addon: NativeAddonRecord) => {
      if (this.running && addon.id === trackerReadOwner) this.refresh();
    };
    const retiring = (addon: NativeAddonRecord) => {
      if (!this.running || addon.id !== trackerReadOwner) return;
      this.serial++;
      this.discovery?.abort();
      this.revoke();
      this.failure = 'NATIVE_INVALIDATING';
      this.state = 'unavailable';
    };
    // Zotero can deliver onEnabling after its plugin bootstrap has published a
    // new API (and after onEnabled). Enabling is a reconciliation hint, never
    // an instruction to invalidate that already-live successor.
    const listener = {
      onEnabled: changed,
      onEnabling: changed,
      onInstalled: changed,
      onOperationCancelled: changed,
      onDisabling: retiring,
      onDisabled: changed,
      onInstalling: retiring,
      onUninstalling: retiring,
      onUninstalled: changed,
    };
    const observer = {
      observe: (subject: { wrappedJSObject?: unknown } | null, topic: string, data: string | null) => {
        if (!this.running || topic !== trackerReadTopic) return;
        if (data === 'ready') this.refresh();
        else if (data === 'invalidating') {
          const value = subject?.wrappedJSObject as { instance?: unknown; api?: unknown } | undefined;
          if (this.registration?.instance === value?.instance && this.registration?.api === value?.api) {
            this.serial++;
            this.discovery?.abort();
            this.revoke();
            this.failure = 'SOURCE_INVALIDATING';
            this.state = 'unavailable';
          }
        }
      },
    };
    this.detach = () => {
      try {
        if (observerAttached) this.observers.removeObserver(observer, trackerReadTopic);
      } finally {
        if (managerAttached) this.manager.removeAddonListener(listener);
      }
    };
    try {
      this.manager.addAddonListener(listener);
      managerAttached = true;
      this.observers.addObserver(observer, trackerReadTopic);
      observerAttached = true;
      this.refresh();
    } catch {
      this.stop();
      this.state = 'unavailable';
    }
  }
  stop() {
    this.running = false;
    this.serial++;
    this.discovery?.abort();
    this.discovery = undefined;
    const detach = this.detach;
    this.detach = undefined;
    this.revoke();
    this.state = 'stopped';
    try {
      detach?.();
    } catch {
      /* Cannot restore a stopped registration. */
    }
  }
  refresh() {
    if (!this.running) return;
    const serial = ++this.serial;
    this.discovery?.abort();
    const abort = new AbortController();
    this.discovery = abort;
    this.failure = null;
    this.state = this.registration ? 'registered' : 'checking';
    this.task = this.scan(serial, abort);
  }
  async whenIdle() {
    let task;
    do {
      task = this.task;
      await task;
    } while (task !== this.task);
  }
  private async scan(serial: number, abort: AbortController) {
    let cancelTimer = () => {};
    let detachSource = () => {};
    let undoRegistration = () => {};
    const stopped = () => !this.running || serial !== this.serial || abort.signal.aborted;
    let reject!: () => void;
    const cancelled = new Promise<never>((_, no) => {
      reject = () => no(new BridgeError('PROVIDER_UNAVAILABLE'));
    });
    abort.signal.addEventListener('abort', reject, { once: true });
    const inspect = () =>
      Promise.race([
        Promise.resolve().then(() => {
          if (stopped()) throw new BridgeError('CANCELLED');
          return this.manager.getAddonByID(trackerReadOwner);
        }),
        cancelled,
      ]);
    try {
      cancelTimer = this.schedule(() => abort.abort(), this.discoveryMs);
      const first = await inspect();
      if (stopped()) return;
      if (!first || first.id !== trackerReadOwner || first.isActive !== true) {
        this.revoke();
        this.state = 'absent';
        return;
      }
      const version = first.version;
      if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version) || version.length > 64)
        throw new BridgeError('INVALID_PROVIDER');
      const instance = this.currentInstance(),
        api = instance?.api.trackerRead;
      if (!instance || !api) {
        this.revoke();
        this.state = 'incompatible';
        return;
      }
      this.check(instance, api);
      // Subscribe before the second native inventory lookup. Shutdown is one-way.
      detachSource = api.onDispose(() => {
        abort.abort();
        if (this.registration?.api === api) {
          this.revoke();
          this.failure = 'SOURCE_DISPOSED';
          this.state = 'unavailable';
        }
      });
      if (typeof detachSource !== 'function') throw new BridgeError('INVALID_PROVIDER');
      const second = await inspect();
      if (stopped()) return;
      if (!second || second.id !== trackerReadOwner || second.isActive !== true || second.version !== version)
        throw new BridgeError('STATE_CHANGED');
      this.check(instance, api);
      if (this.registration?.api === api && this.registration.instance === instance) {
        this.state = 'registered';
        return;
      }
      this.revoke();
      if (stopped()) return;
      const unregister = this.gateway.register(api, trackerReadOwner, () => {
        this.check(instance, api);
        if (second.isActive !== true || second.version !== version) throw new BridgeError('STATE_CHANGED');
      });
      undoRegistration = unregister;
      if (stopped()) return;
      this.check(instance, api);
      const unsubscribe = detachSource;
      detachSource = () => {};
      this.registration = {
        instance,
        api,
        stop: () => {
          unregister();
          unsubscribe();
        },
      };
      undoRegistration = () => {};
      this.state = 'registered';
    } catch (error) {
      if (this.running && serial === this.serial) {
        this.failure =
          error instanceof BridgeError
            ? error.code
            : error instanceof Error && ['TypeError', 'ReferenceError'].includes(error.name)
              ? error.name
              : 'HOST_ERROR';
        this.revoke();
        this.state = 'unavailable';
      }
    } finally {
      cancelTimer();
      undoRegistration();
      detachSource();
      abort.signal.removeEventListener('abort', reject);
    }
  }
}

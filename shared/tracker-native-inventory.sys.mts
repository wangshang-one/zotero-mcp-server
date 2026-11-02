/** Native identity/notification adapter for the generated-data API only.
 * Consumers supply actual AddonManager/Services.obs and the fixed Zotero
 * instance accessor. Not imported by the shipped synthetic listener. */
import { TRACKER_FIXTURE_OWNER, type SyntheticTrackerAPI, type SyntheticTrackerBinding,
  type SyntheticTrackerEvent, type SyntheticTrackerInventory, type SyntheticPluginDescriptor } from './tracker-registration-probe.sys.mjs';
import { TrackerFixtureError } from './tracker-read-probe.sys.mjs';

export const TRACKER_FIXTURE_TOPIC = 'zotero-mcp-tracker-fixture-lifecycle';
export interface NativeAddonRecord { readonly id: string; readonly version: string; readonly isActive: boolean }
type AddonListener = Partial<Record<'onEnabling' | 'onEnabled' | 'onDisabling' | 'onDisabled' | 'onInstalling' |
  'onInstalled' | 'onUninstalling' | 'onUninstalled' | 'onOperationCancelled', (addon: NativeAddonRecord) => void>>;
export interface NativeAddonManager {
  getAddonByID(id: string): Promise<NativeAddonRecord | null>;
  addAddonListener(listener: AddonListener): void;
  removeAddonListener(listener: AddonListener): void;
}
type Observer = { observe(subject: { wrappedJSObject?: unknown } | null, topic: string, data: string | null): void };
export interface NativeTrackerObservers {
  addObserver(observer: Observer, topic: string): void;
  removeObserver(observer: Observer, topic: string): void;
  notifyObservers(subject: object, topic: string, data: string): void;
}
export interface NativeTrackerInstance {
  data: { alive: boolean; initialized?: boolean; config: { addonID: string } };
  api: { mcpSyntheticRead?: SyntheticTrackerAPI };
}
type Cached = { record: NativeAddonRecord; binding: SyntheticTrackerBinding };

/** Uses native inventory, never enumeration, file reads or source business APIs.
 * The global instance is a cooperative association, not privileged-code proof. */
export class NativeSyntheticTrackerInventory implements SyntheticTrackerInventory {
  readonly syntheticOnly = true as const;
  private cached?: Cached;
  private listener?: (event: SyntheticTrackerEvent) => void;
  private epoch = 0;
  private suspended = false;
  constructor(private readonly manager: NativeAddonManager, private readonly observers: NativeTrackerObservers,
    private readonly currentInstance: () => NativeTrackerInstance | undefined) {}

  async inspect(id: string, signal: AbortSignal): Promise<SyntheticPluginDescriptor | undefined> {
    if (id !== TRACKER_FIXTURE_OWNER || !this.listener || signal.aborted) throw new TrackerFixtureError('PROVIDER_UNAVAILABLE');
    if (this.suspended) return undefined;
    const epoch = this.epoch;
    const record = await this.manager.getAddonByID(TRACKER_FIXTURE_OWNER);
    if (!this.listener || epoch !== this.epoch || signal.aborted || this.suspended) throw new TrackerFixtureError('PROVIDER_UNAVAILABLE');
    this.cached = undefined;
    if (!record || record.id !== TRACKER_FIXTURE_OWNER) return undefined;
    const instance = this.currentInstance();
    if (!instance || instance.data?.alive !== true || instance.data.initialized !== true ||
      instance.data.config?.addonID !== TRACKER_FIXTURE_OWNER || !instance.api?.mcpSyntheticRead) return undefined;
    const plugin = Object.freeze({ id: TRACKER_FIXTURE_OWNER, version: record.version, active: record.isActive === true, instance });
    const binding = Object.freeze({ plugin, api: instance.api.mcpSyntheticRead });
    this.cached = { record, binding };
    return plugin;
  }

  peek(): SyntheticTrackerBinding | undefined {
    const cached = this.cached;
    if (!this.listener || !cached || this.suspended) return undefined;
    const instance = this.currentInstance();
    if (cached.record.id !== TRACKER_FIXTURE_OWNER || cached.record.isActive !== true || cached.record.version !== cached.binding.plugin.version ||
      instance !== cached.binding.plugin.instance || instance?.data.alive !== true || instance.data.initialized !== true ||
      instance.data.config.addonID !== TRACKER_FIXTURE_OWNER || instance.api.mcpSyntheticRead !== cached.binding.api || cached.binding.api.disposed) return undefined;
    return cached.binding;
  }

  subscribe(listener: (event: SyntheticTrackerEvent) => void): () => void {
    if (this.listener) throw new TrackerFixtureError('PROVIDER_UNAVAILABLE');
    this.listener = listener;
    this.epoch++; this.suspended = false;
    let managerAttached = false, observerAttached = false, live = true;
    const changed = (addon: NativeAddonRecord, resume = false) => {
      if (!live || this.listener !== listener || addon.id !== TRACKER_FIXTURE_OWNER) return;
      this.epoch++; if (resume) this.suspended = false;
      listener({ id: TRACKER_FIXTURE_OWNER, kind: 'changed' });
    };
    const retiring = (addon: NativeAddonRecord) => {
      if (!live || this.listener !== listener || addon.id !== TRACKER_FIXTURE_OWNER) return;
      const previous = this.cached; this.cached = undefined; this.epoch++; this.suspended = true;
      if (previous) listener({ id: TRACKER_FIXTURE_OWNER, kind: 'invalidating', api: previous.binding.api });
      else listener({ id: TRACKER_FIXTURE_OWNER, kind: 'changed' });
    };
    const addonListener: AddonListener = { onEnabling: retiring, onEnabled: addon => changed(addon, true), onDisabling: retiring, onDisabled: addon => changed(addon),
      onInstalling: retiring, onInstalled: addon => changed(addon, true), onUninstalling: retiring, onUninstalled: addon => changed(addon),
      onOperationCancelled: addon => changed(addon, true) };
    const observer: Observer = { observe: (subject, topic, data) => {
      if (!live || this.listener !== listener || topic !== TRACKER_FIXTURE_TOPIC) return;
      if (data === 'ready') { this.epoch++; listener({ id: TRACKER_FIXTURE_OWNER, kind: 'ready' }); return; }
      if (data !== 'invalidating') return;
      const value = subject?.wrappedJSObject as { instance?: unknown; api?: unknown } | undefined;
      const cached = this.cached;
      if (!cached || value?.instance !== cached.binding.plugin.instance || value.api !== cached.binding.api) return;
      this.cached = undefined; this.epoch++;
      listener({ id: TRACKER_FIXTURE_OWNER, kind: 'invalidating', api: cached.binding.api });
    } };
    const detach = () => {
      if (!live) return; live = false;
      // Clear state before calling native removal methods: reentrant callbacks
      // and unresolved getAddonByID promises cannot retain this subscription.
      if (this.listener === listener) { this.listener = undefined; this.cached = undefined; this.epoch++; }
      try { if (observerAttached) this.observers.removeObserver(observer, TRACKER_FIXTURE_TOPIC); }
      finally { if (managerAttached) this.manager.removeAddonListener(addonListener); }
    };
    try {
      this.manager.addAddonListener(addonListener); managerAttached = true;
      this.observers.addObserver(observer, TRACKER_FIXTURE_TOPIC); observerAttached = true;
      return detach;
    } catch (error) { detach(); throw error; }
  }
}

/** Test-source publication only. A future real API needs a separate contract
 * and authorization. No default Tracker startup import or storage adapter. */
export function publishNativeSyntheticTracker(instance: NativeTrackerInstance,
  api: SyntheticTrackerAPI & { dispose(): void }, observers: NativeTrackerObservers): () => void {
  if (instance.data.config.addonID !== TRACKER_FIXTURE_OWNER || !instance.data.alive || !instance.data.initialized ||
    api.syntheticOnly !== true || api.disposed || instance.api.mcpSyntheticRead) throw new TrackerFixtureError('INVALID_INPUT');
  let live = true;
  const subject = { wrappedJSObject: Object.freeze({ instance, api }) };
  instance.api.mcpSyntheticRead = api;
  const dispose = () => {
    if (!live) return; live = false;
    if (instance.api.mcpSyntheticRead === api) delete instance.api.mcpSyntheticRead;
    api.dispose();
    observers.notifyObservers(subject, TRACKER_FIXTURE_TOPIC, 'invalidating');
  };
  try { observers.notifyObservers(subject, TRACKER_FIXTURE_TOPIC, 'ready'); }
  catch (error) { try { dispose(); } catch { /* Already removed and disposed. */ } throw error; }
  return dispose;
}

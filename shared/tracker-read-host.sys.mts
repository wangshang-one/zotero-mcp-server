/** Explicit host composition. Importing this module never starts a service. */
import { Gateway } from './gateway-core.sys.mjs';
import { TrackerReadPairingAuthority } from './tracker-read-pairing.sys.mjs';
import { TrackerReadConnector, type TrackerReadInstance } from './tracker-read-connector.sys.mjs';
import { PairingRouter } from './pairing-router.sys.mjs';
import { ServiceControl, type ServiceConfigStore } from './service-control.sys.mjs';
import type { NativeAddonManager, NativeTrackerObservers } from './tracker-native-inventory.sys.mjs';
import type { PairingRuntime, BoundPairingStore } from './pairing-core.sys.mjs';
import type { TrackerReadBinding } from './tracker-read-contract.sys.mjs';
import type { SettingsBackend, SettingsSource } from './settings-ui.sys.mjs';
export const trackerReadHostOwner = 'zotero-mcp-server@wangshang-one';
export const trackerReadSettingsTopic = 'zotero-mcp-server-settings-lifecycle';
export function createTrackerReadHost(ports: { instanceId: string; runtime: SyntheticBridge.Runtime; pairingRuntime: PairingRuntime;
  pairingStore: BoundPairingStore<'citation-tracker', TrackerReadBinding, 4>; serviceStore: ServiceConfigStore;
  manager: NativeAddonManager; observers: NativeTrackerObservers; currentSource(): TrackerReadInstance | undefined;
  startListening(): void; stopListening(): void; listening(): boolean }) {
  const gateway = new Gateway(ports.runtime, { timeoutMs: 1000, maxResultBytes: 4000 });
  const connector = new TrackerReadConnector(ports.manager, ports.observers, ports.currentSource, gateway.trackerRead, ports.runtime.schedule);
  const authority = new TrackerReadPairingAuthority(ports.instanceId, ports.pairingRuntime, ports.pairingStore, gateway);
  const service = new ServiceControl(ports.instanceId, ports.serviceStore, { pause: async () => { await authority.pause(); }, resume: () => authority.resume(),
    startListening: ports.startListening, stopListening: ports.stopListening });
  let lastAccess: number | null = null, closed = false;
  let closing: Promise<void> | undefined;
  const router = new PairingRouter(authority, gateway, () => { lastAccess = ports.runtime.now(); }, undefined,
    (client, query, signal) => gateway.trackerRead.query(client, query, signal));
  const backend: SettingsBackend = {
    view: () => ({ ...authority.settings(), ...service.view(), listening: ports.listening(), lastAccess,
      availability: { 'citation-tracker': connector.status === 'registered' ? 'interface-ready' : 'unavailable' } }),
    setServiceEnabled: value => service.setEnabled(value), pause: () => authority.pause(), resume: () => service.resume(),
    setSources: (sources: SettingsSource[]) => { if (sources.some(source => source !== 'citation-tracker')) return Promise.reject(new Error('INVALID_INPUT'));
      return authority.setPolicy(sources as 'citation-tracker'[]); },
    openPairing: () => authority.openWindow(authority.settings().sources), closePairing: () => authority.closeWindow(),
    confirmation: () => authority.pendingConfirmation(), approve: id => authority.approve(id), reject: id => authority.reject(id), revoke: id => authority.revoke(id)
  };
  return { gateway, connector, authority, service, router, backend,
    async initialize() { if (closed) throw new Error('PROVIDER_UNAVAILABLE'); connector.start();
      try { await authority.initialize(true); await service.initialize(); } catch (error) { connector.stop(); void authority.close().catch(() => {}); gateway.close(); ports.stopListening(); throw error; } },
    close() { if (!closing) { closed = true; connector.stop(); ports.stopListening();
      const stoppedAuthority = authority.close(); gateway.close();
      closing = Promise.all([service.close(), stoppedAuthority]).then(() => {}); }
      return closing; }
  };
}
/** Published by the owning native add-on only after registering its pane. */
export function createTrackerReadSettingsLink(open: () => void) {
  let disposed = false;
  return Object.freeze({ contract: 'zotero.mcp.settings.read.v1' as const, owner: trackerReadHostOwner,
    get disposed() { return disposed; }, open() { if (disposed) throw new Error('PROVIDER_UNAVAILABLE'); open(); }, dispose() { disposed = true; } });
}

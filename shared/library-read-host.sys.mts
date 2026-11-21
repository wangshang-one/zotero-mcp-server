/** Explicit Library and Tracker composition; no import-time service or source activation. */
import { Gateway, type GatewayRuntime } from './gateway-core.sys.mjs';
import { LibraryPairingAuthority, type ReadSource, type ReadBinding } from './library-read-pairing.sys.mjs';
import { PairingRouter } from './pairing-router.sys.mjs';
import { ServiceControl, type ServiceConfigStore } from './service-control.sys.mjs';
import {
  libraryScope,
  libraryBinding,
  exact,
  type LibraryIdentity,
  type LibraryDirectoryEntry,
  type LibraryReadAPI,
  type LibraryScope,
} from './library-read-contract.sys.mjs';
import {
  TrackerReadConnector,
  type TrackerReadInstance,
  type NativeAddonManager,
  type NativeTrackerObservers,
} from './tracker-read-connector.sys.mjs';
import type { PairingRuntime, BoundPairingStore } from './pairing-core.sys.mjs';
import type { SettingsBackend } from './settings-ui.sys.mjs';
export type LibraryScopeConfig = {
  format: 'zotero-mcp-library-scope';
  schemaVersion: 1;
  instanceId: string;
  scope: LibraryScope;
  identities: readonly LibraryIdentity[];
};
export interface LibraryScopeStore {
  load(): Promise<unknown>;
  save(value: LibraryScopeConfig): Promise<void>;
}
export function validateLibraryScopeConfig(value: unknown, instanceId: string): LibraryScopeConfig {
  if (
    value &&
    typeof value === 'object' &&
    'schemaVersion' in value &&
    (value.schemaVersion !== 1 || !('format' in value) || value.format !== 'zotero-mcp-library-scope')
  )
    throw new Error('RE_PAIR_REQUIRED');
  const raw = exact(value, 'format,schemaVersion,instanceId,scope,identities');
  if (raw.instanceId !== instanceId) throw new Error('INVALID_LIBRARY_SCOPE');
  const binding = libraryBinding(libraryScope(raw.scope), raw.identities as LibraryIdentity[]);
  return {
    format: 'zotero-mcp-library-scope',
    schemaVersion: 1,
    instanceId,
    scope: libraryScope(binding.scope),
    identities: binding.identities,
  };
}
export function createLibraryReadHost(ports: {
  instanceId: string;
  runtime: GatewayRuntime;
  pairingRuntime: PairingRuntime;
  pairingStore: BoundPairingStore<ReadSource, ReadBinding, 1>;
  serviceStore: ServiceConfigStore;
  scopeStore: LibraryScopeStore;
  source: LibraryReadAPI;
  userLibraryID: number;
  directory(): LibraryDirectoryEntry[];
  startListening(): void;
  stopListening(): void;
  listening(): boolean;
  canWriteNotes?(client: string): boolean;
  tracker?: {
    manager: NativeAddonManager;
    observers: NativeTrackerObservers;
    currentSource(): TrackerReadInstance | undefined;
  };
}) {
  const gateway = new Gateway(
    ports.runtime,
    { timeoutMs: 10000, maxResultBytes: 256 * 1024 },
    () => ports.instanceId,
  );
  const unregister = gateway.libraryRead.register(ports.source);
  const connector = ports.tracker
    ? new TrackerReadConnector(
        ports.tracker.manager,
        ports.tracker.observers,
        ports.tracker.currentSource,
        gateway.trackerRead,
        ports.runtime.schedule,
      )
    : undefined;
  const authority = new LibraryPairingAuthority(
    ports.instanceId,
    ports.pairingRuntime,
    ports.pairingStore,
    gateway,
  );
  const service = new ServiceControl(ports.instanceId, ports.serviceStore, {
    pause: async () => {
      await authority.pause();
    },
    resume: () => authority.resume(),
    startListening: ports.startListening,
    stopListening: ports.stopListening,
  });
  let scope: LibraryScope = { libraries: [], notes: false, text: false },
    closed = false,
    faulted = false,
    initialized = false;
  const lastUsed = new Map<string, number>();
  const recordUse = (client: string) => lastUsed.set(client, ports.runtime.now());
  let identities: readonly LibraryIdentity[] = [];
  let tail: Promise<void> = Promise.resolve(),
    closing: Promise<void> | undefined,
    scopeBusy = false;
  const updatePolicy = () =>
    gateway.libraryRead.setPolicy(
      !faulted && authority.settings().sources.includes('zotero-library'),
      scope,
      identities,
    );
  const visibleScope = () =>
    gateway.libraryRead.getBinding()?.scope ?? { libraries: [], notes: scope.notes, text: scope.text };
  const router = new PairingRouter(
    authority,
    recordUse,
    (client, query, signal) => gateway.trackerRead.query(client, query, signal),
    (client, query, signal) => gateway.libraryRead.query(client, query, signal),
    ports.canWriteNotes,
  );
  const setScope = (input: LibraryScope): Promise<void> => {
    const next = libraryScope(input);
    if (!initialized || closed || faulted) return Promise.reject(new Error('SERVICE_UNAVAILABLE'));
    if (scopeBusy) return Promise.reject(new Error('BUSY'));
    scopeBusy = true;
    const resume = authority.settings().running;
    // Restrict before any await, including while another settings save waits.
    gateway.libraryRead.setPolicy(false, { libraries: [], notes: false, text: false });
    const paused = authority.pause();
    paused.catch(() => {});
    const task = tail.then(async () => {
      try {
        await paused;
        if (closed) throw new Error('SERVICE_UNAVAILABLE');
        const known = ports.directory();
        if (next.libraries.some((id) => !known.some((library) => library.libraryID === id)))
          throw new Error('INVALID_LIBRARY_SCOPE');
        const pins = next.libraries.map((id) => {
          const identity = ports.source.identity(id);
          if (!identity) throw new Error('INVALID_LIBRARY_SCOPE');
          return identity;
        });
        await ports.scopeStore.save({
          format: 'zotero-mcp-library-scope',
          schemaVersion: 1,
          instanceId: ports.instanceId,
          scope: next,
          identities: pins,
        });
        scope = next;
        identities = pins;
        if (closed) return;
        updatePolicy();
        if (resume && service.view().enabled) await authority.resume();
      } catch (error) {
        faulted = true;
        ports.stopListening();
        gateway.libraryRead.setPolicy(false, { libraries: [], notes: false, text: false });
        await authority.pause().catch(() => {});
        throw error;
      }
    });
    const final = task.finally(() => {
      scopeBusy = false;
    });
    tail = final.catch(() => {});
    return final;
  };
  const backend: SettingsBackend = {
    view: () => ({
      ...authority.settings(),
      ...service.view(),
      faulted: faulted || authority.settings().faulted,
      listening: ports.listening(),
      clients: authority.settings().clients.map((client) => {
        const binding = authority
          .approvedBindings(client.clientId)
          .find((binding) => binding.providerId === 'zotero-library');
        return {
          ...client,
          lastUsed: lastUsed.get(client.clientId) ?? null,
          ...(binding?.providerId === 'zotero-library'
            ? { libraryScope: libraryScope(binding.scope), libraryIdentities: binding.identities }
            : {}),
        };
      }),
      availability: {
        'zotero-library': 'interface-ready',
        'citation-tracker': connector?.status === 'registered' ? 'interface-ready' : 'unavailable',
      },
    }),
    setServiceEnabled: (value) =>
      faulted && value ? Promise.reject(new Error('STATE_STORE_UNAVAILABLE')) : service.setEnabled(value),
    pause: () => authority.pause(),
    resume: () => (faulted ? Promise.reject(new Error('STATE_STORE_UNAVAILABLE')) : service.resume()),
    async setSources(sources) {
      if (scopeBusy) throw new Error('BUSY');
      if (
        closed ||
        faulted ||
        sources.some((source) => !['zotero-library', 'citation-tracker'].includes(source))
      )
        throw new Error('INVALID_INPUT');
      gateway.libraryRead.setPolicy(false, scope, identities);
      try {
        await authority.setPolicy(sources as ReadSource[]);
        updatePolicy();
      } catch (error) {
        faulted = true;
        ports.stopListening();
        throw error;
      }
    },
    openPairing: () =>
      faulted
        ? Promise.reject(new Error('STATE_STORE_UNAVAILABLE'))
        : authority.openWindow(authority.settings().sources),
    closePairing: () => authority.closeWindow(),
    confirmation: () => {
      const value = authority.pendingConfirmation();
      if (!value) return undefined;
      const current = visibleScope();
      return {
        ...value,
        ...(value.sources.includes('zotero-library')
          ? {
              libraryScope: {
                ...libraryScope(current),
                names: ports
                  .directory()
                  .filter((library) => current.libraries.includes(library.libraryID))
                  .map((library) => library.name),
              },
            }
          : {}),
      };
    },
    approve: (id) => authority.approve(id),
    reject: (id) => authority.reject(id),
    revoke: async (id) => {
      await authority.revoke(id);
      lastUsed.delete(id);
    },
    libraryScope: () => ({ scope: libraryScope(visibleScope()), directory: ports.directory() }),
    setLibraryScope: setScope,
  };
  return {
    gateway,
    authority,
    service,
    router,
    backend,
    connector,
    recordUse,
    async initialize() {
      if (closed || initialized) throw new Error('SERVICE_UNAVAILABLE');
      try {
        const loaded = await ports.scopeStore.load();
        if (loaded === undefined) {
          scope = libraryScope({ libraries: [ports.userLibraryID], notes: false, text: false });
          const identity = ports.source.identity(ports.userLibraryID);
          if (!identity) throw new Error('PROVIDER_UNAVAILABLE');
          identities = [identity];
          await ports.scopeStore.save({
            format: 'zotero-mcp-library-scope',
            schemaVersion: 1,
            instanceId: ports.instanceId,
            scope,
            identities,
          });
        } else {
          const current = validateLibraryScopeConfig(loaded, ports.instanceId);
          scope = current.scope;
          identities = current.identities;
        }
        // Scope precedes restoration of clients. New sources stay disabled.
        gateway.libraryRead.setPolicy(false, scope, identities);
        connector?.start();
        await authority.initialize(true);
        updatePolicy();
        await service.initialize();
        initialized = true;
      } catch (error) {
        faulted = true;
        connector?.stop();
        ports.stopListening();
        await authority.close().catch(() => {});
        gateway.close();
        throw error;
      }
    },
    close() {
      if (!closing) {
        closed = true;
        connector?.stop();
        ports.stopListening();
        const stopped = authority.close();
        unregister();
        gateway.close();
        closing = Promise.all([tail, service.close(), stopped]).then(() => {});
      }
      return closing;
    },
  };
}

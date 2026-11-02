// Test-only wrapper around the exact compiled native bounded transport.
const { classes: Cc, interfaces: Ci } = Components;
const core = ChromeUtils.importESModule('resource://mcp-tracker-native-center/gateway-core.sys.mjs');
const { TrackerPairingAuthority, trackerPairingGateway } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-pairing.sys.mjs');
const { PairingRouter } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/pairing-router.sys.mjs');
const { trackerRecordsProvider } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-records-provider.sys.mjs');
const { ServiceControl } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/service-control.sys.mjs');
const { serviceConfigStore } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/service-config-store.sys.mjs');
let listener, gateway, pairingRouter, profilePath = '', authority, registration, service, disposeSettings, recoveryController, lastAccess = null;
let acceptedCount = 0;
const credentialHash = ''; // The extracted legacy stop shortcut cannot authenticate.
const connections = new Set();
const events = [];
function recordProbeEvent(connection, started, event, status) {
  if (events.length >= 32) events.shift(); events.push({ connection, event, elapsedMs: Date.now() - started, status });
}
let closing;
let settingsUnavailable = false;
function sourceAvailability(probe) {
  try {
    const lease = probe.current();
    if (!lease || !gateway.tracker.getBinding()) return 'unavailable';
    // revision() checks the trusted lifecycle and synchronous state stamp only.
    // It does not enumerate rows, inspect caches, or change client grants.
    lease.revision(); return 'ready';
  } catch (error) {
    return ({ SOURCE_CORRUPT: 'corrupt', SOURCE_RECOVERY_REQUIRED: 'recovery-required',
      PROVIDER_UNAVAILABLE: 'unavailable' })[error?.code] ?? 'error';
  }
}
function shutdown() {
  if (!closing) { stopListening(); disposeSettings?.(); disposeSettings = undefined;
    closing = (async () => { await recoveryController?.close(); await service?.close(); await authority?.close(); gateway?.close(); })(); }
  return closing;
}
export function createTrackerUpgradeHarness(config, profile) {
  if (config.syntheticOnly !== true || config.trackerSocket !== true || config.upgradeV2 !== true) throw new Error('INVALID_PROBE_CONFIG');
  const { TrackerAuthorityUpgrade } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-authority-upgrade.sys.mjs');
  const file = PathUtils.join(profile, 'tracker-socket-pairing.json');
  const archive = id => { if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('INVALID_MAINTENANCE'); return PathUtils.join(profile, `tracker-socket-pairing.archive-${id}.json`); };
  const read = async path => {
    const stat = await IOUtils.stat(path); if (stat.type !== 'regular' || stat.size > 128 * 1024) throw new Error('INVALID_STATE_STORE');
    const bytes = await IOUtils.read(path, { maxBytes: 128 * 1024 + 1 }); if (bytes.length > 128 * 1024) throw new Error('INVALID_STATE_STORE'); return bytes;
  };
  return new TrackerAuthorityUpgrade(config.instanceId, {
    readCurrent: () => read(file),
    async readArchive(id) { const target = archive(id); return await IOUtils.exists(target) ? read(target) : undefined; },
    async publishArchive(id, bytes) {
      const target = archive(id), temporary = file + '.archive-tmp-' + Services.uuid.generateUUID().toString().replace(/[{}]/g, '');
      await IOUtils.write(temporary, bytes, { mode: 'create', flush: true }); await IOUtils.move(temporary, target, { noOverwrite: true });
    },
    async replaceCurrent(bytes) { await IOUtils.write(file, bytes, { tmpPath: file + '.tmp', flush: true }); }
  }, digestBytes);
}
function settingsRoot(config) {
  const file = component('@mozilla.org/file/local;1', 'nsIFile'); file.initWithPath(config.folders.center);
  return Services.io.newFileURI(file).spec.replace(/\/?$/, '/');
}
export async function createTrackerRecoveryUIHarness(config, profile) {
  if (config.syntheticOnly !== true || config.recoveryUI !== true || config.preferencesUI !== true) throw new Error('INVALID_PROBE_CONFIG');
  const file = PathUtils.join(profile, 'tracker-socket-pairing.json');
  if (!await IOUtils.exists(file)) return null;
  const info = await IOUtils.stat(file);
  if (info.type !== 'regular' || info.size > 128 * 1024) throw new Error('INVALID_STATE_STORE');
  const bytes = await IOUtils.read(file, { maxBytes: 128 * 1024 + 1 });
  if (bytes.length > 128 * 1024) throw new Error('INVALID_STATE_STORE');
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  // Only a complete, instance-bound schema2 may show the recovery action.
  if (value?.schemaVersion === 2) {
    const { validatePairingSnapshot } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/pairing-core.sys.mjs');
    validatePairingSnapshot(value, config.instanceId);
  } else {
    const { validateTrackerPairingSnapshot } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-pairing.sys.mjs');
    validateTrackerPairingSnapshot(value, config.instanceId); return null;
  }
  recoveryController = createTrackerUpgradeHarness(config, profile);
  const { registerTrackerSettings } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-native-settings.sys.mjs');
  disposeSettings = await registerTrackerSettings(config, settingsRoot(config), recoveryController, true);
  return { recoveryOnly: true, view: () => recoveryController.view(), stop: shutdown,
    diagnostics: () => ({ connections: 0, listening: false, settingsDisposed: !disposeSettings, recoveryOnly: true, ...recoveryController.view() }) };
}
export async function startTrackerSocketHarness(config, profile, probe) {
  if (config.syntheticOnly !== true || config.trackerSocket !== true || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535)
    throw new Error('INVALID_PROBE_CONFIG');
  profilePath = profile;
  const runtime = { now: Date.now, createId: () => Services.uuid.generateUUID().toString().replace(/[{}]/g, ''), schedule(callback, ms) {
    const timer = component('@mozilla.org/timer;1', 'nsITimer'); timer.initWithCallback(callback, ms, 0); return () => timer.cancel();
  } };
  gateway = new core.Gateway(runtime, { timeoutMs: 1000, maxResultBytes: 4000 });
  gateway.register({ ...core.syntheticDescriptor('synthetic.alpha', config.centerID), revision: 1, getStatus: () => 'ready',
    async read(offset, limit) { return Array.from({ length: Math.max(0, Math.min(limit, 7 - offset)) }, (_, i) => ({ id: 'generated-alpha:' + (offset + i), title: 'Generated Alpha' })); } }, config.centerID);
  const rebind = async () => {
    await probe.whenIdle(); const lease = probe.current(); if (!lease) throw new Error('PROVIDER_UNAVAILABLE');
    registration?.(); registration = gateway.tracker.register(trackerRecordsProvider(lease), config.sourceID);
  };
  await rebind();
  const file = PathUtils.join(profile, 'tracker-socket-pairing.json');
  const store = {
    async load() {
      if (!(await IOUtils.exists(file))) return undefined;
      const stat = await IOUtils.stat(file); if (stat.type !== 'regular' || stat.size > 128 * 1024) throw new Error('INVALID_STATE_STORE');
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await IOUtils.read(file, { maxBytes: 128 * 1024 + 1 })));
    },
    async save(value) { await IOUtils.writeUTF8(file, JSON.stringify(value), { tmpPath: file + '.tmp', flush: true }); }
  };
  const hooks = trackerPairingGateway(gateway);
  const random = () => Array.from(component('@mozilla.org/security/random-generator;1', 'nsIRandomGenerator').generateRandomBytes(32), b => b.toString(16).padStart(2, '0')).join('');
  authority = new TrackerPairingAuthority(config.instanceId, { now: Date.now, id: runtime.createId, secret: random, code: () => '123456', hash: digest, equal },
    store, hooks.permissionsChanged, hooks.resolveBinding);
  // Never publish active grants before checking this mode's separate consent.
  await authority.initialize(true);
  pairingRouter = new PairingRouter(authority, gateway, () => { lastAccess = Date.now(); }, (client, signal, limit, cursor) => gateway.tracker.query(client, limit, cursor, signal));
  const serviceFile = PathUtils.join(profile, 'tracker-socket-service.json');
  service = new ServiceControl(config.instanceId, serviceConfigStore(config.instanceId, {
    async read() {
      try {
        const info = await IOUtils.stat(serviceFile);
        if (info.type !== 'regular' || info.size > 2048) throw new Error('INVALID_SERVICE_CONFIG');
        return await IOUtils.read(serviceFile, { maxBytes: 2049 });
      } catch (error) { if (error?.name === 'NotFoundError') return undefined; throw error; }
    },
    async replace(bytes) { await IOUtils.write(serviceFile, bytes, { tmpPath: serviceFile + '.tmp-' + runtime.createId(), flush: true }); }
  }), { pause: () => authority.pause(), resume: () => authority.resume(), startListening: () => startListening(config.port), stopListening });
  // Preserve local diagnostics even when config validation or bind fails.
  await service.initialize().catch(() => {});
  if (config.preferencesUI === true) {
    const { registerTrackerSettings } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-native-settings.sys.mjs');
    disposeSettings = await registerTrackerSettings(config, settingsRoot(config), {
      view: () => {
        if (settingsUnavailable) throw new Error('GENERATED_SETTINGS_UNAVAILABLE');
        return { ...authority.settings(), ...service.view(), listening: Boolean(listener), lastAccess,
          availability: { 'synthetic.alpha': 'ready', 'citation-tracker': sourceAvailability(probe) } };
      },
      setServiceEnabled: enabled => service.setEnabled(enabled), pause: () => authority.pause(), resume: () => service.resume(),
      setSources: sources => authority.setPolicy(sources), openPairing: () => authority.openWindow(authority.settings().sources),
      closePairing: () => authority.closeWindow(), confirmation: () => authority.pendingConfirmation(),
      approve: id => authority.approve(id), reject: id => authority.reject(id), revoke: id => authority.revoke(id)
    });
  }
  return { authority, service, rebind, stop: shutdown,
    setSettingsUnavailable(value) { if (!config.preferencesUI) throw new Error('INVALID_PROBE_CONFIG'); settingsUnavailable = value; },
    diagnostics: () => ({ accepted: acceptedCount, events, connections: connections.size,
    listening: Boolean(listener), lastAccess, settingsDisposed: !disposeSettings, ...service.view() }) };
}

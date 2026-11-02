let probe, resource, published;
async function startup({ rootURI }) {
  await Zotero.initializationPromise;
  const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(Services.dirsvc.get('ProfD', Ci.nsIFile).path, 'tracker-native.json')));
  if (config.syntheticOnly !== true || config.schemaVersion !== 1) return;
  resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
  resource.setSubstitution('mcp-tracker-native-center', Services.io.newURI(rootURI));
  const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  const { NativeSyntheticTrackerInventory } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-native-inventory.sys.mjs');
  const { SyntheticTrackerRegistrationProbe } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-registration-probe.sys.mjs');
  const stats = { lookups: 0, listeners: 0, observers: 0, events: [] };
  const wrapped = new Map();
  const manager = { getAddonByID(id) { stats.lookups++; return AddonManager.getAddonByID(id); },
    addAddonListener(listener) {
      const tracked = Object.fromEntries(Object.entries(listener).map(([name, callback]) => [name, addon => {
        if (addon.id === config.sourceID) stats.events.push(name); callback(addon);
      }])); wrapped.set(listener, tracked); AddonManager.addAddonListener(tracked); stats.listeners++;
    }, removeAddonListener(listener) { const tracked = wrapped.get(listener); if (tracked) { AddonManager.removeAddonListener(tracked); wrapped.delete(listener); stats.listeners--; } } };
  const observers = { addObserver(value, topic) { Services.obs.addObserver(value, topic); stats.observers++; },
    removeObserver(value, topic) { Services.obs.removeObserver(value, topic); stats.observers--; },
    notifyObservers: (...args) => Services.obs.notifyObservers(...args) };
  const inventory = new NativeSyntheticTrackerInventory(manager, observers, () => Zotero.CitationTracker);
  const runtime = { now: Date.now, schedule(callback, ms) {
    const timer = Cc['@mozilla.org/timer;1'].createInstance(Ci.nsITimer); timer.initWithCallback(callback, ms, Ci.nsITimer.TYPE_ONE_SHOT); return () => timer.cancel();
  } };
  probe = new SyntheticTrackerRegistrationProbe(inventory, runtime, { discoveryMs: 3000, timeoutMs: 2000, maxBytes: 4000 });
  published = { probe, stats };
  Zotero.__mcpTrackerNativeCenter = published; probe.start();
}
function shutdown() {
  probe?.stop(); probe = undefined;
  if (Zotero.__mcpTrackerNativeCenter === published) delete Zotero.__mcpTrackerNativeCenter;
  resource?.setSubstitution('mcp-tracker-native-center', null);
}
function install() {}
function uninstall() {}

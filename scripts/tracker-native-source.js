// Installed only as an exact-ID fixture in a generated profile. Does not load
// Tracker's startup, services, preferences or real state/cache adapters.
let resource, current, unpublish, facade;
async function startup({ rootURI }) {
  await Zotero.initializationPromise;
  const profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'tracker-native.json')));
  if (config.syntheticOnly !== true || config.schemaVersion !== 1) return;
  resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
  resource.setSubstitution('mcp-tracker-native-source', Services.io.newURI(rootURI));
  const { createSyntheticTrackerAPI } = ChromeUtils.importESModule('resource://mcp-tracker-native-source/tracker-registration-probe.sys.mjs');
  const { publishNativeSyntheticTracker } = ChromeUtils.importESModule('resource://mcp-tracker-native-source/tracker-native-inventory.sys.mjs');
  const { trackerReadFacadeFixture, forbiddenIOCount } = ChromeUtils.importESModule('resource://mcp-tracker-native-source/fixture.sys.mjs');
  const f = trackerReadFacadeFixture(); f.put(f.cacheEntry());
  const epoch = Services.uuid.generateUUID().toString().replace(/[{}-]/g, '');
  let sourceState = 'ready', stateRevision = 0;
  const snapshot = f.inputs.snapshot; f.inputs.snapshot = () => {
    const value = snapshot();
    return { ...value, runtimeEpoch: epoch, revision: value.revision + stateRevision,
      citationState: sourceState === 'corrupt' ? '{' : sourceState === 'recovery-required'
        ? JSON.stringify({ ...JSON.parse(value.citationState), recoveryPending: true }) : value.citationState };
  };
  let release, gate;
  const originalRead = f.inputs.cache.read;
  current = { data: { alive: true, initialized: true, config: { addonID: config.sourceID } }, api: {}, fixture: {
    calls: f.calls, epoch, forbiddenIOCount, blockCache() { gate = new Promise(resolve => { release = resolve; }); },
    entered: false, aborted: false, shutdownStarted: false, shutdownEnded: false,
    releaseCache() { release?.(); gate = undefined; }, bumpCache: f.bumpCache,
    setSourceState(value) {
      if (!config.preferencesUI || !['ready','corrupt','recovery-required'].includes(value)) throw new Error('INVALID_PROBE_CONFIG');
      sourceState = value; stateRevision++;
    }
  } };
  const state = current.fixture;
  f.inputs.cache.read = async (name, options) => {
    if (gate) { state.entered = true; options.signal.addEventListener('abort', () => { state.aborted = true; }, { once: true }); await gate; }
    return originalRead(name, options);
  };
  facade = f.create();
  Zotero.CitationTracker = current;
  unpublish = publishNativeSyntheticTracker(current, createSyntheticTrackerAPI(facade, epoch), Services.obs);
}
async function shutdown() {
  const retiring = current;
  // Revoke synchronously before the deliberately delayed generated cleanup.
  unpublish?.(); unpublish = undefined; facade?.dispose(); facade = undefined;
  if (retiring) {
    retiring.fixture.shutdownStarted = true;
    await Zotero.Promise.delay(400);
    retiring.data.initialized = false; retiring.data.alive = false; retiring.fixture.shutdownEnded = true;
    if (Zotero.CitationTracker === retiring) delete Zotero.CitationTracker;
  }
  current = undefined; resource?.setSubstitution('mcp-tracker-native-source', null);
}
function install() {}
function uninstall() {}

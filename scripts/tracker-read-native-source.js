// Fixed-ID test source, generated memory state + native files in this ProfD only.
// No Tracker product startup, migration, credentials, monitoring or sync services.
let current, unpublish, resource, pane, chrome;
async function startup({ rootURI }) {
  await Zotero.initializationPromise;
  const profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'tracker-read-native.json')));
  if (config.syntheticOnly !== true || config.readV4 !== true) return;
  resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
  resource.setSubstitution('mcp-tracker-read-source', Services.io.newURI(rootURI));
  const { trackerReadFacadeFixture, createTrackerReadAPI, publishTrackerReadAPI, nativeTrackerCacheIO, registerPreferenceMCPController } = ChromeUtils.importESModule('resource://mcp-tracker-read-source/source.sys.mjs');
  const fixture = trackerReadFacadeFixture(8, 7), epoch = Services.uuid.generateUUID().toString().replace(/[{}-]/g, '');
  const snapshot = fixture.inputs.snapshot; let sourceState = 'ready', revision = 0;
  fixture.inputs.snapshot = () => { const value = snapshot(); return { ...value, runtimeEpoch: epoch, revision: value.revision + revision,
    citationState: sourceState === 'corrupt' ? '{' : sourceState === 'recovery-required' ? JSON.stringify({ ...JSON.parse(value.citationState), recoveryPending: true }) : value.citationState }; };
  const directory = PathUtils.join(profile, 'citation-tracker', 'openalex-results-v1'); await IOUtils.makeDirectory(directory, { createAncestors: true, ignoreExisting: true });
  const file = PathUtils.join(directory, 'L1-ITEM0000-W100.json');
  await IOUtils.writeUTF8(file, JSON.stringify(fixture.cacheEntry()));
  const io = nativeTrackerCacheIO(); let reads = 0, stats = 0, release, gate, entered = false;
  fixture.inputs.cache = { async stat(...args) { stats++; return io.stat(...args); }, async read(...args) { reads++; if (gate) { entered = true; await gate; } return io.read(...args); } };
  current = { data: { alive: true, initialized: true, config: { addonID: config.sourceID } }, api: {}, fixture: {
    epoch, get reads() { return reads; }, get stats() { return stats; }, get entered() { return entered; }, release() { release?.(); gate = undefined; },
    block() { entered = false; gate = new Promise(resolve => { release = resolve; }); }, bump: fixture.bumpCache,
    state(value) { if (!['ready','corrupt','recovery-required'].includes(value)) throw new Error('INVALID_PROBE_CONFIG'); sourceState = value; revision++; },
    async cache(value) { if (!['current','stale','corrupt','mismatch','missing','large'].includes(value)) throw new Error('INVALID_PROBE_CONFIG');
      fixture.bumpCache(); if (value === 'missing') { await IOUtils.remove(file, { ignoreAbsent: true }); return; }
      const entry = fixture.cacheEntry(); if (value === 'stale') entry.checkedAt = '2026-10-29T00:00:00.000Z'; if (value === 'mismatch') entry.target.itemKey = 'OTHER000';
      await IOUtils.writeUTF8(file, value === 'corrupt' ? '{' : value === 'large' ? 'x'.repeat(5000) : JSON.stringify(entry)); fixture.bumpCache();
    },
    attach(window) { for (const element of window.document.querySelectorAll('button,checkbox,menulist,radiogroup,input')) element.disabled = true;
      registerPreferenceMCPController(window, () => current); }
  } };
  Zotero.CitationTracker = current;
  const facade = fixture.create(), api = createTrackerReadAPI(facade, epoch);
  unpublish = publishTrackerReadAPI(current, api, (kind, handle) => Services.obs.notifyObservers({ wrappedJSObject: { instance: current, api: handle } }, 'zotero-citation-tracker-read-lifecycle', kind));
  const startup = Cc['@mozilla.org/addons/addon-manager-startup;1'].getService(Ci.amIAddonManagerStartup);
  chrome = startup.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [['content','mcp-tracker-read-source',rootURI]]);
  pane = await Zotero.PreferencePanes.register({ pluginID: config.sourceID, id: 'mcp-tracker-read-source-preferences', label: 'Citation Tracker (Generated Read Integration)', src: rootURI + 'ui/preferences.xhtml' });
}
async function shutdown() {
  unpublish?.(); unpublish = undefined;
  const source = current;
  if (source) { source.fixture.release(); source.data.initialized = false; source.data.alive = false; if (Zotero.CitationTracker === source) delete Zotero.CitationTracker; }
  current = undefined; if (pane) Zotero.PreferencePanes.unregister(pane); pane = undefined; chrome?.destruct(); chrome = undefined;
  resource?.setSubstitution('mcp-tracker-read-source', null);
}
function install() {}
function uninstall() {}

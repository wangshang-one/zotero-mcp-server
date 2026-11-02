// Generated host wrapper; full production core and exact bounded native transport.
const { classes: Cc, interfaces: Ci } = Components;
let core, host, gateway, pairingRouter, resource, disposeSettings, link, profilePath = '', listener, acceptedCount = 0;
const credentialHash = '', connections = new Set(), events = [];
function recordProbeEvent(connection, started, event, status) { if (events.length >= 32) events.shift(); events.push({ connection, event, elapsedMs: Date.now()-started, status }); }
async function startup({ rootURI }) {
  await Zotero.initializationPromise;
  profilePath = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profilePath, 'tracker-read-native.json')));
  if (config.syntheticOnly !== true || config.readV4 !== true) return;
  resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler); resource.setSubstitution('mcp-tracker-read-center', Services.io.newURI(rootURI));
  core = ChromeUtils.importESModule('resource://mcp-tracker-read-center/gateway-core.sys.mjs');
  const { createTrackerReadHost, createTrackerReadSettingsLink } = ChromeUtils.importESModule('resource://mcp-tracker-read-center/tracker-read-host.sys.mjs');
  const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  const id = () => Services.uuid.generateUUID().toString().replace(/[{}]/g, '');
  const runtime = { now: Date.now, createId: id, schedule(callback, ms) { const timer = component('@mozilla.org/timer;1','nsITimer'); timer.initWithCallback(callback,ms,0); return () => timer.cancel(); } };
  const secret = () => Array.from(component('@mozilla.org/security/random-generator;1','nsIRandomGenerator').generateRandomBytes(32), byte => byte.toString(16).padStart(2,'0')).join('');
  const trace=[];
  const recordTrace=value=>{ if(trace.length>=40)trace.shift();trace.push(value);void IOUtils.writeUTF8(PathUtils.join(profilePath,'read-discovery.json'),JSON.stringify(trace)).catch(()=>{}); };
  const listeners=new Map();
  const manager={async getAddonByID(value){const record=await AddonManager.getAddonByID(value);recordTrace({kind:'inspect',active:record?.isActive,version:record?.version});return record;},
    addAddonListener(value){const wrapped=Object.fromEntries(Object.entries(value).map(([name,callback])=>[name,addon=>{if(addon.id===config.sourceID)recordTrace({kind:'event',name});callback(addon);} ]));listeners.set(value,wrapped);AddonManager.addAddonListener(wrapped);},
    removeAddonListener(value){const wrapped=listeners.get(value);if(wrapped){AddonManager.removeAddonListener(wrapped);listeners.delete(value);}}};
  const store = (name, maxBytes) => { const path = PathUtils.join(profilePath, name); return {
    async load() { try { const stat = await IOUtils.stat(path); if (stat.type !== 'regular' || stat.size > maxBytes) throw new Error('INVALID_STATE_STORE');
      const bytes = await IOUtils.read(path, { maxBytes: maxBytes+1 }); if (bytes.length > maxBytes) throw new Error('INVALID_STATE_STORE'); return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    } catch(error) { if (error?.name === 'NotFoundError') return undefined; throw error; } },
    async save(value) { await IOUtils.writeUTF8(path, JSON.stringify(value), { tmpPath: path+'.tmp', flush: true }); }
  }; };
  host = createTrackerReadHost({ instanceId: config.instanceId, runtime,
    pairingRuntime: { now: Date.now, id, secret, code: () => String(parseInt(secret().slice(0,8),16)%1000000).padStart(6,'0'), hash: digest, equal },
    pairingStore: store('tracker-read-authority.json',128*1024), serviceStore: store('tracker-read-service.json',2048),
    manager, observers: Services.obs, currentSource: () => {const value=Zotero.CitationTracker;recordTrace({kind:'peek',alive:value?.data.alive,initialized:value?.data.initialized,contract:value?.api.trackerRead?.contract,disposed:value?.api.trackerRead?.disposed});return value;},
    startListening: () => startListening(config.port), stopListening, listening: () => !!listener });
  gateway = host.gateway; pairingRouter = host.router; await host.initialize();
  const { registerTrackerSettings } = ChromeUtils.importESModule('resource://mcp-tracker-read-center/tracker-native-settings.sys.mjs');
  disposeSettings = await registerTrackerSettings(config, rootURI, host.backend);
  link = createTrackerReadSettingsLink(() => Zotero.Utilities.Internal.openPreferences('zotero-mcp-read-preferences'));
  Zotero.MCPServer = { settings: link, fixture: { host, get listener() { return !!listener; }, get acceptedCount() { return acceptedCount; }, get connections() { return connections.size; } } };
  Services.obs.notifyObservers(null,'zotero-mcp-server-settings-lifecycle','ready');
}
async function shutdown() {
  const fixture = Zotero.MCPServer?.fixture;
  if (Zotero.MCPServer?.settings === link) delete Zotero.MCPServer;
  link?.dispose(); link = undefined; Services.obs.notifyObservers(null,'zotero-mcp-server-settings-lifecycle','invalidating');
  disposeSettings?.(); disposeSettings = undefined; stopListening();
  await host?.close(); host = undefined; gateway = undefined; pairingRouter = undefined;
  resource?.setSubstitution('mcp-tracker-read-center',null);
  if (fixture) fixture.cleanupCompleted=true;
}
function install() {}
function uninstall() {}

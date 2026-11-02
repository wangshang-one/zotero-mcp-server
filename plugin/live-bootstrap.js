// Local product entry: no fixture marker, test controller or business writes
// during startup. Service, sources and all write grants start disabled.
const {classes:Cc,interfaces:Ci}=Components;
let host,transport,resource,disposeSettings,link,stopping=false;
function install(){}function uninstall(){}
function startup({rootURI}){stopping=false;void initialize(rootURI).catch(async()=>{await shutdown();Services.prompt.alert(null,'Zotero MCP Server','Local bridge initialization failed. Existing state was preserved. Check the selected port and reload the add-on. / 本地桥接初始化失败，原状态已保留。请检查端口并重新加载插件。');});}
async function initialize(rootURI){
  await Zotero.initializationPromise;if(stopping)return;
  const component=(contract,type)=>Cc[contract].createInstance(Ci[type]),id=()=>Services.uuid.generateUUID().toString().replace(/[{}]/g,''),secret=()=>Array.from(component('@mozilla.org/security/random-generator;1','nsIRandomGenerator').generateRandomBytes(32),byte=>byte.toString(16).padStart(2,'0')).join('');
  const hash=value=>{const bytes=new TextEncoder().encode(value),digest=component('@mozilla.org/security/hash;1','nsICryptoHash');digest.init(digest.SHA256);digest.update(bytes,bytes.length);return Array.from(digest.finish(false),char=>char.charCodeAt(0).toString(16).padStart(2,'0')).join('');};
  const runtime={now:Date.now,createId:id,schedule(callback,ms){const timer=component('@mozilla.org/timer;1','nsITimer');timer.initWithCallback(callback,ms,0);return()=>timer.cancel();}};
  const directory=PathUtils.join(Services.dirsvc.get('ProfD',Ci.nsIFile).path,'zotero-mcp-server-wangshang-one');await IOUtils.makeDirectory(directory,{ignoreExisting:true});
  const store=(name,max)=>{const path=PathUtils.join(directory,name+'.json');let known;
    const load=async()=>{try{const stat=await IOUtils.stat(path);if(stat.type!=='regular'||stat.size>max)throw new Error();const bytes=await IOUtils.read(path,{maxBytes:max+1});if(bytes.length>max)throw new Error();const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);known=text;return JSON.parse(text);}catch(error){if(error.name==='NotFoundError'){known=undefined;return undefined;}throw error;}};
    return {load,async save(value){const expected=known;await load();if(known!==expected)throw new Error('STATE_CHANGED');const text=JSON.stringify(value);if(new TextEncoder().encode(text).length>max)throw new Error();await IOUtils.writeUTF8(path,text,{tmpPath:path+'.tmp-'+id(),flush:true});known=text;}};};
  const identityStore=store('instance',2048);let identity=await identityStore.load();
  if(identity===undefined){identity={schemaVersion:1,instanceId:id()};await identityStore.save(identity);if(JSON.stringify(await identityStore.load())!==JSON.stringify(identity))throw new Error();}
  if(Object.keys(identity).sort().join(',')!=='instanceId,schemaVersion'||identity.schemaVersion!==1||!/^[a-f0-9-]{36}$/.test(identity.instanceId))throw new Error();
  // Stable explicit port; conflicts fail closed instead of silently rebinding.
  const port=Services.prefs.getIntPref('extensions.zotero-mcp-server-wangshang-one.port',23129);if(port<1024||port>65535)throw new Error();
  resource=Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);resource.setSubstitution('zotero-mcp-local',Services.io.newURI(rootURI));
  const {NativeLibraryReader}=ChromeUtils.importESModule('resource://zotero-mcp-local/library-read-native.sys.mjs');
  const {NativeNoteAdapter}=ChromeUtils.importESModule('resource://zotero-mcp-local/note-native.sys.mjs');
  const {createNoteReadHost}=ChromeUtils.importESModule('resource://zotero-mcp-local/note-read-host.sys.mjs');
  const {createNativeReadSocket}=ChromeUtils.importESModule('resource://zotero-mcp-local/native-read-socket.sys.mjs');
  const {requireAvailableNativePort}=ChromeUtils.importESModule('resource://zotero-mcp-local/native-port-probe.sys.mjs');
  const {createTrackerReadSettingsLink}=ChromeUtils.importESModule('resource://zotero-mcp-local/tracker-read-host.sys.mjs');
  const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs'),{NetUtil}=ChromeUtils.importESModule('resource://gre/modules/NetUtil.sys.mjs');
  const source=new NativeLibraryReader(Zotero,{stat:path=>IOUtils.stat(path),read:(path,options)=>IOUtils.read(path,options),yield:()=>Zotero.Promise.delay(0)});
  const serviceStore=store('service',2048),available=()=>requireAvailableNativePort({connect:target=>Cc['@mozilla.org/network/socket-transport-service;1'].getService(Ci.nsISocketTransportService).createTransport([], '127.0.0.1',target,null,null),thread:Services.tm.currentThread,asyncOutput:Ci.nsIAsyncOutputStream,connectedStatus:Ci.nsISocketTransport.STATUS_CONNECTED_TO,refusedStatus:Components.results.NS_ERROR_CONNECTION_REFUSED,schedule:runtime.schedule},port);
  host=createNoteReadHost({instanceId:identity.instanceId,runtime,pairingRuntime:{now:Date.now,id,secret,code:()=>String(parseInt(secret().slice(0,8),16)%1000000).padStart(6,'0'),hash,equal:(a,b)=>a===b},
    pairingStore:store('authority',128*1024),scopeStore:store('library-scope',8192),serviceStore,noteStore:store('note-ledger',1024*1024),noteAdapter:new NativeNoteAdapter(Zotero,()=>source.revision()),source,userLibraryID:Zotero.Libraries.userLibraryID,directory:()=>source.directory(),
    tracker:{manager:AddonManager,observers:Services.obs,currentSource:()=>Zotero.CitationTracker},startListening:()=>transport.start(port),stopListening:()=>transport?.stop(),listening:()=>!!transport?.listening});
  transport=createNativeReadSocket({component,thread:Services.tm.currentThread,asyncInput:Ci.nsIAsyncInputStream,handle:(...args)=>host.router.handle(...args),schedule:runtime.schedule,copy:(...args)=>NetUtil.asyncCopy(...args),onStopped:()=>{void host?.backend.pause().catch(()=>{});}});
  if((await serviceStore.load())?.enabled===true)await available();await host.initialize();if(stopping){await shutdown();return;}
  const setEnabled=host.backend.setServiceEnabled;host.backend.setServiceEnabled=async enabled=>{if(enabled&&!transport.listening)await available();if(stopping)throw new Error('SERVICE_UNAVAILABLE');await setEnabled(enabled);};
  const {registerLiveSettings}=ChromeUtils.importESModule('resource://zotero-mcp-local/live-settings.sys.mjs');
  disposeSettings=await registerLiveSettings(rootURI,host.backend,{instanceId:identity.instanceId,port});
  link=createTrackerReadSettingsLink(()=>Zotero.Utilities.Internal.openPreferences('zotero-mcp-read-preferences'));Zotero.MCPServer={settings:link};Services.obs.notifyObservers(null,'zotero-mcp-server-settings-lifecycle','ready');
}
async function shutdown(){stopping=true;if(Zotero.MCPServer?.settings===link)delete Zotero.MCPServer;link?.dispose();link=undefined;Services.obs.notifyObservers(null,'zotero-mcp-server-settings-lifecycle','invalidating');disposeSettings?.();disposeSettings=undefined;transport?.stop();await host?.close();host=undefined;resource?.setSubstitution('zotero-mcp-local',null);}

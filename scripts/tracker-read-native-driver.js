// Test-only local orchestration. No control operations are exposed to MCP.
let stopped = false;
function startup() { void run().catch(async error => {
  const profile = Services.dirsvc.get('ProfD',Ci.nsIFile).path;
  await IOUtils.writeUTF8(PathUtils.join(profile,'read-host-result.json'),JSON.stringify({ passed:false,failure:{name:error?.name,stage:error?.message} }));
  Zotero.Utilities.Internal.quit(0);
}); }
function shutdown() { stopped = true; }
function install() {}
function uninstall() {}
async function run() {
  await Zotero.initializationPromise;
  const profile = Services.dirsvc.get('ProfD',Ci.nsIFile).path;
  const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile,'tracker-read-native.json')));
  if (config.syntheticOnly !== true || config.readV4 !== true) return;
  const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  const checks = [], check = (name, passed) => { checks.push({name,passed:!!passed}); if (!passed) throw new Error(name); };
  const delay = ms => Zotero.Promise.delay(ms);
  const until = async (name, predicate) => { const end = Date.now()+10000; while (!predicate()) { if (stopped || Date.now()>end) throw new Error('deadline:'+name); await delay(25); } };
  const fileSpec = path => { const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(path); return Services.io.newFileURI(file).spec; };
  let source = await AddonManager.getAddonByID(config.sourceID), center = await AddonManager.getAddonByID(config.centerID), preferences;
  const uiWindows = new Set();
  const command = element => { if (!element || element.disabled) throw new Error('Disabled UI control'); element.dispatchEvent(new element.ownerGlobal.Event('command',{bubbles:true})); };
  async function capture(win, name) {
    win.focus(); await delay(250); const canvas = win.document.createElementNS('http://www.w3.org/1999/xhtml','canvas');
    canvas.width = win.innerWidth; canvas.height = win.innerHeight; const context = canvas.getContext('2d');
    if (typeof context.drawWindow === 'function') context.drawWindow(win,0,0,win.innerWidth,win.innerHeight,'rgb(255,255,255)');
    else { const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(new win.DOMRect(0,0,win.innerWidth,win.innerHeight),1,'rgb(255,255,255)'); context.drawImage(bitmap,0,0); bitmap.close(); }
    const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/png')); await IOUtils.write(PathUtils.join(config.run,name+'.png'),new Uint8Array(await blob.arrayBuffer()));
  }
  async function openSource() {
    preferences = Zotero.Utilities.Internal.openPreferences('mcp-tracker-read-source-preferences'); uiWindows.add(preferences);
    await until('source-pane',()=>preferences.document.getElementById('citationtracker-mcp-open'));
    await preferences.document.l10n.ready;
    const elements = Array.from(preferences.document.querySelectorAll('.citationtracker-preferences [data-l10n-id]'));
    await preferences.document.l10n.translateElements(elements);
    await until('settings-link',()=>!preferences.document.getElementById('citationtracker-mcp-open').disabled);
    preferences.document.getElementById('citationtracker-mcp-title').scrollIntoView({block:'center'}); await delay(100);
    return preferences;
  }
  const host = () => Zotero.MCPServer.fixture.host;
  try {
    check('source-exact-generated-addon',source.getResourceURI('bootstrap.js').spec===fileSpec(PathUtils.join(config.folders.source,'bootstrap.js')));
    check('center-exact-generated-addon',center.getResourceURI('bootstrap.js').spec===fileSpec(PathUtils.join(config.folders.center,'bootstrap.js')));
    await until('initial',()=>Zotero.CitationTracker?.api.trackerRead && Zotero.MCPServer?.fixture);
    await source.disable(); await center.disable(); await until('initial-stop',()=>!Zotero.CitationTracker && !Zotero.MCPServer);
    await center.enable(); await until('center-first',()=>Zotero.MCPServer?.fixture); await host().connector.whenIdle();
    check('center-first-source-absent',host().connector.status==='absent');
    await source.enable(); await until('source-ready',()=>Zotero.CitationTracker?.api.trackerRead); await host().connector.whenIdle();
    try { await until('center-first-binding',()=>host().connector.status==='registered'); } catch { throw new Error('center-first-binding:'+host().connector.status+':'+host().connector.failureCode); }
    check('center-first-registers-inert',host().connector.status==='registered' && Zotero.CitationTracker.fixture.stats===0);
    await center.disable(); await until('center-stopped',()=>!Zotero.MCPServer);
    check('tracker-independent-after-center-disable',!Zotero.CitationTracker.api.trackerRead.disposed);
    await center.enable(); await until('source-first',()=>Zotero.MCPServer?.fixture); await host().connector.whenIdle();
    await until('source-first-binding',()=>host().connector.status==='registered');
    check('source-first-registers-inert',host().connector.status==='registered' && Zotero.CitationTracker.fixture.stats===0);
    check('service-and-source-default-off',!host().backend.view().enabled && !Zotero.MCPServer.fixture.listener && host().authority.settings().sources.length===0);
    const inertPreferences=await openSource();command(inertPreferences.document.getElementById('citationtracker-mcp-open'));
    await until('inert-central-pane',()=>inertPreferences.document.getElementById('zmp-settings'));
    check('tracker-settings-jump-does-not-start-service-or-read-data',!host().backend.view().enabled && !Zotero.MCPServer.fixture.listener && Zotero.CitationTracker.fixture.stats===0);
    inertPreferences.close();preferences=undefined;
    await IOUtils.writeUTF8(PathUtils.join(profile,'read-ready.json'),JSON.stringify({ready:true,runID:config.runID}));
    let last;
    while (!stopped) {
      const file = PathUtils.join(profile,'read-control.json');
      if (!await IOUtils.exists(file)) { await delay(25); continue; }
      const input = JSON.parse(await IOUtils.readUTF8(file));
      if (input.runID!==config.runID || input.id===last) { await delay(25); continue; } last=input.id;
      if (!/^[a-f0-9-]{36}$/.test(input.id)) throw new Error('INVALID_CONTROL_ID');
      await IOUtils.remove(file);
      let result={}, passed=true;
      try {
        const sourceFixture = () => Zotero.CitationTracker.fixture;
        switch (input.action) {
          case 'enable': await host().backend.setServiceEnabled(true); await host().backend.setSources(['citation-tracker']); break;
          case 'open': await host().backend.openPairing(); break;
          case 'approve': { const confirmation=host().backend.confirmation(); if (!confirmation) throw new Error('NO_CONFIRMATION'); await host().backend.approve(confirmation.sessionId); break; }
          case 'revoke': { const clients=host().backend.view().clients; const client=clients.find(value=>value.state==='active'); if (!client) throw new Error('NO_CLIENT'); await host().backend.revoke(client.clientId); break; }
          case 'stats': result={reads:sourceFixture().reads,stats:sourceFixture().stats,sourceStatus:host().connector.status}; break;
          case 'cache': await sourceFixture().cache(input.value); break;
          case 'state': sourceFixture().state(input.value); break;
          case 'bump': sourceFixture().bump(); break;
          case 'block': sourceFixture().block(); break;
          case 'entered': await until('cache-entered',()=>sourceFixture().entered); break;
          case 'release': sourceFixture().release(); break;
          case 'source-disable': { const api=Zotero.CitationTracker.api.trackerRead; await source.disable(); check('source-api-disposed-on-native-disable',api.disposed); break; }
          case 'source-enable': await source.enable(); await until('reenabled-source',()=>Zotero.CitationTracker?.api.trackerRead); await host().connector.whenIdle(); await until('reenabled-binding',()=>host().connector.status==='registered'); break;
          case 'pause': await host().backend.pause(); break;
          case 'resume': await host().backend.resume(); break;
          case 'ui': {
            const win=await openSource(); win.resizeTo(1000,1000); await delay(200);
            check('tracker-read-status-and-compatible-link',win.document.getElementById('citationtracker-mcp-source').getAttribute('data-l10n-id')==='pref-mcp-source-available');
            const nativeButton=win.document.getElementById('citationtracker-mcp-open'); nativeButton.focus();
            await capture(win,'tracker-preferences');
            command(nativeButton); await until('central-pane',()=>win.document.getElementById('zmp-settings'));
            await win.document.l10n.translateElements(Array.from(win.document.querySelectorAll('#zmp-settings [data-l10n-id]')));
            check('tracker-jump-opens-central-settings',!!win.document.getElementById('zmp-tracker') && win.document.getElementById('zmp-library').parentElement.hidden);
            await capture(win,'mcp-preferences');
            await win.Zotero_Preferences.navigateToPane('zotero-prefpane-general'); await delay(200); await capture(win,'general');
            const syncPane=Zotero.PreferencePanes.builtInPanes.find(pane=>pane.id==='zotero-prefpane-account'||pane.id==='zotero-prefpane-sync');if(!syncPane)throw new Error('HOST_REFERENCE_UNAVAILABLE');
            await win.Zotero_Preferences.navigateToPane(syncPane.id); await delay(200); await capture(win,'sync');
            await win.Zotero_Preferences.navigateToPane('mcp-tracker-read-source-preferences'); await until('source-again',()=>win.document.getElementById('citationtracker-mcp-open'));
            await win.document.l10n.translateElements(Array.from(win.document.querySelectorAll('.citationtracker-preferences [data-l10n-id]')));
            win.document.getElementById('citationtracker-mcp-title').scrollIntoView({block:'center'});
            Services.prefs.setIntPref('browser.theme.toolbar-theme',0); await delay(300); await capture(win,'tracker-preferences-dark');
            win.resizeTo(700,900); await delay(250);win.document.getElementById('citationtracker-mcp-open').scrollIntoView({block:'center'});await capture(win,'tracker-preferences-narrow');
            const root=win.document.querySelector('.citationtracker-preferences');
            const group=win.document.getElementById('citationtracker-mcp-title').closest('groupbox'),before={width:root.clientWidth,scrollWidth:root.scrollWidth};
            const next=group.nextSibling;group.remove();await delay(50);const without={width:root.clientWidth,scrollWidth:root.scrollWidth};root.insertBefore(group,next);await delay(50);
            await IOUtils.writeUTF8(PathUtils.join(config.run,'narrow-layout.json'),JSON.stringify({before,without,rootMinWidth:win.getComputedStyle(root).minWidth,
              nodes:[...root.querySelectorAll('*')].filter(element=>element.scrollWidth>element.clientWidth+1&&element.clientWidth>0).map(element=>({id:element.id,tag:element.localName,width:element.clientWidth,scrollWidth:element.scrollWidth})).slice(0,25)}));
            check('source-pane-new-group-does-not-add-horizontal-overflow',before.scrollWidth<=Math.max(without.scrollWidth,without.width)+1);
            Services.prefs.setIntPref('browser.theme.toolbar-theme',1);
            const retiringCenter=Zotero.MCPServer.fixture;
            await center.disable();
            await until('center-cleanup-completed',()=>retiringCenter.cleanupCompleted);check('center-native-cleanup-completed',retiringCenter.cleanupCompleted);
            await win.Zotero_Preferences.navigateToPane('mcp-tracker-read-source-preferences');
            await until('link-disabled',()=>win.document.getElementById('citationtracker-mcp-open')?.disabled && win.document.getElementById('citationtracker-mcp-status')?.getAttribute('data-l10n-id')==='pref-mcp-incompatible');
            await win.document.l10n.translateElements(Array.from(win.document.querySelectorAll('.citationtracker-preferences [data-l10n-id]')));
            check('settings-unavailable-keeps-source-interface',!Zotero.CitationTracker.api.trackerRead.disposed);
            win.document.getElementById('citationtracker-mcp-open').scrollIntoView({block:'center'});
            await capture(win,'tracker-preferences-disconnected');
            win.close(); preferences=undefined;
            await center.enable(); await until('center-restored',()=>Zotero.MCPServer?.fixture); await host().connector.whenIdle();
            result={screenshots:true}; break;
          }
          case 'finish': {
            const state=await IOUtils.readUTF8(PathUtils.join(profile,'tracker-read-authority.json'));
            check('authority-remains-contract4',JSON.parse(state).schemaVersion===4);
            const retiringCenter=Zotero.MCPServer.fixture;
            await source.disable(); await center.disable(); await until('final-source-center-stop',()=>!Zotero.CitationTracker&&!Zotero.MCPServer&&retiringCenter.cleanupCompleted);
            await IOUtils.writeUTF8(PathUtils.join(profile,'read-host-result.json'),JSON.stringify({passed:checks.every(value=>value.passed),runID:config.runID,checks}));
            stopped=true; break;
          }
          default: throw new Error('INVALID_CONTROL');
        }
      } catch (error) { passed=false; result={failure:{name:error?.name,stage:error?.message}}; }
      await IOUtils.writeUTF8(PathUtils.join(profile,'read-control-result-'+input.id+'.json'),JSON.stringify({runID:config.runID,id:input.id,passed,...result}));
      if (stopped) break;
    }
  } finally {
    for (const win of uiWindows) if (!win.closed) win.close();
    if (stopped) Zotero.Utilities.Internal.quit(0);
  }
}

// Test-only companion installed exclusively into a generated synthetic profile.
// Uses the host add-on manager so the target receives real lifecycle callbacks.
let pollTimer;
let busy = false;
let stopped = false;
async function startup() {
  const root = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  const path = name => PathUtils.join(root, name);
  let config;
  try { config = JSON.parse(await IOUtils.readUTF8(path('synthetic-probe.json'))); }
  catch { return; }
  if (config.syntheticOnly !== true || config.lifecycle !== true) return;
  if (config.preferencesUI === true) Services.scriptloader.loadSubScript(config.preferencesDriverURI, globalThis);
  const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  pollTimer = Cc['@mozilla.org/timer;1'].createInstance(Ci.nsITimer);
  pollTimer.initWithCallback(async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const requestPath = path('lifecycle-request.json');
      if (!await IOUtils.exists(requestPath)) return;
      const request = JSON.parse(await IOUtils.readUTF8(requestPath));
      await IOUtils.remove(requestPath);
      const sourceOperations = ['grant-beta','revoke-alpha','grant-alpha-only','unload-alpha','register-alpha','delay-alpha','fail-alpha','normal-alpha','degraded-alpha','initializing-alpha','stats',
        ...(config.pairing === true ? ['pair-open','pair-approve','pair-close','pair-policy-both','pair-revoke-active'] : [])];
      const uiOperations = config.preferencesUI === true ? ['ui-open','ui-start','ui-close','ui-review','ui-revoke','ui-accept','ui-cancel','ui-stale','ui-pause','ui-resume',
        'ui-library-read','ui-library-off','ui-tracker-read','ui-tracker-off','ui-capture','ui-confirm-capture','ui-history','ui-history-state','ui-history-capture',
        'ui-recovery-open','ui-recovery-review','ui-recovery-state','ui-recovery-capture','ui-recovery-close',
        'ui-service-on','ui-service-off','ui-service-state'] : [];
      if (!['disable', 'enable', 'addon-location', ...(config.pairing === true ? ['settings-absent'] : []), ...sourceOperations, ...uiOperations].includes(request.operation)) return;
      let passed = false;
      let stats;
      let ui;
      let location;
      try {
        if (request.operation === 'settings-absent') { passed = Zotero.__mcpSyntheticSettings === undefined && Zotero.__mcpSyntheticControl === undefined; }
        else if (uiOperations.includes(request.operation)) { ui = await MCPPreferencesProbe.run(request.operation, root, request.clientId); passed = true; }
        else if (sourceOperations.includes(request.operation)) {
          const result = await Zotero.__mcpSyntheticControl?.(request.operation);
          passed = result?.passed === true; stats = result?.stats;
        } else {
          const addon = await AddonManager.getAddonByID('{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}');
          if (request.operation === 'addon-location') { location = addon.getResourceURI('bootstrap.js').spec; passed = addon.isActive; }
          else if (request.operation === 'disable') await addon.disable();
          else await addon.enable();
          if (request.operation !== 'addon-location') passed = addon.isActive === (request.operation === 'enable');
        }
      } catch (error) { if (uiOperations.includes(request.operation)) ui = { error: typeof error?.name === 'string' ? error.name : 'UI_ERROR', stage: MCPPreferencesProbe.stage,
        ...(MCPPreferencesProbe.captureInfo ? { capture: MCPPreferencesProbe.captureInfo } : {}) }; }
      await IOUtils.writeUTF8(path('lifecycle-result.json'), JSON.stringify({ operation: request.operation, passed, ...(stats ? { stats } : {}), ...(ui ? { ui } : {}), ...(location ? { location } : {}) }));
    } finally { busy = false; }
  }, 200, Ci.nsITimer.TYPE_REPEATING_SLACK);
}
function shutdown() { stopped = true; pollTimer?.cancel(); if (typeof MCPPreferencesProbe !== 'undefined') MCPPreferencesProbe.close(); }
function install() {}
function uninstall() {}

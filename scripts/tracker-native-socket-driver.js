// Trusted generated-profile controls are files, never Socket or MCP operations.
let stopped = false, harness, stage = 'startup';
function startup() { void run().catch(async error => {
  const profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  await IOUtils.writeUTF8(PathUtils.join(profile, 'socket-host-result.json'), JSON.stringify({ passed: false, error: 'NATIVE_PROBE_FAILED', stage,
    code: /^[A-Z_]{1,64}$/.test(error?.message ?? '') ? error.message : 'UNEXPECTED_ERROR',
    name: /^[A-Za-z_]{1,64}$/.test(error?.name ?? '') ? error.name : 'HOST_ERROR',
    frames: String(error?.stack ?? '').split('\n').slice(1, 4) }));
  await harness?.stop(); Zotero.Utilities.Internal.quit(0);
}); }
async function shutdown() { stopped = true; if (typeof MCPPreferencesProbe !== 'undefined') MCPPreferencesProbe.close(); await harness?.stop(); }
function install() {}
function uninstall() {}
async function run() {
  await Zotero.initializationPromise; Components.utils.importGlobalProperties(['AbortController']);
  const profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'tracker-native.json')));
  if (config.syntheticOnly !== true || config.trackerSocket !== true) return;
  if (config.preferencesUI === true) {
    const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(PathUtils.join(config.folders.driver, 'preferences-driver.js'));
    Services.scriptloader.loadSubScript(Services.io.newFileURI(file).spec, globalThis);
    if (config.uiAudit === true) {
      file.initWithPath(PathUtils.join(config.folders.driver, 'preferences-audit.js'));
      Services.scriptloader.loadSubScript(Services.io.newFileURI(file).spec, globalThis);
    }
  }
  const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  const sourceAddon = await AddonManager.getAddonByID(config.sourceID), centerAddon = await AddonManager.getAddonByID(config.centerID);
  const fileSpec = path => { const f = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); f.initWithPath(path); return Services.io.newFileURI(f).spec; };
  if (sourceAddon.getResourceURI('bootstrap.js').spec !== fileSpec(PathUtils.join(config.folders.source, 'bootstrap.js')) ||
      centerAddon.getResourceURI('bootstrap.js').spec !== fileSpec(PathUtils.join(config.folders.center, 'bootstrap.js'))) throw new Error('FOREIGN_ADDON');
  // Prior rounds disable these path-verified generated fixtures for cleanup.
  if (config.serviceRestart === true || config.recoveryUI === true) {
    if (!sourceAddon.isActive) await sourceAddon.enable();
    if (!centerAddon.isActive) await centerAddon.enable();
  }
  const until = async predicate => { const end = Date.now() + 8000; while (!predicate()) { if (stopped || Date.now() >= end) throw new Error('DEADLINE'); await Zotero.Promise.delay(25); } };
  await until(() => Zotero.__mcpTrackerNativeCenter?.probe.current());
  const center = Zotero.__mcpTrackerNativeCenter;
  const { startTrackerSocketHarness, createTrackerUpgradeHarness, createTrackerRecoveryUIHarness } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-native-socket-host.sys.mjs');
  let last;
  if (config.upgradeV2 === true && config.recoveryUI !== true) {
    const recovery = createTrackerUpgradeHarness(config, profile); let reload = false;
    await IOUtils.writeUTF8(PathUtils.join(profile, 'socket-upgrade-ready.json'), JSON.stringify({ runID: config.runID, passed: true }));
    const deadline = Date.now() + 60000;
    while (!reload && !stopped && Date.now() < deadline) {
      const file = PathUtils.join(profile, 'socket-control.json');
      if (await IOUtils.exists(file)) {
        stage = 'read-upgrade-control';
        const request = JSON.parse(await IOUtils.readUTF8(file));
        await IOUtils.remove(file);
        if (request.runID === config.runID && request.id !== last) {
          last = request.id; let result = { passed: true };
          if (request.action === 'upgrade-preview') result.plan = await recovery.maintain();
          else if (request.action === 'upgrade-cancel') result.cancelled = true;
          else if (request.action === 'upgrade-apply' && typeof request.expect === 'string' && /^[a-f0-9]{64}$/.test(request.expect)) result.plan = await recovery.maintain(request.expect);
          else if (request.action === 'upgrade-reload' && recovery.view().completed) { await recovery.close(); reload = true; }
          else throw new Error('INVALID_UPGRADE_CONTROL');
          const reply = PathUtils.join(profile, 'socket-control-result.json');
          await IOUtils.writeUTF8(reply, JSON.stringify({ runID: config.runID, id: request.id, ...result }), { tmpPath: reply + '.tmp', flush: true });
        }
      }
      if (!reload) await Zotero.Promise.delay(25);
    }
    if (!reload) { await recovery.close(); throw new Error('UPGRADE_RELOAD_REQUIRED'); }
  }
  stage = 'start-harness';
  if (config.recoveryUI === true) harness = await createTrackerRecoveryUIHarness(config, profile);
  if (!harness) harness = await startTrackerSocketHarness(config, profile, center.probe);
  const sources = [Zotero.CitationTracker];
  await IOUtils.writeUTF8(PathUtils.join(profile, harness.recoveryOnly ? 'socket-upgrade-ready.json' : 'socket-ready.json'), JSON.stringify({ runID: config.runID, passed: true }));
  const end = Date.now() + (config.uiAudit ? 180000 : 90000);
  while (!stopped && Date.now() < end) {
    const file = PathUtils.join(profile, 'socket-control.json');
    if (await IOUtils.exists(file)) {
      stage = 'read-control';
      const request = JSON.parse(await IOUtils.readUTF8(file));
      await IOUtils.remove(file);
      if (request.runID === config.runID && request.id !== last) {
        last = request.id; let result = { passed: true };
        const authority = harness.authority;
        stage = request.action;
        if (config.preferencesUI === true && /^ui-/.test(request.action)) result.ui = await MCPPreferencesProbe.run(request.action, profile, request.clientId);
        else if (harness.recoveryOnly) {
          if (request.action === 'stats') { result.recovery = harness.view(); result.service = harness.diagnostics(); }
          else if (request.action === 'stop') stopped = true;
          else result.passed = false;
        }
        else switch (request.action) {
          case 'policy': await authority.setPolicy(['synthetic.alpha','citation-tracker']); break;
          case 'open-alpha': await authority.openWindow(['synthetic.alpha']); break;
          case 'open-tracker': await authority.openWindow(['citation-tracker']); break;
          case 'approve': await authority.approve(authority.pendingConfirmation().sessionId); break;
          case 'pause': await authority.pause(); break;
          case 'resume': await harness.service.resume(); break;
          case 'service-enable': await harness.service.setEnabled(true); break;
          case 'service-disable': await harness.service.setEnabled(false); break;
          case 'service-resume-rejected':
            try { await harness.service.resume(); result.passed = false; } catch { result.rejected = true; } break;
          case 'revoke': for (const c of authority.clients()) if (c.sources.includes('citation-tracker')) await authority.revoke(c.clientId); break;
          case 'bump-cache': Zotero.CitationTracker.fixture.bumpCache(); break;
          case 'source-corrupt': Zotero.CitationTracker.fixture.setSourceState('corrupt'); break;
          case 'source-recovery-required': Zotero.CitationTracker.fixture.setSourceState('recovery-required'); break;
          case 'source-ready': Zotero.CitationTracker.fixture.setSourceState('ready'); break;
          case 'settings-failure': harness.setSettingsUnavailable(true); break;
          case 'settings-recover': harness.setSettingsUnavailable(false); break;
          case 'source-disable': await sourceAddon.disable(); await until(() => !Zotero.CitationTracker); break;
          case 'source-enable': await sourceAddon.enable(); await until(() => center.probe.current()); sources.push(Zotero.CitationTracker); await harness.rebind(); break;
          case 'stats': result.cacheReads = sources.reduce((n, source) => n + source.fixture.calls.reads, 0);
            result.policySources = authority.settings().sources; result.clients = authority.settings().clients.length;
            result.service = harness.diagnostics(); break;
          case 'stop': stopped = true; break;
          default: result = { passed: false };
        }
        const reply = PathUtils.join(profile, 'socket-control-result.json');
        await IOUtils.writeUTF8(reply, JSON.stringify({ runID: config.runID, id: request.id, ...result }), { tmpPath: reply + '.tmp', flush: true });
      }
    }
    if (!stopped) await Zotero.Promise.delay(25);
  }
  if (config.preferencesUI === true) MCPPreferencesProbe.close();
  await harness.stop();
  // Match the lifecycle probe: complete the fixture's deliberately asynchronous
  // cleanup before asking Zotero to exit. isActive alone is not completion.
  stage = 'fixture-cleanup'; await centerAddon.disable(); await sourceAddon.disable();
  const cleanupEnd = Date.now() + 8000;
  while ((Zotero.CitationTracker || Zotero.__mcpTrackerNativeCenter) && Date.now() < cleanupEnd) await Zotero.Promise.delay(25);
  const fixturesRemoved = !Zotero.CitationTracker && !Zotero.__mcpTrackerNativeCenter && center.stats.listeners === 0 && center.stats.observers === 0;
  const forbiddenIO = sources.reduce((n, source) => n + source.fixture.forbiddenIOCount(), 0);
  await IOUtils.writeUTF8(PathUtils.join(profile, 'socket-host-result.json'), JSON.stringify({ runID: config.runID, zoteroVersion: Zotero.version,
    passed: stopped && fixturesRemoved && forbiddenIO === 0 && harness.diagnostics().connections === 0, fixturesRemoved, forbiddenIO,
    sourceEpoch: sources[0].fixture.epoch, diagnostics: harness.diagnostics() }));
  Zotero.Utilities.Internal.quit(0);
}

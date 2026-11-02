// Native test orchestrator. Only installed alongside the two generated fixtures.
let stopped = false;
function startup() {
  void run().catch(async error => {
    const profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
    const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'tracker-native.json')));
    await IOUtils.writeUTF8(PathUtils.join(profile, 'native-result-' + config.round + '.json'), JSON.stringify({ syntheticOnly: true,
      runID: config.runID, round: config.round, checks: [], passed: false, failure: { stage: error?.message ?? 'driver-startup', name: error?.name ?? 'Error' } }));
    Zotero.Utilities.Internal.quit(0);
  });
}
function shutdown() { stopped = true; }
function install() {}
function uninstall() {}
async function run() {
  await Zotero.initializationPromise;
  Components.utils.importGlobalProperties(['AbortController']);
  const profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  const config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'tracker-native.json')));
  if (config.syntheticOnly !== true || config.schemaVersion !== 1) return;
  const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  const checks = [], sources = [], centers = [];
  let sourceAddon, centerAddon, verified = false, failure;
  const check = (name, condition) => { checks.push({ name, passed: !!condition }); if (!condition) throw new Error(name); };
  const until = async (name, predicate) => {
    const end = Date.now() + 8000;
    while (!predicate()) { if (stopped || Date.now() >= end) throw new Error('deadline:' + name); await Zotero.Promise.delay(25); }
  };
  const rejects = async (name, promise, code) => {
    try { await promise; check(name, false); } catch (error) { check(name, error?.message === code); }
  };
  const signal = () => new AbortController().signal;
  const authorize = () => {};
  const fileSpec = path => { const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(path); return Services.io.newFileURI(file).spec; };
  let firstEpoch;
  try {
    sourceAddon = await AddonManager.getAddonByID(config.sourceID); centerAddon = await AddonManager.getAddonByID(config.centerID);
    check('native-source-exact-generated-path', sourceAddon.getResourceURI('bootstrap.js').spec === fileSpec(PathUtils.join(config.folders.source, 'bootstrap.js')));
    check('native-center-exact-generated-path', centerAddon.getResourceURI('bootstrap.js').spec === fileSpec(PathUtils.join(config.folders.center, 'bootstrap.js')));
    verified = true;
    // Previous round intentionally disabled both fixtures. Native userDisabled
    // persists across host restart; enable only these path-verified test add-ons.
    if (!sourceAddon.isActive) await sourceAddon.enable();
    if (!centerAddon.isActive) await centerAddon.enable();
    await until('initial-addons', () => Zotero.CitationTracker?.api?.mcpSyntheticRead && Zotero.__mcpTrackerNativeCenter);
    check('native-fixed-id-version-active', sourceAddon.id === 'zotero-citation-tracker@wangshang-one' && sourceAddon.version === '0.20.1' && sourceAddon.isActive);
    sources.push(Zotero.CitationTracker); centers.push(Zotero.__mcpTrackerNativeCenter);
    await sourceAddon.disable(); await centerAddon.disable();
    // Native disable completion precedes Zotero's asynchronous bootstrap
    // cleanup. Observe source cleanup explicitly; do not infer it from isActive.
    await until('initial-cleanup', () => !Zotero.CitationTracker && !Zotero.__mcpTrackerNativeCenter);
    check('initial-fixtures-removed', !Zotero.CitationTracker && !Zotero.__mcpTrackerNativeCenter);
    check('initial-center-listeners-detached', centers[0].stats.listeners === 0 && centers[0].stats.observers === 0);

    // Center first, source absent. No fabricated native descriptor/global binding.
    await centerAddon.enable();
    await until('center-first', () => Zotero.__mcpTrackerNativeCenter);
    const center = Zotero.__mcpTrackerNativeCenter; centers.push(center); await center.probe.whenIdle();
    check('center-first-no-source', center.probe.current() === undefined && center.probe.status === 'absent');
    await sourceAddon.enable(); await until('center-first-registration', () => center.probe.current());
    const source = Zotero.CitationTracker; sources.push(source); firstEpoch = source.fixture.epoch;
    const lease = center.probe.current(), api = source.api.mcpSyntheticRead;
    check('native-api-associated-with-current-instance', lease.runtimeEpoch === firstEpoch && lease.owner === sourceAddon.id);
    check('registration-does-not-read-cache', source.fixture.calls.stats.length === 0);
    const records = []; let continuation;
    do { const page = await lease.read({ limit: 2, ...(continuation ? { continuation } : {}) }, signal(), authorize);
      records.push(...page.records); continuation = page.next; } while (continuation);
    check('native-record-pagination-seven-distinct-items', records.length === 7 && new Set(records.map(row => row.id)).size === 7);
    check('native-cache-current-and-uninitialized', records[0].metadata.availability === 'current' && records[6].metadata.availability === 'not-requested');
    const page = await lease.read({ limit: 2 }, signal(), authorize), reads = source.fixture.calls.reads;
    await rejects('native-authorization-before-source', lease.read({ limit: 1 }, signal(), () => { throw new Error('FORBIDDEN'); }), 'FORBIDDEN');
    check('native-denied-request-no-cache-read', reads === source.fixture.calls.reads);
    const { TRACKER_FIXTURE_TOPIC } = ChromeUtils.importESModule('resource://mcp-tracker-native-center/tracker-native-inventory.sys.mjs');
    Services.obs.notifyObservers({}, TRACKER_FIXTURE_TOPIC, 'ready'); Services.obs.notifyObservers({}, TRACKER_FIXTURE_TOPIC, 'ready');
    await center.probe.whenIdle(); check('native-duplicate-ready-one-registration', center.probe.current() === lease);
    source.fixture.bumpCache();
    await rejects('native-cache-revision-rejects-continuation', lease.read({ limit: 2, continuation: page.next }, signal(), authorize), 'STATE_CHANGED');

    // Real source disable while an injected cache read ignores cancellation.
    source.fixture.blockCache();
    const reading = lease.read({ limit: 1 }, signal(), authorize);
    const cancelled = rejects('native-source-disable-cancels-read', reading, 'CANCELLED');
    await until('blocked-source-cache', () => source.fixture.entered);
    const disabling = sourceAddon.disable();
    await until('shutdown-start', () => source.fixture.shutdownStarted);
    check('native-source-revoked-before-cleanup-await', !source.fixture.shutdownEnded && !center.probe.current());
    check('native-source-cache-signal-aborted', source.fixture.aborted); await cancelled; await disabling;
    await until('source-cleanup-ended', () => source.fixture.shutdownEnded && center.stats.events.includes('onDisabled'));
    source.fixture.releaseCache(); await Zotero.Promise.delay(50);
    check('native-old-source-cleanup-completed', source.fixture.shutdownEnded && !Zotero.CitationTracker);
    await rejects('native-old-source-lease-unavailable', lease.read({ limit: 1 }, signal(), authorize), 'PROVIDER_UNAVAILABLE');
    check('native-disabling-events-received', center.stats.events.includes('onDisabling') && center.stats.events.includes('onDisabled'));

    await sourceAddon.enable(); await until('source-reenabled', () => center.probe.current());
    const nextSource = Zotero.CitationTracker; sources.push(nextSource);
    const nextLease = center.probe.current();
    check('native-reenable-new-instance-api-epoch', nextSource !== source && nextSource.api.mcpSyntheticRead !== api && nextLease.runtimeEpoch !== firstEpoch);
    Services.obs.notifyObservers({ wrappedJSObject: { instance: source, api } }, TRACKER_FIXTURE_TOPIC, 'invalidating'); api.dispose(); lease.dispose();
    check('native-late-old-retirement-retains-new-registration', center.probe.current() === nextLease);
    await rejects('native-source-restart-invalidates-old-cursor', nextLease.read({ limit: 2, continuation: page.next }, signal(), authorize), 'STATE_CHANGED');

    // Actual center disable/enable, source remains independently alive.
    const currentPage = await nextLease.read({ limit: 2 }, signal(), authorize);
    nextSource.fixture.blockCache();
    const centerReading = nextLease.read({ limit: 1 }, signal(), authorize);
    const centerCancelled = rejects('native-center-disable-cancels-read', centerReading, 'CANCELLED');
    await until('blocked-center-cache', () => nextSource.fixture.entered);
    await centerAddon.disable(); await centerCancelled; nextSource.fixture.releaseCache();
    check('native-center-removes-api-and-listeners', !Zotero.__mcpTrackerNativeCenter && center.stats.listeners === 0 && center.stats.observers === 0);
    check('native-source-independent-of-center', sourceAddon.isActive && nextSource.data.alive && !nextSource.api.mcpSyntheticRead.disposed);
    await centerAddon.enable(); await until('source-first-registration', () => Zotero.__mcpTrackerNativeCenter?.probe.current());
    const newCenter = Zotero.__mcpTrackerNativeCenter; centers.push(newCenter);
    const currentLease = newCenter.probe.current();
    check('native-source-first-load-order', currentLease.runtimeEpoch === nextSource.fixture.epoch);
    nextLease.dispose(); check('native-old-center-handle-cannot-remove-new', newCenter.probe.current() === currentLease);
    await rejects('native-center-restart-invalidates-cursor', currentLease.read({ limit: 2, continuation: currentPage.next }, signal(), authorize), 'STATE_CHANGED');
    check('native-read-after-both-restarts', (await currentLease.read({ limit: 2 }, signal(), authorize)).records.length === 2);
    check('native-one-listener-and-observer', newCenter.stats.listeners === 1 && newCenter.stats.observers === 1);
  } catch (error) { failure = { stage: error?.message ?? 'native-failure', name: error?.name ?? 'Error' }; }
  finally {
    if (verified) {
      try { if (centerAddon.isActive) await centerAddon.disable(); } catch { checks.push({ name: 'center-cleanup', passed: false }); }
      try {
        if (sourceAddon.isActive) await sourceAddon.disable();
        await until('final-fixture-cleanup', () => !Zotero.CitationTracker && !Zotero.__mcpTrackerNativeCenter);
      } catch { checks.push({ name: 'source-cleanup', passed: false }); }
    }
    for (const source of sources) source.fixture.releaseCache();
    checks.push({ name: 'all-native-center-listeners-removed', passed: centers.every(center => center.stats.listeners === 0 && center.stats.observers === 0) });
    checks.push({ name: 'generated-source-forbidden-io-zero', passed: sources.every(source => source.fixture.forbiddenIOCount() === 0) });
    checks.push({ name: 'native-fixture-globals-removed', passed: !Zotero.CitationTracker && !Zotero.__mcpTrackerNativeCenter });
    const result = { syntheticOnly: true, runID: config.runID, round: config.round, firstEpoch, zoteroVersion: Zotero.version,
      checks, failure, nativeEvents: centers.map(center => center.stats.events), passed: !failure && checks.every(check => check.passed) };
    await IOUtils.writeUTF8(PathUtils.join(profile, 'native-result-' + config.round + '.json'), JSON.stringify(result));
    Zotero.Utilities.Internal.quit(0);
  }
}

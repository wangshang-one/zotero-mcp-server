// Product startup owns one lifetime. Late work from a stopped lifetime cannot
// construct a source, reopen listening, or publish a settings API after unload.
const { classes: Cc, interfaces: Ci } = Components;
let activeRun;
function install() {}
function uninstall() {}
function startup({ rootURI }) {
  const previous = activeRun,
    run = createRun(rootURI, previous);
  activeRun = run;
  // Do not make Zotero's add-on startup wait on its own initializationPromise.
}
function shutdown() {
  return activeRun?.stop() ?? Promise.resolve();
}
function createRun(rootURI, previous) {
  let host,
    source,
    transport,
    resource,
    disposeSettings,
    disposeNotebookUI,
    link,
    hostClosing,
    disposing,
    closing;
  let stopping = false,
    cleanupFailed = false;
  const current = () => {
    if (stopping || activeRun !== run) throw new Error('MCP_STARTUP_CANCELLED');
  };
  const wait = async (action) => {
    current();
    const value = await action();
    current();
    return value;
  };
  const safely = (action) => {
    try {
      return action();
    } catch {
      cleanupFailed = true;
    }
  };
  function restrict() {
    stopping = true;
    if (link) {
      const owned = link;
      link = undefined;
      safely(() => {
        if (Zotero.MCPServer?.settings === owned) delete Zotero.MCPServer;
      });
      safely(() => owned.dispose());
      safely(() =>
        Services.obs.notifyObservers(null, 'zotero-mcp-server-settings-lifecycle', 'invalidating'),
      );
    }
    if (disposeSettings) {
      const remove = disposeSettings;
      disposeSettings = undefined;
      safely(remove);
    }
    safely(() => disposeNotebookUI?.());
    disposeNotebookUI = undefined;
    safely(() => transport?.stop());
    if (host && !hostClosing) {
      hostClosing = Promise.resolve(safely(() => host.close()));
      // Observe a failed close immediately, while initialization is still settling.
      hostClosing.catch(() => {});
    }
  }
  function dispose() {
    if (!disposing)
      disposing = (async () => {
        restrict();
        if (hostClosing) {
          try {
            await hostClosing;
          } catch {
            cleanupFailed = true;
          }
        }
        // Also owns the Notifier subscription if host construction failed halfway.
        try {
          await source?.close();
        } catch {
          cleanupFailed = true;
        }
        source = undefined;
        host = undefined;
        safely(() => resource?.setSubstitution('zotero-mcp-local', null));
        resource = undefined;
        if (cleanupFailed) throw new Error('MCP_SHUTDOWN_FAILED');
      })();
    return disposing;
  }
  const run = {
    ready: undefined,
    stop() {
      if (closing) return closing;
      let done, failed;
      closing = new Promise((resolve, reject) => {
        done = resolve;
        failed = reject;
      });
      // Revoke immediately, before waiting for any startup I/O or native cleanup.
      restrict();
      void run.ready.then(dispose, dispose).then(done, failed);
      return closing;
    },
  };
  run.ready = Promise.resolve()
    .then(async () => {
      // A replacement cannot acquire the old run's fixed resource namespaces.
      if (previous) await previous.stop();
      current();
      await initialize();
    })
    .catch(async (error) => {
      const cancelled = stopping || activeRun !== run;
      await dispose().catch(() => {});
      if (!cancelled)
        Services.prompt.alert(
          null,
          'Zotero MCP Server',
          error?.code === 'RE_PAIR_REQUIRED' || error?.message === 'RE_PAIR_REQUIRED'
            ? 'Re-pair required. The saved Zotero MCP state uses a different format and was preserved. See LOCAL-INSTALL.md. / 需要重新配对。原状态已保留。请参阅 LOCAL-INSTALL.md。'
            : 'Local bridge initialization failed. Existing state was preserved. Check the selected port and reload the add-on. / 本地桥接初始化失败，原状态已保留。请检查端口并重新加载插件。',
        );
    });
  async function initialize() {
    await wait(() => Zotero.initializationPromise);
    const component = (contract, type) => Cc[contract].createInstance(Ci[type]),
      id = () => Services.uuid.generateUUID().toString().replace(/[{}]/g, ''),
      secret = () =>
        Array.from(
          component('@mozilla.org/security/random-generator;1', 'nsIRandomGenerator').generateRandomBytes(32),
          (byte) => byte.toString(16).padStart(2, '0'),
        ).join('');
    const hash = (value) => {
      const bytes = new TextEncoder().encode(value),
        digest = component('@mozilla.org/security/hash;1', 'nsICryptoHash');
      digest.init(digest.SHA256);
      digest.update(bytes, bytes.length);
      return Array.from(digest.finish(false), (char) =>
        char.charCodeAt(0).toString(16).padStart(2, '0'),
      ).join('');
    };
    const runtime = {
      now: Date.now,
      createId: id,
      sha256: hash,
      schedule(callback, ms) {
        const timer = component('@mozilla.org/timer;1', 'nsITimer');
        timer.initWithCallback(callback, ms, 0);
        return () => timer.cancel();
      },
    };
    const directory = PathUtils.join(
      Services.dirsvc.get('ProfD', Ci.nsIFile).path,
      'zotero-mcp-server-wangshang-one',
    );
    await wait(() => IOUtils.makeDirectory(directory, { ignoreExisting: true }));
    const readStateText = async (path, max) => {
      try {
        const stat = await IOUtils.stat(path);
        if (stat.type !== 'regular' || stat.size > max) throw new Error();
        const bytes = await IOUtils.read(path, { maxBytes: max + 1 });
        if (bytes.length > max) throw new Error();
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (error) {
        if (error.name === 'NotFoundError') return undefined;
        throw error;
      }
    };
    const writeStateText = (path, text) =>
      IOUtils.writeUTF8(path, text, { tmpPath: path + '.tmp-' + id(), flush: true });
    const store = (name, max) => {
      const path = PathUtils.join(directory, name + '.json');
      let known;
      const load = async () => {
        known = await readStateText(path, max);
        return known === undefined ? undefined : JSON.parse(known);
      };
      return {
        load,
        async save(value) {
          const expected = known;
          await load();
          if (known !== expected) throw new Error('STATE_CHANGED');
          const text = JSON.stringify(value);
          if (new TextEncoder().encode(text).length > max) throw new Error();
          await writeStateText(path, text);
          known = text;
        },
      };
    };
    const identityStore = store('instance', 2048);
    let identity = await wait(() => identityStore.load());
    if (identity === undefined) {
      identity = { format: 'zotero-mcp-instance', schemaVersion: 1, instanceId: id() };
      await wait(() => identityStore.save(identity));
    }
    if (
      identity &&
      typeof identity === 'object' &&
      'schemaVersion' in identity &&
      (identity.schemaVersion !== 1 || identity.format !== 'zotero-mcp-instance')
    )
      throw new Error('RE_PAIR_REQUIRED');
    if (
      !identity ||
      Object.keys(identity).sort().join(',') !== 'format,instanceId,schemaVersion' ||
      !/^[a-f0-9-]{36}$/.test(identity.instanceId)
    )
      throw new Error();
    const port = Services.prefs.getIntPref('extensions.zotero-mcp-server-wangshang-one.port', 23129);
    if (port < 1024 || port > 65535) throw new Error();
    resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
    resource.setSubstitution('zotero-mcp-local', Services.io.newURI(rootURI));
    const { NativeLibraryReader } = ChromeUtils.importESModule(
      'resource://zotero-mcp-local/library-read-native.sys.mjs',
    );
    const { NativeNoteAdapter } = ChromeUtils.importESModule(
      'resource://zotero-mcp-local/note-native.sys.mjs',
    );
    const { NotebookProtectionStore, NOTEBOOK_PROTECTION_BYTES, notebookProtectionKey } =
      ChromeUtils.importESModule('resource://zotero-mcp-local/notebook-protection.sys.mjs');
    const { createNoteReadHost, OPERATION_LOG_BYTES } = ChromeUtils.importESModule(
      'resource://zotero-mcp-local/note-read-host.sys.mjs',
    );
    const { createNativeReadSocket } = ChromeUtils.importESModule(
      'resource://zotero-mcp-local/native-read-socket.sys.mjs',
    );
    const { requireAvailableNativePort } = ChromeUtils.importESModule(
      'resource://zotero-mcp-local/native-port-probe.sys.mjs',
    );
    const { createSettingsLink } = ChromeUtils.importESModule(
      'resource://zotero-mcp-local/settings-link.sys.mjs',
    );
    const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs'),
      { NetUtil } = ChromeUtils.importESModule('resource://gre/modules/NetUtil.sys.mjs');
    const notebookIndexPath = PathUtils.join(directory, 'notebook-index.json');
    const protectionPath = PathUtils.join(directory, 'notebook-protection.json');
    const protection = new NotebookProtectionStore({
      ...store('notebook-protection', NOTEBOOK_PROTECTION_BYTES),
      async moveToBackup() {
        try {
          await IOUtils.move(protectionPath, protectionPath + '.bak', { noOverwrite: false });
        } catch (error) {
          if (error.name !== 'NotFoundError') throw error;
        }
      },
    });
    source = new NativeLibraryReader(Zotero, {
      hash,
      stat: (path) => IOUtils.stat(path),
      read: (path, options) => IOUtils.read(path, options),
      yield: () => Zotero.Promise.delay(0),
      schedule: runtime.schedule,
      itemsErased: (items) =>
        protection
          .prune(
            new Map(
              items.map(({ identity, key }) => [notebookProtectionKey(identity, key, hash), new Set()]),
            ),
          )
          .catch(() => {}),
      notebookIndex: {
        profile: identity.instanceId,
        now: runtime.now,
        read: (max) => readStateText(notebookIndexPath, max),
        write: (text) => writeStateText(notebookIndexPath, text),
      },
    });
    current();
    const serviceStore = store('service', 2048),
      available = () =>
        requireAvailableNativePort(
          {
            connect: (target) =>
              Cc['@mozilla.org/network/socket-transport-service;1']
                .getService(Ci.nsISocketTransportService)
                .createTransport([], '127.0.0.1', target, null, null),
            thread: Services.tm.currentThread,
            asyncOutput: Ci.nsIAsyncOutputStream,
            connectedStatus: Ci.nsISocketTransport.STATUS_CONNECTED_TO,
            refusedStatus: Components.results.NS_ERROR_CONNECTION_REFUSED,
            schedule: runtime.schedule,
          },
          port,
        );
    host = createNoteReadHost({
      instanceId: identity.instanceId,
      runtime,
      pairingRuntime: {
        now: Date.now,
        id,
        secret,
        code: () => String(parseInt(secret().slice(0, 8), 16) % 1000000).padStart(6, '0'),
        hash,
        equal: (a, b) => a === b,
      },
      pairingStore: store('authority', 128 * 1024),
      scopeStore: store('library-scope', 8192),
      serviceStore,
      operationStore: store('operation-log', OPERATION_LOG_BYTES),
      noteAdapter: new NativeNoteAdapter(Zotero, hash, runtime.schedule, protection),
      source,
      userLibraryID: Zotero.Libraries.userLibraryID,
      directory: () => source.directory(),
      tracker: {
        manager: AddonManager,
        observers: Services.obs,
        currentSource: () => Zotero.CitationTracker,
      },
      startListening: () => transport.start(port),
      stopListening: () => transport?.stop(),
      listening: () => !!transport?.listening,
    });
    transport = createNativeReadSocket({
      component,
      thread: Services.tm.currentThread,
      asyncInput: Ci.nsIAsyncInputStream,
      handle: (...args) => host.router.handle(...args),
      schedule: runtime.schedule,
      copy: (...args) => NetUtil.asyncCopy(...args),
      onStopped: () => {
        void host?.backend.pause().catch(() => {});
      },
    });
    if ((await wait(() => serviceStore.load()))?.enabled === true) await wait(available);
    await wait(() => host.initialize());
    disposeNotebookUI = source.startNotebook((parent, note) =>
      host.operations.markNotebookReviewed(parent, note),
    );
    host.backend.notebookDiagnostics = () => source.notebookDiagnostics();
    host.backend.notebookProtectionUnavailable = () => protection.unavailable;
    host.backend.resetNotebookProtection = () => {
      current();
      return host.operations.resetNotebookProtection();
    };
    const setEnabled = host.backend.setServiceEnabled;
    host.backend.setServiceEnabled = async (enabled) => {
      current();
      if (enabled && !transport.listening) await wait(available);
      current();
      await setEnabled(enabled);
    };
    const { registerLiveSettings } = ChromeUtils.importESModule(
      'resource://zotero-mcp-local/live-settings.sys.mjs',
    );
    // Capture the disposer before checking cancellation: registration may settle
    // after shutdown, and its newly returned resources still belong to this run.
    disposeSettings = await registerLiveSettings(rootURI, host.backend, {
      instanceId: identity.instanceId,
      port,
      runtime,
    });
    current();
    link = createSettingsLink(() => Zotero.Utilities.Internal.openPreferences('zotero-mcp-read-preferences'));
    Zotero.MCPServer = { settings: link };
    Services.obs.notifyObservers(null, 'zotero-mcp-server-settings-lifecycle', 'ready');
  }
  return run;
}

/** Native preferences registration for the local product, not a test driver. */
const { classes: Cc, interfaces: Ci } = Components;
const NOTE_REVIEW_COOLDOWN_MS = 10_000;
const NOTE_DIALOG_URL = 'chrome://zotero-mcp-library-read/content/ui/note-confirmation.xhtml';
export async function registerLiveSettings(rootURI, backend, connection) {
  const resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler),
    disposers = new Set();
  let pane,
    chrome,
    settings,
    noteDialog,
    cancelNoteWake,
    disposed = false;
  const cooldowns = new Map();
  const showNextNote = () => {
    void Promise.resolve()
      .then(() => {
        if (!disposed && !noteDialog) openNoteReview();
      })
      .catch(() => {
        // The request remains available in preferences if the main window is unavailable.
      });
  };
  function openNoteReview(id, fallbackWindow) {
    if (disposed) return;
    if (noteDialog) {
      if (id) noteDialog.focus();
      return;
    }
    const now = connection.runtime.now();
    for (const [client, until] of cooldowns) {
      if (until <= now) cooldowns.delete(client);
    }
    const pending = backend.noteOperations?.() ?? [];
    const row = pending.find(
      (entry) => (id === undefined || entry.id === id) && !cooldowns.has(entry.client),
    );
    if (id === undefined || row) {
      cancelNoteWake?.();
      cancelNoteWake = undefined;
    }
    if (!row) {
      if (id === undefined && pending.length) {
        const earliest = Math.min(...pending.map((entry) => cooldowns.get(entry.client)));
        cancelNoteWake = connection.runtime.schedule(showNextNote, earliest - now);
      }
      return;
    }
    const window = Zotero.getMainWindow() ?? fallbackWindow;
    if (!window) return;
    const name =
      backend.operationActor?.(row.client) ??
      backend.view().clients.find((client) => client.clientId === row.client)?.name ??
      row.client;
    const confirm = (itemIds) => backend.confirmNote(row.id, row.client, itemIds);
    let committed = false,
      cancellation;
    const cancel = () => (cancellation ??= confirm([]));
    const opened = window.openDialog(
      NOTE_DIALOG_URL,
      'zotero-mcp-note-confirmation',
      'chrome,centerscreen,resizable,dialog=no',
      {
        snapshot: { ...row, name },
        async accept(itemIds) {
          const result = await confirm(itemIds);
          committed = result.state === 'committed';
          return result;
        },
        cancel,
        pause: row.operatorUndo ? undefined : () => backend.setClientWrite(row.client, false),
      },
    );
    noteDialog = opened;
    const closed = () => {
      noteDialog = undefined;
      if (disposed) return;
      if (committed) showNextNote();
      else {
        cooldowns.set(row.client, connection.runtime.now() + NOTE_REVIEW_COOLDOWN_MS);
        // Closing the window is equivalent to declining a still-pending review.
        void cancel().then(showNextNote, showNextNote);
      }
    };
    const loaded = () => {
      if (disposed || opened.document.documentURI !== NOTE_DIALOG_URL) return;
      opened.removeEventListener('load', loaded);
      opened.addEventListener('unload', closed, { once: true });
    };
    opened.addEventListener('load', loaded);
    if (opened.document.readyState === 'complete') loaded();
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    let failed = false;
    const release = (action) => {
      try {
        action();
      } catch {
        failed = true;
      }
    };
    for (const remove of disposers) release(remove);
    disposers.clear();
    release(() => cancelNoteWake?.());
    release(() => noteDialog?.close());
    release(() => {
      if (settings && Zotero.__mcpTrackerSettings === settings) delete Zotero.__mcpTrackerSettings;
    });
    if (pane) release(() => Zotero.PreferencePanes.unregister(pane));
    if (chrome) release(() => chrome.destruct());
    release(() => resource.setSubstitution('zotero-mcp-library-read', null));
    if (failed) throw new Error('MCP_SETTINGS_CLEANUP_FAILED');
  };
  try {
    resource.setSubstitution('zotero-mcp-library-read', Services.io.newURI(rootURI));
    const startup = Cc['@mozilla.org/addons/addon-manager-startup;1'].getService(Ci.amIAddonManagerStartup);
    chrome = startup.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [
      ['content', 'zotero-mcp-library-read', rootURI],
    ]);
    const { mountPreferences } = ChromeUtils.importESModule(
      'resource://zotero-mcp-library-read/settings-ui.sys.mjs',
    );
    const { documentNotePreview } = ChromeUtils.importESModule(
      'resource://zotero-mcp-library-read/ui/note-preview.sys.mjs',
    );
    settings = {
      attach(window) {
        if (disposed) throw new Error('PROVIDER_UNAVAILABLE');
        const remove = mountPreferences(
          window,
          backend,
          'chrome://zotero-mcp-library-read/content/ui/confirmation.xhtml',
          () => disposers.delete(remove),
          (id) => openNoteReview(id, window),
          (html) => documentNotePreview(window.document, html),
        );
        disposers.add(remove);
        const doc = window.document,
          paragraph = doc.createElementNS('http://www.w3.org/1999/xhtml', 'p');
        paragraph.textContent = '127.0.0.1:' + connection.port + ' · ' + connection.instanceId;
        paragraph.style.userSelect = 'text';
        doc.getElementById('zmp-settings').prepend(paragraph);
      },
    };
    Zotero.__mcpTrackerSettings = settings;
    pane = await Zotero.PreferencePanes.register({
      pluginID: 'zotero-mcp-server@wangshang-one',
      id: 'zotero-mcp-read-preferences',
      label: 'Zotero MCP Server',
      src: rootURI + 'ui/preferences.xhtml',
      image: 'chrome://zotero/skin/20/universal/cog.svg',
    });
    if (backend.onNotePending) {
      disposers.add(backend.onNotePending(showNextNote));
      showNextNote();
    }
    return dispose;
  } catch (error) {
    try {
      dispose();
    } catch {
      /* Preserve initialization failure after attempting every cleanup. */
    }
    throw error;
  }
}

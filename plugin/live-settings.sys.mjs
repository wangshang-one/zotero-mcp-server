/** Native preferences registration for the local product, not a test driver. */
const { classes: Cc, interfaces: Ci } = Components;
export async function registerLiveSettings(rootURI, backend, connection) {
  const resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler),
    disposers = new Set();
  let pane,
    chrome,
    settings,
    disposed = false;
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
    settings = {
      attach(window) {
        if (disposed) throw new Error('PROVIDER_UNAVAILABLE');
        const remove = mountPreferences(
          window,
          backend,
          'chrome://zotero-mcp-library-read/content/ui/confirmation.xhtml',
          () => disposers.delete(remove),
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

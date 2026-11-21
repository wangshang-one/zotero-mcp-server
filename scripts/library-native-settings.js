// Trusted native preferences registration for the generated Library probe host. No remote route.
export async function registerLibrarySettings(config, rootURI, backend) {
  if (config.generatedOnly !== true || config.preferencesUI !== true || config.readV1 !== true)
    throw new Error('INVALID_PROBE_CONFIG');
  const resourceName = 'zotero-mcp-library-read',
    disposers = new Set();
  const resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
  resource.setSubstitution(resourceName, Services.io.newURI(rootURI));
  let chrome, pane;
  const dispose = () => {
    disposers.forEach((remove) => remove());
    disposers.clear();
    delete Zotero.__mcpTrackerSettings;
    if (pane) {
      Zotero.PreferencePanes.unregister(pane);
      pane = undefined;
    }
    chrome?.destruct();
    chrome = undefined;
    resource.setSubstitution(resourceName, null);
  };
  try {
    const startup = Cc['@mozilla.org/addons/addon-manager-startup;1'].getService(Ci.amIAddonManagerStartup);
    chrome = startup.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [
      ['content', resourceName, rootURI],
    ]);
    const { mountPreferences } = ChromeUtils.importESModule(`resource://${resourceName}/settings-ui.sys.mjs`);
    Zotero.__mcpTrackerSettings = {
      attach(window) {
        let remove;
        remove = mountPreferences(
          window,
          backend,
          `chrome://${resourceName}/content/ui/confirmation.xhtml`,
          () => disposers.delete(remove),
        );
        disposers.add(remove);
      },
    };
    pane = await Zotero.PreferencePanes.register({
      pluginID: config.centerID,
      id: 'zotero-mcp-read-preferences',
      label: 'Zotero MCP Server',
      src: rootURI + 'ui/preferences.xhtml',
      image: 'chrome://zotero/skin/20/universal/cog.svg',
    });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

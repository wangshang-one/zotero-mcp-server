// Trusted native registration for the explicit generated host. No remote route.
export async function registerTrackerSettings(config, rootURI, backend, recoveryOnly = false) {
  if (config.syntheticOnly !== true || config.preferencesUI !== true) throw new Error('INVALID_PROBE_CONFIG');
  const resourceName = config.readV5 ? 'zotero-mcp-library-read' : config.readV4 ? 'zotero-mcp-tracker-read' : 'zotero-mcp-tracker-generated', disposers = new Set();
  const resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
  resource.setSubstitution(resourceName, Services.io.newURI(rootURI));
  let chrome, pane, referencePane;
  const dispose = () => {
    disposers.forEach(remove => remove()); disposers.clear(); delete Zotero.__mcpTrackerSettings;
    if (pane) { Zotero.PreferencePanes.unregister(pane); pane = undefined; }
    if (referencePane) { Zotero.PreferencePanes.unregister(referencePane); referencePane = undefined; }
    chrome?.destruct(); chrome = undefined; resource.setSubstitution(resourceName, null);
  };
  try {
    const startup = Cc['@mozilla.org/addons/addon-manager-startup;1'].getService(Ci.amIAddonManagerStartup);
    chrome = startup.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [['content', resourceName, rootURI]]);
    const { mountPreferences, mountRecoveryPreferences } = ChromeUtils.importESModule(`resource://${resourceName}/settings-ui.sys.mjs`);
    Zotero.__mcpTrackerSettings = { attach(window) {
      let remove;
      remove = (recoveryOnly ? mountRecoveryPreferences : mountPreferences)(window, backend, `chrome://${resourceName}/content/ui/confirmation.xhtml`,
        () => disposers.delete(remove), recoveryOnly ? 'upgrade' : config.readV5 ? 'library-read-v5' : config.readV4 ? 'tracker-read-v4' : 'tracker-generated-v3');
      disposers.add(remove);
    } };
    pane = await Zotero.PreferencePanes.register({ pluginID: config.centerID, id: config.readV4 || config.readV5 ? 'zotero-mcp-read-preferences' : 'zotero-mcp-tracker-generated-preferences',
      label: 'Zotero MCP Server', src: rootURI + (recoveryOnly ? 'ui/recovery.xhtml' : 'ui/preferences.xhtml'), image: 'chrome://zotero/skin/20/universal/cog.svg' });
    if (config.uiAudit === true) referencePane = await Zotero.PreferencePanes.register({ pluginID: config.centerID,
      id: 'mcp-tracker-markup-reference', label: 'Citation Tracker (Markup Reference)', src: rootURI + 'ui/tracker-reference.xhtml' });
    return dispose;
  } catch (error) { dispose(); throw error; }
}

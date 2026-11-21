/** Settings link published as Zotero.MCPServer.settings so that Citation Tracker
 * can open this add-on's preferences pane. It carries no data or authority. */
export const settingsLinkOwner = 'zotero-mcp-server@wangshang-one';
export const settingsLifecycleTopic = 'zotero-mcp-server-settings-lifecycle';
/** Published by the owning native add-on only after registering its pane. */
export function createSettingsLink(open: () => void) {
  let disposed = false;
  return Object.freeze({
    contract: 'zotero.mcp.settings.read.v1' as const,
    owner: settingsLinkOwner,
    get disposed() {
      return disposed;
    },
    open() {
      if (disposed) throw new Error('PROVIDER_UNAVAILABLE');
      open();
    },
    dispose() {
      disposed = true;
    },
  });
}

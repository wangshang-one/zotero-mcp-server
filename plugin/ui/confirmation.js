// This chrome document is opened only by the trusted preferences controller.
window.addEventListener(
  'load',
  () => {
    const { mountConfirmation } = ChromeUtils.importESModule(
      'resource://zotero-mcp-library-read/settings-ui.sys.mjs',
    );
    void mountConfirmation(window);
  },
  { once: true },
);

window.addEventListener(
  'load',
  () => {
    const args = window.arguments[0],
      preview = args.snapshot,
      dialog = document.getElementById('zmp-note-confirmation'),
      acceptButton = dialog.getButton('accept'),
      cancelButton = dialog.getButton('cancel'),
      pauseButton = dialog.getButton('extra1');
    const get = (name) => document.getElementById('zmp-note-' + name);
    const localize = (element, key, values) => document.l10n.setAttributes(element, key, values);
    get('client').textContent = preview.name;
    get('target').textContent = preview.target.libraryID + ':' + preview.target.key;
    if (preview.parentTitle === null) localize(get('parent'), 'zmp-note-no-parent');
    else get('parent').textContent = preview.parentTitle;
    localize(get('kind'), preview.kind === 'append' ? 'zmp-note-append' : 'zmp-note-create');
    get('addition').textContent = preview.text;
    localize(acceptButton, 'zmp-approve');
    localize(cancelButton, 'zmp-cancel');
    localize(pauseButton, 'zmp-note-pause-client');
    dialog.defaultButton = 'cancel';
    cancelButton.focus();

    let busy = false,
      done = false;
    if (preview.kind === 'append') {
      try {
        const { notePreviewText } = ChromeUtils.importESModule(
          'resource://zotero-mcp-library-read/ui/note-preview.sys.mjs',
        );
        // No parsed node is added to the live chrome document.
        get('existing').textContent = notePreviewText(
          preview.beforeHTML,
          (html) => new DOMParser().parseFromString(html, 'text/html').body,
        );
        get('existing-section').hidden = false;
        get('addition').classList.add('zmp-note-highlight');
      } catch {
        done = true;
        acceptButton.disabled = true;
        localize(get('error'), 'zmp-note-preview-unavailable');
      }
    }
    function setBusy(value) {
      busy = value;
      acceptButton.disabled = busy || done;
      cancelButton.disabled = busy;
      pauseButton.disabled = busy;
    }
    document.addEventListener('dialogaccept', async (event) => {
      event.preventDefault();
      if (busy || done) return;
      setBusy(true);
      try {
        const result = await args.accept();
        done = true;
        if (result.state === 'committed') window.close();
        else localize(get('error'), 'zmp-note-result-' + result.state);
      } catch {
        done = true;
        localize(get('error'), 'zmp-note-result-unavailable');
      } finally {
        setBusy(false);
        cancelButton.focus();
      }
    });
    document.addEventListener('dialogcancel', async (event) => {
      event.preventDefault();
      if (busy) return;
      if (!done) {
        setBusy(true);
        try {
          await args.cancel();
        } catch {
          // Cancellation makes no write attempt.
        }
      }
      window.close();
    });
    document.addEventListener('dialogextra1', async (event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        await args.pause();
        window.close();
      } catch {
        localize(get('error'), 'zmp-note-result-unavailable');
      } finally {
        setBusy(false);
      }
    });
  },
  { once: true },
);

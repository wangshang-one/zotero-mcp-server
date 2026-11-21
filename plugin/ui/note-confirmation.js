window.addEventListener(
  'load',
  async () => {
    const args = window.arguments[0],
      dialog = document.getElementById('zmp-note-confirmation');
    // Display all untrusted content as text, never parsed note HTML.
    document.getElementById('zmp-note-preview').textContent = JSON.stringify(args.snapshot, null, 2);
    document.l10n.setAttributes(dialog.getButton('accept'), 'zmp-approve');
    document.l10n.setAttributes(dialog.getButton('cancel'), 'zmp-cancel');
    dialog.defaultButton = 'cancel';
    dialog.getButton('cancel').focus();
    let busy = false,
      done = false;
    document.addEventListener('dialogaccept', async (event) => {
      event.preventDefault();
      if (busy || done) return;
      busy = true;
      dialog.getButton('accept').disabled = true;
      try {
        if (Date.now() >= args.snapshot.expiresAt) throw new Error();
        await args.accept();
        done = true;
        window.close();
      } catch {
        document.l10n.setAttributes(document.getElementById('zmp-note-error'), 'zmp-state-changed');
      } finally {
        busy = false;
      }
    });
    document.addEventListener('dialogcancel', async (event) => {
      event.preventDefault();
      if (busy || done) return;
      busy = true;
      try {
        await args.cancel();
      } catch {
        /* Failure cannot approve a request; reload is required after a store fault. */
      } finally {
        done = true;
        window.close();
      }
    });
  },
  { once: true },
);

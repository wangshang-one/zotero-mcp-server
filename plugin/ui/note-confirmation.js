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
    const create = (name) => document.createElementNS('http://www.w3.org/1999/xhtml', name);
    const checks = [];
    let busy = false,
      done = false;
    function setBusy(value) {
      busy = value;
      acceptButton.disabled = busy || done || !checks.some(({ box }) => box.checked);
      cancelButton.disabled = busy;
      pauseButton.disabled = busy;
      for (const { box } of checks) box.disabled = busy || done;
    }
    get('client').textContent = preview.name;
    localize(acceptButton, 'zmp-approve');
    localize(cancelButton, 'zmp-cancel');
    localize(pauseButton, 'zmp-note-pause-client');
    pauseButton.hidden = !args.pause;
    dialog.defaultButton = 'cancel';
    cancelButton.focus();

    try {
      const { documentNotePreview } = ChromeUtils.importESModule(
        'resource://zotero-mcp-library-read/ui/note-preview.sys.mjs',
      );
      const { describeChange } = ChromeUtils.importESModule(
        'resource://zotero-mcp-local/note-mutation.sys.mjs',
      );
      const { operationField, renderOperationChange, renderMetadataChanges, renderNotebookChanges } =
        ChromeUtils.importESModule('resource://zotero-mcp-local/settings-ui.sys.mjs');
      const renderHTML = (html) => documentNotePreview(document, html);
      const addText = (section, key, text, highlighted = false, showEmpty = false) => {
        const heading = create('h3'),
          body = create('div');
        localize(heading, key);
        body.classList.add('zmp-note-text');
        if (highlighted) body.classList.add('zmp-note-highlight');
        if (showEmpty && !text.trim()) localize(body, 'zmp-change-notebook-my-notes-empty');
        else body.textContent = text;
        section.append(heading, body);
      };
      for (const item of preview.items) {
        const section = create('fieldset'),
          legend = create('legend'),
          label = create('label'),
          kind = create('span'),
          box = create('input'),
          parent = create('p');
        section.dataset.itemId = item.id;
        let destructiveFields;
        box.type = 'checkbox';
        box.checked = item.tier === 1;
        box.addEventListener('change', () => setBusy(false));
        checks.push({ id: item.id, box });
        const noteKind = {
          'note.create': item.reverses ? 'zmp-note-trash-created' : 'zmp-note-create',
          'note.append': item.reverses ? 'zmp-note-restore' : 'zmp-note-append',
          'note.replace': item.reverses ? 'zmp-note-restore' : 'zmp-note-replace',
        }[item.capability];
        if (noteKind) localize(kind, noteKind);
        else if (item.details) {
          const description = describeChange(
            item.target,
            item.capability,
            item.reverses,
            item.details,
            item.labels,
            item.metadata,
            item.identifierPreview,
            item.identifierOmissions,
            item.notebook,
            item.destructive,
          );
          if (item.destructive) destructiveFields = description.metadata;
          renderOperationChange(document, localize, kind, description);
        } else kind.textContent = item.capability;
        label.append(box, kind);
        if (item.tier === 2) {
          const tier = create('span');
          localize(tier, 'zmp-operation-tier2-item');
          label.append(tier);
        }
        legend.append(label);
        section.append(legend);
        if (!item.details || noteKind) {
          if (item.parentTitle === null) localize(parent, 'zmp-note-no-parent');
          else parent.append(operationField(document, localize, 'zmp-note-parent-title', item.parentTitle));
          section.append(parent);
        }
        const target = create('p');
        localize(target, 'zmp-note-target-id', { id: item.target.libraryID + ':' + item.target.key });
        section.append(target);
        if (!item.undoable) {
          const warning = create('p');
          warning.classList.add('zmp-operation-cannot-undo');
          localize(warning, 'zmp-operation-cannot-undo');
          section.append(warning);
        }
        if (item.trashAutoEmptyDays !== undefined) {
          const retention = create('p');
          localize(retention, 'zmp-operation-trash-retention', { days: item.trashAutoEmptyDays });
          section.append(retention);
        }
        const myNotes = item.capability === 'notebook.my-notes';
        if (item.beforeHTML !== null)
          addText(
            section,
            myNotes ? 'zmp-change-notebook-my-notes-before' : 'zmp-note-existing-label',
            renderHTML(item.beforeHTML),
            false,
            myNotes,
          );
        if (item.afterHTML !== null)
          addText(
            section,
            myNotes
              ? 'zmp-change-notebook-my-notes-after'
              : item.reverses
                ? 'zmp-note-restored-label'
                : 'zmp-note-replacement-label',
            renderHTML(item.afterHTML),
            true,
            myNotes,
          );
        const metadata = destructiveFields ?? item.metadata;
        if (metadata) renderMetadataChanges(document, localize, section, metadata);
        if (item.mergeImpact) {
          const { discarded, tags, collections, relations } = item.mergeImpact;
          for (const [key, counts] of [
            ['zmp-change-merge-tags', tags],
            ['zmp-change-merge-collections', collections],
            ['zmp-change-merge-relations', relations],
          ]) {
            const summary = create('p');
            localize(summary, key, counts);
            section.append(summary);
          }
          const heading = create('h3');
          localize(heading, 'zmp-change-merge-discarded');
          section.append(heading);
          for (const { item, fields } of discarded) {
            const title = create('h4');
            title.textContent = item;
            section.append(title);
            if (fields.length) renderMetadataChanges(document, localize, section, fields);
            else {
              const empty = create('p');
              localize(empty, 'zmp-change-merge-discarded-empty');
              section.append(empty);
            }
          }
        }
        if (item.notebook) renderNotebookChanges(document, localize, section, item.notebook);
        if (item.text !== null)
          addText(section, 'zmp-note-addition-label', item.text, item.beforeHTML !== null);
        get('items').append(section);
      }
    } catch {
      done = true;
      localize(get('error'), 'zmp-note-preview-unavailable');
    }
    setBusy(false);
    document.addEventListener('dialogaccept', async (event) => {
      event.preventDefault();
      if (acceptButton.disabled) return;
      setBusy(true);
      try {
        const result = await args.accept(checks.filter(({ box }) => box.checked).map(({ id }) => id));
        done = true;
        if (result.state === 'committed') window.close();
        else {
          const duplicateKeys = result.items
            .filter((item) => item.state === 'conflict' && item.failureCode === 'DUPLICATE')
            .map((item) => item.details?.duplicateKey)
            .filter(Boolean);
          if (duplicateKeys.length)
            localize(get('error'), 'zmp-change-duplicate-result', {
              keys: [...new Set(duplicateKeys)].join(', '),
            });
          else if (result.items.some((item) => item.failureCode === 'TARGET_GONE'))
            localize(get('error'), 'zmp-operation-target-gone');
          else localize(get('error'), 'zmp-note-result-' + result.state);
        }
      } catch (error) {
        done = true;
        const { NotebookProtectionError } = ChromeUtils.importESModule(
          'resource://zotero-mcp-local/notebook-protection.sys.mjs',
        );
        localize(
          get('error'),
          error instanceof NotebookProtectionError
            ? error.code === 'STATE_STORE_UNAVAILABLE'
              ? 'zmp-notebook-protection-unavailable'
              : 'zmp-notebook-protection-limit'
            : 'zmp-note-result-unavailable',
        );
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
      if (busy || !args.pause) return;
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

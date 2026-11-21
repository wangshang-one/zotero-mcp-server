// Installed ONLY by probe-live-native.ps1 in its unique disposable profile.
// Exercises the delivered, unchanged product via native UI and public APIs.
const { classes: Cc, interfaces: Ci } = Components;
let config,
  profile,
  win,
  stage = 'startup',
  stopped = false;
const checks = [];
function install() {}
function uninstall() {}
function shutdown() {
  stopped = true;
}
function startup() {
  void run().catch(async (error) => {
    if (profile)
      await IOUtils.writeUTF8(
        PathUtils.join(profile, 'live-driver-result.json'),
        JSON.stringify({ passed: false, stage, name: error?.name, message: error?.message, checks }),
      );
    Zotero.Utilities.Internal.quit(0);
  });
}
async function run() {
  await Zotero.initializationPromise;
  profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'live-test.json')));
  if (config.generatedOnly !== true || !profile.startsWith(config.run))
    throw new Error('INVALID_GENERATED_PROFILE');
  const check = (name, passed) => {
    checks.push({ name, passed: !!passed });
    if (!passed) throw new Error(name);
  };
  const until = async (name, fn) => {
    await Zotero.Promise.delay(100);
    const end = Date.now() + 30000;
    while (!fn()) {
      const code = win?.document.getElementById('zmp-feedback')?.getAttribute('data-error-code');
      if (stopped || Date.now() > end || (name === 'service-enabled' && code))
        throw new Error('deadline:' + name + ':' + (code ?? ''));
      await Zotero.Promise.delay(50);
    }
  };
  const prefs = () => win.document,
    el = (id) => prefs().getElementById('zmp-' + id),
    command = (id) => el(id).dispatchEvent(new win.Event('command', { bubbles: true }));
  const openSettings = async () => {
    await IOUtils.writeUTF8(PathUtils.join(profile, 'live-stage.txt'), 'opening-native-settings');
    win = Zotero.Utilities.Internal.openPreferences('zotero-mcp-read-preferences');
    await until('settings', () => el('library-notes') && !el('library-scope').hidden);
    await IOUtils.writeUTF8(PathUtils.join(profile, 'live-stage.txt'), 'native-settings-mounted');
  };
  const capture = async (name, window = win) => {
    await Zotero.Promise.delay(250);
    const doc = window.document,
      canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(
      new window.DOMRect(0, 0, window.innerWidth, window.innerHeight),
      1,
      'rgb(255,255,255)',
    );
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    await IOUtils.write(PathUtils.join(config.run, name + '.png'), new Uint8Array(await blob.arrayBuffer()));
  };
  const findDialog = (id) => {
    const windows = Services.wm.getEnumerator(null);
    while (windows.hasMoreElements()) {
      const current = windows.getNext();
      if (current.document.getElementById(id)) return current;
    }
  };
  stage = 'real-product-startup';
  await until(
    'real-tracker-product',
    () => Zotero.CitationTracker?.data.initialized && Zotero.CitationTracker?.api.trackerRead,
  );
  await until('real-center-product', () => Zotero.MCPServer?.settings);
  check(
    'real-tracker-production-storage-and-read-api-ready',
    Zotero.CitationTracker.data.env === 'production' &&
      Zotero.CitationTracker.api.trackerRead.contract === 'tracker.read.api.v1',
  );
  const libraryID = Zotero.Libraries.userLibraryID;
  await Zotero.Libraries.get(libraryID).waitForDataLoad('item');
  let parent;
  const fixturePath = PathUtils.join(profile, 'live-fixture.json');
  if (!(await IOUtils.exists(fixturePath))) {
    stage = 'generated-capacity-fixture';
    const memory = Cc['@mozilla.org/memory-reporter-manager;1'].getService(Ci.nsIMemoryReporterManager),
      start = Date.now(),
      before = memory.resident;
    await Zotero.DB.executeTransaction(async () => {
      for (let i = 0; i < 1200; i++) {
        const item = new Zotero.Item('journalArticle');
        item.libraryID = libraryID;
        item.setField('title', 'Generated capacity article ' + String(i).padStart(4, '0'));
        await item.save();
        if (!i) parent = item;
      }
    });
    await IOUtils.writeUTF8(
      fixturePath,
      JSON.stringify({
        parent: { libraryID, key: parent.key },
        count: 1200,
        fixtureMs: Date.now() - start,
        residentBefore: before,
        residentAfter: memory.resident,
      }),
    );
  }
  const fixture = JSON.parse(await IOUtils.readUTF8(fixturePath));
  parent = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, fixture.parent.key);
  await openSettings();
  if (config.session === 1) {
    check(
      'installed-product-default-service-and-sources-off',
      !el('service-enabled').checked && el('library').value === 'off' && el('tracker').value === 'off',
    );
    el('service-enabled').checked = true;
    command('service-enabled');
    await until('service-enabled', () => !el('library').disabled);
    el('library').value = 'read';
    command('library');
    await until('library-enabled', () => !el('library-notes').disabled);
    el('library-notes').checked = true;
    command('library-notes');
    await until('notes-enabled', () => !el('library-notes').disabled);
    el('tracker').value = 'read';
    command('tracker');
    await until('tracker-enabled', () => !el('open').disabled);
  } else {
    check(
      'restart-restores-service-read-policy-and-notes',
      el('service-enabled').checked && el('library').value === 'read' && el('library-notes').checked,
    );
  }
  const instance = JSON.parse(
    await IOUtils.readUTF8(PathUtils.join(profile, 'zotero-mcp-server-wangshang-one', 'instance.json')),
  );
  await IOUtils.writeUTF8(
    PathUtils.join(profile, 'live-ready-' + config.session + '.json'),
    JSON.stringify({ ...instance, ...fixture }),
  );
  let last;
  stage = 'control';
  while (!stopped) {
    let input;
    try {
      input = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'live-control.json')));
    } catch {
      await Zotero.Promise.delay(50);
      continue;
    }
    if (input.id === last || input.session !== config.session) {
      await Zotero.Promise.delay(50);
      continue;
    }
    last = input.id;
    if (input.runID !== config.runID) throw new Error('INVALID_CONTROL');
    let result = { passed: true };
    try {
      switch (input.action) {
        case 'open':
          command('open');
          await until('pair-window', () => !el('close').disabled);
          break;
        case 'approve': {
          await until('review-button', () => !el('review').disabled);
          command('review');
          await until('pair-dialog', () => findDialog('zmp-confirmation'));
          const dialog = findDialog('zmp-confirmation');
          check(
            'native-pair-default-cancel',
            dialog.document.getElementById('zmp-confirmation').defaultButton === 'cancel',
          );
          await capture('live-pair-session-' + config.session, dialog);
          dialog.document.dispatchEvent(
            new dialog.Event('dialogaccept', { bubbles: true, cancelable: true }),
          );
          await until('approved', () => dialog.closed);
          break;
        }
        case 'write': {
          if (!/^[a-f0-9-]{36}$/.test(input.clientId)) throw new Error('INVALID_CONTROL');
          const id = 'client-write-' + input.clientId;
          await until('write-switch-ready', () => el(id) && !el(id).hidden && !el(id).disabled);
          el(id).checked = input.enabled === true;
          command(id);
          await until('write-setting', () => el(id).checked === input.enabled && !el(id).disabled);
          break;
        }
        case 'approve-note':
        case 'cancel-note': {
          await until('note-dialog', () => findDialog('zmp-note-confirmation'));
          const dialog = findDialog('zmp-note-confirmation'),
            snapshot = dialog.arguments[0].snapshot,
            [item] = snapshot.items,
            section = dialog.document.querySelector('[data-item-id="' + item.id + '"]'),
            addition = section.querySelector('.zmp-note-text:last-child');
          check(
            'native-note-default-cancel-and-text-only',
            dialog.document.getElementById('zmp-note-confirmation').defaultButton === 'cancel' &&
              snapshot.id === input.batchId &&
              addition.textContent === item.text &&
              addition.childElementCount === 0 &&
              addition.classList.contains('zmp-note-highlight') === (item.capability === 'note.append'),
          );
          await capture('live-note-' + input.id, dialog);
          dialog.document.dispatchEvent(
            new dialog.Event(input.action === 'approve-note' ? 'dialogaccept' : 'dialogcancel', {
              bubbles: true,
              cancelable: true,
            }),
          );
          if (input.expected) {
            await until(
              'note-dialog-result',
              () =>
                dialog.document.getElementById('zmp-note-error').getAttribute('data-l10n-id') ===
                'zmp-note-result-' + input.expected,
            );
            dialog.document.dispatchEvent(
              new dialog.Event('dialogcancel', { bubbles: true, cancelable: true }),
            );
          }
          await until('note-dialog-closed', () => dialog.closed);
          break;
        }
        case 'verify-note': {
          const note = await Zotero.Items.getByLibraryAndKeyAsync(input.item.libraryID, input.item.key);
          await note.loadDataType('note');
          check(
            'native-note-parent-and-escaped-text',
            note.isNote() && note.parentID === parent.id && note.getNote().includes(input.includes),
          );
          check('no-plugin-markers-in-note-metadata', note.getTags().length === 0 && !note.getField('extra'));
          break;
        }
        case 'conflict': {
          const note = await Zotero.Items.getByLibraryAndKeyAsync(input.item.libraryID, input.item.key);
          await note.loadDataType('note');
          note.setNote('<p>Generated native user conflict</p>');
          await note.saveTx();
          break;
        }
        case 'pause':
          el('reading').checked = false;
          command('reading');
          await until('paused', () => !el('reading').checked && !el('reading').disabled);
          break;
        case 'resume':
          el('reading').checked = true;
          command('reading');
          await until('resumed', () => el('reading').checked && !el('library').disabled);
          break;
        case 'disable-tracker': {
          const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
          const api = Zotero.CitationTracker.api.trackerRead;
          await (await AddonManager.getAddonByID('zotero-citation-tracker@wangshang-one')).disable();
          await until('real-tracker-shutdown-complete', () => api.disposed && !Zotero.CitationTracker);
          check('real-tracker-unload-disposes-api', api.disposed && !Zotero.CitationTracker);
          break;
        }
        case 'enable-tracker': {
          const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
          await (await AddonManager.getAddonByID('zotero-citation-tracker@wangshang-one')).enable();
          await until('tracker-reloaded', () => Zotero.CitationTracker?.data.initialized);
          break;
        }
        case 'revoke': {
          const row = Array.from(el('clients').children).find(
            (row) => row.getAttribute('data-client-id') === input.clientId,
          );
          if (!row) throw new Error('CLIENT_NOT_VISIBLE');
          row.querySelector('button').dispatchEvent(new win.Event('command', { bubbles: true }));
          await until('revoke-dialog', () => findDialog('zmp-confirmation'));
          const dialog = findDialog('zmp-confirmation');
          dialog.document.dispatchEvent(
            new dialog.Event('dialogaccept', { bubbles: true, cancelable: true }),
          );
          await until('revoke-closed', () => dialog.closed);
          break;
        }
        case 'ui': {
          await prefs().l10n.translateElements([...prefs().querySelectorAll('#zmp-settings [data-l10n-id]')]);
          win.resizeTo(1000, 950);
          await capture('live-settings-' + config.session);
          Services.prefs.setIntPref('browser.theme.toolbar-theme', 0);
          win.resizeTo(700, 850);
          await capture('live-settings-dark-narrow-' + config.session);
          break;
        }
        case 'finish':
          await IOUtils.writeUTF8(
            PathUtils.join(profile, 'live-driver-result-' + config.session + '.json'),
            JSON.stringify({ passed: true, session: config.session, checks }),
          );
          stopped = true;
          break;
        default:
          throw new Error('INVALID_CONTROL');
      }
    } catch (error) {
      result = { passed: false, name: error?.name, message: error?.message };
    }
    await IOUtils.writeUTF8(
      PathUtils.join(profile, 'live-control-result-' + input.id + '.json'),
      JSON.stringify(result),
    );
  }
  win?.close();
  Zotero.Utilities.Internal.quit(0);
}

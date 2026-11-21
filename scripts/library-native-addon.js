// All writes below create or manipulate generated acceptance fixtures only.
// NativeLibraryReader and the host under test expose no write ports.
const { classes: Cc, interfaces: Ci } = Components;
let host,
  transport,
  resource,
  disposeSettings,
  stopped = false,
  profile = '',
  config,
  stage = 'startup';
function install() {}
function uninstall() {}
function startup({ rootURI }) {
  void run(rootURI).catch(async (error) => {
    await IOUtils.writeUTF8(
      PathUtils.join(profile, 'library-host-result.json'),
      JSON.stringify({ passed: false, stage, name: error?.name, message: error?.message }),
    );
    await shutdown();
    Zotero.Utilities.Internal.quit(0);
  });
}
async function shutdown() {
  stopped = true;
  disposeSettings?.();
  disposeSettings = undefined;
  transport?.stop();
  await host?.close();
  host = undefined;
  resource?.setSubstitution('mcp-library-native', null);
}
async function run(rootURI) {
  await Zotero.initializationPromise;
  profile = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'library-native.json')));
  if (config.generatedOnly !== true || config.readV1 !== true) return;
  const checks = [],
    check = (name, passed) => {
      checks.push({ name, passed: !!passed });
      if (!passed) throw new Error(name);
    };
  const until = async (name, predicate) => {
    const end = Date.now() + 10000;
    while (!predicate()) {
      if (stopped || Date.now() > end) throw new Error('deadline:' + name);
      await Zotero.Promise.delay(25);
    }
  };
  const component = (contract, type) => Cc[contract].createInstance(Ci[type]),
    id = () => Services.uuid.generateUUID().toString().replace(/[{}]/g, ''),
    secret = () =>
      Array.from(
        component('@mozilla.org/security/random-generator;1', 'nsIRandomGenerator').generateRandomBytes(32),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('');
  const hash = (value) => {
    const bytes = new TextEncoder().encode(value),
      digest = component('@mozilla.org/security/hash;1', 'nsICryptoHash');
    digest.init(digest.SHA256);
    digest.update(bytes, bytes.length);
    return Array.from(digest.finish(false), (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join(
      '',
    );
  };
  const runtime = {
    now: Date.now,
    createId: id,
    schedule(callback, ms) {
      const timer = component('@mozilla.org/timer;1', 'nsITimer');
      timer.initWithCallback(callback, ms, 0);
      return () => timer.cancel();
    },
  };
  const store = (name, max) => {
    const path = PathUtils.join(profile, name);
    return {
      async load() {
        try {
          const stat = await IOUtils.stat(path);
          if (stat.type !== 'regular' || stat.size > max) throw new Error('INVALID_STATE_STORE');
          const bytes = await IOUtils.read(path, { maxBytes: max + 1 });
          if (bytes.length > max) throw new Error('INVALID_STATE_STORE');
          return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        } catch (error) {
          if (error.name === 'NotFoundError') return undefined;
          throw error;
        }
      },
      async save(value) {
        await IOUtils.writeUTF8(path, JSON.stringify(value), { tmpPath: path + '.tmp', flush: true });
      },
    };
  };
  stage = 'generated-library-fixtures';
  const libraryID = Zotero.Libraries.userLibraryID,
    regular = [];
  // Fixture writes must wait for Zotero's initial library hydration. Starting
  // a save concurrently can invalidate the host's in-progress item loader.
  await Zotero.Libraries.get(libraryID).waitForDataLoad('item');
  for (let i = 0; i < 7; i++) {
    const item = new Zotero.Item('journalArticle');
    item.libraryID = libraryID;
    item.setField('title', 'Generated Library article ' + i);
    item.setField('abstractNote', 'Generated metadata abstract');
    item.setCreators([{ firstName: 'Generated', lastName: 'Author', creatorType: 'author' }]);
    item.setTags([{ tag: 'generated-library' }]);
    await item.saveTx();
    regular.push(item);
  }
  const collection = new Zotero.Collection();
  collection.libraryID = libraryID;
  collection.name = 'Generated parent collection';
  await collection.saveTx();
  const childCollection = new Zotero.Collection();
  childCollection.libraryID = libraryID;
  childCollection.name = 'Generated child collection';
  childCollection.parentID = collection.id;
  await childCollection.saveTx();
  regular[0].setCollections([collection.id]);
  await regular[0].saveTx();
  const deleted = new Zotero.Item('journalArticle');
  deleted.libraryID = libraryID;
  deleted.setField('title', 'Generated deleted article');
  await deleted.saveTx();
  deleted.deleted = true;
  await deleted.saveTx();
  const attachment = await Zotero.Attachments.importFromFile({
    file: PathUtils.join(config.run, 'pages.pdf'),
    parentItemID: regular[0].id,
  });
  const empty = await Zotero.Attachments.importFromFile({
    file: PathUtils.join(config.run, 'empty.pdf'),
    parentItemID: regular[0].id,
  });
  const corrupt = await Zotero.Attachments.importFromFile({
    file: PathUtils.join(config.run, 'corrupt.pdf'),
    parentItemID: regular[0].id,
  });
  const image = await Zotero.Attachments.importFromFile({
    file: PathUtils.join(config.run, 'image.pdf'),
    parentItemID: regular[1].id,
  });
  const encrypted = await Zotero.Attachments.importFromFile({
    file: PathUtils.join(config.run, 'encrypted.pdf'),
    parentItemID: regular[1].id,
  });
  const notes = [];
  for (let i = 0; i < 7; i++) {
    const note = new Zotero.Item('note');
    note.libraryID = libraryID;
    note.parentID = regular[0].id;
    note.setNote(
      '<p>Generated HIDDEN note ' +
        i +
        ' ' +
        (i === 0 ? 'Generated bounded note text. '.repeat(220) : '') +
        '</p>',
    );
    await note.saveTx();
    notes.push(note);
  }
  const annotation = new Zotero.Item('annotation');
  annotation.libraryID = libraryID;
  annotation.parentID = attachment.id;
  annotation.annotationType = 'highlight';
  annotation.annotationText = 'Generated HIDDEN annotation';
  annotation.annotationComment = 'Generated annotation comment';
  annotation.annotationColor = '#ffd400';
  annotation.annotationPageLabel = 'iv';
  annotation.annotationSortIndex = '00000|000001|00000';
  annotation.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[72, 700, 250, 725]] });
  await annotation.saveTx();
  const makeGroup = async (groupID, name) => {
    const group = new Zotero.Group();
    group.id = groupID;
    group.name = name;
    group.description = 'Generated isolated test group';
    group.version = 1;
    group.editable = true;
    group.filesEditable = true;
    await group.save();
    return group;
  };
  const group = await makeGroup(900001, 'Generated selected group'),
    unselected = await makeGroup(900002, 'Generated unselected group');
  const groupItem = new Zotero.Item('book');
  groupItem.libraryID = group.libraryID;
  groupItem.setField('title', 'Generated group article');
  await groupItem.saveTx();
  // Fixture-only index preparation. Reader queries never call indexItems.
  await Zotero.Fulltext.indexItems([attachment.id]);
  // Exercise cold annotation data, including deferred physical-page position.
  Zotero.Items.unload(annotation.id);
  const identity = (item) => ({ libraryID: item.libraryID, key: item.key }),
    before = JSON.stringify(regular.map((item) => [item.key, item.dateModified, item.version]));
  resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
  resource.setSubstitution('mcp-library-native', Services.io.newURI(rootURI));
  const { NativeLibraryReader } = ChromeUtils.importESModule(
    'resource://mcp-library-native/library-read-native.sys.mjs',
  );
  const { createLibraryReadHost } = ChromeUtils.importESModule(
    'resource://mcp-library-native/library-read-host.sys.mjs',
  );
  const { createNativeReadSocket } = ChromeUtils.importESModule(
    'resource://mcp-library-native/native-read-socket.sys.mjs',
  );
  const { libraryBinding } = ChromeUtils.importESModule(
    'resource://mcp-library-native/library-read-contract.sys.mjs',
  );
  const { createController } = ChromeUtils.importESModule(
    'resource://mcp-library-native/gateway-core.sys.mjs',
  );
  const { NetUtil } = ChromeUtils.importESModule('resource://gre/modules/NetUtil.sys.mjs');
  const calls = { files: 0, reads: 0 };
  const source = new NativeLibraryReader(Zotero, {
    hash,
    async stat(path) {
      calls.files++;
      return IOUtils.stat(path);
    },
    async read(path, options) {
      calls.files++;
      return IOUtils.read(path, options);
    },
    yield: () => Zotero.Promise.delay(0),
  });
  const sourceRead = source.read.bind(source);
  source.read = (...args) => {
    calls.reads++;
    return sourceRead(...args);
  };
  host = createLibraryReadHost({
    instanceId: config.instanceId,
    runtime,
    pairingRuntime: {
      now: Date.now,
      id,
      secret,
      code: () => String(parseInt(secret().slice(0, 8), 16) % 1000000).padStart(6, '0'),
      hash,
      equal: (a, b) => a === b,
    },
    pairingStore: store('library-authority.json', 128 * 1024),
    scopeStore: store('library-scope.json', 8192),
    serviceStore: store('library-service.json', 2048),
    source,
    userLibraryID: libraryID,
    directory: () => source.directory(),
    startListening: () => transport.start(config.port),
    stopListening: () => transport?.stop(),
    listening: () => !!transport?.listening,
  });
  transport = createNativeReadSocket({
    component,
    thread: Services.tm.currentThread,
    asyncInput: Ci.nsIAsyncInputStream,
    handle: (...args) => host.router.handle(...args),
    schedule: runtime.schedule,
    copy: (...args) => NetUtil.asyncCopy(...args),
  });
  await host.initialize();
  check(
    'default-service-source-off-and-no-source-read',
    !transport.listening &&
      host.backend.view().sources.length === 0 &&
      calls.reads === 0 &&
      calls.files === 0,
  );
  check(
    'personal-only-default-no-group-inheritance',
    JSON.stringify(host.backend.libraryScope().scope) ===
      JSON.stringify({ libraries: [libraryID], notes: false, text: false }),
  );
  check('library-independent-with-no-tracker', host.connector === undefined && !Zotero.CitationTracker);
  await host.backend.setServiceEnabled(true);
  await host.backend.setSources(['zotero-library']);
  const { requireAvailableNativePort } = ChromeUtils.importESModule(
    'resource://mcp-library-native/native-port-probe.sys.mjs',
  );
  let collision = false;
  await requireAvailableNativePort(
    {
      connect: (port) =>
        Cc['@mozilla.org/network/socket-transport-service;1']
          .getService(Ci.nsISocketTransportService)
          .createTransport([], '127.0.0.1', port, null, null),
      thread: Services.tm.currentThread,
      asyncOutput: Ci.nsIAsyncOutputStream,
      connectedStatus: Ci.nsISocketTransport.STATUS_CONNECTED_TO,
      refusedStatus: Components.results.NS_ERROR_CONNECTION_REFUSED,
      schedule: runtime.schedule,
    },
    config.port + 1,
  );
  check('native-port-preflight-allows-refused-unused-test-port', true);
  try {
    await requireAvailableNativePort(
      {
        connect: (port) =>
          Cc['@mozilla.org/network/socket-transport-service;1']
            .getService(Ci.nsISocketTransportService)
            .createTransport([], '127.0.0.1', port, null, null),
        thread: Services.tm.currentThread,
        asyncOutput: Ci.nsIAsyncOutputStream,
        connectedStatus: Ci.nsISocketTransport.STATUS_CONNECTED_TO,
        refusedStatus: Components.results.NS_ERROR_CONNECTION_REFUSED,
        schedule: runtime.schedule,
      },
      config.port,
    );
  } catch (error) {
    collision = error?.code === 'BUSY';
  }
  check('native-port-preflight-rejects-existing-gecko-listener', collision && transport.listening);
  host.gateway.libraryRead.grant(
    'native-generated',
    libraryBinding({ libraries: [libraryID], notes: false, text: false }, [source.identity(libraryID)]),
  );
  const read = (query) =>
    host.gateway.libraryRead.query('native-generated', query, createController().signal);
  stage = 'native-metadata';
  let cursor,
    rows = [];
  do {
    const result = await read({ kind: 'items', libraryID, limit: 2, ...(cursor ? { cursor } : {}) });
    check('metadata-page-' + rows.length, result.data.state === 'page' && result.data.total === 7);
    rows.push(...result.data.rows);
    cursor = result.nextCursor;
  } while (cursor);
  check(
    'metadata-seven-items-four-pages',
    rows.length === 7 && new Set(rows.map((row) => row.item.key)).size === 7 && calls.files === 0,
  );
  const hidden = await read({ kind: 'items', libraryID, limit: 2, search: 'HIDDEN' });
  check('hidden-note-annotation-text-does-not-match-search', hidden.data.total === 0);
  const collections = await read({ kind: 'collections', libraryID, limit: 2 });
  check(
    'native-collection-parent-keys',
    collections.data.total === 2 && collections.data.rows.some((row) => row.parentKey === collection.key),
  );
  const children = await read({
    kind: 'children',
    item: identity(regular[0]),
    content: 'attachments',
    limit: 2,
  });
  check('attachment-lists-without-body-reads', children.data.total === 3 && calls.files === 0);
  const missing = await read({ kind: 'detail', item: identity(deleted) }),
    denied = await read({ kind: 'detail', item: identity(groupItem) });
  check(
    'trash-and-out-of-scope-same-not-found',
    missing.data.state === 'not-found' && denied.data.state === 'not-found',
  );
  let forbidden = false;
  try {
    await read({ kind: 'text', item: identity(attachment), mode: 'indexed' });
  } catch (error) {
    forbidden = error.code === 'FORBIDDEN';
  }
  check('text-consent-before-file-io', forbidden && calls.files === 0);
  await host.backend.setLibraryScope({ libraries: [libraryID, group.libraryID], notes: true, text: true });
  host.gateway.libraryRead.grant(
    'native-generated',
    libraryBinding({ libraries: [libraryID, group.libraryID], notes: true, text: true }, [
      source.identity(libraryID),
      source.identity(group.libraryID),
    ]),
  );
  check(
    'native-scope-binds-stable-group-identities',
    source.identity(group.libraryID).groupID === group.id &&
      JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'library-scope.json'))).identities.some(
        (pin) => pin.libraryID === group.libraryID && pin.groupID === group.id,
      ),
  );
  stage = 'native-notes-annotations-text';
  const notePage = await read({ kind: 'children', item: identity(regular[0]), content: 'notes', limit: 2 });
  check(
    'native-note-pagination',
    notePage.data.total === 7 &&
      notePage.nextCursor &&
      notePage.data.rows.every((row) => row.type === 'note' && row.parent.key === regular[0].key),
  );
  const annotations = await read({
    kind: 'children',
    item: identity(attachment),
    content: 'annotations',
    limit: 2,
  });
  check(
    'native-annotation-page-label-and-physical-index',
    annotations.data.rows[0]?.pageLabel === 'iv' && annotations.data.rows[0]?.pageIndex === 0,
  );
  const index = await read({ kind: 'text', item: identity(attachment), mode: 'indexed' });
  check(
    'existing-native-index-only',
    index.data.state === 'text' &&
      index.data.mode === 'indexed' &&
      index.data.text.includes('Generated first physical page'),
  );
  const first = await read({ kind: 'text', item: identity(attachment), mode: 'pdf-page', pageIndex: 0 }),
    second = await read({ kind: 'text', item: identity(attachment), mode: 'pdf-page', pageIndex: 1 });
  check(
    'native-exact-physical-pdf-pages',
    first.data.state === 'text' &&
      second.data.state === 'text' &&
      first.data.text.includes('first physical page') &&
      !first.data.text.includes('second physical page') &&
      second.data.text.includes('second physical page') &&
      second.data.pageLabel === null &&
      second.data.totalPages === 2,
  );
  const blank = await read({ kind: 'text', item: identity(empty), mode: 'pdf-page', pageIndex: 0 });
  check(
    'image-or-empty-pdf-no-ocr',
    blank.data.state === 'unavailable' && blank.data.reason === 'empty-text',
  );
  const imageResult = await read({ kind: 'text', item: identity(image), mode: 'pdf-page', pageIndex: 0 });
  check(
    'native-image-only-pdf-no-ocr',
    imageResult.data.state === 'unavailable' && imageResult.data.reason === 'empty-text',
  );
  const encryptedResult = await read({
    kind: 'text',
    item: identity(encrypted),
    mode: 'pdf-page',
    pageIndex: 0,
  });
  check(
    'native-encrypted-pdf-explicit',
    encryptedResult.data.state === 'unavailable' && encryptedResult.data.reason === 'encrypted',
  );
  const corruptResult = await read({ kind: 'text', item: identity(corrupt), mode: 'pdf-page', pageIndex: 0 });
  check(
    'corrupt-pdf-explicit',
    corruptResult.data.state === 'unavailable' && corruptResult.data.reason === 'corrupt',
  );
  const attachmentPath = await empty.getFilePathAsync();
  await IOUtils.remove(attachmentPath);
  const absent = await read({ kind: 'text', item: identity(empty), mode: 'indexed' });
  check(
    'missing-local-file-no-download',
    absent.data.state === 'unavailable' && absent.data.reason === 'missing-file',
  );
  check(
    'business-item-metadata-unchanged',
    before === JSON.stringify(regular.map((item) => [item.key, item.dateModified, item.version])),
  );
  host.gateway.libraryRead.revoke('native-generated');
  const { registerLibrarySettings } = ChromeUtils.importESModule(
    'resource://mcp-library-native/library-native-settings.sys.mjs',
  );
  disposeSettings = await registerLibrarySettings(config, rootURI, host.backend);
  await IOUtils.writeUTF8(
    PathUtils.join(profile, 'library-ready.json'),
    JSON.stringify({
      ready: true,
      runID: config.runID,
      libraryID,
      groupID: group.libraryID,
      unselectedID: unselected.libraryID,
      item: identity(regular[0]),
      attachment: identity(attachment),
    }),
  );
  stage = 'client-controls';
  while (!stopped) {
    const control = PathUtils.join(profile, 'library-control.json');
    if (!(await IOUtils.exists(control))) {
      await Zotero.Promise.delay(25);
      continue;
    }
    const input = JSON.parse(await IOUtils.readUTF8(control));
    await IOUtils.remove(control);
    if (input.runID !== config.runID || !/^[a-f0-9-]{36}$/.test(input.id)) throw new Error('INVALID_CONTROL');
    let result = {},
      passed = true;
    try {
      switch (input.action) {
        case 'open':
          await host.backend.openPairing();
          break;
        case 'approve': {
          const confirmation = host.backend.confirmation();
          check(
            'confirmation-frozen-library-content-scope',
            confirmation.libraryScope.notes &&
              confirmation.libraryScope.text &&
              confirmation.libraryScope.libraries.length === 2,
          );
          const preferences = Zotero.Utilities.Internal.openPreferences('zotero-mcp-read-preferences');
          await until(
            'pairing-review-control',
            () =>
              preferences.document.getElementById('zmp-review') &&
              !preferences.document.getElementById('zmp-review').disabled,
          );
          preferences.document
            .getElementById('zmp-review')
            .dispatchEvent(new preferences.Event('command', { bubbles: true }));
          let dialog;
          await until('pairing-confirmation-window', () => {
            const windows = Services.wm.getEnumerator(null);
            while (windows.hasMoreElements()) {
              const win = windows.getNext();
              if (win.document.getElementById('zmp-confirmation')) {
                dialog = win;
                return true;
              }
            }
            return false;
          });
          await until('pairing-confirmation-scope-text', () =>
            dialog.document
              .getElementById('zmp-confirm-sources')
              .textContent.includes('Generated selected group'),
          );
          const doc = dialog.document,
            element = doc.getElementById('zmp-confirmation');
          check(
            'native-confirmation-default-cancel-and-exact-scope',
            element.defaultButton === 'cancel' &&
              dialog.arguments[0].snapshot.libraryScope.notes &&
              doc.getElementById('zmp-confirm-sources').children.length === 2,
          );
          const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
          canvas.width = dialog.innerWidth;
          canvas.height = dialog.innerHeight;
          const bitmap = await dialog.browsingContext.currentWindowGlobal.drawSnapshot(
            new dialog.DOMRect(0, 0, dialog.innerWidth, dialog.innerHeight),
            1,
            'rgb(255,255,255)',
          );
          canvas.getContext('2d').drawImage(bitmap, 0, 0);
          bitmap.close();
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
          await IOUtils.write(
            PathUtils.join(config.run, 'library-pairing-confirmation.png'),
            new Uint8Array(await blob.arrayBuffer()),
          );
          doc.dispatchEvent(new dialog.Event('dialogaccept', { bubbles: true, cancelable: true }));
          await until('native-confirmation-approved', () => dialog.closed);
          preferences.close();
          break;
        }
        case 'revoke':
          for (const client of host.backend.view().clients)
            if (client.state === 'active') await host.backend.revoke(client.clientId);
          break;
        case 'pause':
          await host.backend.pause();
          break;
        case 'resume':
          await host.backend.resume();
          break;
        case 'bump':
          regular[1].setField('title', 'Generated modified title');
          await regular[1].saveTx();
          break;
        case 'ui': {
          const win = Zotero.Utilities.Internal.openPreferences('zotero-mcp-read-preferences');
          await until(
            'library-settings',
            () =>
              win.document.getElementById('zmp-library-notes') &&
              !win.document.getElementById('zmp-library-scope').hidden,
          );
          await win.document.l10n.translateElements([
            ...win.document.querySelectorAll('#zmp-settings [data-l10n-id]'),
          ]);
          check(
            'native-library-scope-controls',
            win.document.getElementById('zmp-library-notes').checked &&
              win.document.getElementById('zmp-library-text').checked &&
              win.document.querySelectorAll('#zmp-library-libraries checkbox').length === 3,
          );
          const capture = async (name) => {
            await Zotero.Promise.delay(250);
            const canvas = win.document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
            canvas.width = win.innerWidth;
            canvas.height = win.innerHeight;
            const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(
              new win.DOMRect(0, 0, win.innerWidth, win.innerHeight),
              1,
              'rgb(255,255,255)',
            );
            canvas.getContext('2d').drawImage(bitmap, 0, 0);
            bitmap.close();
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
            await IOUtils.write(
              PathUtils.join(config.run, name + '.png'),
              new Uint8Array(await blob.arrayBuffer()),
            );
          };
          win.resizeTo(1000, 1000);
          win.document.getElementById('zmp-library-scope').scrollIntoView({ block: 'center' });
          await capture('library-settings');
          Services.prefs.setIntPref('browser.theme.toolbar-theme', 0);
          win.resizeTo(700, 900);
          await capture('library-settings-dark-narrow');
          const box = win.document.getElementById('zmp-library-notes');
          box.checked = false;
          box.dispatchEvent(new win.Event('command', { bubbles: true }));
          await until('native-notes-off', () => !host.backend.libraryScope().scope.notes && !box.disabled);
          check('native-scope-command-saved', !host.backend.libraryScope().scope.notes);
          win.close();
          break;
        }
        case 'finish':
          check(
            'saved-independent-schema1',
            JSON.parse(await IOUtils.readUTF8(PathUtils.join(profile, 'library-authority.json')))
              .schemaVersion === 1,
          );
          await shutdown();
          check(
            'native-close-releases-listener-and-connections',
            !transport.listening && transport.connections === 0,
          );
          await IOUtils.writeUTF8(
            PathUtils.join(profile, 'library-host-result.json'),
            JSON.stringify({ passed: true, runID: config.runID, checks }),
          );
          break;
        default:
          throw new Error('INVALID_CONTROL');
      }
    } catch (error) {
      passed = false;
      result = { name: error?.name, message: error?.message };
    }
    await IOUtils.writeUTF8(
      PathUtils.join(profile, 'library-control-result-' + input.id + '.json'),
      JSON.stringify({ passed, ...result }),
    );
  }
  Zotero.Utilities.Internal.quit(0);
}

// Loaded only by the owned synthetic lifecycle driver, never by the product UI.
var MCPPreferencesProbe = (() => {
  let preferences;
  const paneId = 'zotero-mcp-synthetic-preferences';
  const timers = new Set();
  // nsITimer callers must retain the timer. A local variable in the Promise
  // executor is not a root while the caller awaits it, and GC can cancel it.
  const delay = ms => new Promise(resolve => { const timer = Cc['@mozilla.org/timer;1'].createInstance(Ci.nsITimer); timers.add(timer);
    timer.initWithCallback(() => { timers.delete(timer); resolve(); }, ms, 0); });
  let deadline = 0;
  async function wait(predicate) { while (Date.now() < deadline) { const value = predicate(); if (value) return value; await delay(30); } throw new Error('UI timeout'); }
  async function bounded(promise) { return Promise.race([promise, delay(Math.max(1, deadline - Date.now())).then(() => { throw new Error('UI timeout'); })]); }
  function command(element) { if (!element || element.disabled) throw new Error('Disabled UI control'); element.dispatchEvent(new element.ownerGlobal.Event('command', { bubbles: true })); }
  const confirmation = () => Services.wm.getMostRecentWindow('zotero-mcp:confirmation');
  async function open(recovery = false) {
    preferences = Zotero.Utilities.Internal.openPreferences(paneId);
    await wait(() => preferences.document.getElementById(recovery ? 'zmp-recovery-review' : 'zmp-reading'));
    await bounded(preferences.document.l10n.ready);
    await bounded(preferences.document.l10n.translateElements(Array.from(preferences.document.getElementById(recovery ? 'zmp-recovery' : 'zmp-settings').querySelectorAll('[data-l10n-id]'))));
    await wait(() => preferences.document.getElementById(recovery ? 'zmp-recovery-review' : 'zmp-open').label);
    return preferences;
  }
  async function capture(window, path, scale = 1) {
    window.focus(); await delay(250); await wait(() => window.innerWidth > 0 && window.innerHeight > 0);
    const canvas = window.document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
    canvas.width = Math.ceil(window.innerWidth * scale); canvas.height = Math.ceil(window.innerHeight * scale);
    MCPPreferencesProbe.captureInfo = { width: canvas.width, height: canvas.height, stage: 'paint' };
    await IOUtils.writeUTF8(path.replace('.png','-capture.json'), JSON.stringify(MCPPreferencesProbe.captureInfo)).catch(() => {});
    const context = canvas.getContext('2d');
    // Chrome dialogs can lack a compositor snapshot surface. Their privileged
    // canvas API can paint the same document directly without desktop capture.
    if (typeof context.drawWindow === 'function') {
      context.scale(scale, scale); context.drawWindow(window, 0, 0, window.innerWidth, window.innerHeight, 'rgb(255,255,255)');
    }
    else {
      const bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(new window.DOMRect(0, 0, window.innerWidth, window.innerHeight), scale, 'rgb(255,255,255)');
      context.drawImage(bitmap, 0, 0); bitmap.close();
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    MCPPreferencesProbe.captureInfo.stage = 'write';
    await IOUtils.writeUTF8(path.replace('.png','-capture.json'), JSON.stringify(MCPPreferencesProbe.captureInfo)).catch(() => {});
    await IOUtils.write(path, new Uint8Array(await blob.arrayBuffer()));
  }
  return { async run(operation, root, clientId) {
    deadline = Date.now() + (operation === 'ui-capture' ? 20000 : 6000);
    const stage = async value => { MCPPreferencesProbe.stage = value;
      // Diagnostic progress is not authority or an operation acknowledgement.
      await IOUtils.writeUTF8(PathUtils.join(root, 'lifecycle-progress.json'), JSON.stringify({ operation, stage: value })).catch(() => {}); };
    await stage('begin');
    if (operation === 'ui-open') await open();
    if (operation === 'ui-recovery-open') await open(true);
    if (!preferences || preferences.closed) throw new Error('UI not open');
    const doc = preferences.document, get = id => doc.getElementById('zmp-' + id);
    if (operation.startsWith('ui-audit-') && typeof MCPPreferencesAudit !== 'undefined')
      return MCPPreferencesAudit.run(operation, preferences, root, { delay, wait, bounded, capture, confirmation, get });
    if (operation === 'ui-recovery-open') return { recoveryOnly: Boolean(get('recovery')), readerAbsent: !get('reading'), groups: get('recovery').querySelectorAll('groupbox').length };
    if (operation === 'ui-recovery-state') return { disabled: get('recovery-review').disabled, message: get('recovery-feedback').textContent,
      stateKey: get('recovery-feedback').getAttribute('data-l10n-id') };
    if (operation === 'ui-recovery-close') { preferences.close(); preferences = undefined; return { completed: true }; }
    if (operation === 'ui-recovery-review') {
      command(get('recovery-review')); const window = await wait(confirmation);
      await wait(() => window.document.getElementById('zmp-confirmation')?.getButton('accept')?.label);
      await bounded(window.document.l10n.ready);
      const dialog = window.document.getElementById('zmp-confirmation');
      await wait(() => window.document.getElementById('zmp-confirm-summary').textContent);
      return { defaultCancel: dialog.defaultButton === 'cancel', plainName: !window.document.getElementById('zmp-confirm-name').querySelector('*'),
        summary: window.document.getElementById('zmp-confirm-summary').textContent, instanceId: window.document.getElementById('zmp-confirm-name').textContent };
    }
    if (operation === 'ui-recovery-capture') {
      await capture(preferences, PathUtils.join(PathUtils.parent(root), 'recovery-preferences.png'));
      const window = confirmation(); if (window) await capture(window, PathUtils.join(PathUtils.parent(root), 'recovery-confirmation.png'));
      return { screenshot: true };
    }
    const historyButton = () => {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(clientId ?? '')) throw new Error('Invalid test client');
      return get('history').querySelector(`[data-client-id="${clientId}"] button`);
    };
    if (operation === 'ui-history-state') { const button = await wait(historyButton); return { disabled: button.disabled }; }
    if (operation === 'ui-service-state') return { enabled: get('service-enabled').checked, disabled: get('service-enabled').disabled,
      reading: get('reading').checked, readingDisabled: get('reading').disabled, interfaceState: get('interface').getAttribute('data-l10n-id') };
    if (operation === 'ui-sources-state') return { tracker: get('tracker').value, library: get('library').value,
      trackerLabel: doc.querySelector('label[control="zmp-tracker"]').value, libraryLabel: doc.querySelector('label[control="zmp-library"]').value,
      scopes: Array.from(get('clients').querySelectorAll('.zmp-note')).map(element => element.textContent),
      accessState: get('access').getAttribute('data-l10n-id'), historyNote: get('history-note').getAttribute('data-l10n-id'),
      trackerStatus: get('tracker-status').getAttribute('data-l10n-id'), libraryStatus: get('library-status').getAttribute('data-l10n-id'),
      trackerDisabled: get('tracker').disabled, interfaceState: get('interface').getAttribute('data-l10n-id'),
      feedback: get('feedback').getAttribute('data-l10n-id'), clients: get('clients').children.length,
      allDisabled: Array.from(get('settings').querySelectorAll('button,checkbox,menulist')).every(element => element.disabled),
      closeDisabled: get('close').disabled };
    if (operation === 'ui-open') return { groups: get('settings').querySelectorAll('groupbox').length, headings: get('settings').querySelectorAll('h1').length,
      tracker: get('tracker').value, library: get('library').value, readOnly: Array.from(get('settings').querySelectorAll('menuitem[value="write"]')).every(item => item.disabled) };
    if (operation === 'ui-start') { command(get('open')); await wait(() => !get('close').disabled); }
    else if (operation === 'ui-close-if-open') { if (!get('close').disabled) command(get('close')); await wait(() => !get('open').disabled); }
    else if (operation === 'ui-close') { command(get('close')); await wait(() => !get('open').disabled); }
    else if (operation === 'ui-review' || operation === 'ui-revoke' || operation === 'ui-history') {
      await stage('wait-control');
      const revokeButton = () => clientId && /^[a-f0-9-]{36}$/.test(clientId) ? get('clients').querySelector(`[data-client-id="${clientId}"] button`) : get('clients').querySelector('button');
      await wait(() => operation === 'ui-review' ? !get('review').disabled : operation === 'ui-history' ? historyButton() && !historyButton().disabled : revokeButton() && !revokeButton().disabled);
      command(operation === 'ui-review' ? get('review') : operation === 'ui-history' ? historyButton() : revokeButton());
      await stage('wait-dialog');
      const window = await wait(confirmation); await stage('wait-label');
      await wait(() => window.document.getElementById('zmp-confirmation')?.getButton('accept')?.label);
      await stage('wait-localization'); await bounded(window.document.l10n.ready);
      await stage('ready');
      const dialog = window.document.getElementById('zmp-confirmation');
      return { defaultCancel: dialog.defaultButton === 'cancel', codeValid: operation === 'ui-review' ? /^\d{6}$/.test(window.document.getElementById('zmp-confirm-code').textContent) : true,
        plainName: !window.document.getElementById('zmp-confirm-name').querySelector('*'), sources: window.document.getElementById('zmp-confirm-sources').children.length,
        sourceKeys: Array.from(window.document.getElementById('zmp-confirm-sources').children).map(element => element.getAttribute('data-l10n-id')),
        name: window.document.getElementById('zmp-confirm-name').textContent };
    }
    else if (operation === 'ui-accept' || operation === 'ui-cancel' || operation === 'ui-stale') {
      const window = confirmation(); if (!window) throw new Error('No confirmation');
      const dialog = window.document.getElementById('zmp-confirmation');
      await stage('wait-confirmation-button');
      await wait(() => !window.closed && !dialog.getButton(operation === 'ui-cancel' ? 'cancel' : 'accept').disabled);
      await stage('invoke-confirmation-button');
      if (operation === 'ui-cancel') dialog.cancelDialog(); else dialog.acceptDialog();
      await stage('confirmation-button-returned');
      if (operation === 'ui-stale') { await delay(150); return { stayedOpen: !window.closed, errorVisible: Boolean(window.document.getElementById('zmp-confirm-error').textContent) }; }
      await wait(() => window.closed);
    }
    else if (['ui-service-on','ui-service-off'].includes(operation)) {
      const enabled = operation === 'ui-service-on'; get('service-enabled').checked = enabled; command(get('service-enabled'));
      await wait(() => !get('service-enabled').disabled && get('reading').checked === enabled &&
        get('interface').getAttribute('data-l10n-id') === (enabled ? 'zmp-listening' : 'zmp-not-listening'));
    }
    else if (['ui-pause','ui-resume'].includes(operation)) { get('reading').checked = operation === 'ui-resume'; command(get('reading')); await delay(200); }
    else if (/^ui-(library|tracker)-(off|read)$/.test(operation)) {
      const [,id,value] = operation.split('-'); get(id).value = value; command(get(id)); await delay(200);
    }
    else if (operation === 'ui-capture') {
      preferences.resizeTo(1000, 1000); await delay(200);
      await capture(preferences, PathUtils.join(PathUtils.parent(root), 'preferences.png'));
      await bounded(preferences.Zotero_Preferences.navigateToPane('zotero-prefpane-general'));
      await capture(preferences, PathUtils.join(PathUtils.parent(root), 'general.png'));
      // Zotero 10 hosts sync controls in Account. Select an actual registered
      // built-in pane instead of awaiting a nonexistent historical pane ID.
      const syncPane = Zotero.PreferencePanes.builtInPanes.find(pane => pane.id === 'zotero-prefpane-account' || pane.id === 'zotero-prefpane-sync');
      if (!syncPane) throw new Error('HOST_REFERENCE_UNAVAILABLE');
      await bounded(preferences.Zotero_Preferences.navigateToPane(syncPane.id));
      await capture(preferences, PathUtils.join(PathUtils.parent(root), 'sync.png'));
      await bounded(preferences.Zotero_Preferences.navigateToPane(paneId));
      Services.prefs.setIntPref('browser.theme.toolbar-theme', 0);
      await delay(300); await capture(preferences, PathUtils.join(PathUtils.parent(root), 'preferences-dark.png'));
      preferences.resizeTo(700, 900); await delay(200); await capture(preferences, PathUtils.join(PathUtils.parent(root), 'preferences-narrow.png'));
      Services.prefs.setIntPref('browser.theme.toolbar-theme', 1);
      return { screenshot: true, narrowWidth: preferences.innerWidth, horizontalOverflow: get('settings').scrollWidth > get('settings').clientWidth + 1 };
    }
    else if (operation === 'ui-unavailable-capture' || operation === 'ui-error-capture' || operation === 'ui-view-error-capture') {
      get('sources-title').scrollIntoView({ block: 'start' });
      await capture(preferences, PathUtils.join(PathUtils.parent(root), operation.slice(3) + '.png'));
      if (operation === 'ui-view-error-capture') {
        get('feedback').scrollIntoView({ block: 'center' });
        await capture(preferences, PathUtils.join(PathUtils.parent(root), 'view-error-feedback.png'));
      }
      return { screenshot: true, horizontalOverflow: doc.documentElement.scrollWidth > doc.documentElement.clientWidth };
    }
    else if (operation === 'ui-client-capture') {
      get('history').scrollIntoView({ block: 'center' }); await capture(preferences, PathUtils.join(PathUtils.parent(root), 'preferences-clients.png'));
    }
    else if (operation === 'ui-confirm-capture' || operation === 'ui-history-capture') {
      const window = confirmation(); if (!window) throw new Error('No confirmation');
      if (operation === 'ui-history-capture') {
        get('history').scrollIntoView({ block: 'center' });
        await capture(preferences, PathUtils.join(PathUtils.parent(root), 'history-preferences.png'));
      }
      await capture(window, PathUtils.join(PathUtils.parent(root), operation === 'ui-history-capture' ? 'history-confirmation.png' : 'confirmation.png'));
    }
    else if (operation !== 'ui-open') throw new Error('Unknown UI operation');
    return { completed: true };
  }, close() { timers.forEach(timer => timer.cancel()); timers.clear(); confirmation()?.close(); preferences?.close(); preferences = undefined; } };
})();

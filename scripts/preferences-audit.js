// Loaded only by --ui-audit in an owned generated profile, never by product UI.
var MCPPreferencesAudit = (() => {
  let eventWindow;
  function keyboard(win) {
    if (!eventWindow) {
      Services.scriptloader.loadSubScript('chrome://remote/content/external/EventUtils.js', win);
      eventWindow = win;
    }
    // Gecko's helper accepts the target window explicitly. Keep its test-only
    // globals in the preferences window instead of injecting into each dialog.
    return (key, options = {}) => eventWindow.synthesizeKey(key, options, win);
  }
  function focused(win) {
    const element = Services.focus.focusedElement;
    const control = element?.closest?.('button,checkbox,menulist') ?? element;
    if (!control || control.ownerDocument !== win.document) return 'outside-window';
    return control.id || (control.closest?.('[data-client-id]') ? 'client:' + control.closest('[data-client-id]').getAttribute('data-client-id') : control.localName);
  }
  return { async run(operation, win, profile, helper) {
    const { delay, wait, capture, confirmation, get } = helper, doc = win.document;
    const stage = name => IOUtils.writeUTF8(PathUtils.join(profile, 'audit-stage.json'), JSON.stringify({ operation, stage: name })).catch(() => {});
    const row = () => get('clients').querySelector('.zmp-client');
    const root = PathUtils.parent(profile);
    if (operation === 'ui-audit-counts') return {
      clients: get('clients').children.length, history: get('history').children.length,
      textOnly: [...get('clients').querySelectorAll('span'), ...get('history').querySelectorAll('span')].every(e => !e.children.length),
      namesBounded: [...get('clients').querySelectorAll('span[id]')].every(e => e.textContent.length === 64),
      historyDisabled: [...get('history').querySelectorAll('button')].every(e => e.disabled)
    };
    if (operation === 'ui-audit-keyboard') {
      const key = keyboard(win); win.focus(); get('service-enabled').focus();
      const trusted = []; const observe = event => trusted.push(event.isTrusted);
      get('service-enabled').addEventListener('keydown', observe);
      try { key(' '); } finally { get('service-enabled').removeEventListener('keydown', observe); }
      await wait(() => get('reading').checked && !get('reading').disabled);
      const afterActivation = focused(win);
      get('service-enabled').focus();
      const order = [], seen = new Set();
      for (let index = 0; index < 100; index++) {
        key('KEY_Tab'); await delay(5); const current = focused(win);
        order.push(current); seen.add(current);
        if (current === 'zmp-service-enabled') break;
      }
      get('open').focus(); key('KEY_Tab', { shiftKey: true }); await delay(20);
      const reverse = focused(win);
      await capture(win, PathUtils.join(root, 'keyboard-focus.png'));
      return { order, reverse, afterActivation, trusted: trusted.length > 0 && trusted.every(Boolean),
        clientButtons: [...seen].filter(id => id.startsWith('client:')).length,
        disabledSkipped: !order.includes('zmp-close') && !order.includes('zmp-review'),
        enabled: get('service-enabled').checked };
    }
    if (operation === 'ui-audit-menu') {
      const key = keyboard(win); win.focus(); get('library').focus(); await delay(50);
      const popup = get('library').querySelector('menupopup');
      await stage('menu-open-first'); key('KEY_ArrowDown', { altKey: true }); await wait(() => popup.state === 'open');
      key('KEY_Home'); key('KEY_Enter');
      await stage('menu-first-committed');
      await wait(() => get('library').value === 'off' && !get('library').disabled);
      const first = get('library').value;
      key('KEY_ArrowDown', { altKey: true }); await wait(() => popup.state === 'open'); key('KEY_End'); key('KEY_Enter');
      await stage('menu-last-committed');
      await wait(() => get('library').value === 'read' && !get('library').disabled);
      return { first, last: get('library').value, writeDisabled: get('library').querySelector('[value="write"]').disabled };
    }
    if (operation === 'ui-audit-a11y') {
      const service = Cc['@mozilla.org/accessibilityService;1'].getService(Ci.nsIAccessibilityService);
      const controls = [];
      for (const id of ['service-enabled','reading','tracker','library','open']) {
        const accessible = await wait(() => service.getAccessibleFor(get(id)));
        controls.push({ id, name: accessible.name, role: service.getStringRole(accessible.role), description: accessible.description });
      }
      const button = row().querySelector('button'), accessible = await wait(() => service.getAccessibleFor(button));
      return { controls, clientDescription: accessible.description, clientName: row().querySelector('span[id]').textContent,
        sourceLive: get('tracker-status').getAttribute('aria-live'), feedbackLive: get('feedback').getAttribute('role') };
    }
    if (operation === 'ui-audit-open-revoke') {
      win.focus(); row().querySelector('button').focus(); keyboard(win)(' ');
      const dialogWindow = await wait(confirmation), dialog = dialogWindow.document.getElementById('zmp-confirmation');
      await wait(() => dialog.getButton('cancel').label && !dialog.getButton('accept').disabled);
      await dialogWindow.document.l10n.ready; dialogWindow.focus();
      await wait(() => Services.focus.focusedElement === dialog.getButton('cancel'));
      return { defaultCancel: dialog.defaultButton === 'cancel', focusCancel: Services.focus.focusedElement === dialog.getButton('cancel'),
        plainName: !dialogWindow.document.getElementById('zmp-confirm-name').children.length };
    }
    if (['ui-audit-dialog-return','ui-audit-dialog-escape','ui-audit-dialog-accept'].includes(operation)) {
      await stage('find-dialog');
      const dialogWindow = confirmation(); if (!dialogWindow) throw new Error('MISSING_TEST_DIALOG');
      const dialog = dialogWindow.document.getElementById('zmp-confirmation'), key = keyboard(dialogWindow);
      dialogWindow.focus(); dialog.getButton('cancel').focus(); await delay(100);
      await stage('tab-forward');
      const before = focused(dialogWindow); key('KEY_Tab'); await delay(10); const next = focused(dialogWindow);
      await stage('tab-reverse');
      key('KEY_Tab', { shiftKey: true }); await delay(10);
      const returnsToCancel = Services.focus.focusedElement === dialog.getButton('cancel');
      await capture(dialogWindow, PathUtils.join(root, operation.slice(3) + '.png'));
      await stage('activate');
      let postCloseKeyUpUnavailable = false;
      try {
        if (operation === 'ui-audit-dialog-accept') { dialog.getButton('accept').focus(); key(' '); }
        else key(operation === 'ui-audit-dialog-return' ? 'KEY_Enter' : 'KEY_Escape');
      } catch (error) {
        // The native action can destroy its input recipient before Gecko's
        // test helper sends keyup. Never retry the action or accept a live
        // window's error; verify closure and persisted outcome below.
        if (error.name !== 'NotAllowedError') throw error;
        // Native close can complete on the next turn. Reconcile its outcome
        // without sending another keystroke; a still-open dialog remains failure.
        try { await wait(() => dialogWindow.closed); } catch { throw error; }
        postCloseKeyUpUnavailable = true;
      }
      await wait(() => dialogWindow.closed); await delay(550);
      return { before, next, returnsToCancel, postCloseKeyUpUnavailable, remaining: get('clients').children.length, focusAfter: focused(win),
        parentFocus: doc.activeElement?.id || doc.activeElement?.localName, parentHasFocus: doc.hasFocus(),
        globalFocus: Services.focus.focusedElement?.id || Services.focus.focusedElement?.localName };
    }
    if (operation === 'ui-audit-zoom') {
      // Chrome preferences use fixed native CSS fonts. Override only this
      // generated profile's platform DPI, never Windows or the daily profile.
      const pref = 'layout.css.devPixelsPerPx', had = Services.prefs.prefHasUserValue(pref);
      const original = Services.prefs.getCharPref(pref, '-1.0'), results = [], baseRatio = win.devicePixelRatio;
      const baseFont = parseFloat(win.getComputedStyle(get('settings')).fontSize);
      win.resizeTo(1000, 900); const base = get('service-enabled').getBoundingClientRect().height;
      try {
        for (const zoom of [1.5, 2]) {
          Services.prefs.setCharPref(pref, String(baseRatio * zoom));
          await wait(() => win.devicePixelRatio >= baseRatio * zoom - 0.05); await delay(350);
          get('sources-title').scrollIntoView({ block: 'start' });
          await capture(win, PathUtils.join(root, 'zoom-' + zoom + '-sources.png'), win.devicePixelRatio);
          get('history').lastElementChild.scrollIntoView({ block: 'end' });
          await capture(win, PathUtils.join(root, 'zoom-' + zoom + '-last.png'), win.devicePixelRatio);
          results.push({ scale: zoom, baseRatio, devicePixelRatio: win.devicePixelRatio, baseFont, fontSize: parseFloat(win.getComputedStyle(get('settings')).fontSize),
            baseHeight: base, controlHeight: get('service-enabled').getBoundingClientRect().height,
            overflow: get('settings').scrollWidth > get('settings').clientWidth + 1,
            lastVisible: get('history').lastElementChild.getBoundingClientRect().bottom <= win.innerHeight + 1,
            actualWindowWidth: win.innerWidth });
        }
      } finally { if (had) Services.prefs.setCharPref(pref, original); else Services.prefs.clearUserPref(pref); }
      return { results };
    }
    if (operation === 'ui-audit-reference-capture') {
      const names = ['mcp-tracker-markup-reference','zotero-prefpane-general','zotero-prefpane-account','zotero-mcp-tracker-generated-preferences'];
      const result = [];
      for (const name of names) {
        await win.Zotero_Preferences.navigateToPane(name); await delay(200);
        await doc.l10n.translateElements([...doc.querySelectorAll('[data-l10n-id]')].filter(e => e.getClientRects().length));
        const section = name === 'mcp-tracker-markup-reference' ? doc.querySelector('.citationtracker-preferences') : null;
        if (section) {
          // The reference is read-only markup: neither Tracker hooks nor any
          // real preferences, account, cache or business handlers are attached.
          section.querySelectorAll('button,input,checkbox,menulist,radio').forEach(e => { e.disabled = true; });
        }
        await capture(win, PathUtils.join(root, 'reference-' + name + '.png'));
        result.push({ pane: name, width: win.innerWidth, height: win.innerHeight,
          noHandlers: !section || [...section.querySelectorAll('*'), section].every(e => [...e.attributes].every(a => !a.name.startsWith('on'))) });
      }
      return { result };
    }
    throw new Error('UNKNOWN_UI_AUDIT');
  } };
})();

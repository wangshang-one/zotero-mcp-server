import type { Source } from './pairing-core.sys.mjs';
import type { LibraryIdentity,LibraryDirectoryEntry,LibraryScope } from './library-read-contract.sys.mjs';
import type { NotePreview } from './note-mutation.sys.mjs';

export type SettingsSource = Source | 'citation-tracker' | 'zotero-library';
export type SettingsMode = 'legacy' | 'tracker-generated-v3' | 'tracker-read-v4' | 'library-read-v5';
export type SettingsAvailability = 'ready' | 'interface-ready' | 'unavailable' | 'corrupt' | 'recovery-required' | 'error';
export type Confirmation = { sessionId: string; name: string; verificationCode: string; sources: SettingsSource[]; expiresAt: number;
  libraryScope?: LibraryScope & {names:string[]};libraryWrite?:boolean };
export type SettingsView = { enabled: boolean; serviceFaulted: boolean; running: boolean; faulted: boolean; listening: boolean; sources: SettingsSource[]; windowExpiresAt: number | null;
  session: { state: string; expiresAt: number } | null; lastAccess: number | null;
  clients: { clientId: string; name: string; state: string; sources: SettingsSource[]; libraryScope?:LibraryScope;libraryIdentities?:readonly LibraryIdentity[];libraryWrite?:boolean }[];
  availability?: Partial<Record<SettingsSource, SettingsAvailability>> };
export interface SettingsBackend {
  setServiceEnabled(enabled: boolean): Promise<void>;
  view(): SettingsView; pause(): Promise<void>; resume(): Promise<void>; setSources(sources: SettingsSource[]): Promise<void>;
  openPairing(): Promise<unknown>; closePairing(): Promise<void>; confirmation(): Confirmation | undefined;
  approve(id: string): Promise<void>; reject(id: string): Promise<void>; revoke(id: string): Promise<void>;
  maintainHistory?(selected: string[], planId?: string): Promise<{ planId: string; applied: boolean }>;
  libraryScope?(): {scope:LibraryScope;directory:LibraryDirectoryEntry[]};
  setLibraryScope?(scope:LibraryScope):Promise<void>;
  libraryWriteEnabled?():boolean;setLibraryWriteEnabled?(value:boolean):Promise<void>;
  noteOperations?():{id:string;client:string;kind:'create'|'edit';expiresAt:number;preview:NotePreview}[];
  confirmNote?(id:string,client:string,accept:boolean):Promise<void>;
}
type LocalizedDocument = Document & { l10n: { setAttributes(element: Element, id: string, args?: object): void; formatValue(id: string, args?: object): Promise<string>;
  ready: Promise<unknown>; translateElements(elements: Element[]): Promise<unknown> } };
type NativeElement = HTMLElement & { disabled: boolean; checked: boolean; value: string };
export type SettingsWindow = Window & { openDialog(url: string, name: string, features: string, args: object): Window; sizeToContent(): void };
const xul = 'http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul';
const html = 'http://www.w3.org/1999/xhtml';
export function settingsSourceKey(source: SettingsSource, mode: SettingsMode = 'legacy'): string {
  if (source === 'synthetic.alpha') return mode === 'tracker-generated-v3' ? 'zmp-source-alpha' : 'zmp-source-tracker';
  if (source === 'synthetic.beta') return 'zmp-source-library';
  if (source === 'citation-tracker') return mode === 'tracker-read-v4' || mode === 'library-read-v5' ? 'zmp-source-tracker-read' : 'zmp-source-records';
  if (source === 'zotero-library') return 'zmp-source-library-read';
  throw new Error('INVALID_SETTINGS_SOURCE');
}
export function settingsSourceControls(mode: SettingsMode) {
  if (mode === 'legacy') return [['tracker','synthetic.alpha'],['library','synthetic.beta']] as const;
  if (mode === 'tracker-generated-v3') return [['tracker','citation-tracker'],['library','synthetic.alpha']] as const;
  if (mode === 'tracker-read-v4') return [['tracker','citation-tracker']] as const;
  if (mode === 'library-read-v5') return [['tracker','citation-tracker'],['library','zotero-library']] as const;
  throw new Error('INVALID_SETTINGS_MODE');
}
const sourceName = (source: SettingsSource) => source === 'citation-tracker' ? 'Citation Tracker' : source === 'zotero-library' ? 'Zotero Library' : source === 'synthetic.alpha' ? 'Alpha' : 'Beta';

/** Consent, session state and physical availability are independent. Never read
 * business data to infer readiness, or treat absent diagnostics as ready. */
export function settingsSourceStatus(view: SettingsView, source: SettingsSource): string {
  if (view.faulted || view.serviceFaulted) return 'zmp-source-status-error';
  if (!view.enabled) return 'zmp-source-status-service-off';
  if (!view.sources.includes(source)) return 'zmp-source-status-off';
  if (!view.running) return 'zmp-source-status-paused';
  const state = view.availability?.[source];
  return 'zmp-source-status-' + (['ready','interface-ready','unavailable','corrupt','recovery-required','error'].includes(state ?? '') ? state : 'unknown');
}

/** Native preferences controls call only a trusted in-process backend. */
export function mountPreferences(win: SettingsWindow, backend: SettingsBackend, dialogURL: string, onDispose: () => void = () => {}, mode: SettingsMode = 'legacy') {
  const doc = win.document as LocalizedDocument, root = doc.getElementById('zmp-settings')!;
  const get = (id: string) => doc.getElementById('zmp-' + id)! as NativeElement;
  const localize = (element: Element, id: string, args?: object) => doc.l10n.setAttributes(element, id, args);
  const controls = settingsSourceControls(mode);
  const readMode=mode==='tracker-read-v4'||mode==='library-read-v5';
  if (mode === 'tracker-generated-v3') {
    localize(root.querySelector('label[control="zmp-tracker"]')!, 'zmp-generated-tracker-label');
    localize(root.querySelector('label[control="zmp-library"]')!, 'zmp-alpha-label');
    localize(get('sources-note'), 'zmp-generated-sources-note');
  }
  if (mode === 'tracker-read-v4' || mode === 'library-read-v5') {
    localize(root.querySelector('[data-l10n-id="zmp-synthetic-note"]')!, 'zmp-tracker-read-note');
    localize(root.querySelector('label[control="zmp-tracker"]')!, 'zmp-tracker-read-label');
    if (mode === 'tracker-read-v4') {get('library').parentElement!.hidden = true; get('library-status').hidden = true;}
    localize(get('sources-note'), 'zmp-tracker-read-sources-note');
    localize(get('service-enabled'), 'zmp-tracker-read-service-enabled');
    localize(get('reading'), 'zmp-tracker-read-reading');
  }
  if (mode === 'library-read-v5') {
    localize(root.querySelector('[data-l10n-id="zmp-tracker-read-note"]')!, 'zmp-library-read-note');
    localize(root.querySelector('label[control="zmp-library"]')!, 'zmp-library-read-label');
    localize(get('sources-note'),'zmp-library-read-sources-note');
  }
  if(backend.noteOperations){localize(root.querySelector('[data-l10n-id="zmp-library-read-note"]')!,'zmp-local-access-note');localize(root.querySelector('[data-l10n-id="zmp-service-note"]')!,'zmp-local-service-note');localize(get('library').querySelector('[value="write"]')!,'zmp-note-write-level');}
  if (!backend.maintainHistory) localize(get('history-note'), readMode ? 'zmp-tracker-read-history-unavailable' : 'zmp-history-unavailable');
  let busy = false, disposed = false, viewFailed = false;
  const dialogs = new Set<Window>(), listeners: (() => void)[] = [];
  const rows = new Map<string, { row: Element; state: Element; sources: Element; revoke: NativeElement }>();
  let scopeKey='',noteKey=''; const scopeRows=new Map<number,NativeElement>();
  const historyRows = new Map<string, { row: Element; button: NativeElement }>();
  const allControls = () => Array.from(root.querySelectorAll('button,checkbox,menulist')) as NativeElement[];
  function message(code: 'saved' | 'error' | 'expired' | 'store-error') { localize(get('feedback'), readMode && code === 'store-error' ? 'zmp-tracker-read-store-error' : 'zmp-' + code); }
  function render() {
    if (disposed) return;
    let view: SettingsView;
    try { view = backend.view(); } catch {
      viewFailed = true;
      allControls().forEach(element => { element.disabled = true; });
      get('service-enabled').checked = false; get('reading').checked = false;
      localize(get('interface'), 'zmp-state-unknown'); localize(get('access'), 'zmp-state-unknown');
      localize(get('pairing-state'), 'zmp-state-unknown');
      for (const [id] of controls) {
        get(id).value = ''; get(id + '-status').hidden = false;
        localize(get(id + '-status'), 'zmp-source-status-unknown');
      }
      for (const entry of [...rows.values(), ...historyRows.values()]) entry.row.remove();
      rows.clear(); historyRows.clear(); get('empty').hidden = true; get('history-empty').hidden = true;
      localize(get('feedback'), 'zmp-view-error'); return;
    }
    if (viewFailed) { get('feedback').removeAttribute('data-l10n-id'); get('feedback').textContent = ''; viewFailed = false; }
    get('service-enabled').checked = view.enabled; get('service-enabled').disabled = busy || view.faulted || view.serviceFaulted;
    get('reading').checked = view.running; get('reading').disabled = busy || !view.enabled || view.faulted || view.serviceFaulted;
    localize(get('interface'), view.listening ? (readMode ? 'zmp-tracker-read-listening' : 'zmp-listening') : 'zmp-not-listening');
    localize(get('access'), view.lastAccess ? 'zmp-last-access' : 'zmp-no-access', view.lastAccess ? { time: new Date(view.lastAccess).toLocaleTimeString() } : undefined);
    for (const [id, source] of controls) {
      get(id).value = view.sources.includes(source) ? source==='zotero-library'&&backend.libraryWriteEnabled?.()?'write':'read' : 'off'; get(id).disabled = busy || !view.running || view.faulted;
      get(id + '-status').hidden = !view.availability;
      if (view.availability) localize(get(id + '-status'), settingsSourceStatus(view, source));
    }
    if(backend.noteOperations&&backend.confirmNote){
      get('note-operations').hidden=false;const pending=backend.noteOperations(),signature=JSON.stringify(pending.map(row=>row.id));
      get('library').querySelector('[value="write"]')?.removeAttribute('disabled');
      if(signature!==noteKey){noteKey=signature;get('note-list').replaceChildren();for(const row of pending){const button=doc.createElementNS(xul,'button');const name=view.clients.find(client=>client.clientId===row.client)?.name??row.client;
        button.setAttribute('label',name+' · '+row.preview.target.libraryID+':'+row.preview.target.key);button.setAttribute('data-operation-id',row.id);
        button.addEventListener('command',()=>{if(dialogs.size){[...dialogs][0]?.focus();return;}
          const dialog=win.openDialog(dialogURL.replace('confirmation.xhtml','note-confirmation.xhtml'),'zotero-mcp-note-confirmation','chrome,centerscreen,resizable,dialog=no',{snapshot:{...row,name},accept:()=>backend.confirmNote!(row.id,row.client,true),cancel:()=>backend.confirmNote!(row.id,row.client,false)});dialogs.add(dialog);dialog.addEventListener('unload',()=>{dialogs.delete(dialog);},{once:true});});get('note-list').append(button);
      }}
    }
    if (mode === 'library-read-v5' && backend.libraryScope && backend.setLibraryScope) {
      const container=get('library-scope');container.hidden=false;
      try {
        const current=backend.libraryScope(), signature=JSON.stringify(current.directory);
        if (signature!==scopeKey) {get('library-libraries').replaceChildren();scopeRows.clear();scopeKey=signature;
          for (const library of current.directory) {const box=doc.createElementNS(xul,'checkbox') as NativeElement;box.setAttribute('native','true');box.setAttribute('label',library.name);
            const handler=() => {void action(() => backend.setLibraryScope!({libraries:[...scopeRows].filter(([,node]) => node.checked).map(([id]) => id),notes:get('library-notes').checked,text:get('library-text').checked}));};
            box.addEventListener('command',handler);listeners.push(() => box.removeEventListener('command',handler));scopeRows.set(library.libraryID,box);get('library-libraries').append(box); }
        }
        const disabled=busy||!view.running||view.faulted||!view.sources.includes('zotero-library');
        for (const [id,box] of scopeRows) {box.checked=current.scope.libraries.includes(id);box.disabled=disabled;}
        get('library-notes').checked=current.scope.notes;get('library-text').checked=current.scope.text;
        get('library-notes').disabled=disabled;get('library-text').disabled=disabled;
      } catch {get('library-notes').disabled=true;get('library-text').disabled=true;scopeRows.forEach(box => {box.disabled=true;});localize(get('feedback'),'zmp-view-error');}
    }
    get('open').disabled = busy || !view.running || view.sources.length === 0 || view.windowExpiresAt !== null || view.faulted;
    get('close').disabled = busy || !view.running || (!view.windowExpiresAt && !view.session);
    get('review').disabled = busy || !view.running || view.session?.state !== 'waiting';
    localize(get('pairing-state'), view.session ? `zmp-pair-${view.session.state}` : view.windowExpiresAt ? 'zmp-pair-open' : 'zmp-pair-closed');
    const clients = view.clients.filter(client => client.state === 'active' || client.state === 'pending');
    get('empty').hidden = clients.length > 0;
    for (const [id, entry] of rows) if (!clients.some(client => client.clientId === id)) { entry.row.remove(); rows.delete(id); }
    for (const client of clients) {
      let entry = rows.get(client.clientId);
      if (!entry) {
        const row = doc.createElementNS(xul, 'hbox'); row.setAttribute('align', 'center'); row.setAttribute('data-client-id', client.clientId); row.classList.add('zmp-client');
        const details = doc.createElementNS(xul, 'vbox'); details.setAttribute('flex','1');
        const name = doc.createElementNS(html, 'span'); name.textContent = client.name; name.id = 'zmp-client-name-' + client.clientId; details.append(name);
        const state = doc.createElementNS(html, 'span'), sources = doc.createElementNS(html, 'span'); state.classList.add('zmp-note'); sources.classList.add('zmp-note'); details.append(state,sources);
        const revoke = doc.createElementNS(xul, 'button') as NativeElement; localize(revoke, 'zmp-revoke');
        revoke.setAttribute('aria-describedby', name.id);
        revoke.addEventListener('command', () => confirmRevoke(client.clientId, client.name));
        row.append(details,revoke); get('clients').append(row); entry = { row, state, sources, revoke }; rows.set(client.clientId, entry);
      }
      localize(entry.state, client.libraryWrite ? 'zmp-client-write-approved' : client.state === 'active' ? 'zmp-client-active' : 'zmp-client-pending', { id: client.clientId.slice(0,8) });
      localize(entry.sources, client.sources.length ? (readMode ? 'zmp-tracker-read-client-scopes' : 'zmp-client-scopes') : 'zmp-client-no-scopes', { sources: client.sources.map(sourceName).join(', ') });
      if (client.libraryScope) {
        const scope=client.libraryScope,directory=backend.libraryScope?.().directory??[];
        localize(entry.sources,'zmp-library-client-scope',{sources:client.sources.map(sourceName).join(', '),libraries:scope.libraries.map(id=>{const pin=client.libraryIdentities?.find(pin=>pin.libraryID===id);return directory.find(library=>library.libraryID===id&&JSON.stringify(library.identity)===JSON.stringify(pin))?.name??'#'+(pin?.groupID??id);}).join(', ')||'—',notes:scope.notes?1:0,text:scope.text?1:0});
      }
      entry.revoke.disabled = busy || view.faulted;
    }
    if (view.faulted) message('store-error');
    if (view.serviceFaulted) localize(get('feedback'), readMode ? 'zmp-tracker-read-service-error' : 'zmp-service-error');
    const history = view.clients.filter(client => client.state === 'invalid' || client.state === 'revoked');
    get('history-empty').hidden = history.length > 0;
    for (const [id, entry] of historyRows) if (!history.some(client => client.clientId === id)) { entry.row.remove(); historyRows.delete(id); }
    for (const client of history) {
      let entry = historyRows.get(client.clientId);
      if (!entry) {
        const row = doc.createElementNS(xul, 'hbox'); row.setAttribute('align', 'center'); row.setAttribute('data-client-id', client.clientId); row.classList.add('zmp-client');
        const details = doc.createElementNS(xul, 'vbox'); details.setAttribute('flex', '1');
        const name = doc.createElementNS(html, 'span'); name.textContent = `${client.name} · ${client.clientId}`; name.id = 'zmp-history-name-' + client.clientId; details.append(name); row.append(details);
        const button = doc.createElementNS(xul, 'button') as NativeElement; localize(button, 'zmp-history-review');
        button.setAttribute('aria-describedby', name.id);
        button.addEventListener('command', () => { void action(async () => {
          if (dialogs.size) { [...dialogs][0]?.focus(); return; }
          if (!backend.maintainHistory) return;
          const maintain = backend.maintainHistory.bind(backend);
          const plan = await maintain([client.clientId]);
          if (disposed) return;
          openConfirmation({ kind: 'history', snapshot: { name: `${client.name} · ${client.clientId}` },
            accept: () => maintain([client.clientId], plan.planId), cancel: async () => {} });
        }); });
        row.append(button); get('history').append(row); entry = { row, button }; historyRows.set(client.clientId, entry);
      }
      entry.button.disabled = !backend.maintainHistory || busy || view.running || view.faulted;
    }
  }
  async function action(task: () => Promise<unknown>) {
    if (busy || disposed) return;
    // Native disabling removes keyboard focus. Restore it after the operation
    // only if the user has not focused another control or left this pane.
    const focused = doc.activeElement as NativeElement | null;
    busy = true;
    try {
      const pending = task();
      // Let the native key event finish before disabling its focused control.
      // The busy guard already prevents duplicate commands during this turn.
      await Promise.resolve(); render(); await pending; message('saved');
    }
    catch (error) { const code=(error as {code?:string})?.code;get('feedback').setAttribute('data-error-code',typeof code==='string'&&/^[A-Z_]{1,64}$/.test(code)?code:'ACTION_FAILED');message(code === 'PAIRING_INVALID' ? 'expired' : 'error'); }
    finally {
      busy = false; render();
      if (!disposed && focused && root.contains(focused) && !focused.disabled &&
          (!doc.activeElement || doc.activeElement === doc.documentElement || doc.activeElement === doc.body)) focused.focus();
    }
  }
  function openConfirmation(args: object) {
    const focused = doc.activeElement as NativeElement | null;
    const dialog = win.openDialog(dialogURL, 'zotero-mcp-synthetic-confirmation', 'chrome,centerscreen,resizable,dialog=no', { ...args, mode });
    dialogs.add(dialog);
    const closed = () => {
      dialogs.delete(dialog); render();
      // Revocation removes its invoking row. Return keyboard users to a live
      // client action instead of leaving focus on the closed dialog/body.
      win.setTimeout(() => {
        if (disposed || (doc.activeElement && doc.activeElement !== doc.documentElement && doc.activeElement !== doc.body)) return;
        const target = focused?.isConnected && !focused.disabled ? focused :
          [...get('clients').querySelectorAll('button'), get('open'), get('service-enabled')].find(element => !(element as NativeElement).disabled) as NativeElement | undefined;
        target?.focus();
      }, 50); // Allow the native close/activation handoff to finish first.
    };
    // A newly opened chrome window can unload its initial about:blank document.
    // Track only the requested confirmation document's eventual unload.
    const loaded = () => {
      if (disposed || dialog.document.documentURI !== dialogURL) return;
      dialog.removeEventListener('load', loaded);
      dialog.addEventListener('unload', closed, { once: true });
    };
    dialog.addEventListener('load', loaded);
    if (dialog.document.readyState === 'complete') loaded();
  }
  function confirmPairing() {
    if (disposed || busy) return;
    const snapshot = backend.confirmation(); if (!snapshot) { message('expired'); render(); return; }
    if (dialogs.size) { [...dialogs][0]?.focus(); return; }
    openConfirmation({ kind: 'pair', snapshot, accept: () => backend.approve(snapshot.sessionId), cancel: () => backend.reject(snapshot.sessionId) });
  }
  function confirmRevoke(clientId: string, name: string) {
    if (disposed || busy) return;
    if (dialogs.size) { [...dialogs][0]?.focus(); return; }
    openConfirmation({ kind: 'revoke', snapshot: { name }, accept: () => backend.revoke(clientId), cancel: async () => {} });
  }
  function bind(id: string, task: () => Promise<unknown>) {
    const element = get(id), handler = () => { void action(task); };
    element.addEventListener('command', handler); listeners.push(() => element.removeEventListener('command', handler));
  }
  bind('service-enabled', () => backend.setServiceEnabled(get('service-enabled').checked));
  bind('reading', () => get('reading').checked ? backend.resume() : backend.pause());
  const sourcesChanged = async () => {
    const selected=controls.filter(([id]) => ['read','write'].includes(get(id).value)).map(([,source])=>source);
    const write=get('library').value==='write';
    if(backend.setLibraryWriteEnabled)await backend.setLibraryWriteEnabled(write);
    await backend.setSources(selected);
  };
  bind('tracker', sourcesChanged); bind('library', sourcesChanged);
  if (mode==='library-read-v5') {
    const contentChanged=() => backend.setLibraryScope!({libraries:[...scopeRows].filter(([,node]) => node.checked).map(([id]) => id),notes:get('library-notes').checked,text:get('library-text').checked});
    bind('library-notes',contentChanged);bind('library-text',contentChanged);
  }
  bind('open', () => backend.openPairing()); bind('close', () => backend.closePairing());
  const review = () => { try { confirmPairing(); } catch { message('error'); } }; get('review').addEventListener('command', review);
  listeners.push(() => get('review').removeEventListener('command', review));
  const timer = win.setInterval(render, 500);
  const dispose = () => {
    if (disposed) return; disposed = true; win.clearInterval(timer); listeners.forEach(remove => remove());
    dialogs.forEach(dialog => dialog.close()); dialogs.clear(); rows.clear(); historyRows.clear(); root.removeEventListener('unload', dispose); onDispose();
  };
  root.addEventListener('unload', dispose, { once: true }); render(); return dispose;
}

/** Recovery-only pane. Its backend cannot start a service or grant access. */
export function mountRecoveryPreferences(win: SettingsWindow, backend: {
  view(): { instanceId: string; busy: boolean; completed: boolean; faulted: boolean };
  maintain(planId?: string): Promise<{ planId: string; removedClients: number }>;
}, dialogURL: string, onDispose: () => void = () => {}, kind: 'legacy' | 'upgrade' = 'legacy') {
  const doc = win.document as LocalizedDocument, root = doc.getElementById('zmp-recovery')!, button = doc.getElementById('zmp-recovery-review')! as NativeElement;
  let disposed = false, busy = false; const dialogs = new Set<Window>();
  if (kind === 'upgrade') {
    doc.l10n.setAttributes(doc.getElementById('zmp-recovery-title')!, 'zmp-upgrade-heading');
    doc.l10n.setAttributes(doc.getElementById('zmp-recovery-explanation')!, 'zmp-upgrade-explanation');
    doc.l10n.setAttributes(button, 'zmp-upgrade-review');
  }
  const render = () => {
    if (disposed) return;
    const view = backend.view(); doc.getElementById('zmp-recovery-instance')!.textContent = view.instanceId;
    button.disabled = busy || view.busy || view.completed || view.faulted;
    if (view.completed || view.faulted) doc.l10n.setAttributes(doc.getElementById('zmp-recovery-feedback')!, view.completed ? 'zmp-legacy-completed' : 'zmp-legacy-failed');
  };
  const review = async () => {
    if (disposed || busy || button.disabled) return;
    if (dialogs.size) { [...dialogs][0]?.focus(); return; }
    busy = true; render();
    try {
      const plan = await backend.maintain() as { planId: string; removedClients: number; sourceHash?: string; targetHash?: string; archiveFile?: string }; if (disposed) return;
      if (kind === 'upgrade' && (!/^[a-f0-9]{64}$/.test(plan.sourceHash ?? '') || !/^[a-f0-9]{64}$/.test(plan.targetHash ?? '') ||
          !/^tracker-socket-pairing\.archive-[a-f0-9]{64}\.json$/.test(plan.archiveFile ?? ''))) throw new Error('INVALID_RECOVERY_PLAN');
      const dialog = win.openDialog(dialogURL, 'zotero-mcp-synthetic-confirmation', 'chrome,centerscreen,resizable,dialog=no', {
        kind, snapshot: { name: backend.view().instanceId, removedClients: plan.removedClients,
          ...(kind === 'upgrade' ? { sourceHash: plan.sourceHash, targetHash: plan.targetHash, archiveFile: plan.archiveFile } : {}) },
        accept: () => backend.maintain(plan.planId), cancel: async () => {}
      });
      dialogs.add(dialog); dialog.addEventListener('unload', () => { dialogs.delete(dialog); render(); }, { once: true });
    } catch { doc.l10n.setAttributes(doc.getElementById('zmp-recovery-feedback')!, 'zmp-legacy-failed'); }
    finally { busy = false; render(); }
  };
  const handler = () => { void review(); }; button.addEventListener('command', handler);
  const timer = win.setInterval(render, 500);
  const dispose = () => {
    if (disposed) return; disposed = true; win.clearInterval(timer); button.removeEventListener('command', handler);
    dialogs.forEach(dialog => dialog.close()); dialogs.clear(); root.removeEventListener('unload', dispose); onDispose();
  };
  root.addEventListener('unload', dispose, { once: true }); render(); return dispose;
}

/** Real XUL dialog, defaulting to Cancel. Display data is always plain text. */
export async function mountConfirmation(win: SettingsWindow & { arguments: { kind: 'pair' | 'revoke' | 'history' | 'legacy' | 'upgrade'; mode?: SettingsMode; snapshot: Confirmation & { removedClients?: number; sourceHash?: string; targetHash?: string; archiveFile?: string }; accept(): Promise<unknown>; cancel(): Promise<void> }[] }) {
  const doc = win.document as LocalizedDocument, args = win.arguments[0]!;
  const dialog = doc.getElementById('zmp-confirmation')! as unknown as Element & { getButton(name: string): NativeElement; defaultButton: string };
  const legacy = args.kind === 'legacy' || args.kind === 'upgrade', upgrade = args.kind === 'upgrade';
  doc.l10n.setAttributes(doc.documentElement, upgrade ? 'zmp-upgrade-title' : legacy ? 'zmp-legacy-title' : args.kind === 'pair' ? 'zmp-confirm-title' : args.kind === 'history' ? 'zmp-history-confirm-title' : 'zmp-revoke-title');
  doc.l10n.setAttributes(doc.getElementById('zmp-confirm-note')!, upgrade ? 'zmp-upgrade-confirm-note' : legacy ? 'zmp-legacy-confirm-note' : args.kind === 'pair' ? 'zmp-confirm-note' : args.kind === 'history' ? 'zmp-history-confirm-note' : 'zmp-revoke-note');
  if (legacy) {
    doc.l10n.setAttributes(doc.getElementById('zmp-confirm-identity-label')!, 'zmp-instance');
    const summary = doc.getElementById('zmp-confirm-summary')! as HTMLElement; summary.hidden = false;
    doc.l10n.setAttributes(summary, upgrade ? 'zmp-upgrade-summary' : 'zmp-legacy-summary', { count: args.snapshot.removedClients,
      ...(upgrade ? { sourceHash: args.snapshot.sourceHash, targetHash: args.snapshot.targetHash, archive: args.snapshot.archiveFile } : {}) });
  }
  doc.getElementById('zmp-confirm-name')!.textContent = args.snapshot.name;
  const pairing = args.kind === 'pair'; (doc.getElementById('zmp-confirm-pairing')! as HTMLElement).hidden = !pairing;
  if (pairing) {
    doc.getElementById('zmp-confirm-code')!.textContent = args.snapshot.verificationCode;
    for (const source of args.snapshot.sources) { const item = doc.createElementNS(html, 'li'); doc.l10n.setAttributes(item, settingsSourceKey(source, args.mode)); doc.getElementById('zmp-confirm-sources')!.append(item); }
    if (args.snapshot.libraryScope) {
      const scope=args.snapshot.libraryScope, item=doc.createElementNS(html,'li');
      doc.l10n.setAttributes(item,'zmp-library-confirm-scope',{libraries:scope.names.join(', ')||'—',notes:scope.notes ? 1 : 0,text:scope.text ? 1 : 0});doc.getElementById('zmp-confirm-sources')!.append(item);
    }
    if(args.snapshot.libraryWrite){doc.l10n.setAttributes(doc.querySelector('[data-l10n-id="zmp-frozen-sources"]')!,'zmp-note-frozen-scope');const item=doc.createElementNS(html,'li');doc.l10n.setAttributes(item,'zmp-note-write-approval');doc.getElementById('zmp-confirm-sources')!.append(item);}
  }
  doc.l10n.setAttributes(dialog.getButton('accept'), legacy ? 'zmp-legacy-apply' : pairing ? 'zmp-approve' : args.kind === 'history' ? 'zmp-history-apply' : 'zmp-revoke');
  doc.l10n.setAttributes(dialog.getButton('cancel'), 'zmp-cancel'); dialog.defaultButton = 'cancel'; dialog.getButton('cancel').focus();
  let busy = false, accepted = false, recoveryFailed = false;
  doc.addEventListener('dialogaccept', async event => {
    event.preventDefault(); if (busy || accepted) return; busy = true; dialog.getButton('accept').disabled = true;
    try { await args.accept(); accepted = true; win.close(); }
    catch (error) {
      recoveryFailed = legacy;
      const message = doc.getElementById('zmp-confirm-error')!;
      doc.l10n.setAttributes(message, legacy ? 'zmp-legacy-failed' : (error as { code?: string })?.code === 'PAIRING_INVALID' ? 'zmp-expired' : 'zmp-error');
      await doc.l10n.translateElements([message]);
      // Native dialog layout must include a newly visible localized error.
      if (!win.closed) win.sizeToContent();
    }
    finally { busy = false; if (!win.closed) dialog.getButton('accept').disabled = recoveryFailed || (pairing && Date.now() >= args.snapshot.expiresAt); }
  });
  doc.addEventListener('dialogcancel', event => { if (busy) event.preventDefault(); });
  win.addEventListener('unload', () => { win.clearInterval(timer); if (!accepted) void Promise.resolve().then(() => args.cancel()).catch(() => {}); }, { once: true });
  const timer = win.setInterval(() => { if (pairing && Date.now() >= args.snapshot.expiresAt) { dialog.getButton('accept').disabled = true; doc.l10n.setAttributes(doc.getElementById('zmp-confirm-error')!, 'zmp-expired'); } }, 500);
  await doc.l10n.ready;
  await doc.l10n.translateElements(Array.from(doc.querySelectorAll('[data-l10n-id]')));
  if (!win.closed) { win.sizeToContent(); dialog.getButton('cancel').focus(); }
}

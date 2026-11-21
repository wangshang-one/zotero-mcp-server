import type { LibraryIdentity, LibraryDirectoryEntry, LibraryScope } from './library-read-contract.sys.mjs';
import { describeChange, type OperationReview, type OperationResult } from './note-mutation.sys.mjs';
import { NATIVE_NOTEBOOK_CLIENT, lookupFailures, type LookupFailure } from './operation-log.sys.mjs';
import { allowsAutomatic, capabilityCatalog } from './capability-catalog.sys.mjs';
import { NOTEBOOK_WRITE, type NotebookPreview } from './notebook-codec.sys.mjs';
import type { UndoSelection } from './operation-log.sys.mjs';
import type { MetadataPreview } from './item-metadata.sys.mjs';

export type SettingsSource = 'citation-tracker' | 'zotero-library';
export type SettingsAvailability =
  | 'ready'
  | 'interface-ready'
  | 'unavailable'
  | 'corrupt'
  | 'recovery-required'
  | 'error';
export type Confirmation = {
  sessionId: string;
  name: string;
  verificationCode: string;
  sources: SettingsSource[];
  expiresAt: number;
  libraryScope?: LibraryScope & { names: string[] };
};
export type SettingsView = {
  enabled: boolean;
  serviceFaulted: boolean;
  running: boolean;
  faulted: boolean;
  listening: boolean;
  sources: SettingsSource[];
  windowExpiresAt: number | null;
  session: { state: string; expiresAt: number } | null;
  clients: {
    clientId: string;
    name: string;
    state: string;
    sources: SettingsSource[];
    libraryScope?: LibraryScope;
    libraryIdentities?: readonly LibraryIdentity[];
    lastUsed: number | null;
    libraryWrite?: boolean;
    automaticCapabilities?: string[];
    tier2Allowed?: boolean;
    libraryWriteStatus?: 'stale' | 'unavailable';
  }[];
  availability?: Partial<Record<SettingsSource, SettingsAvailability>>;
};
export interface SettingsBackend {
  setServiceEnabled(enabled: boolean): Promise<void>;
  view(): SettingsView;
  pause(): Promise<void>;
  resume(): Promise<void>;
  setSources(sources: SettingsSource[]): Promise<void>;
  openPairing(): Promise<unknown>;
  closePairing(): Promise<void>;
  confirmation(): Confirmation | undefined;
  approve(id: string): Promise<void>;
  reject(id: string): Promise<void>;
  revoke(id: string): Promise<void>;
  libraryScope?(): { scope: LibraryScope; directory: LibraryDirectoryEntry[] };
  setLibraryScope?(scope: LibraryScope): Promise<void>;
  setClientWrite?(client: string, enabled: boolean): Promise<void>;
  setClientAutomatic?(client: string, capabilityId: string, enabled: boolean): Promise<void>;
  setClientTier2?(client: string, enabled: boolean): Promise<void>;
  notebookDiagnostics?(): { libraries: number; notes: number; milliseconds: number };
  notebookProtectionUnavailable?(): boolean;
  resetNotebookProtection?(): Promise<void>;
  noteOperations?(): OperationReview[];
  operationHistory?(client: string): OperationResult[];
  operationDescriptions?(
    client: string,
    batchId: string,
  ): ReturnType<import('./note-mutation.sys.mjs').LibraryOperations['describeBatch']>;
  undoOperation?(client: string, selection: UndoSelection): Promise<OperationResult>;
  confirmNote?(id: string, client: string, itemIds: string[]): Promise<OperationResult>;
  onNotePending?(listener: () => void): () => void;
}
type LocalizedDocument = Document & {
  l10n: {
    setAttributes(element: Element, id: string, args?: object): void;
    formatValue(id: string, args?: object): Promise<string>;
    ready: Promise<unknown>;
    translateElements(elements: Element[]): Promise<unknown>;
  };
};
type NativeElement = HTMLElement & { disabled: boolean; checked: boolean; value: string };
export type SettingsWindow = Window & {
  openDialog(url: string, name: string, features: string, args: object): Window;
  sizeToContent(): void;
};
const xul = 'http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul';
const html = 'http://www.w3.org/1999/xhtml';
export function operationField(
  doc: Pick<Document, 'createElementNS'>,
  localize: (element: Element, key: string) => void,
  label: string,
  text: string | null,
  emptyKey = 'zmp-change-value-unavailable',
) {
  const field = doc.createElementNS(html, 'span');
  const heading = doc.createElementNS(html, 'span');
  const value = doc.createElementNS(html, 'bdi');
  localize(heading, label);
  if (text === null) localize(value, emptyKey);
  else value.textContent = text;
  field.append(heading, ' ', value);
  return field;
}

export function renderOperationChange(
  doc: Pick<Document, 'createElementNS'>,
  localize: (element: Element, key: string) => void,
  target: Element,
  { key, fields, previewMissing }: ReturnType<typeof describeChange>,
  renderNoteHTML?: (html: string) => string,
) {
  const action = doc.createElementNS(html, 'span');
  localize(action, key);
  target.replaceChildren(action);
  for (const field of fields) {
    const text = field.html && field.text !== null ? (renderNoteHTML?.(field.text) ?? null) : field.text;
    const value = operationField(doc, localize, field.label, text);
    if (field.html || text?.includes('\n')) value.classList.add('zmp-operation-value');
    target.append(' · ', value);
  }
  if (previewMissing) {
    const marker = doc.createElementNS(html, 'span');
    localize(marker, 'zmp-change-preview-removed');
    target.append(' · ', marker);
  }
}

export function renderMetadataChanges(
  doc: Pick<Document, 'createElementNS'>,
  localize: (element: Element, key: string) => void,
  target: Element,
  metadata: MetadataPreview[],
) {
  const list = doc.createElementNS(html, 'dl');
  for (const { field, before, after, rawBefore, rawAfter } of metadata) {
    const title = doc.createElementNS(html, 'dt');
    if (field === 'creators') localize(title, 'zmp-change-creators');
    else title.textContent = field;
    const values = doc.createElementNS(html, 'dd');
    for (const [label, text] of [
      ['zmp-change-from', before],
      ['zmp-change-to', after],
      ['zmp-change-raw-before', rawBefore],
      ['zmp-change-raw-after', rawAfter],
    ] as const) {
      if (text === undefined) continue;
      const row = doc.createElementNS(html, 'div');
      row.classList.add('zmp-operation-value');
      row.append(operationField(doc, localize, label, text || null, 'zmp-change-value-empty'));
      values.append(row);
    }
    list.append(title, values);
  }
  target.append(list);
}

export function renderNotebookChanges(
  doc: Pick<Document, 'createElementNS'>,
  localize: (element: Element, key: string) => void,
  target: Element,
  { before, after, beforeText, afterText }: NotebookPreview,
) {
  for (const [label, grid, lines] of [
    ['zmp-change-from', before, beforeText],
    ['zmp-change-to', after, afterText],
  ] as const) {
    if (!grid && !lines.length) continue;
    const wrapper = doc.createElementNS(html, 'div');
    wrapper.classList.add('zmp-notebook-table');
    if (!grid) {
      const heading = doc.createElementNS(html, 'p');
      localize(heading, label);
      wrapper.append(heading);
    } else {
      const table = doc.createElementNS(html, 'table');
      const caption = doc.createElementNS(html, 'caption');
      localize(caption, label);
      const body = doc.createElementNS(html, 'tbody');
      table.append(caption, body);
      grid.forEach((row, rowIndex) => {
        const tr = doc.createElementNS(html, 'tr');
        row.forEach((text, column) => {
          const header = !rowIndex || !column;
          const cell = doc.createElementNS(html, header ? 'th' : 'td');
          if (header) cell.setAttribute('scope', rowIndex ? 'row' : 'col');
          const value = doc.createElementNS(html, 'bdi');
          value.textContent =
            column && row[0] === 'source type' && text === 'abstract' ? 'abstract only' : text;
          cell.append(value);
          tr.append(cell);
        });
        body.append(tr);
      });
      wrapper.append(table);
    }
    for (const line of lines) {
      const paragraph = doc.createElementNS(html, 'p');
      paragraph.style.whiteSpace = 'pre-wrap';
      paragraph.textContent = line;
      wrapper.append(paragraph);
    }
    target.append(wrapper);
  }
}

export function settingsSourceKey(source: SettingsSource): string {
  if (source === 'citation-tracker') return 'zmp-source-tracker-read';
  if (source === 'zotero-library') return 'zmp-source-library-read';
  throw new Error('INVALID_SETTINGS_SOURCE');
}
const controls = [
  ['tracker', 'citation-tracker'],
  ['library', 'zotero-library'],
] as const;
const sourceName = (source: SettingsSource) =>
  source === 'citation-tracker' ? 'Citation Tracker' : 'Zotero Library';

/** Consent, session state and physical availability are independent. Never read
 * business data to infer readiness, or treat absent diagnostics as ready. */
export function settingsSourceStatus(view: SettingsView, source: SettingsSource): string {
  if (view.faulted || view.serviceFaulted) return 'zmp-source-status-error';
  if (!view.enabled) return 'zmp-source-status-service-off';
  if (!view.sources.includes(source)) return 'zmp-source-status-off';
  if (!view.running) return 'zmp-source-status-paused';
  const state = view.availability?.[source];
  return (
    'zmp-source-status-' +
    (['ready', 'interface-ready', 'unavailable', 'corrupt', 'recovery-required', 'error'].includes(
      state ?? '',
    )
      ? state
      : 'unknown')
  );
}

/** Native preferences controls call only a trusted in-process backend. */
export function mountPreferences(
  win: SettingsWindow,
  backend: SettingsBackend,
  dialogURL: string,
  onDispose: () => void = () => {},
  openNoteReview?: (id: string) => void,
  renderNoteHTML?: (html: string) => string,
) {
  const doc = win.document as LocalizedDocument,
    root = doc.getElementById('zmp-settings')!;
  const get = (id: string) => doc.getElementById('zmp-' + id)! as NativeElement;
  const localize = (element: Element, id: string, args?: object) => doc.l10n.setAttributes(element, id, args);
  // The static markup carries generic labels; specialize them for the Library and Tracker read sources.
  localize(get('access-note'), backend.noteOperations ? 'zmp-local-access-note' : 'zmp-library-read-note');
  localize(root.querySelector('label[control="zmp-tracker"]')!, 'zmp-tracker-read-label');
  localize(get('service-enabled'), 'zmp-tracker-read-service-enabled');
  localize(get('reading'), 'zmp-tracker-read-reading');
  localize(root.querySelector('label[control="zmp-library"]')!, 'zmp-library-read-label');
  localize(get('sources-note'), 'zmp-library-read-sources-note');
  if (backend.noteOperations) {
    localize(root.querySelector('[data-l10n-id="zmp-service-note"]')!, 'zmp-local-service-note');
  }
  localize(
    get('history-note'),
    backend.operationHistory ? 'zmp-operation-revoked-history' : 'zmp-tracker-read-history-unavailable',
  );
  let busy = false,
    disposed = false,
    viewFailed = false;
  const nativeHistory = doc.createElementNS(xul, 'button') as NativeElement;
  const notebookDiagnostics = doc.createElementNS(html, 'p') as HTMLElement;
  const resetProtection = doc.createElementNS(xul, 'button') as NativeElement;
  const protectionFeedback = doc.createElementNS(html, 'p') as HTMLElement;
  if (backend.notebookDiagnostics) {
    localize(nativeHistory, 'zmp-notebook-native-history');
    get('operation-history').before(nativeHistory, notebookDiagnostics);
    nativeHistory.addEventListener('command', () => {
      operationClient = NATIVE_NOTEBOOK_CLIENT;
      render();
      get('operation-history-list').focus();
    });
  }
  const dialogs = new Set<Window>(),
    listeners: (() => void)[] = [];
  if (backend.resetNotebookProtection) {
    localize(resetProtection, 'zmp-notebook-protection-reset');
    localize(protectionFeedback, 'zmp-notebook-protection-unavailable');
    get('operation-history').before(resetProtection, protectionFeedback);
    const confirmReset = async () => {
      const prompt = await doc.l10n.formatValue('zmp-notebook-protection-confirm');
      if (!busy && !disposed && win.confirm(prompt)) await action(() => backend.resetNotebookProtection!());
    };
    resetProtection.addEventListener('command', confirmReset);
    listeners.push(() => resetProtection.removeEventListener('command', confirmReset));
  }
  const rows = new Map<
    string,
    {
      row: Element;
      state: Element;
      sources: Element;
      lastUsed: Element;
      writeStatus: HTMLElement;
      write: NativeElement;
      automatic: Map<string, NativeElement>;
      tier2: NativeElement;
      operations: NativeElement;
      revoke: NativeElement;
    }
  >();
  let scopeKey = '',
    noteKey = '',
    operationKey = '',
    operationClient: string | undefined;
  const descriptions = new Map<string, ReturnType<NonNullable<SettingsBackend['operationDescriptions']>>>();
  const scopeRows = new Map<number, NativeElement>();
  const historyRows = new Map<string, { row: Element; button: NativeElement }>();
  const allControls = () => Array.from(root.querySelectorAll('button,checkbox,menulist')) as NativeElement[];
  function message(code: 'saved' | 'error' | 'expired' | 'store-error') {
    localize(get('feedback'), code === 'store-error' ? 'zmp-tracker-read-store-error' : 'zmp-' + code);
  }
  function render() {
    if (disposed) return;
    let view: SettingsView;
    try {
      view = backend.view();
    } catch {
      viewFailed = true;
      allControls().forEach((element) => {
        element.disabled = true;
      });
      get('service-enabled').checked = false;
      get('reading').checked = false;
      localize(get('interface'), 'zmp-state-unknown');
      localize(get('pairing-state'), 'zmp-state-unknown');
      for (const [id] of controls) {
        get(id).value = '';
        get(id + '-status').hidden = false;
        localize(get(id + '-status'), 'zmp-source-status-unknown');
      }
      for (const entry of [...rows.values(), ...historyRows.values()]) entry.row.remove();
      rows.clear();
      historyRows.clear();
      get('empty').hidden = true;
      get('history-empty').hidden = true;
      if (backend.operationHistory) get('operation-history-list').replaceChildren();
      operationKey = '';
      localize(get('feedback'), 'zmp-view-error');
      return;
    }
    if (viewFailed) {
      get('feedback').removeAttribute('data-l10n-id');
      get('feedback').textContent = '';
      viewFailed = false;
    }
    get('service-enabled').checked = view.enabled;
    get('service-enabled').disabled = busy || view.faulted || view.serviceFaulted;
    get('reading').checked = view.running;
    get('reading').disabled = busy || !view.enabled || view.faulted || view.serviceFaulted;
    localize(get('interface'), view.listening ? 'zmp-tracker-read-listening' : 'zmp-not-listening');
    for (const [id, source] of controls) {
      get(id).value = view.sources.includes(source) ? 'read' : 'off';
      get(id).disabled = busy || !view.running || view.faulted;
      get(id + '-status').hidden = !view.availability;
      if (view.availability) localize(get(id + '-status'), settingsSourceStatus(view, source));
    }
    const diagnostics = backend.notebookDiagnostics?.();
    resetProtection.disabled = busy || !!view.faulted;
    protectionFeedback.hidden = !backend.notebookProtectionUnavailable?.();
    if (diagnostics)
      localize(notebookDiagnostics, 'zmp-notebook-index-diagnostics', {
        ...diagnostics,
        milliseconds: Math.round(diagnostics.milliseconds),
      });
    if (backend.noteOperations && openNoteReview) {
      get('note-operations').hidden = false;
      const pending = backend.noteOperations(),
        signature = JSON.stringify(pending.map((row) => row.id));
      if (signature !== noteKey) {
        noteKey = signature;
        get('note-list').replaceChildren();
        for (const row of pending) {
          const button = doc.createElementNS(xul, 'button');
          const name =
            row.client === NATIVE_NOTEBOOK_CLIENT
              ? 'Zotero'
              : (view.clients.find((client) => client.clientId === row.client)?.name ?? row.client);
          localize(button, 'zmp-operation-review-button', { client: name, count: row.items.length });
          button.setAttribute('data-operation-id', row.id);
          button.addEventListener('command', () => openNoteReview(row.id));
          get('note-list').append(button);
        }
      }
    }
    if (backend.libraryScope && backend.setLibraryScope) {
      const container = get('library-scope');
      container.hidden = false;
      try {
        const current = backend.libraryScope(),
          signature = JSON.stringify(current.directory);
        if (signature !== scopeKey) {
          get('library-libraries').replaceChildren();
          scopeRows.clear();
          scopeKey = signature;
          for (const library of current.directory) {
            const box = doc.createElementNS(xul, 'checkbox') as NativeElement;
            box.setAttribute('native', 'true');
            box.setAttribute('label', library.name);
            const handler = () => {
              void action(() =>
                backend.setLibraryScope!({
                  libraries: [...scopeRows].filter(([, node]) => node.checked).map(([id]) => id),
                  notes: get('library-notes').checked,
                  text: get('library-text').checked,
                }),
              );
            };
            box.addEventListener('command', handler);
            listeners.push(() => box.removeEventListener('command', handler));
            scopeRows.set(library.libraryID, box);
            get('library-libraries').append(box);
          }
        }
        const disabled = busy || !view.running || view.faulted || !view.sources.includes('zotero-library');
        for (const [id, box] of scopeRows) {
          box.checked = current.scope.libraries.includes(id);
          box.disabled = disabled;
        }
        get('library-notes').checked = current.scope.notes;
        get('library-text').checked = current.scope.text;
        get('library-notes').disabled = disabled;
        get('library-text').disabled = disabled;
      } catch {
        get('library-notes').disabled = true;
        get('library-text').disabled = true;
        scopeRows.forEach((box) => {
          box.disabled = true;
        });
        localize(get('feedback'), 'zmp-view-error');
      }
    }
    get('open').disabled =
      busy || !view.running || view.sources.length === 0 || view.windowExpiresAt !== null || view.faulted;
    get('close').disabled = busy || !view.running || (!view.windowExpiresAt && !view.session);
    get('review').disabled = busy || !view.running || view.session?.state !== 'waiting';
    localize(
      get('pairing-state'),
      view.session
        ? `zmp-pair-${view.session.state}`
        : view.windowExpiresAt
          ? 'zmp-pair-open'
          : 'zmp-pair-closed',
    );
    const clients = view.clients.filter((client) => client.state === 'active' || client.state === 'pending');
    get('empty').hidden = clients.length > 0;
    for (const [id, entry] of rows)
      if (!clients.some((client) => client.clientId === id)) {
        entry.row.remove();
        rows.delete(id);
      }
    for (const client of clients) {
      let entry = rows.get(client.clientId);
      if (!entry) {
        const row = doc.createElementNS(xul, 'hbox');
        row.setAttribute('align', 'center');
        row.setAttribute('data-client-id', client.clientId);
        row.classList.add('zmp-client');
        const details = doc.createElementNS(xul, 'vbox');
        details.setAttribute('flex', '1');
        const name = doc.createElementNS(html, 'span');
        name.textContent = client.name;
        name.id = 'zmp-client-name-' + client.clientId;
        details.append(name);
        const state = doc.createElementNS(html, 'span'),
          sources = doc.createElementNS(html, 'span');
        state.classList.add('zmp-note');
        sources.classList.add('zmp-note');
        const writeStatus = doc.createElementNS(html, 'span') as HTMLElement;
        writeStatus.classList.add('zmp-note');
        details.append(state, sources, writeStatus);
        const revoke = doc.createElementNS(xul, 'button') as NativeElement;
        localize(revoke, 'zmp-revoke');
        revoke.setAttribute('aria-describedby', name.id);
        revoke.addEventListener('command', () => confirmRevoke(client.clientId, client.name));
        const write = doc.createElementNS(xul, 'checkbox') as NativeElement;
        write.id = 'zmp-client-write-' + client.clientId;
        write.setAttribute('native', 'true');
        write.setAttribute('aria-describedby', name.id);
        localize(write, 'zmp-client-write');
        write.addEventListener(
          'command',
          () => void action(() => backend.setClientWrite!(client.clientId, write.checked)),
        );
        const permissions = doc.createElementNS(xul, 'vbox');
        const permissionBox = (key: string, onChange: (enabled: boolean) => Promise<void>) => {
          const box = doc.createElementNS(xul, 'checkbox') as NativeElement;
          box.setAttribute('native', 'true');
          box.setAttribute('aria-describedby', name.id);
          localize(box, key);
          box.addEventListener('command', () => void action(() => onChange(box.checked)));
          return box;
        };
        const automatic = new Map<string, NativeElement>();
        for (const { id } of capabilityCatalog.filter(allowsAutomatic)) {
          const box = permissionBox('zmp-operation-auto-' + id.replaceAll('.', '-'), (enabled) =>
            backend.setClientAutomatic!(client.clientId, id, enabled),
          );
          automatic.set(id, box);
        }
        const tier2 = permissionBox('zmp-operation-tier2-allow', (enabled) =>
          backend.setClientTier2!(client.clientId, enabled),
        );
        permissions.append(write, ...automatic.values(), tier2);
        const operations = doc.createElementNS(xul, 'button') as NativeElement;
        localize(operations, 'zmp-operation-history-button');
        operations.setAttribute('aria-describedby', name.id);
        operations.addEventListener('command', () => {
          operationClient = client.clientId;
          render();
          get('operation-history-list').focus();
        });
        const lastUsed = doc.createElementNS(html, 'span');
        lastUsed.classList.add('zmp-note');
        row.append(details, permissions, lastUsed, operations, revoke);
        get('clients').append(row);
        entry = { row, state, sources, lastUsed, write, writeStatus, revoke, automatic, tier2, operations };
        rows.set(client.clientId, entry);
      }
      localize(entry.state, client.state === 'active' ? 'zmp-client-active' : 'zmp-client-pending', {
        id: client.clientId.slice(0, 8),
      });
      localize(
        entry.sources,
        client.sources.length ? 'zmp-tracker-read-client-scopes' : 'zmp-client-no-scopes',
        { sources: client.sources.map(sourceName).join(', ') },
      );
      if (client.libraryScope) {
        const scope = client.libraryScope,
          directory = backend.libraryScope?.().directory ?? [];
        localize(entry.sources, 'zmp-library-client-scope', {
          sources: client.sources.map(sourceName).join(', '),
          libraries:
            scope.libraries
              .map((id) => {
                const pin = client.libraryIdentities?.find((pin) => pin.libraryID === id);
                return (
                  directory.find(
                    (library) =>
                      library.libraryID === id && JSON.stringify(library.identity) === JSON.stringify(pin),
                  )?.name ?? '#' + (pin?.groupID ?? id)
                );
              })
              .join(', ') || '—',
          notes: scope.notes ? 1 : 0,
          text: scope.text ? 1 : 0,
        });
      }
      entry.write.hidden =
        !backend.setClientWrite || client.state !== 'active' || !client.libraryScope?.notes;
      entry.write.checked = client.libraryWrite === true;
      entry.writeStatus.hidden = !client.libraryWriteStatus;
      if (client.libraryWriteStatus)
        localize(
          entry.writeStatus,
          client.libraryWriteStatus === 'stale' ? 'zmp-client-write-stale' : 'zmp-client-write-unavailable',
        );
      entry.write.disabled =
        busy ||
        view.faulted ||
        (!entry.write.checked && (!view.running || !client.sources.includes('zotero-library')));
      const permissionsDisabled =
        entry.write.disabled || !entry.write.checked || !view.running || !!client.libraryWriteStatus;
      for (const [id, box] of entry.automatic) {
        box.hidden = entry.write.hidden || !backend.setClientAutomatic;
        box.checked = client.automaticCapabilities?.includes(id) === true;
        box.disabled = permissionsDisabled;
      }
      entry.tier2.hidden = entry.write.hidden || !backend.setClientTier2;
      entry.tier2.checked = client.tier2Allowed === true;
      entry.tier2.disabled = permissionsDisabled;
      entry.operations.hidden = !backend.operationHistory || client.state !== 'active';
      entry.operations.disabled = busy || view.faulted;
      localize(
        entry.lastUsed,
        client.lastUsed === null ? 'zmp-client-never-used' : 'zmp-client-last-used',
        client.lastUsed === null ? undefined : { time: new Date(client.lastUsed).toLocaleString() },
      );
      entry.revoke.disabled = busy || view.faulted;
    }
    if (backend.operationHistory) {
      const client =
        operationClient === NATIVE_NOTEBOOK_CLIENT
          ? { clientId: NATIVE_NOTEBOOK_CLIENT, name: 'Zotero' }
          : view.clients.find(
              (row) =>
                row.clientId === operationClient && (row.state === 'active' || row.state === 'revoked'),
            );
      const panel = get('operation-history');
      panel.hidden = !client;
      const history = client ? backend.operationHistory(client.clientId) : [];
      const signature = JSON.stringify([client?.clientId, history]);
      const list = get('operation-history-list');
      if (signature !== operationKey) {
        operationKey = signature;
        descriptions.clear();
        list.replaceChildren();
        if (client) {
          localize(get('operation-history-title'), 'zmp-operation-history-title', { client: client.name });
          get('operation-history-empty').hidden = history.length > 0;
          for (const batch of history) {
            const details = doc.createElementNS(html, 'details') as HTMLDetailsElement;
            const summary = doc.createElementNS(html, 'summary');
            const title = doc.createElementNS(html, 'span');
            localize(title, 'zmp-operation-summary', {
              time: new Date(batch.createdAt).toLocaleString(),
              id: batch.batchId.slice(0, 8),
              count: batch.items.length,
            });
            const state = doc.createElementNS(html, 'span');
            localize(state, 'zmp-operation-state-' + batch.state);
            summary.append(title, ' · ', state);
            if (batch.approval) {
              const approval = doc.createElementNS(html, 'span');
              localize(approval, 'zmp-operation-approval-' + batch.approval);
              summary.append(' · ', approval);
            }
            details.append(summary);
            details.addEventListener('toggle', () => {
              if (!details.open || details.childElementCount > 1) return;
              const undo = (selection: UndoSelection, key: string) => {
                const button = doc.createElementNS(xul, 'button') as NativeElement;
                localize(button, key);
                button.addEventListener(
                  'command',
                  () => void action(() => backend.undoOperation!(client.clientId, selection)),
                );
                return button;
              };
              if (backend.undoOperation && batch.items.some((item) => item.undoState === 'available'))
                details.append(undo({ batchId: batch.batchId }, 'zmp-operation-undo-batch'));
              let description = descriptions.get(batch.batchId);
              if (
                !description &&
                backend.operationDescriptions &&
                batch.items.some(
                  (item) =>
                    item.details || item.capability === 'note.replace' || item.capability === NOTEBOOK_WRITE,
                )
              ) {
                description = backend.operationDescriptions(client.clientId, batch.batchId);
                descriptions.set(batch.batchId, description);
                // A failed description is not cached, so the next expand retries it.
                const batchId = batch.batchId,
                  pending = description;
                pending.catch(() => {
                  if (descriptions.get(batchId) === pending) descriptions.delete(batchId);
                });
              }
              for (const item of batch.items) {
                const row = doc.createElementNS(html, 'div');
                const status = doc.createElementNS(html, 'span'),
                  availability = doc.createElementNS(html, 'span');
                localize(status, 'zmp-operation-state-' + item.state);
                localize(availability, 'zmp-operation-undo-' + item.undoState);
                const change = doc.createElementNS(html, 'span');
                change.textContent = item.target
                  ? item.capability + ' · ' + item.target.libraryID + ':' + item.target.key
                  : item.capability;
                if (
                  (item.details ||
                    item.capability === 'note.replace' ||
                    item.capability === NOTEBOOK_WRITE) &&
                  description
                ) {
                  void description.then(
                    (entries) => {
                      const entry = entries.get(item.itemId);
                      if (!entry || disposed || signature !== operationKey) return;
                      const description = describeChange(
                        item.target,
                        item.capability,
                        item.reverses,
                        entry.details,
                        entry.labels,
                      );
                      renderOperationChange(doc, localize, change, description, renderNoteHTML);
                      if (description.metadata)
                        renderMetadataChanges(doc, localize, row, description.metadata);
                      if (description.notebook)
                        renderNotebookChanges(doc, localize, row, description.notebook);
                    },
                    () => {},
                  );
                }
                row.append(change, ' · ', status, ' · ', availability);
                if (item.failureCode === 'TARGET_GONE') {
                  const failure = doc.createElementNS(html, 'span');
                  localize(failure, 'zmp-operation-target-gone');
                  row.append(' · ', failure);
                } else if (lookupFailures.includes(item.failureCode as LookupFailure)) {
                  const failure = doc.createElementNS(html, 'span');
                  localize(
                    failure,
                    'zmp-identifier-failure-' + item.failureCode!.toLowerCase().replaceAll('_', '-'),
                  );
                  row.append(' · ', failure);
                }
                if (backend.undoOperation && item.undoState === 'available')
                  row.append(undo({ itemIds: [item.itemId] }, 'zmp-operation-undo-item'));
                details.append(row);
              }
            });
            list.append(details);
          }
        }
      }
    }
    if (view.faulted) message('store-error');
    if (view.serviceFaulted) localize(get('feedback'), 'zmp-tracker-read-service-error');
    const history = view.clients.filter((client) => client.state === 'invalid' || client.state === 'revoked');
    get('history-empty').hidden = history.length > 0;
    for (const [id, entry] of historyRows)
      if (!history.some((client) => client.clientId === id)) {
        entry.row.remove();
        historyRows.delete(id);
      }
    for (const client of history) {
      let entry = historyRows.get(client.clientId);
      if (!entry) {
        const row = doc.createElementNS(xul, 'hbox');
        row.setAttribute('align', 'center');
        row.setAttribute('data-client-id', client.clientId);
        row.classList.add('zmp-client');
        const details = doc.createElementNS(xul, 'vbox');
        details.setAttribute('flex', '1');
        const name = doc.createElementNS(html, 'span');
        name.textContent = `${client.name} · ${client.clientId}`;
        name.id = 'zmp-history-name-' + client.clientId;
        details.append(name);
        row.append(details);
        const button = doc.createElementNS(xul, 'button') as NativeElement;
        localize(button, 'zmp-history-review');
        button.setAttribute('aria-describedby', name.id);
        button.addEventListener('command', () => {
          operationClient = client.clientId;
          render();
          get('operation-history-list').focus();
        });
        row.append(button);
        get('history').append(row);
        entry = { row, button };
        historyRows.set(client.clientId, entry);
      }
      const hasOperations =
        client.state === 'revoked' && !!backend.operationHistory?.(client.clientId).length;
      if (hasOperations) localize(entry.button, 'zmp-operation-history-button');
      entry.button.disabled = busy || !hasOperations;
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
      await Promise.resolve();
      render();
      await pending;
      message('saved');
    } catch (error) {
      const code = (error as { code?: string })?.code;
      get('feedback').setAttribute(
        'data-error-code',
        typeof code === 'string' && /^[A-Z_]{1,64}$/.test(code) ? code : 'ACTION_FAILED',
      );
      if (code === 'NOTE_WRITE_GRANT_LIMIT') localize(get('feedback'), 'zmp-client-write-limit');
      else if (code === 'NOTHING_TO_UNDO') localize(get('feedback'), 'zmp-operation-nothing-to-undo');
      else if (code === 'TARGET_GONE') localize(get('feedback'), 'zmp-operation-target-gone');
      else message(code === 'PAIRING_INVALID' ? 'expired' : 'error');
    } finally {
      busy = false;
      render();
      if (
        !disposed &&
        focused &&
        root.contains(focused) &&
        !focused.disabled &&
        (!doc.activeElement || doc.activeElement === doc.documentElement || doc.activeElement === doc.body)
      )
        focused.focus();
    }
  }
  function openConfirmation(args: object) {
    const focused = doc.activeElement as NativeElement | null;
    const dialog = win.openDialog(
      dialogURL,
      'zotero-mcp-confirmation',
      'chrome,centerscreen,resizable,dialog=no',
      args,
    );
    dialogs.add(dialog);
    const closed = () => {
      dialogs.delete(dialog);
      render();
      // Revocation removes its invoking row. Return keyboard users to a live
      // client action instead of leaving focus on the closed dialog/body.
      win.setTimeout(() => {
        if (
          disposed ||
          (doc.activeElement && doc.activeElement !== doc.documentElement && doc.activeElement !== doc.body)
        )
          return;
        const target =
          focused?.isConnected && !focused.disabled
            ? focused
            : ([...get('clients').querySelectorAll('button'), get('open'), get('service-enabled')].find(
                (element) => !(element as NativeElement).disabled,
              ) as NativeElement | undefined);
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
    const snapshot = backend.confirmation();
    if (!snapshot) {
      message('expired');
      render();
      return;
    }
    if (dialogs.size) {
      [...dialogs][0]?.focus();
      return;
    }
    openConfirmation({
      kind: 'pair',
      snapshot,
      accept: () => backend.approve(snapshot.sessionId),
      cancel: () => backend.reject(snapshot.sessionId),
    });
  }
  function confirmRevoke(clientId: string, name: string) {
    if (disposed || busy) return;
    if (dialogs.size) {
      [...dialogs][0]?.focus();
      return;
    }
    openConfirmation({
      kind: 'revoke',
      snapshot: { name },
      accept: () => backend.revoke(clientId),
      cancel: async () => {},
    });
  }
  function bind(id: string, task: () => Promise<unknown>) {
    const element = get(id),
      handler = () => {
        void action(task);
      };
    element.addEventListener('command', handler);
    listeners.push(() => element.removeEventListener('command', handler));
  }
  bind('service-enabled', () => backend.setServiceEnabled(get('service-enabled').checked));
  bind('reading', () => (get('reading').checked ? backend.resume() : backend.pause()));
  const sourcesChanged = async () => {
    const selected = controls.filter(([id]) => get(id).value === 'read').map(([, source]) => source);
    await backend.setSources(selected);
  };
  bind('tracker', sourcesChanged);
  bind('library', sourcesChanged);
  {
    const contentChanged = () =>
      backend.setLibraryScope!({
        libraries: [...scopeRows].filter(([, node]) => node.checked).map(([id]) => id),
        notes: get('library-notes').checked,
        text: get('library-text').checked,
      });
    bind('library-notes', contentChanged);
    bind('library-text', contentChanged);
  }
  bind('open', () => backend.openPairing());
  bind('close', () => backend.closePairing());
  const review = () => {
    try {
      confirmPairing();
    } catch {
      message('error');
    }
  };
  get('review').addEventListener('command', review);
  listeners.push(() => get('review').removeEventListener('command', review));
  const timer = win.setInterval(render, 500);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    win.clearInterval(timer);
    listeners.forEach((remove) => remove());
    dialogs.forEach((dialog) => dialog.close());
    dialogs.clear();
    rows.clear();
    historyRows.clear();
    root.removeEventListener('unload', dispose);
    onDispose();
  };
  root.addEventListener('unload', dispose, { once: true });
  render();
  return dispose;
}

/** Real XUL dialog, defaulting to Cancel. Display data is always plain text. */
export async function mountConfirmation(
  win: SettingsWindow & {
    arguments: {
      kind: 'pair' | 'revoke';
      snapshot: Confirmation;
      accept(): Promise<unknown>;
      cancel(): Promise<void>;
    }[];
  },
) {
  const doc = win.document as LocalizedDocument,
    args = win.arguments[0]!;
  const dialog = doc.getElementById('zmp-confirmation')! as unknown as Element & {
    getButton(name: string): NativeElement;
    defaultButton: string;
  };
  const pairing = args.kind === 'pair';
  doc.l10n.setAttributes(doc.documentElement, pairing ? 'zmp-confirm-title' : 'zmp-revoke-title');
  doc.l10n.setAttributes(
    doc.getElementById('zmp-confirm-note')!,
    pairing ? 'zmp-confirm-note' : 'zmp-revoke-note',
  );
  doc.getElementById('zmp-confirm-name')!.textContent = args.snapshot.name;
  (doc.getElementById('zmp-confirm-pairing')! as HTMLElement).hidden = !pairing;
  if (pairing) {
    doc.getElementById('zmp-confirm-code')!.textContent = args.snapshot.verificationCode;
    for (const source of args.snapshot.sources) {
      const item = doc.createElementNS(html, 'li');
      doc.l10n.setAttributes(item, settingsSourceKey(source));
      doc.getElementById('zmp-confirm-sources')!.append(item);
    }
    if (args.snapshot.libraryScope) {
      const scope = args.snapshot.libraryScope,
        item = doc.createElementNS(html, 'li');
      doc.l10n.setAttributes(item, 'zmp-library-confirm-scope', {
        libraries: scope.names.join(', ') || '—',
        notes: scope.notes ? 1 : 0,
        text: scope.text ? 1 : 0,
      });
      doc.getElementById('zmp-confirm-sources')!.append(item);
    }
  }
  doc.l10n.setAttributes(dialog.getButton('accept'), pairing ? 'zmp-approve' : 'zmp-revoke');
  doc.l10n.setAttributes(dialog.getButton('cancel'), 'zmp-cancel');
  dialog.defaultButton = 'cancel';
  dialog.getButton('cancel').focus();
  let busy = false,
    accepted = false;
  doc.addEventListener('dialogaccept', async (event) => {
    event.preventDefault();
    if (busy || accepted) return;
    busy = true;
    dialog.getButton('accept').disabled = true;
    try {
      await args.accept();
      accepted = true;
      win.close();
    } catch (error) {
      const message = doc.getElementById('zmp-confirm-error')!;
      doc.l10n.setAttributes(
        message,
        (error as { code?: string })?.code === 'PAIRING_INVALID' ? 'zmp-expired' : 'zmp-error',
      );
      await doc.l10n.translateElements([message]);
      // Native dialog layout must include a newly visible localized error.
      if (!win.closed) win.sizeToContent();
    } finally {
      busy = false;
      if (!win.closed) dialog.getButton('accept').disabled = pairing && Date.now() >= args.snapshot.expiresAt;
    }
  });
  doc.addEventListener('dialogcancel', (event) => {
    if (busy) event.preventDefault();
  });
  win.addEventListener(
    'unload',
    () => {
      win.clearInterval(timer);
      if (!accepted)
        void Promise.resolve()
          .then(() => args.cancel())
          .catch(() => {});
    },
    { once: true },
  );
  const timer = win.setInterval(() => {
    if (pairing && Date.now() >= args.snapshot.expiresAt) {
      dialog.getButton('accept').disabled = true;
      doc.l10n.setAttributes(doc.getElementById('zmp-confirm-error')!, 'zmp-expired');
    }
  }, 500);
  await doc.l10n.ready;
  await doc.l10n.translateElements(Array.from(doc.querySelectorAll('[data-l10n-id]')));
  if (!win.closed) {
    win.sizeToContent();
    dialog.getButton('cancel').focus();
  }
}

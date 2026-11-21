import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { parsers } from 'prettier/plugins/html';
import {
  mountPreferences,
  operationField,
  renderMetadataChanges,
  renderOperationChange,
  type SettingsBackend,
  type SettingsWindow,
} from '../shared/settings-ui.sys.mjs';
import { libraryChangeIds } from '../shared/capability-catalog.sys.mjs';
import { describeChange } from '../shared/note-mutation.sys.mjs';

async function settingsFixture(chromeFailure = false) {
  const mappings = new Map<string, unknown>();
  const calls = { unmounted: 0, unregistered: 0, chromeClosed: 0 };
  const zotero: any = {
    getMainWindow: () => undefined,
    PreferencePanes: {
      async register() {
        return 'generated-pane';
      },
      unregister() {
        calls.unregistered++;
      },
    },
  };
  const resource = {
    QueryInterface() {
      return this;
    },
    setSubstitution(name: string, value: unknown) {
      if (value === null) mappings.delete(name);
      else mappings.set(name, value);
    },
  };
  const context = createContext({
    Zotero: zotero,
    Services: { io: { getProtocolHandler: () => resource, newURI: (value: string) => value } },
    Components: {
      interfaces: {},
      classes: {
        '@mozilla.org/addons/addon-manager-startup;1': {
          getService() {
            return {
              registerChrome() {
                if (chromeFailure) throw new Error('generated chrome failure');
                return {
                  destruct() {
                    calls.chromeClosed++;
                  },
                };
              },
            };
          },
        },
      },
    },
    ChromeUtils: {
      importESModule() {
        return {
          mountPreferences(window: { fail: boolean }) {
            return () => {
              calls.unmounted++;
              if (window.fail) throw new Error('generated unmount failure');
            };
          },
        };
      },
    },
  });
  const script = (
    await readFile(new URL('../../plugin/live-settings.sys.mjs', import.meta.url), 'utf8')
  ).replace('export async function', 'async function');
  runInContext(script, context);
  let now = 0;
  const timers = new Map<() => void, number>();
  const runtime = {
    now: () => now,
    schedule(callback: () => void, delay: number) {
      timers.set(callback, now + delay);
      return () => {
        timers.delete(callback);
      };
    },
  };
  const attach = (fail: boolean) =>
    zotero.__mcpTrackerSettings.attach({
      fail,
      document: {
        createElementNS: () => ({ style: {} }),
        getElementById: () => ({ prepend() {} }),
      },
    });
  return {
    mappings,
    calls,
    zotero,
    attach,
    advance(ms: number) {
      now += ms;
      for (const [callback, deadline] of timers) {
        if (deadline <= now) {
          timers.delete(callback);
          callback();
        }
      }
    },
    register: (backend: object = {}) =>
      context.registerLiveSettings('generated://addon/', backend, {
        port: 23129,
        instanceId: 'generated',
        runtime,
      }) as Promise<() => void>,
  };
}

test('preferences chrome registration failure releases its acquired resource mapping', async () => {
  const f = await settingsFixture(true);
  await assert.rejects(f.register());
  assert.equal(f.mappings.size, 0);
  assert.equal(f.zotero.__mcpTrackerSettings, undefined);
});

test('a failed window unmount does not prevent other preference resources from closing', async () => {
  const f = await settingsFixture(),
    dispose = await f.register();
  f.attach(true);
  f.attach(false);
  try {
    dispose();
  } catch {
    /* Cleanup may report failure after releasing every resource. */
  }
  assert.equal(f.calls.unmounted, 2);
  assert.equal(f.calls.unregistered, 1);
  assert.equal(f.calls.chromeClosed, 1);
  assert.equal(f.mappings.size, 0);
  assert.equal(f.zotero.__mcpTrackerSettings, undefined);
  dispose();
  assert.equal(f.calls.chromeClosed, 1);
});

test('cancel and window close delay the next review from that client for ten seconds', async () => {
  const f = await settingsFixture();
  let notify = () => {};
  const pending: { id: string; client: string }[] = [];
  const opened: string[] = [];
  const cancelled: string[] = [];
  const paused: string[] = [];
  let closeCurrent = () => {};
  let cancelCurrent = async () => {};
  let pauseCurrent = async () => {};
  f.zotero.getMainWindow = () => ({
    openDialog(
      _url: string,
      _name: string,
      _features: string,
      args: {
        snapshot: { id: string };
        cancel: () => Promise<void>;
        pause: () => Promise<void>;
      },
    ) {
      opened.push(args.snapshot.id);
      cancelCurrent = args.cancel;
      pauseCurrent = args.pause;
      return {
        document: { documentURI: _url, readyState: 'complete' },
        addEventListener(name: string, unload: () => void) {
          if (name === 'unload') closeCurrent = unload;
        },
        removeEventListener() {},
        close() {
          closeCurrent();
        },
      };
    },
  });
  const dispose = await f.register({
    onNotePending(listener: () => void) {
      notify = listener;
      return () => {
        notify = () => {};
      };
    },
    noteOperations: () => pending,
    view: () => ({ clients: [{ clientId: 'client', name: 'Generated' }] }),
    async confirmNote(id: string, _client: string, selected: string[]) {
      assert.deepEqual(Array.from(selected), []);
      cancelled.push(id);
      const index = pending.findIndex((row) => row.id === id);
      if (index >= 0) pending.splice(index, 1);
    },
    async setClientWrite(client: string, enabled: boolean) {
      assert.equal(enabled, false);
      paused.push(client);
      for (let i = pending.length - 1; i >= 0; i--) {
        if (pending[i]?.client === client) pending.splice(i, 1);
      }
    },
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  pending.push(
    { id: 'first', client: 'client' },
    { id: 'second', client: 'client' },
    { id: 'third', client: 'client' },
    { id: 'different', client: 'peer' },
  );
  notify();
  notify();
  await flush();
  assert.deepEqual(opened, ['first']);
  await cancelCurrent();
  closeCurrent();
  await flush();
  assert.deepEqual(cancelled, ['first']);
  assert.deepEqual(opened, ['first', 'different']);
  closeCurrent();
  await flush();
  assert.deepEqual(cancelled, ['first', 'different']);
  f.advance(9999);
  notify();
  await flush();
  assert.deepEqual(opened, ['first', 'different']);
  f.advance(1);
  await flush();
  assert.deepEqual(opened, ['first', 'different', 'second']);
  closeCurrent();
  await flush();
  assert.deepEqual(cancelled, ['first', 'different', 'second']);
  f.advance(9999);
  await flush();
  assert.deepEqual(opened, ['first', 'different', 'second']);
  f.advance(1);
  await flush();
  assert.deepEqual(opened, ['first', 'different', 'second', 'third']);
  pending.push({ id: 'fourth', client: 'client' });
  await pauseCurrent();
  closeCurrent();
  await flush();
  assert.deepEqual(paused, ['client']);
  assert.deepEqual(pending, []);
  dispose();
  f.advance(10_000);
  await flush();
  assert.deepEqual(opened, ['first', 'different', 'second', 'third']);
});

type HTMLAst = {
  type: string;
  name?: string;
  children?: HTMLAst[];
  tokens?: { parts: string[] }[];
};
type PreviewNode = {
  nodeType: number;
  nodeValue?: string;
  localName?: string;
  childNodes: PreviewNode[];
};
function parseBody(html: string) {
  // Use the existing Prettier HTML parser and its decoded text/entity tokens.
  const root = parsers.html.parse(html, {} as Parameters<typeof parsers.html.parse>[1]) as HTMLAst;
  const toNode = (node: HTMLAst): PreviewNode => ({
    nodeType: node.type === 'text' ? 3 : node.type === 'element' ? 1 : 8,
    nodeValue: node.tokens?.map((token) => token.parts[0]).join(''),
    localName: node.name,
    childNodes: node.children?.map(toNode) ?? [],
  });
  return toNode(root);
}
const previewModule = new URL('../../plugin/ui/note-preview.sys.mjs', import.meta.url);
const htmlPreview =
  '<p>Before&nbsp;text<br>Continuation <img data-attachment-key></p>' +
  '<ul><li>Outer<ol><li>Nested</li></ol></li><li>Last</li></ul>' +
  '<script>bad script</script><style>bad style</style>';
const expectedPreview = 'Before\u00a0text\nContinuation \nOuter\nNested\nLast';

test('plain-text note preview handles entities, void tags and nested lists from a real HTML parser', async () => {
  const { notePreviewText } = await import(previewModule.href);
  assert.equal(notePreviewText(htmlPreview, parseBody), expectedPreview);
});

test('the batch dialog renders text and defaults each tier 2 checkbox off independently', async () => {
  const url = new URL('../../plugin/ui/note-confirmation.js', import.meta.url);
  const source = await readFile(url, 'utf8');
  const markup = await readFile(new URL('note-confirmation.xhtml', url), 'utf8');
  assert.match(markup, /defaultButton="cancel"/);
  assert.match(markup, /id="zmp-note-items"/);
  const preview = await import(previewModule.href);
  const text = '<script>literal text</script>\nAdditional line';
  const unsafeTitle = '<paper & \u202Etitle>';
  const unsafeTag = '<tag & value>';
  const discardedValue = '<discarded & value>';
  for (const action of ['cancel', 'accept', 'extra1']) {
    let focused: unknown,
      closed = 0,
      cancelled = 0,
      paused = 0;
    let approved: string[] = [];
    const localizations = new Map<unknown, { key: string; values: unknown }>();
    const handlers = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();
    class Element {
      children: Element[] = [];
      dataset: Record<string, string> = {};
      textContent = '';
      classList = new Set<string>();
      disabled = false;
      checked = false;
      change = () => {};
      append(...child: Element[]) {
        this.children.push(...child);
      }
      replaceChildren(...child: Element[]) {
        this.children = child;
      }
      focus() {
        focused = this;
      }
      addEventListener(_name: string, handler: () => void) {
        this.change = handler;
      }
      set innerHTML(html: string) {
        this.content = parseBody(html);
      }
      content?: ReturnType<typeof parseBody>;
    }
    const byId = new Map<string, Element>();
    const getElementById = (id: string) => {
      if (!byId.has(id)) byId.set(id, new Element());
      return byId.get(id)!;
    };
    const accept = new Element(),
      cancel = new Element(),
      pause = new Element();
    const dialog = Object.assign(getElementById('zmp-note-confirmation'), {
      defaultButton: '',
      getButton: (name: 'accept' | 'cancel' | 'extra1') => ({ accept, cancel, extra1: pause })[name],
    });
    const snapshot = {
      name: 'Test client',
      items: [1, 2, 2, 2, 2].map((tier, index) => ({
        id: String(index),
        tier,
        capability: ['note.append', 'fixture.edit', 'item.merge', 'item.tag.add', 'notebook.my-notes'][index],
        target: { libraryID: 1, key: 'NOTE234' + index },
        parentTitle: unsafeTitle,
        beforeHTML: tier === 1 ? htmlPreview : index === 4 ? '<p>My &amp; old text</p>' : null,
        afterHTML: index === 4 ? '' : null,
        text: index >= 2 ? null : text,
        reverses: null,
        undoable: index !== 2,
        ...(index === 2
          ? {
              details: { merge: [{ libraryID: 1, key: 'OTHER234' }], preview: null },
              trashAutoEmptyDays: 17,
              mergeImpact: {
                discarded: [
                  {
                    item: unsafeTitle,
                    fields: [{ field: 'title', before: discardedValue, after: 'Master title' }],
                  },
                ],
                tags: { kept: 1, added: 2 },
                collections: { kept: 3, added: 4 },
                relations: { kept: 5, moved: 6, added: 7 },
              },
            }
          : {}),
        ...(index === 3 ? { details: { tag: unsafeTag }, labels: { itemTitle: unsafeTitle } } : {}),
        ...(index === 4
          ? {
              details: {
                notebook: {
                  parent: { libraryID: 1, key: 'PAPER234' },
                  action: 'write',
                  created: false,
                  baseline: null,
                  preview: null,
                },
              },
              labels: { itemTitle: unsafeTitle },
            }
          : {}),
      })),
    };
    runInContext(
      source,
      createContext({
        window: {
          arguments: [
            {
              snapshot,
              async accept(ids: string[]) {
                approved = Array.from(ids);
                return { state: 'committed' };
              },
              async cancel() {
                cancelled++;
              },
              async pause() {
                paused++;
              },
            },
          ],
          addEventListener(_name: string, load: () => void) {
            load();
          },
          close() {
            closed++;
          },
        },
        document: {
          getElementById,
          createElementNS: () => new Element(),
          l10n: {
            setAttributes(node: unknown, key: string, values: unknown) {
              localizations.set(node, { key, values });
            },
          },
          addEventListener(name: string, fn: typeof handlers extends Map<string, infer F> ? F : never) {
            handlers.set(name, fn);
          },
        },
        ChromeUtils: {
          importESModule: () => ({
            ...preview,
            describeChange,
            operationField,
            renderMetadataChanges,
            renderOperationChange,
          }),
        },
      }),
    );
    const sections = getElementById('zmp-note-items').children;
    const boxes = sections.map((section) => section.children[0]!.children[0]!.children[0]!);
    assert.deepEqual(
      boxes.map((box) => box.checked),
      [true, false, false, false, false],
    );
    assert.deepEqual(
      sections.map((section) => section.dataset.itemId),
      ['0', '1', '2', '3', '4'],
    );
    assert.equal(sections[0]!.children[4]!.textContent, expectedPreview);
    assert.equal(sections[0]!.children[6]!.textContent, text);
    assert.equal(sections[0]!.children[6]!.classList.has('zmp-note-highlight'), true);
    assert.equal(sections[0]!.children[6]!.children.length, 0);
    assert.equal(getElementById('zmp-note-client').textContent, 'Test client');
    const parent = sections[0]!.children[1]!.children[0]!;
    assert.deepEqual(localizations.get(parent.children[0]), {
      key: 'zmp-note-parent-title',
      values: undefined,
    });
    assert.equal(parent.children[2]!.textContent, unsafeTitle);
    assert.equal(localizations.get(pause)?.key, 'zmp-note-pause-client');
    const merge = sections[2]!.children;
    assert.equal(localizations.get(merge[2])?.key, 'zmp-operation-cannot-undo');
    assert.ok(merge[2]!.classList.has('zmp-operation-cannot-undo'));
    assert.equal(localizations.get(merge[3])?.key, 'zmp-operation-trash-retention');
    assert.equal((localizations.get(merge[3])?.values as { days: number }).days, 17);
    assert.equal(localizations.get(merge[6])?.key, 'zmp-change-merge-relations');
    assert.equal((localizations.get(merge[6])?.values as { moved: number }).moved, 6);
    assert.equal(localizations.get(merge[7])?.key, 'zmp-change-merge-discarded');
    assert.equal(merge[8]!.textContent, unsafeTitle);
    assert.equal(merge[9]!.children[1]!.children[0]!.children[0]!.children[2]!.textContent, discardedValue);
    assert.notEqual(localizations.get(sections[1]!.children[3]!)?.key, 'zmp-operation-cannot-undo');
    const change = sections[3]!.children[0]!.children[0]!.children[1]!;
    assert.deepEqual(localizations.get(change.children[0]), {
      key: 'zmp-change-tag-add',
      values: undefined,
    });
    assert.equal(change.children[2]!.children[2]!.textContent, unsafeTitle);
    assert.equal(change.children[4]!.children[2]!.textContent, unsafeTag);
    assert.equal(localizations.get(change.children[2]!.children[2]), undefined);
    assert.equal(localizations.get(change.children[4]!.children[2]), undefined);
    const myNotes = sections[4]!.children;
    assert.equal(
      localizations.get(myNotes[0]!.children[0]!.children[1]!.children[0])?.key,
      'zmp-change-notebook-my-notes',
    );
    assert.equal(localizations.get(myNotes[2])?.key, 'zmp-change-notebook-my-notes-before');
    assert.equal(myNotes[3]!.textContent, 'My & old text');
    assert.equal(localizations.get(myNotes[4])?.key, 'zmp-change-notebook-my-notes-after');
    assert.equal(localizations.get(myNotes[5])?.key, 'zmp-change-notebook-my-notes-empty');
    assert.equal(focused, cancel);
    assert.equal(dialog.defaultButton, 'cancel');
    boxes[0]!.checked = false;
    boxes[0]!.change();
    assert.equal(accept.disabled, true);
    boxes[2]!.checked = true;
    boxes[2]!.change();
    assert.equal(accept.disabled, false);
    await handlers.get('dialog' + action)!({ preventDefault() {} });
    assert.deepEqual(approved, action === 'accept' ? ['2'] : []);
    assert.equal(cancelled, action === 'cancel' ? 1 : 0);
    assert.equal(paused, action === 'extra1' ? 1 : 0);
    assert.equal(closed, 1);
  }
});
test('native client settings carry separate automatic switches, tier 2 and undo selections to the trusted backend', async () => {
  class Element {
    children: Element[] = [];
    parent?: Element;
    handlers = new Map<string, () => void>();
    attrs = new Map<string, string>();
    classList = new Set<string>();
    checked = false;
    disabled = false;
    hidden = false;
    open = false;
    textContent = '';
    setAttribute(name: string, value: string) {
      this.attrs.set(name, value);
    }
    addEventListener(name: string, handle: () => void) {
      this.handlers.set(name, handle);
    }
    removeEventListener() {}
    append(...nodes: (Element | string)[]) {
      for (const node of nodes) {
        if (typeof node === 'string') continue;
        node.parent = this;
        this.children.push(node);
      }
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    }
    replaceChildren(...nodes: Element[]) {
      this.children = [];
      this.append(...nodes);
    }
    querySelector() {
      return new Element();
    }
    focus() {}
    get childElementCount() {
      return this.children.length;
    }
  }
  const elements = new Map<string, Element>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  let render = () => {};
  const window = {
    setInterval: (callback: () => void) => {
      render = callback;
      return 1;
    },
    clearInterval() {},
    document: {
      getElementById: get,
      createElementNS: () => new Element(),
      l10n: {
        setAttributes: (element: Element, key: string, args?: object) => {
          element.attrs.set('l10n', key);
          if (args) element.attrs.set('l10n-args', JSON.stringify(args));
        },
      },
    },
  } as unknown as SettingsWindow;
  const clientId = 'client',
    batchId = 'batch',
    itemId = 'item';
  const client = {
    name: 'Generated',
    clientId,
    state: 'active',
    sources: ['zotero-library'],
    libraryScope: { libraries: [1], notes: true, text: false },
    lastUsed: null,
    libraryWrite: true,
    automaticCapabilities: [] as string[],
    tier2Allowed: false,
  };
  const calls: unknown[] = [];
  let descriptionCalls = 0;
  const unsafeName = '<old & \u202Ename>';
  const backend = {
    view: () => ({ enabled: true, running: true, clients: [client], sources: client.sources }),
    setClientWrite: async () => {},
    async setClientAutomatic(clientId: string, capabilityId: string, enabled: boolean) {
      calls.push([clientId, capabilityId, enabled]);
      client.automaticCapabilities.push(capabilityId);
    },
    async setClientTier2(clientId: string, enabled: boolean) {
      calls.push([clientId, 'tier2Allowed', enabled]);
      client.tier2Allowed = enabled;
    },
    operationHistory: () => [
      {
        batchId,
        approval: client.state === 'revoked' ? 'user' : 'automatic',
        state: 'committed',
        createdAt: 0,
        items: [
          {
            itemId,
            capability: 'note.create',
            target: { libraryID: 1, key: 'NOTE2345' },
            state: 'committed',
            undoState: 'available',
          },
          {
            itemId: 'rename',
            capability: 'collection.rename',
            target: { libraryID: 1, key: 'COLL0001' },
            state: 'committed',
            undoState: 'available',
            reverses: null,
            details: { name: 'New' },
          },
        ],
      },
    ],
    async operationDescriptions() {
      descriptionCalls++;
      return new Map([
        [
          'rename',
          { details: { name: 'New', previousName: unsafeName }, labels: { collectionPath: 'Parent › New' } },
        ],
      ]);
    },
    async undoOperation(clientId: string, selection: unknown) {
      calls.push([clientId, selection]);
    },
  } as unknown as SettingsBackend;
  const dispose = mountPreferences(window, backend, 'generated://confirm');
  const find = (root: Element, key: string): Element | undefined =>
    root.attrs.get('l10n') === key ? root : root.children.map((child) => find(child, key)).find(Boolean);
  try {
    const clients = get('zmp-clients');
    for (const label of [
      'zmp-operation-auto-note-create',
      'zmp-operation-auto-note-append',
      'zmp-operation-auto-item-add_by_identifier',
      ...libraryChangeIds.map((id) => 'zmp-operation-auto-' + id.replaceAll('.', '-')),
      'zmp-operation-tier2-allow',
    ]) {
      const box = find(clients, label)!;
      assert.equal(box.hidden || box.disabled || box.checked, false);
      box.checked = true;
      box.handlers.get('command')!();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    client.libraryWrite = false;
    find(clients, 'zmp-operation-history-button')!.handlers.get('command')!();
    const history = get('zmp-operation-history-list');
    assert.ok(find(history, 'zmp-operation-approval-automatic'));
    assert.equal(descriptionCalls, 0);
    const expand = () => {
      const details = history.children[0]!;
      details.open = true;
      details.handlers.get('toggle')!();
    };
    expand();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const rename = find(history, 'zmp-change-collection-rename')!;
    assert.equal(rename.attrs.has('l10n-args'), false);
    const oldName = find(history, 'zmp-change-from')!.parent!.children[1]!;
    assert.equal(oldName.textContent, unsafeName);
    assert.equal(oldName.attrs.has('l10n'), false);
    render();
    expand();
    assert.equal(descriptionCalls, 1);
    const undoBatch = find(history, 'zmp-operation-undo-batch')!;
    assert.equal(undoBatch.disabled, false);
    undoBatch.handlers.get('command')!();
    await new Promise<void>((resolve) => setImmediate(resolve));

    client.state = 'revoked';
    render();
    const operations = find(get('zmp-history'), 'zmp-operation-history-button')!;
    assert.equal(operations.disabled, false);
    operations.handlers.get('command')!();
    assert.ok(find(history, 'zmp-operation-approval-user'));
    expand();
    assert.equal(descriptionCalls, 2);
    find(history, 'zmp-operation-undo-item')!.handlers.get('command')!();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [
      [clientId, 'note.create', true],
      [clientId, 'note.append', true],
      [clientId, 'item.add_by_identifier', true],
      ...libraryChangeIds.map((id) => [clientId, id, true]),
      [clientId, 'tier2Allowed', true],
      [clientId, { batchId }],
      [clientId, { itemIds: [itemId] }],
    ]);
  } finally {
    dispose();
  }
});

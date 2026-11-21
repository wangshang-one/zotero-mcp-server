import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { parsers } from 'prettier/plugins/html';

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
        addEventListener(_name: string, unload: () => void) {
          closeCurrent = unload;
        },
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
    async confirmNote(id: string, _client: string, accept: boolean) {
      assert.equal(accept, false);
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

test('the native note dialog renders labelled text and highlights an append without serializing JSON', async () => {
  const url = new URL('../../plugin/ui/note-confirmation.js', import.meta.url);
  const source = await readFile(url, 'utf8');
  const markup = await readFile(new URL('note-confirmation.xhtml', url), 'utf8');
  assert.match(markup, /defaultButton="cancel"/);
  assert.match(markup, /id="zmp-note-addition"/);
  assert.doesNotMatch(source, /JSON\.stringify/);
  const preview = await import(previewModule.href);

  for (const action of ['cancel', 'accept', 'extra1']) {
    const kind = action === 'cancel' ? 'create' : 'append';
    const element = () => ({
      textContent: '',
      hidden: true,
      classList: new Set<string>(),
      focus() {
        focused = this;
      },
      disabled: false,
    });
    let focused: unknown;
    const nodes = new Map<string, ReturnType<typeof element>>();
    const getElementById = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id)!;
    };
    const acceptButton = element(),
      cancelButton = element(),
      pauseButton = element();
    const dialog = Object.assign(getElementById('zmp-note-confirmation'), {
      defaultButton: '',
      getButton: (name: 'accept' | 'cancel' | 'extra1') =>
        ({ accept: acceptButton, cancel: cancelButton, extra1: pauseButton })[name],
    });
    const text = '<script>literal text</script>\nAdditional line';
    const localizations = new Map<unknown, string>();
    let parses = 0;
    let closed = 0;
    let approved = 0;
    let cancelled = 0;
    let paused = 0;
    const handlers = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();
    const context = createContext({
      window: {
        arguments: [
          {
            snapshot: {
              name: 'Test client',
              target: { libraryID: 1, key: 'NOTE2345' },
              parentTitle: 'The parent',
              kind,
              beforeHTML: kind === 'append' ? htmlPreview : null,
              text,
            },
            async accept() {
              approved++;
              return { state: 'committed' };
            },
            async cancel() {
              cancelled++;
              return { state: 'cancelled' };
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
        l10n: {
          setAttributes(node: unknown, key: string) {
            localizations.set(node, key);
          },
        },
        addEventListener(name: string, fn: typeof handlers extends Map<string, infer F> ? F : never) {
          handlers.set(name, fn);
        },
      },
      ChromeUtils: { importESModule: () => preview },
      DOMParser: class {
        parseFromString(html: string, mime: string) {
          assert.equal(html, htmlPreview);
          assert.equal(mime, 'text/html');
          parses++;
          return { body: parseBody(html) };
        }
      },
    });
    runInContext(source, context);
    const read = (name: string) => getElementById('zmp-note-' + name);
    assert.equal(read('client').textContent, 'Test client');
    assert.equal(read('target').textContent, '1:NOTE2345');
    assert.equal(read('parent').textContent, 'The parent');
    assert.equal(localizations.get(read('kind')), 'zmp-note-' + kind);
    assert.equal(read('addition').textContent, text);
    assert.equal(read('addition').classList.has('zmp-note-highlight'), kind === 'append');
    assert.equal(read('existing-section').hidden, kind !== 'append');
    assert.equal(read('existing').textContent, kind === 'append' ? expectedPreview : '');
    assert.equal(parses, kind === 'append' ? 1 : 0);
    assert.equal(focused, cancelButton);
    assert.equal(dialog.defaultButton, 'cancel');
    assert.equal(localizations.get(pauseButton), 'zmp-note-pause-client');
    assert.equal(approved + cancelled + paused, 0);
    const event = { preventDefault() {} };
    await handlers.get('dialog' + action)!(event);
    assert.equal(approved, action === 'accept' ? 1 : 0);
    assert.equal(cancelled, action === 'cancel' ? 1 : 0);
    assert.equal(paused, action === 'extra1' ? 1 : 0);
    assert.equal(closed, 1);
  }
});

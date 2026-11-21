import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { OPERATION_LOG_BYTES, type OperationStore } from '../shared/operation-log.sys.mjs';
import * as protectionModule from '../shared/notebook-protection.sys.mjs';
import type { SettingsBackend } from '../shared/settings-ui.sys.mjs';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
/** Execute the actual product bootstrap with generated native ports only.
 * No Zotero process, profile directory, socket, credential or library access. */
async function fixture(
  options: {
    directoryGate?: Promise<void>;
    settingsGate?: Promise<void>;
    hostFailure?: boolean;
    closeFailure?: boolean;
    oldInstance?: boolean;
    operationLog?: { text: string; size: number };
    notebookIndex?: { text: string; failWrite?: boolean };
  } = {},
) {
  const counters = {
    sources: 0,
    closedSources: 0,
    hosts: 0,
    closedHosts: 0,
    settings: 0,
    disposedSettings: 0,
    alerts: 0,
    starts: 0,
    stops: 0,
  };
  const directoryEntered = deferred(),
    settingsEntered = deferred(),
    ready = deferred(),
    failed = deferred();
  const mappings = new Map<string, unknown>(),
    notifications: string[] = [],
    alerts: string[] = [];
  const instance = '11111111-1111-4111-8111-111111111111';
  const instancePath = 'profile/zotero-mcp-server-wangshang-one/instance.json';
  const ledgerPath = 'profile/zotero-mcp-server-wangshang-one/operation-log.json';
  const indexPath = 'profile/zotero-mcp-server-wangshang-one/notebook-index.json';
  const protectionPath = 'profile/zotero-mcp-server-wangshang-one/notebook-protection.json';
  const ledgerReads: number[] = [];
  const indexWrites: { path: string; tmpPath: string; flush: boolean }[] = [];
  let indexIO!: { read(max: number): Promise<string | undefined>; write(text: string): Promise<void> };
  let protection!: protectionModule.NotebookProtectionStore;
  let settings!: SettingsBackend;
  const files = new Map<string, string>([
    [
      instancePath,
      JSON.stringify({
        ...(options.oldInstance ? {} : { format: 'zotero-mcp-instance' }),
        schemaVersion: 1,
        instanceId: instance,
      }),
    ],
    [
      'profile/zotero-mcp-server-wangshang-one/service.json',
      JSON.stringify({ schemaVersion: 1, instanceId: instance, enabled: false }),
    ],
  ]);
  if (options.operationLog) files.set(ledgerPath, options.operationLog.text);
  if (options.notebookIndex) files.set(indexPath, options.notebookIndex.text);
  class Source {
    startNotebook() {
      return () => {};
    }
    private closed = false;
    constructor(_zotero: unknown, io: { notebookIndex: typeof indexIO }) {
      counters.sources++;
      indexIO = io.notebookIndex;
    }
    close() {
      if (!this.closed) {
        this.closed = true;
        counters.closedSources++;
      }
    }
  }
  const resource = {
    QueryInterface() {
      return this;
    },
    setSubstitution(name: string, value: unknown) {
      if (value === null) mappings.delete(name);
      else mappings.set(name, value);
    },
  };
  const modules: Record<string, object> = {
    'library-read-native.sys.mjs': { NativeLibraryReader: Source },
    'notebook-protection.sys.mjs': protectionModule,
    'note-native.sys.mjs': {
      NativeNoteAdapter: class {
        constructor(_zotero: unknown, _hash: unknown, _schedule: unknown, store: typeof protection) {
          protection = store;
        }
      },
    },
    'note-read-host.sys.mjs': {
      OPERATION_LOG_BYTES,
      createNoteReadHost(ports: { source: Source; operationStore: OperationStore }) {
        counters.hosts++;
        if (options.hostFailure) throw new Error('generated construction failure');
        let closed = false;
        return {
          backend: { pause: async () => {}, setServiceEnabled: async () => {} },
          operations: { resetNotebookProtection: () => protection.reset() },
          router: {},
          async initialize() {
            await ports.operationStore.load();
          },
          async close() {
            if (closed) return;
            closed = true;
            counters.closedHosts++;
            if (options.closeFailure) throw new Error('generated close failure');
            ports.source.close();
          },
        };
      },
    },
    'native-read-socket.sys.mjs': {
      createNativeReadSocket() {
        return {
          listening: false,
          start() {
            counters.starts++;
          },
          stop() {
            counters.stops++;
          },
        };
      },
    },
    'native-port-probe.sys.mjs': { requireAvailableNativePort: async () => {} },
    'settings-link.sys.mjs': {
      createSettingsLink() {
        return { dispose() {} };
      },
    },
    'AddonManager.sys.mjs': { AddonManager: {} },
    'NetUtil.sys.mjs': { NetUtil: {} },
    'live-settings.sys.mjs': {
      async registerLiveSettings(_uri: string, backend: SettingsBackend) {
        settings = backend;
        counters.settings++;
        settingsEntered.resolve();
        if (options.settingsGate) await options.settingsGate;
        let disposed = false;
        return () => {
          if (!disposed) {
            disposed = true;
            counters.disposedSettings++;
          }
        };
      },
    },
  };
  const zotero: { initializationPromise: Promise<void>; Libraries: object; MCPServer?: unknown } = {
    initializationPromise: Promise.resolve(),
    Libraries: { userLibraryID: 1 },
  };
  const context = createContext({
    Components: { classes: {}, interfaces: {} },
    Zotero: zotero,
    TextEncoder,
    TextDecoder,
    PathUtils: { join: (...parts: string[]) => parts.join('/') },
    Services: {
      tm: { currentThread: {} },
      uuid: { generateUUID: () => '{' + instance + '}' },
      dirsvc: { get: () => ({ path: 'profile' }) },
      prefs: { getIntPref: () => 23129 },
      io: { getProtocolHandler: () => resource, newURI: (value: string) => value },
      obs: {
        notifyObservers: (_subject: unknown, _topic: string, value: string) => {
          notifications.push(value);
          if (value === 'ready') ready.resolve();
        },
      },
      prompt: {
        alert: (_subject: unknown, _title: string, message: string) => {
          alerts.push(message);
          counters.alerts++;
          failed.resolve();
        },
      },
    },
    IOUtils: {
      async makeDirectory() {
        directoryEntered.resolve();
        if (options.directoryGate) await options.directoryGate;
      },
      async stat(path: string) {
        const value = files.get(path);
        if (value === undefined) throw { name: 'NotFoundError' };
        return {
          type: 'regular',
          size: path === ledgerPath ? options.operationLog!.size : Buffer.byteLength(value),
        };
      },
      async read(path: string, options: { maxBytes: number }) {
        if (path === ledgerPath) ledgerReads.push(options.maxBytes);
        return new TextEncoder().encode(files.get(path));
      },
      async writeUTF8(path: string, text: string, writeOptions: { tmpPath: string; flush: boolean }) {
        if (path === indexPath) {
          indexWrites.push({ path, ...writeOptions });
          if (options.notebookIndex?.failWrite) throw Error('rename failed');
        }
        files.set(path, text);
      },
      async move(from: string, to: string, options: { noOverwrite: boolean }) {
        assert.equal(from, protectionPath);
        assert.equal(to, protectionPath + '.bak');
        assert.equal(options.noOverwrite, false);
        if (!files.has(from)) throw { name: 'NotFoundError' };
        files.set(to, files.get(from)!);
        files.delete(from);
      },
    },
    ChromeUtils: {
      importESModule(uri: string) {
        const value = modules[uri.split('/').at(-1)!];
        if (!value) throw new Error('Unexpected module: ' + uri);
        return value;
      },
    },
  });
  runInContext(await readFile(new URL('../../plugin/live-bootstrap.js', import.meta.url), 'utf8'), context);
  return {
    counters,
    directoryEntered,
    settingsEntered,
    ready: ready.promise,
    failed: failed.promise,
    mappings,
    notifications,
    alerts,
    instanceText: () => files.get(instancePath),
    ledgerText: () => files.get(ledgerPath),
    ledgerReads,
    indexPath,
    indexWrites,
    indexIO: () => indexIO,
    protection: () => protection,
    settings: () => settings,
    setProtectionFile: (value: string) => files.set(protectionPath, value),
    protectionBackup: () => files.get(protectionPath + '.bak'),
    zotero,
    start: () => {
      context.startup({ rootURI: 'generated://addon/' });
    },
    stop: () => context.shutdown() as Promise<void>,
  };
}

test('the settings reset moves corrupt protection to one kept backup in the profile state directory', async (t) => {
  const f = await fixture();
  f.start();
  await f.ready;
  t.after(() => f.stop());
  const key = 'a'.repeat(64);
  for (const value of ['{broken', 'also broken']) {
    f.setProtectionFile(value);
    await assert.rejects(f.protection().read(key), { code: 'STATE_STORE_UNAVAILABLE' });
    assert.equal(f.settings().notebookProtectionUnavailable!(), true);
    await f.settings().resetNotebookProtection!();
    assert.equal(f.settings().notebookProtectionUnavailable!(), false);
    assert.equal(f.protectionBackup(), value);
    assert.deepEqual(await f.protection().read(key), new Set());
  }
  await f.settings().resetNotebookProtection!();
  assert.equal(f.protectionBackup(), 'also broken');
});

test('bootstrap writes the rebuildable notebook index atomically in the profile state directory', async () => {
  const saved = { text: '{corrupt', failWrite: true };
  const f = await fixture({ notebookIndex: saved });
  f.start();
  await f.ready;
  try {
    assert.equal(await f.indexIO().read(4096), saved.text);
    await assert.rejects(f.indexIO().write('{"watermark":20}'), /rename failed/);
    assert.equal(await f.indexIO().read(4096), saved.text);
    saved.failWrite = false;
    await f.indexIO().write('{"watermark":20}');
    assert.deepEqual(f.indexWrites[1], {
      path: f.indexPath,
      tmpPath: f.indexPath + '.tmp-11111111-1111-4111-8111-111111111111',
      flush: true,
    });
    assert.equal(await f.indexIO().read(4096), '{"watermark":20}');
  } finally {
    await f.stop();
  }
  assert.equal(await f.indexIO().read(4096), '{"watermark":20}');
});

test(
  'bootstrap bounds the aggregate operation log read and preserves oversized files',
  { timeout: 3000 },
  async () => {
    const exact = '{}';
    const f = await fixture({ operationLog: { text: exact, size: OPERATION_LOG_BYTES } });
    f.start();
    await f.ready;
    await f.stop();
    assert.deepEqual(f.ledgerReads, [OPERATION_LOG_BYTES + 1]);
    assert.equal(f.ledgerText(), exact);

    const tooLarge = exact + ' ';
    const g = await fixture({ operationLog: { text: tooLarge, size: OPERATION_LOG_BYTES + 1 } });
    g.start();
    await g.failed;
    await g.stop();
    assert.deepEqual(g.ledgerReads, []);
    assert.equal(g.ledgerText(), tooLarge);
  },
);

test('an earlier instance record requires re-pairing and is preserved', { timeout: 3000 }, async () => {
  const f = await fixture({ oldInstance: true });
  const original = f.instanceText();
  f.start();
  await f.failed;
  await f.stop();
  assert.equal(f.counters.hosts, 0);
  assert.equal(f.instanceText(), original);
  assert.match(f.alerts[0]!, /Re-pair required/);
});

test(
  'stopping product startup during directory I/O prevents late source construction',
  { timeout: 3000 },
  async () => {
    const gate = deferred(),
      f = await fixture({ directoryGate: gate.promise });
    f.start();
    await f.directoryEntered.promise;
    const stopping = f.stop();
    gate.resolve();
    await stopping;
    assert.equal(f.counters.sources, 0);
    assert.equal(f.counters.hosts, 0);
    assert.equal(f.counters.settings, 0);
    assert.equal(f.zotero.MCPServer, undefined);
    assert.equal(f.mappings.size, 0);
    assert.equal(f.counters.alerts, 0);
  },
);

test(
  'late preferences registration is disposed without publishing a stopped product API',
  { timeout: 3000 },
  async () => {
    const gate = deferred(),
      f = await fixture({ settingsGate: gate.promise });
    f.start();
    await f.settingsEntered.promise;
    const stopping = f.stop();
    gate.resolve();
    await stopping;
    assert.equal(f.zotero.MCPServer, undefined);
    assert.equal(f.counters.disposedSettings, 1);
    assert.equal(f.counters.closedSources, 1);
    assert.equal(f.mappings.size, 0);
    assert.equal(f.notifications.includes('ready'), false);
    assert.equal(f.counters.alerts, 0);
  },
);

test(
  'product construction failure releases its already subscribed Library source',
  { timeout: 3000 },
  async () => {
    const f = await fixture({ hostFailure: true });
    f.start();
    await f.failed;
    assert.equal(f.counters.sources, 1);
    assert.equal(f.counters.closedSources, 1);
    assert.equal(f.mappings.size, 0);
    assert.equal(f.counters.alerts, 1);
    await f.stop();
  },
);

test(
  'a replacement startup waits for retired initialization and owns its final registrations',
  { timeout: 3000 },
  async () => {
    const gate = deferred(),
      f = await fixture({ directoryGate: gate.promise });
    f.start();
    await f.directoryEntered.promise;
    f.start();
    gate.resolve();
    await f.ready;
    assert.equal(f.counters.sources, 1);
    assert.equal(f.counters.settings, 1);
    assert.ok(f.zotero.MCPServer);
    assert.equal(f.counters.alerts, 0);
    assert.equal(f.mappings.size, 1);
    await f.stop();
    assert.equal(f.mappings.size, 0);
  },
);

test(
  'shutdown closes the source and removes mappings even when host cleanup fails',
  { timeout: 3000 },
  async () => {
    const f = await fixture({ closeFailure: true });
    f.start();
    await f.ready;
    await f.stop().catch(() => {});
    assert.equal(f.counters.closedSources, 1);
    assert.equal(f.mappings.size, 0);
    assert.equal(f.zotero.MCPServer, undefined);
  },
);

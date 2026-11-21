import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { BridgeError, type GatewayLimits } from '../shared/gateway-core.sys.mjs';
import {
  trackerReadBinding,
  validateTrackerReadBinding,
  type TrackerReadAPI,
} from '../shared/tracker-read-contract.sys.mjs';
import { TrackerReadConnector } from '../shared/tracker-read-connector.sys.mjs';
import {
  LibraryPairingAuthority,
  validateLibraryPairingSnapshot,
} from '../shared/library-read-pairing.sys.mjs';
import { registerTrackerReadTools } from '../src/tracker-read-mcp.js';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import type { PairingRuntime } from '../shared/pairing-core.sys.mjs';
import { libraryFixture, hostFixture } from './library-fixture.js';
const signal = () => new AbortController().signal;
const code = (expected: string) => (error: unknown) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === expected;
/** A generated Tracker read API on a gateway that also serves the generated Library to client 'one'. */
function runtimeFixture(limits: GatewayLimits = {}) {
  const library = libraryFixture(limits),
    gateway = library.gateway;
  library.enable(library.scope, 'one');
  const readLibrary = () => gateway.libraryRead.query('one', { kind: 'libraries', limit: 2 }, signal());
  const revision = {
    runtimeEpoch: 'a'.repeat(32),
    stateRevision: 1,
    monitoringRevision: 1,
    cacheRevision: 1,
  };
  let disposed = false;
  const listeners = new Set<() => void>(),
    calls = { stamp: 0, reads: 0 };
  const row = (n: number) => ({
    item: { libraryID: 1, key: `ITEM000${n}` },
    seedWorkId: 'W100',
    monitoring: 'direct',
    history: {
      state: 'ready',
      knownCitations: 7,
      unreadCitations: 1,
      reportedTotal: 100,
      initializedAt: '2026-10-28T00:00:00.000Z',
      lastCheckedAt: '2026-10-30T00:00:00.000Z',
    },
  });
  let beforeRead: (() => Promise<void>) | undefined;
  const api: TrackerReadAPI & { dispose(): void } = {
    contract: 'tracker.read.api.v1',
    capabilities: trackerReadBinding.capabilities,
    runtimeEpoch: revision.runtimeEpoch,
    get disposed() {
      return disposed;
    },
    stamp() {
      calls.stamp++;
      return { ...revision };
    },
    onDispose(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async read(query, _revision, readSignal, _maxBytes, check) {
      calls.reads++;
      check();
      await beforeRead?.();
      if (readSignal.aborted) throw new BridgeError('CANCELLED');
      check();
      if (query.kind === 'records')
        return {
          revision: { ...revision },
          monitoring: 'current',
          result: {
            rows: Array.from({ length: Math.max(0, Math.min(query.limit, 7 - query.offset)) }, (_, i) =>
              row(query.offset + i),
            ),
            hasMore: query.offset + query.limit < 7,
          },
        };
      if (query.kind === 'detail')
        return {
          revision,
          monitoring: 'current',
          result: { state: 'present', record: row(0), metadata: { state: 'missing' } },
        };
      return {
        revision,
        monitoring: 'current',
        result:
          query.direction === 'references'
            ? { state: 'unavailable', reason: 'not-persisted' }
            : {
                state: 'present',
                basis: 'persisted-citation-history',
                completeNetwork: false,
                totalCollected: 7,
                hasMore: query.offset + query.limit < 7,
                edges: Array.from(
                  { length: Math.max(0, Math.min(query.limit, 7 - query.offset)) },
                  (_, i) => ({
                    citingWorkId: 'W' + (200 + query.offset + i),
                    citedWorkId: 'W100',
                    trackedItem: query.item,
                    unread: query.offset + i === 0,
                    discoveredAt: null,
                  }),
                ),
              },
      };
    },
    dispose() {
      disposed = true;
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
  };
  const schedule = (callback: () => void, ms: number) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  };
  let instance:
    | {
        data: { alive: boolean; initialized: boolean; config: { addonID: string } };
        api: { trackerRead?: TrackerReadAPI };
      }
    | undefined;
  const record = { id: trackerReadBinding.owner, version: '0.20.1', isActive: true };
  let addonListener: any, observer: any;
  const connector = new TrackerReadConnector(
    {
      async getAddonByID() {
        return instance ? record : null;
      },
      addAddonListener(value) {
        addonListener = value;
      },
      removeAddonListener() {
        addonListener = undefined;
      },
    },
    {
      addObserver(value) {
        observer = value;
      },
      removeObserver() {
        observer = undefined;
      },
      notifyObservers() {},
    },
    () => instance,
    gateway.trackerRead,
    schedule,
  );
  const source = () => {
    instance = {
      data: { alive: true, initialized: true, config: { addonID: record.id } },
      api: { trackerRead: api },
    };
    return instance;
  };
  return {
    gateway,
    readLibrary,
    api,
    calls,
    revision,
    connector,
    source,
    record,
    get instance() {
      return instance;
    },
    get addonListener() {
      return addonListener;
    },
    get observer() {
      return observer;
    },
    block(callback?: () => Promise<void>) {
      beforeRead = callback;
    },
    close() {
      connector.stop();
      library.close();
      api.dispose();
    },
  };
}
test('contract 4 binding is exact, schema 5 consent defaults off and Tracker reads route only through the bridge 4 envelope', async () => {
  const f = runtimeFixture();
  const instance = f.source();
  f.connector.start();
  await f.connector.whenIdle();
  const id = randomUUID();
  let snapshot: unknown;
  let saves = 0;
  const runtime: PairingRuntime = {
    now: Date.now,
    id: randomUUID,
    secret: () => randomBytes(32).toString('hex'),
    code: () => '123456',
    hash: (value) => createHash('sha256').update(value).digest('hex'),
    equal: (a, b) => a === b,
  };
  const store = {
    async load() {
      return structuredClone(snapshot);
    },
    async save(value: unknown) {
      saves++;
      snapshot = structuredClone(value);
    },
  };
  const authority = new LibraryPairingAuthority(id, runtime, store, f.gateway);
  try {
    assert.equal(f.calls.stamp, 0);
    assert.equal(f.calls.reads, 0);
    for (const patch of [
      { contractVersion: 3 },
      { api: 'tracker.read.api.v0' },
      { owner: 'other@example.invalid' },
      { capabilities: ['tracker.records.read'] },
      { extra: true },
    ]) {
      assert.throws(
        () => validateTrackerReadBinding({ ...trackerReadBinding, ...patch }),
        code('INVALID_PROVIDER'),
      );
      assert.throws(
        () => f.gateway.trackerRead.grant('old', { ...trackerReadBinding, ...patch }),
        code('INVALID_PROVIDER'),
      );
    }
    await authority.initialize();
    assert.deepEqual(authority.settings().sources, []);
    await authority.resume();
    await assert.rejects(authority.openWindow(['citation-tracker']), code('FORBIDDEN'));
    await authority.setPolicy(['citation-tracker']);
    await authority.openWindow(['citation-tracker']);
    const session = await authority.request('Generated contract4 client');
    await authority.approve(session.sessionId);
    const claim = await authority.claim(session.sessionId, session.sessionSecret);
    await authority.activate(claim.token);
    const saved = validateLibraryPairingSnapshot(snapshot, id);
    assert.equal(saved.schemaVersion, 5);
    assert.deepEqual(saved.clients[0]?.bindings, [trackerReadBinding]);
    const page = await f.gateway.trackerRead.query(claim.clientId, { kind: 'records', limit: 2 }, signal());
    assert.equal(page.data.kind, 'records');
    await assert.rejects(
      f.gateway.libraryRead.query(claim.clientId, { kind: 'libraries', limit: 2 }, signal()),
      code('FORBIDDEN'),
    );
    const router = new PairingRouter(
      authority,
      () => {},
      (client, query, readSignal) => f.gateway.trackerRead.query(client, query, readSignal),
      (client, query, readSignal) => f.gateway.libraryRead.query(client, query, readSignal),
    );
    const request = {
      operation: 'tracker.read',
      token: claim.token,
      query: { kind: 'detail', item: { libraryID: 1, key: 'ITEM0000' } },
    };
    assert.deepEqual(await router.handle(request, signal()), { error: 'INCOMPATIBLE_PROTOCOL' });
    assert.deepEqual(
      await router.handle({ operation: 'bridge.call', instanceId: id, bridgeVersion: 3, request }, signal()),
      { error: 'INCOMPATIBLE_PROTOCOL' },
    );
    const response = await router.handle(
      { operation: 'bridge.call', instanceId: id, bridgeVersion: 4, request },
      signal(),
    );
    assert.ok('data' in response);
    await authority.revoke(claim.clientId);
    await assert.rejects(
      f.gateway.trackerRead.query(claim.clientId, { kind: 'records', limit: 2 }, signal()),
      code('FORBIDDEN'),
    );
    const valid = structuredClone(snapshot) as any;
    snapshot = { ...valid, schemaVersion: 4 };
    const before = saves;
    await assert.rejects(
      new LibraryPairingAuthority(id, runtime, store, f.gateway).initialize(),
      code('INVALID_STATE_STORE'),
    );
    assert.equal(saves, before);
    f.gateway.close();
    await authority.close();
    await authority.close();
    instance.api.trackerRead = undefined;
  } finally {
    await authority.close();
    f.close();
  }
});
test('native inventory connector handles both load orders, disable at shutdown start and stale notifications without business reads', async () => {
  for (const sourceFirst of [true, false]) {
    const f = runtimeFixture();
    try {
      if (sourceFirst) f.source();
      f.connector.start();
      await f.connector.whenIdle();
      assert.equal(f.connector.status, sourceFirst ? 'registered' : 'absent');
      if (!sourceFirst) {
        f.source();
        f.observer.observe(null, 'zotero-citation-tracker-read-lifecycle', 'ready');
        await f.connector.whenIdle();
      }
      assert.equal(f.connector.status, 'registered');
      assert.deepEqual(f.calls, { stamp: 0, reads: 0 });
      f.addonListener.onEnabled(f.record);
      await f.connector.whenIdle();
      f.addonListener.onEnabling(f.record);
      await f.connector.whenIdle();
      f.addonListener.onDisabled(f.record);
      await f.connector.whenIdle();
      assert.equal(f.connector.status, 'registered');
      assert.deepEqual(f.calls, { stamp: 0, reads: 0 });
      f.gateway.trackerRead.grant('one', trackerReadBinding);
      f.addonListener.onDisabling(f.record);
      await assert.rejects(
        f.gateway.trackerRead.query('one', { kind: 'records', limit: 2 }, signal()),
        code('PROVIDER_UNAVAILABLE'),
      );
      assert.equal((await f.readLibrary()).data.state, 'page');
      f.api.dispose();
      f.connector.stop();
      assert.equal(f.addonListener, undefined);
      assert.equal(f.observer, undefined);
    } finally {
      f.close();
    }
  }
});
test('full MCP maps three read-only tools, independently binds record/relation cursors and rejects extra arguments', async () => {
  const f = runtimeFixture();
  f.source();
  f.connector.start();
  await f.connector.whenIdle();
  const server = new McpServer({ name: 'zotero-mcp-tracker-read', version: '0.0.0' });
  registerTrackerReadTools(server, {
    read: (query, readSignal) => f.gateway.trackerRead.query('one', query, readSignal),
  });
  const client = new Client({ name: 'generated-full-read', version: '0.0.0' });
  const [host, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  await client.connect(remote);
  try {
    const tools = (await client.listTools()).tools;
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'tracker_details',
      'tracker_records',
      'tracker_relations',
    ]);
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.openWorldHint, false);
    }
    assert.equal((await client.callTool({ name: 'tracker_records', arguments: {} })).isError, true);
    assert.equal(f.calls.reads, 0);
    f.gateway.trackerRead.grant('one', trackerReadBinding);
    const records: unknown[] = [],
      edges: unknown[] = [];
    let recordCursor: string | undefined;
    for (const kind of ['records', 'relations'] as const) {
      let cursor: string | undefined;
      do {
        const page = await client.callTool({
          name: kind === 'records' ? 'tracker_records' : 'tracker_relations',
          arguments: {
            limit: 2,
            ...(kind === 'relations'
              ? { item: { libraryID: 1, key: 'ITEM0000' }, direction: 'citations' }
              : {}),
            ...(cursor ? { cursor } : {}),
          },
        });
        assert.notEqual(page.isError, true);
        const body = page.structuredContent as any;
        assert.equal(body.coverage.completeNetwork, false);
        (kind === 'records' ? records : edges).push(...body.data[kind === 'records' ? 'records' : 'edges']);
        cursor = body.nextCursor;
        if (kind === 'records' && cursor) recordCursor = cursor;
      } while (cursor);
    }
    assert.equal(records.length, 7);
    assert.equal(edges.length, 7);
    await assert.rejects(
      f.gateway.trackerRead.query(
        'one',
        {
          kind: 'relations',
          item: { libraryID: 1, key: 'ITEM0000' },
          direction: 'citations',
          limit: 2,
          cursor: recordCursor,
        },
        signal(),
      ),
      code('CURSOR_EXPIRED'),
    );
    const details = await client.callTool({
      name: 'tracker_details',
      arguments: { item: { libraryID: 1, key: 'ITEM0000' } },
    });
    assert.notEqual(details.isError, true);
    const references = await client.callTool({
      name: 'tracker_relations',
      arguments: { item: { libraryID: 1, key: 'ITEM0000' }, direction: 'references' },
    });
    assert.deepEqual((references.structuredContent as any).data, {
      kind: 'relations',
      state: 'unavailable',
      reason: 'not-persisted',
    });
    for (const arguments_ of [{ client: 'other' }, { authorized: true }, { offset: 2 }, { limit: 51 }]) {
      const reads: number = f.calls.reads;
      assert.equal((await client.callTool({ name: 'tracker_records', arguments: arguments_ })).isError, true);
      assert.equal(f.calls.reads, reads);
    }
  } finally {
    await client.close();
    await server.close();
    f.close();
  }
});
test('full reads discard late revoked/revised/disposed output', async () => {
  for (const action of ['revoke', 'revision', 'dispose'] as const) {
    const f = runtimeFixture();
    f.source();
    f.connector.start();
    await f.connector.whenIdle();
    f.gateway.trackerRead.grant('one', trackerReadBinding);
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      started = new Promise<void>((resolve) => {
        entered = resolve;
      });
    f.block(async () => {
      entered();
      await gate;
    });
    const pending = f.gateway.trackerRead.query(
      'one',
      { kind: 'detail', item: { libraryID: 1, key: 'ITEM0000' } },
      signal(),
    );
    await started;
    if (action === 'revoke') f.gateway.trackerRead.revoke('one');
    else if (action === 'revision') f.revision.cacheRevision++;
    else f.api.dispose();
    release();
    await assert.rejects(
      pending,
      code(
        action === 'revoke' ? 'FORBIDDEN' : action === 'revision' ? 'STATE_CHANGED' : 'PROVIDER_UNAVAILABLE',
      ),
    );
    f.close();
  }
});
test('full reads retain the shared global budget until physical settlement after cancellation and bound whole responses', async () => {
  const f = runtimeFixture({ maxActive: 1, maxClient: 1, maxProvider: 1 });
  f.source();
  f.connector.start();
  await f.connector.whenIdle();
  f.gateway.trackerRead.grant('one', trackerReadBinding);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    });
  f.block(async () => {
    entered();
    await gate;
  });
  const abort = new AbortController();
  const rejected = assert.rejects(
    f.gateway.trackerRead.query(
      'one',
      { kind: 'detail', item: { libraryID: 1, key: 'ITEM0000' } },
      abort.signal,
    ),
    code('CANCELLED'),
  );
  try {
    await started;
    abort.abort();
    await rejected;
    await assert.rejects(
      f.gateway.trackerRead.query('one', { kind: 'records', limit: 2 }, signal()),
      code('BUSY'),
    );
    await assert.rejects(f.readLibrary(), code('BUSY'));
    release();
    await new Promise((resolve) => setImmediate(resolve));
    f.block();
    assert.equal(
      (await f.gateway.trackerRead.query('one', { kind: 'records', limit: 2 }, signal())).data.kind,
      'records',
    );
  } finally {
    release();
    f.close();
  }
  const bounded = runtimeFixture({ maxResultBytes: 400 });
  bounded.source();
  bounded.connector.start();
  await bounded.connector.whenIdle();
  bounded.gateway.trackerRead.grant('one', trackerReadBinding);
  try {
    await assert.rejects(
      bounded.gateway.trackerRead.query('one', { kind: 'records', limit: 2 }, signal()),
      code('RESULT_TOO_LARGE'),
    );
  } finally {
    bounded.close();
  }
});
test('full result projection rejects extra fields, invalid identities and oversized metadata before MCP can expose them', async () => {
  for (const kind of ['records', 'relations', 'detail'] as const) {
    const f = runtimeFixture(),
      original = f.api.read;
    f.api.read = async (...args) => {
      const output = (await original(...args)) as any;
      if (kind === 'records') output.result.rows[0].privateMarker = 'must-not-leak';
      else if (kind === 'relations') output.result.edges[0].citingWorkId = 'invalid-private-marker';
      else
        output.result.metadata = {
          state: 'present',
          item: { libraryID: 1, key: 'ITEM0000' },
          seedWorkId: 'W100',
          checkedAt: '2026-10-30T00:00:00.000Z',
          title: 'x'.repeat(513),
          doi: null,
        };
      return output;
    };
    f.source();
    f.connector.start();
    await f.connector.whenIdle();
    f.gateway.trackerRead.grant('one', trackerReadBinding);
    try {
      await assert.rejects(
        f.gateway.trackerRead.query(
          'one',
          kind === 'records'
            ? { kind, limit: 2 }
            : kind === 'detail'
              ? { kind, item: { libraryID: 1, key: 'ITEM0000' } }
              : { kind, item: { libraryID: 1, key: 'ITEM0000' }, direction: 'citations', limit: 2 },
          signal(),
        ),
        code(kind === 'detail' ? 'RESULT_TOO_LARGE' : 'INVALID_OUTPUT'),
      );
    } finally {
      f.close();
    }
  }
});
test('composed host starts inert, closes all resources with active clients and keeps the Tracker source independent', async () => {
  const f = runtimeFixture();
  f.source();
  const h = hostFixture({
      manager: {
        async getAddonByID() {
          return f.record;
        },
        addAddonListener() {},
        removeAddonListener() {},
      },
      observers: { addObserver() {}, removeObserver() {}, notifyObservers() {} },
      currentSource: () => f.instance,
    }),
    host = h.host;
  try {
    await host.initialize();
    await host.connector!.whenIdle();
    assert.equal(h.listening(), false);
    assert.equal(f.calls.stamp, 0);
    assert.equal(f.calls.reads, 0);
    assert.equal(host.backend.view().availability?.['citation-tracker'], 'interface-ready');
    await host.backend.setServiceEnabled(true);
    await host.backend.setSources(['citation-tracker']);
    await host.backend.openPairing();
    const session = await host.authority.request('Generated host lifecycle');
    await host.backend.approve(session.sessionId);
    const claim = await host.authority.claim(session.sessionId, session.sessionSecret);
    await host.authority.activate(claim.token);
    await host.gateway.trackerRead.query(claim.clientId, { kind: 'records', limit: 2 }, signal());
    const closed = host.close();
    assert.equal(h.listening(), false);
    await assert.rejects(
      host.gateway.trackerRead.query(claim.clientId, { kind: 'records', limit: 2 }, signal()),
      code('PROVIDER_UNAVAILABLE'),
    );
    await closed;
    await host.close();
    assert.equal(f.api.disposed, false);
  } finally {
    await host.close();
    f.close();
  }
});
test('connector cannot publish a registration after reentrant stop during a source subscription', async () => {
  const f = runtimeFixture(),
    subscribe = f.api.onDispose;
  let count = 0;
  f.api.onDispose = (listener) => {
    const detach = subscribe(listener);
    if (++count === 2) f.connector.stop();
    return detach;
  };
  f.source();
  f.connector.start();
  await f.connector.whenIdle();
  try {
    assert.equal(f.connector.status, 'stopped');
    assert.equal(f.gateway.trackerRead.getBinding(), undefined);
    assert.equal(f.calls.reads, 0);
  } finally {
    f.close();
  }
});
test('connector discovery deadline settles even when native inventory never answers', async () => {
  const f = runtimeFixture();
  let expire!: () => void;
  const connector = new TrackerReadConnector(
    { getAddonByID: () => new Promise(() => {}), addAddonListener() {}, removeAddonListener() {} },
    { addObserver() {}, removeObserver() {}, notifyObservers() {} },
    () => f.instance,
    f.gateway.trackerRead,
    (callback) => {
      expire = callback;
      return () => {};
    },
  );
  connector.start();
  await Promise.resolve();
  expire();
  await connector.whenIdle();
  try {
    assert.equal(connector.status, 'unavailable');
    assert.equal(f.calls.reads, 0);
    assert.equal(f.gateway.trackerRead.getBinding(), undefined);
  } finally {
    connector.stop();
    f.close();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { libraryFixture, hostFixture, memoryStore, pairingRuntime } from './library-fixture.js';
import {
  libraryBinding,
  libraryScope,
  validateLibraryQuery,
  projectLibraryResult,
} from '../shared/library-read-contract.sys.mjs';
import { createLibraryReadServer } from '../src/library-read-mcp.js';
import {
  LibraryPairingAuthority,
  validateLibraryPairingSnapshot,
} from '../shared/library-read-pairing.sys.mjs';
import { libraryBridgeIdentity, checkLibraryBridgeIdentity } from '../shared/bridge-protocol.sys.mjs';
import { createLibraryReadHost } from '../shared/library-read-host.sys.mjs';
import { trackerReadBinding, type TrackerReadAPI } from '../shared/tracker-read-contract.sys.mjs';
const signal = () => new AbortController().signal;
const code = (code: string) => (error: unknown) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === code;
const item = (id = 1, libraryID = 1) => ({ libraryID, key: 'I' + String(id).padStart(7, '0') });
test('Library source defaults off; discovering/registering it performs no business/file reads', async () => {
  const f = libraryFixture();
  try {
    assert.equal(f.calls.content, 0);
    assert.equal(f.calls.files, 0);
    assert.equal(f.gateway.libraryRead.getBinding()?.providerId, 'zotero-library');
    await assert.rejects(
      f.gateway.libraryRead.query('one', { kind: 'items', libraryID: 1, limit: 2 }, signal()),
      code('FORBIDDEN'),
    );
    assert.equal(f.calls.content, 0);
    f.gateway.libraryRead.grant('one', libraryBinding(f.scope, [f.source.identity(1)!]));
    await assert.rejects(
      f.gateway.libraryRead.query('one', { kind: 'libraries', limit: 2 }, signal()),
      code('FORBIDDEN'),
    );
  } finally {
    f.close();
  }
  assert.equal(f.calls.unregister, 1);
});
test('metadata pages more than twice, count/filter/order stable; no notes, annotations, text or trash leak', async () => {
  const f = libraryFixture();
  try {
    f.enable();
    let cursor: string | undefined;
    const keys: string[] = [];
    do {
      const page = await f.gateway.libraryRead.query(
        'one',
        { kind: 'items', libraryID: 1, limit: 2, ...(cursor ? { cursor } : {}) },
        signal(),
      );
      assert.equal(page.data.state, 'page');
      if (page.data.state !== 'page') throw Error();
      assert.equal(page.data.total, 7);
      keys.push(...page.data.rows.map((row) => ('item' in row ? row.item.key : '')));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(
      keys,
      [1, 2, 3, 4, 5, 6, 7].map((id) => item(id).key),
    );
    assert.equal(f.calls.note, 0);
    assert.equal(f.calls.annotation, 0);
    assert.equal(f.calls.files, 0);
    const hidden = await f.gateway.libraryRead.query(
      'one',
      { kind: 'items', libraryID: 1, search: 'HIDDEN', limit: 2 },
      signal(),
    );
    assert.deepEqual(hidden.data, { state: 'page', rows: [], hasMore: false, total: 0 });
    const filtered = await f.gateway.libraryRead.query(
      'one',
      { kind: 'items', libraryID: 1, collection: 'COLL0001', limit: 2 },
      signal(),
    );
    assert.equal(filtered.data.state === 'page' && filtered.data.total, 1);
    const detail = await f.gateway.libraryRead.query('one', { kind: 'detail', item: item() }, signal());
    assert.equal(detail.data.state, 'present');
    for (const target of [item(9), item(13), item(14), item(999), item(8, 2)])
      assert.deepEqual(
        (await f.gateway.libraryRead.query('one', { kind: 'detail', item: target }, signal())).data,
        { state: 'not-found' },
      );
  } finally {
    f.close();
  }
});
test('large item details with many creators fit without repeating the abstract', async () => {
  const f = libraryFixture();
  try {
    f.enable();
    const target = f.add(720);
    const abstract = 'A'.repeat(64000);
    const title = 'T'.repeat(768);
    target.title = title;
    target.fields.abstractNote = abstract;
    target.creators = Array.from({ length: 60 }, () => ({ creatorType: 'author', name: 'C'.repeat(2850) }));
    const query = { kind: 'detail', item: { libraryID: 1, key: target.key } } as const;
    const basic = await f.gateway.libraryRead.query('one', query, signal());
    const detail = await f.gateway.libraryRead.query('one', { ...query, editable: true }, signal());
    assert.ok(basic.data.state === 'present' && basic.data.row.type === 'item');
    assert.ok(detail.data.state === 'present' && detail.data.row.type === 'item' && detail.data.row.editable);
    const { editable, ...row } = detail.data.row;
    assert.deepEqual(row, basic.data.row);
    assert.equal(row.title.length, title.length);
    assert.equal(row.fields.abstractNote?.length, abstract.length);
    assert.equal(row.creators.length, 60);
    assert.ok(editable.reusedFields.includes('abstractNote'));
    assert.equal(Object.hasOwn(editable.fields, 'abstractNote'), false);
    assert.ok(new TextEncoder().encode(JSON.stringify(detail)).length < 256 * 1024);
  } finally {
    f.close();
  }
});

test('attachment listings need no body consent; notes and annotations use separate consent and correct parent identities', async () => {
  const f = libraryFixture();
  try {
    f.enable();
    const attachments = await f.gateway.libraryRead.query(
      'one',
      { kind: 'children', item: item(), content: 'attachments', limit: 2 },
      signal(),
    );
    assert.equal(attachments.data.state === 'page' && attachments.data.rows[0]?.type, 'attachment');
    assert.equal(f.calls.files, 0);
    for (const content of ['notes', 'annotations'] as const)
      await assert.rejects(
        f.gateway.libraryRead.query('one', { kind: 'children', item: item(), content, limit: 2 }, signal()),
        code('FORBIDDEN'),
      );
    await assert.rejects(
      f.gateway.libraryRead.query('one', { kind: 'text', item: item(10), mode: 'indexed' }, signal()),
      code('FORBIDDEN'),
    );
    assert.equal(f.calls.files, 0);
    f.enable({ ...f.scope, notes: true });
    const note = await f.gateway.libraryRead.query(
      'one',
      { kind: 'children', item: item(), content: 'notes', limit: 2 },
      signal(),
    );
    assert.equal(note.data.state === 'page' && note.data.rows[0]?.type, 'note');
    const standalone = await f.gateway.libraryRead.query(
      'one',
      { kind: 'items', libraryID: 1, itemType: 'note', limit: 5 },
      signal(),
    );
    assert.equal(standalone.data.state === 'page' && standalone.data.total, 2);
    const annotations = await f.gateway.libraryRead.query(
      'one',
      { kind: 'children', item: item(10), content: 'annotations', limit: 2 },
      signal(),
    );
    assert.equal(annotations.data.state === 'page' && annotations.data.rows[0]?.type, 'annotation');
    assert.equal(
      (await f.gateway.libraryRead.query('one', { kind: 'detail', item: item(12) }, signal())).data.state,
      'present',
    );
  } finally {
    f.close();
  }
});
test('collection hierarchy excludes trashed ancestors; collection filters and totals match', async () => {
  const f = libraryFixture();
  try {
    f.enable();
    f.collections.set(2, { id: 2, key: 'COLL0002', libraryID: 1, name: 'Deleted', deleted: true });
    f.collections.set(3, {
      id: 3,
      key: 'COLL0003',
      libraryID: 1,
      name: 'Child',
      parentID: 2,
      parentKey: 'COLL0002',
    });
    const page = await f.gateway.libraryRead.query(
      'one',
      { kind: 'collections', libraryID: 1, limit: 2 },
      signal(),
    );
    assert.equal(page.data.state === 'page' && page.data.total, 1);
    assert.equal(
      (
        await f.gateway.libraryRead.query(
          'one',
          { kind: 'items', libraryID: 1, collection: 'COLL0003', limit: 2 },
          signal(),
        )
      ).data.state,
      'page',
    );
  } finally {
    f.close();
  }
});
test('indexed text chunks preserve partial coverage, existing cache only, physical pages differ and printed labels stay unknown', async () => {
  const f = libraryFixture();
  try {
    f.enable({ ...f.scope, text: true });
    f.setFile('/generated/10.cache', 'a'.repeat(17000));
    f.z.Fulltext.getIndexedState = async () => 2;
    let cursor: string | undefined,
      text = '';
    do {
      const page = await f.gateway.libraryRead.query(
        'one',
        { kind: 'text', item: item(10), mode: 'indexed', ...(cursor ? { cursor } : {}) },
        signal(),
      );
      assert.equal(page.data.state, 'text');
      if (page.data.state !== 'text') throw Error();
      assert.equal(page.data.indexed, 'partial');
      text += page.data.text;
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(text, 'a'.repeat(17000));
    assert.equal(f.calls.pdf, 0);
    const first = await f.gateway.libraryRead.query(
        'one',
        { kind: 'text', item: item(10), mode: 'pdf-page', pageIndex: 0 },
        signal(),
      ),
      second = await f.gateway.libraryRead.query(
        'one',
        { kind: 'text', item: item(10), mode: 'pdf-page', pageIndex: 1 },
        signal(),
      );
    assert.notDeepEqual(first.data, second.data);
    assert.equal(first.data.state === 'text' && first.data.pageLabel, null);
    assert.deepEqual(
      (
        await f.gateway.libraryRead.query(
          'one',
          { kind: 'text', item: item(10), mode: 'pdf-page', pageIndex: 2 },
          signal(),
        )
      ).data,
      { state: 'unavailable', reason: 'page-out-of-range' },
    );
  } finally {
    f.close();
  }
});
test('missing/unindexed/unsupported/scanned/corrupt/encrypted PDF modes fail explicitly without fallback or download', async () => {
  const f = libraryFixture();
  try {
    f.enable({ ...f.scope, text: true });
    const read = () =>
      f.gateway.libraryRead.query(
        'one',
        { kind: 'text', item: item(10), mode: 'pdf-page', pageIndex: 0 },
        signal(),
      );
    for (const [name, reason] of [
      ['PasswordException', 'encrypted'],
      ['InvalidPDFException', 'corrupt'],
    ]) {
      f.z.PDFWorker.getFullText = async () => {
        throw Object.assign(new Error('secret path'), { name });
      };
      assert.deepEqual((await read()).data, { state: 'unavailable', reason });
    }
    f.z.PDFWorker.getFullText = async () => ({ text: '', totalPages: 1, extractedPages: 1 });
    assert.deepEqual((await read()).data, { state: 'unavailable', reason: 'empty-text' });
    f.z.PDFWorker.getFullText = async () => ({ text: 'wrong all pages', totalPages: 2, extractedPages: 2 });
    assert.deepEqual((await read()).data, { state: 'unavailable', reason: 'unsupported' });
    f.z.version = '10.0.6';
    const before = f.calls.pdf;
    assert.deepEqual((await read()).data, { state: 'unavailable', reason: 'unsupported' });
    assert.equal(f.calls.pdf, before);
    f.z.version = '10.0.7';
    f.z.Fulltext.getIndexedState = async () => 1;
    assert.deepEqual(
      (await f.gateway.libraryRead.query('one', { kind: 'text', item: item(10), mode: 'indexed' }, signal()))
        .data,
      { state: 'unavailable', reason: 'not-indexed' },
    );
    f.files.delete('/generated/10.pdf');
    assert.deepEqual((await read()).data, { state: 'unavailable', reason: 'missing-file' });
  } finally {
    f.close();
  }
});
test('oversized native files rejected before content/worker reads and external cache changes invalidate continuation', async () => {
  const f = libraryFixture();
  try {
    f.enable({ ...f.scope, text: true });
    f.setFile('/generated/10.pdf', 'tiny', 33 * 1024 * 1024);
    await assert.rejects(
      f.gateway.libraryRead.query(
        'one',
        { kind: 'text', item: item(10), mode: 'pdf-page', pageIndex: 0 },
        signal(),
      ),
      code('RESULT_TOO_LARGE'),
    );
    assert.equal(f.calls.pdf, 0);
    f.setFile('/generated/10.pdf', 'small');
    f.setFile('/generated/10.cache', 'a'.repeat(9000));
    const first = await f.gateway.libraryRead.query(
      'one',
      { kind: 'text', item: item(10), mode: 'indexed' },
      signal(),
    );
    assert.ok(first.nextCursor);
    f.setFile('/generated/10.cache', 'b'.repeat(9000));
    await assert.rejects(
      f.gateway.libraryRead.query(
        'one',
        { kind: 'text', item: item(10), mode: 'indexed', cursor: first.nextCursor },
        signal(),
      ),
      code('STATE_CHANGED'),
    );
    await assert.rejects(
      f.gateway.libraryRead.query(
        'one',
        { kind: 'text', item: item(10), mode: 'indexed', cursor: first.nextCursor },
        signal(),
      ),
      code('CURSOR_EXPIRED'),
    );
  } finally {
    f.close();
  }
});
test('cursor binds query/client/grant/data/policy; revoke and scope change cancel pending source work', async () => {
  const f = libraryFixture();
  try {
    f.enable();
    const page = await f.gateway.libraryRead.query(
      'one',
      { kind: 'items', libraryID: 1, limit: 2 },
      signal(),
    );
    assert.ok(page.nextCursor);
    for (const query of [
      { kind: 'items', libraryID: 1, limit: 3, cursor: page.nextCursor },
      { kind: 'collections', libraryID: 1, limit: 2, cursor: page.nextCursor },
    ] as const)
      await assert.rejects(f.gateway.libraryRead.query('one', query, signal()), code('CURSOR_EXPIRED'));
    f.notify();
    await assert.rejects(
      f.gateway.libraryRead.query(
        'one',
        { kind: 'items', libraryID: 1, limit: 2, cursor: page.nextCursor },
        signal(),
      ),
      code('CURSOR_EXPIRED'),
    );
    let release!: () => void;
    f.block(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const pending = f.gateway.libraryRead.query('one', { kind: 'detail', item: item() }, signal());
    await new Promise((resolve) => setImmediate(resolve));
    f.gateway.libraryRead.revoke('one');
    await assert.rejects(pending, code('FORBIDDEN'));
    release();
    f.block();
  } finally {
    f.close();
  }
});
test('strict queries and output reject identity injection, paths, invalid text modes and unauthorized projection', () => {
  assert.throws(
    () => libraryScope({ libraries: [1], notes: false, text: false, '': 'hidden' }),
    code('INVALID_INPUT'),
  );
  assert.throws(
    () =>
      projectLibraryResult(
        {
          state: 'present',
          row: {
            type: 'attachment',
            item: item(10),
            parent: item(),
            title: 'x',
            contentType: 'application/pdf',
            '': 'hidden',
          },
        },
        { kind: 'detail', item: item(10) },
        { libraries: [1], notes: false, text: false },
      ),
    code('INVALID_OUTPUT'),
  );
  for (const query of [
    { kind: 'items', libraryID: 1, limit: 2, authorized: true },
    { kind: 'text', item: item(10), mode: 'pdf-page' },
    { kind: 'text', item: item(10), mode: 'indexed', pageIndex: 0 },
    { kind: 'detail', item: { ...item(), path: '/secret' } },
  ])
    assert.throws(() => validateLibraryQuery(query), code('INVALID_INPUT'));
  assert.throws(
    () =>
      projectLibraryResult(
        {
          state: 'present',
          row: {
            type: 'attachment',
            item: item(10),
            parent: item(),
            title: 'x',
            contentType: 'application/pdf',
            path: '/secret',
          },
        },
        { kind: 'detail', item: item(10) },
        { libraries: [1], notes: false, text: false },
      ),
    code('INVALID_OUTPUT'),
  );
});
test('Version 1 default service/source off, persistent scope, no old approvals, no Tracker requirement or implicit group expansion', async () => {
  const f = hostFixture();
  try {
    await f.host.initialize();
    assert.equal(f.listening(), false);
    assert.deepEqual(f.host.backend.view().sources, []);
    assert.deepEqual(f.host.backend.libraryScope!().scope, { libraries: [1], notes: false, text: false });
    assert.equal(f.calls.content, 0);
    await f.host.backend.setServiceEnabled(true);
    await f.host.backend.setSources(['zotero-library']);
    await f.host.backend.openPairing();
    const request = await f.host.authority.request('Generated Library');
    assert.deepEqual(f.host.backend.confirmation()?.libraryScope?.libraries, [1]);
    await f.host.backend.approve(request.sessionId);
    const claim = await f.host.authority.claim(request.sessionId, request.sessionSecret);
    await f.host.authority.activate(claim.token);
    const read = (query: any) =>
      f.host.router.handle(
        {
          operation: 'bridge.call',
          instanceId: f.instanceId,
          bridgeVersion: 1,
          request: { operation: 'library.read', token: claim.token, query },
        },
        signal(),
      );
    assert.ok('data' in (await read({ kind: 'libraries', limit: 2 })));
    assert.equal(f.host.connector, undefined);
    await f.host.backend.setLibraryScope!({ libraries: [1, 2], notes: true, text: true });
    const page = await f.host.gateway.libraryRead.query(
      claim.clientId,
      { kind: 'libraries', limit: 5 },
      signal(),
    );
    assert.equal(page.data.state === 'page' && page.data.total, 1);
    await assert.rejects(
      f.host.gateway.libraryRead.query(
        claim.clientId,
        { kind: 'text', item: item(10), mode: 'indexed' },
        signal(),
      ),
      code('FORBIDDEN'),
    );
    assert.equal(validateLibraryPairingSnapshot(f.pairingStore.value, f.instanceId).schemaVersion, 1);
    const prior = { ...(f.pairingStore.value as any), schemaVersion: 4 };
    assert.throws(() => validateLibraryPairingSnapshot(prior, f.instanceId), /RE_PAIR_REQUIRED/);
    const old = new LibraryPairingAuthority(f.instanceId, pairingRuntime, memoryStore(prior), f.host.gateway);
    await assert.rejects(old.initialize());
    await old.close();
  } finally {
    await f.host.close();
  }
  assert.equal(f.listening(), false);
});
test('Library scope rejects the earlier version 1 format without saving', async () => {
  const f = hostFixture();
  const original = {
    schemaVersion: 1,
    instanceId: f.instanceId,
    scope: { libraries: [1], notes: false, text: false },
    identities: [f.source.identity(1)],
  };
  f.scopeStore.load = async () => original;
  try {
    await assert.rejects(f.host.initialize(), /RE_PAIR_REQUIRED/);
    assert.equal(f.scopeStore.value, undefined);
    assert.equal(f.listening(), false);
  } finally {
    await f.host.close();
  }
});

test('Library bridge refuses other protocols and checks capabilities/instance strictly', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.ok('identity' in checkLibraryBridgeIdentity(libraryBridgeIdentity(id), id));
  for (const patch of [
    { synthetic: true, bridgeVersion: 1, providerContractVersion: 2 },
    { synthetic: true, bridgeVersion: 2, providerContractVersion: 3 },
    { bridgeVersion: 3, providerContractVersion: 4 },
    { bridgeVersion: 4, providerContractVersion: 4 },
  ])
    assert.deepEqual(checkLibraryBridgeIdentity({ ...libraryBridgeIdentity(id), ...patch }, id), {
      error: 'INCOMPATIBLE_PROTOCOL',
    });
  assert.deepEqual(
    checkLibraryBridgeIdentity(libraryBridgeIdentity(id), '22222222-2222-4222-8222-222222222222'),
    { error: 'INSTANCE_MISMATCH' },
  );
  assert.deepEqual(checkLibraryBridgeIdentity({ ...libraryBridgeIdentity(id), capabilities: [] }, id), {
    error: 'UNSUPPORTED_CAPABILITY',
  });
});
test('real SDK exposes read-only Library and notebook tools without Tracker and rejects model-side authorization', async () => {
  const f = libraryFixture();
  f.enable();
  const server = createLibraryReadServer({
    read: (query, signal) => f.gateway.libraryRead.query('one', query, signal),
  });
  const client = new Client({ name: 'generated-library', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(a);
    await client.connect(b);
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map(({ name }) => name).sort(), [
      'library_children',
      'library_collections',
      'library_details',
      'library_items',
      'library_libraries',
      'library_text',
      'notebook_dictionary',
      'notebook_list',
      'notebook_queue',
      'notebook_validate',
    ]);
    assert.ok(tools.tools.every((tool) => tool.annotations?.readOnlyHint));
    const result = await client.callTool({ name: 'library_items', arguments: { libraryID: 1, limit: 2 } });
    assert.equal(result.isError, undefined);
    assert.ok(result.structuredContent);
    const detail = await client.callTool({
      name: 'library_details',
      arguments: { item: item(), editable: true },
    });
    assert.equal(detail.isError, undefined);
    assert.ok(JSON.stringify(detail.structuredContent).includes('"reusedFields"'));
    const invalidFlag = await client.callTool({
      name: 'library_details',
      arguments: { item: item(), editable: 'yes' },
    });
    assert.equal(invalidFlag.isError, true);
    const hidden = await client.callTool({
      name: 'library_text',
      arguments: { item: item(10), mode: 'indexed' },
    });
    assert.equal(hidden.isError, true);
    assert.equal(hidden.structuredContent, undefined);
    const injected = await client.callTool({
      name: 'library_items',
      arguments: { libraryID: 1, limit: 2, authorized: true },
    });
    assert.equal(injected.isError, true);
  } finally {
    await client.close();
    await server.close();
    f.close();
  }
});
test('restoring host preserves original per-client scope, keeps newly-added groups excluded, and rechecks durable service consent', async () => {
  const f = hostFixture();
  let restored: ReturnType<typeof createLibraryReadHost> | undefined;
  try {
    await f.host.initialize();
    await f.host.backend.setServiceEnabled(true);
    await f.host.backend.setSources(['zotero-library']);
    await f.host.backend.openPairing();
    const session = await f.host.authority.request('Generated restore client');
    await f.host.authority.approve(session.sessionId);
    const claim = await f.host.authority.claim(session.sessionId, session.sessionSecret);
    await f.host.authority.activate(claim.token);
    await f.host.backend.setLibraryScope!({ libraries: [1, 2], notes: true, text: true });
    const saved = structuredClone(f.pairingStore.value);
    await f.host.close();
    f.libraries.push({ libraryID: 3, name: 'New unapproved group', libraryType: 'group' });
    const { NativeLibraryReader } = await import('../shared/library-read-native.sys.mjs');
    const source = new NativeLibraryReader(f.z, f.io);
    restored = createLibraryReadHost({
      ...f,
      source,
      directory: () => source.directory(),
      pairingStore: f.pairingStore,
    });
    await restored.initialize();
    assert.equal(restored.authority.ownStatus(claim.token).state, 'active');
    assert.deepEqual(f.pairingStore.value, saved);
    const result = await restored.gateway.libraryRead.query(
      claim.clientId,
      { kind: 'libraries', limit: 5 },
      signal(),
    );
    assert.equal(result.data.state === 'page' && result.data.total, 1);
    assert.deepEqual(restored.backend.view().clients[0]?.libraryScope, {
      libraries: [1],
      notes: false,
      text: false,
    });
    await restored.backend.setServiceEnabled(false);
    await assert.rejects(
      restored.gateway.libraryRead.query(claim.clientId, { kind: 'libraries', limit: 5 }, signal()),
      code('FORBIDDEN'),
    );
  } finally {
    await restored?.close();
    await f.host.close();
  }
});
test('scope persistence failures restrict immediately and require reload, and unchanged query key order does not invalidate pagination', async () => {
  const f = hostFixture();
  try {
    await f.host.initialize();
    await f.host.backend.setServiceEnabled(true);
    await f.host.backend.setSources(['zotero-library']);
    f.scopeStore.save = async () => {
      throw Error('Generated save failure');
    };
    await assert.rejects(f.host.backend.setLibraryScope!({ libraries: [1, 2], notes: true, text: false }));
    assert.equal(f.host.backend.view().faulted, true);
    assert.equal(f.listening(), false);
    await assert.rejects(f.host.backend.resume());
  } finally {
    await f.host.close();
  }
  const g = libraryFixture();
  try {
    g.enable();
    const first = await g.gateway.libraryRead.query(
      'one',
      { limit: 2, libraryID: 1, kind: 'items' },
      signal(),
    );
    const second = await g.gateway.libraryRead.query(
      'one',
      { kind: 'items', libraryID: 1, limit: 2, cursor: first.nextCursor },
      signal(),
    );
    assert.equal(second.data.state, 'page');
    assert.equal(
      (
        await g.gateway.libraryRead.query(
          'one',
          { kind: 'detail', item: { key: item().key, libraryID: 1 } },
          signal(),
        )
      ).data.state,
      'present',
    );
  } finally {
    g.close();
  }
});
test('Library failure/disable does not grant or disable independent Tracker data, and a Tracker grant cannot enable Library', async () => {
  const f = libraryFixture(),
    stamp = { runtimeEpoch: 'a'.repeat(32), stateRevision: 1, monitoringRevision: 1, cacheRevision: 1 };
  let trackerCalls = 0;
  const api: TrackerReadAPI = {
    contract: 'tracker.read.api.v1',
    capabilities: trackerReadBinding.capabilities,
    runtimeEpoch: stamp.runtimeEpoch,
    disposed: false,
    stamp: () => stamp,
    onDispose: () => () => {},
    async read() {
      trackerCalls++;
      return { revision: stamp, monitoring: 'current', result: { rows: [], hasMore: false } };
    },
  };
  try {
    f.gateway.trackerRead.register(api, trackerReadBinding.owner, () => {});
    f.enable();
    await assert.rejects(
      f.gateway.trackerRead.query('one', { kind: 'records', limit: 2 }, signal()),
      code('FORBIDDEN'),
    );
    assert.equal(trackerCalls, 0);
    f.gateway.trackerRead.grant('one', trackerReadBinding);
    f.gateway.libraryRead.setPolicy(false, f.scope);
    assert.equal(
      (await f.gateway.trackerRead.query('one', { kind: 'records', limit: 2 }, signal())).data.kind,
      'records',
    );
    f.gateway.revokeClient('one');
    f.gateway.trackerRead.grant('one', trackerReadBinding);
    f.gateway.libraryRead.setPolicy(true, f.scope);
    await assert.rejects(
      f.gateway.libraryRead.query('one', { kind: 'libraries', limit: 2 }, signal()),
      code('FORBIDDEN'),
    );
    assert.equal(
      (await f.gateway.trackerRead.query('one', { kind: 'records', limit: 2 }, signal())).data.kind,
      'records',
    );
  } finally {
    f.close();
  }
});
test('timeout/cancel preserve the shared physical read slot until an uncooperative native task settles', async () => {
  for (const mode of ['timeout', 'scope', 'cancel'] as const) {
    const f = libraryFixture({ timeoutMs: 20, maxActive: 1 });
    let release!: () => void;
    try {
      f.enable();
      f.block(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const controller = new AbortController();
      const pending = f.gateway.libraryRead.query('one', { kind: 'detail', item: item() }, controller.signal);
      await new Promise((resolve) => setImmediate(resolve));
      if (mode === 'scope') f.gateway.libraryRead.setPolicy(false, f.scope);
      if (mode === 'cancel') controller.abort();
      await assert.rejects(
        pending,
        code(mode === 'timeout' ? 'TIMEOUT' : mode === 'scope' ? 'STATE_CHANGED' : 'CANCELLED'),
      );
      f.gateway.libraryRead.setPolicy(true, f.scope);
      await assert.rejects(
        f.gateway.libraryRead.query('one', { kind: 'detail', item: item(2) }, signal()),
        code('BUSY'),
      );
      f.block();
      release();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(
        (await f.gateway.libraryRead.query('one', { kind: 'detail', item: item(2) }, signal())).data.state,
        'present',
      );
    } finally {
      release?.();
      f.close();
    }
  }
});
test('native row budget rejects oversized output without returning a truncated success', async () => {
  const f = libraryFixture({ maxResultBytes: 500 });
  try {
    f.enable();
    await assert.rejects(
      f.gateway.libraryRead.query('one', { kind: 'detail', item: item() }, signal()),
      code('RESULT_TOO_LARGE'),
    );
  } finally {
    f.close();
  }
});
test('reused local library IDs cannot inherit old group consent, including restart, policy reselection and pending cursors', async () => {
  const f = hostFixture();
  let restored: ReturnType<typeof createLibraryReadHost> | undefined;
  try {
    await f.host.initialize();
    await f.host.backend.setServiceEnabled(true);
    await f.host.backend.setSources(['zotero-library']);
    await f.host.backend.setLibraryScope!({ libraries: [1, 2], notes: false, text: false });
    await f.host.backend.openPairing();
    const session = await f.host.authority.request('Old selected group');
    await f.host.authority.approve(session.sessionId);
    const claim = await f.host.authority.claim(session.sessionId, session.sessionSecret);
    await f.host.authority.activate(claim.token);
    const cursor = await f.host.gateway.libraryRead.query(
      claim.clientId,
      { kind: 'libraries', limit: 1 },
      signal(),
    );
    assert.ok(cursor.nextCursor);
    // Simulate the native MAX(libraryID)+1 allocator after deletion/restart.
    // No notifier event is needed for identity enforcement.
    f.libraries.find((library) => library.libraryID === 2)!.groupID = 201;
    assert.deepEqual(f.host.backend.libraryScope!().scope.libraries, [1]);
    await assert.rejects(
      f.host.gateway.libraryRead.query(
        claim.clientId,
        { kind: 'libraries', limit: 1, cursor: cursor.nextCursor },
        signal(),
      ),
      code('CURSOR_EXPIRED'),
    );
    await f.host.close();
    const { NativeLibraryReader } = await import('../shared/library-read-native.sys.mjs');
    const source = new NativeLibraryReader(f.z, f.io);
    restored = createLibraryReadHost({ ...f, source, directory: () => source.directory() });
    await restored.initialize();
    const read = () =>
      restored!.gateway.libraryRead.query(claim.clientId, { kind: 'libraries', limit: 5 }, signal());
    const old = await read();
    assert.equal(old.data.state === 'page' && old.data.total, 1);
    // Explicitly selecting the new group changes the source ceiling, never the
    // old client's stable group binding.
    await restored.backend.setLibraryScope!({ libraries: [1, 2], notes: false, text: false });
    const stillOld = await read();
    assert.equal(stillOld.data.state === 'page' && stillOld.data.total, 1);
    await restored.backend.openPairing();
    const fresh = await restored.authority.request('New selected group');
    await restored.authority.approve(fresh.sessionId);
    const newClaim = await restored.authority.claim(fresh.sessionId, fresh.sessionSecret);
    await restored.authority.activate(newClaim.token);
    const current = await restored.gateway.libraryRead.query(
      newClaim.clientId,
      { kind: 'libraries', limit: 5 },
      signal(),
    );
    assert.equal(current.data.state === 'page' && current.data.total, 2);
    const invalid = structuredClone(f.pairingStore.value) as any;
    delete invalid.clients[0].bindings[0].identities;
    assert.throws(() => validateLibraryPairingSnapshot(invalid, f.instanceId));
  } finally {
    await restored?.close();
    await f.host.close();
  }
});

test('source directory cap accepts 10000 IDs and refuses 10001 without projecting oversized content', async () => {
  const f = libraryFixture({ timeoutMs: 10000 });
  f.items.clear();
  for (let id = 1; id <= 10000; id++) f.add(id);
  f.enable();
  const page = await f.gateway.libraryRead.query('one', { kind: 'items', libraryID: 1, limit: 50 }, signal());
  assert.equal(page.data.state, 'page');
  if (page.data.state === 'page') {
    assert.equal(page.data.total, 10000);
    assert.equal(page.data.rows.length, 50);
  }
  f.add(10001);
  f.notify();
  await assert.rejects(
    f.gateway.libraryRead.query('one', { kind: 'items', libraryID: 1, limit: 50 }, signal()),
    /RESULT_TOO_LARGE/,
  );
  assert.equal(f.calls.files, 0);
  f.close();
});

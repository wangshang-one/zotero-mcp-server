import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { createLibraryReadServer } from '../src/library-read-mcp.js';
import { registerOperationTools } from '../src/note-mcp.js';
import { emptySections, result } from './notebook-fixture.js';

const stamp = { runtimeEpoch: 'd'.repeat(32), stateRevision: 1, monitoringRevision: 1, cacheRevision: 1 };
const trackerPage = () => ({
  schema: 'tracker.read.result.v1',
  requestId: randomUUID(),
  providerId: 'citation-tracker',
  capabilityId: 'tracker.records.read',
  revision: stamp,
  coverage: { basis: 'tracker-collected-records', completeNetwork: false, monitoring: 'current' },
  data: { kind: 'records', records: [], hasMore: false },
});

/** The product server: Library and Tracker tools plus note tools, with readers the test controls. */
async function connected(fault: { value: unknown }) {
  const answer = async () => {
    if (fault.value instanceof Error) throw fault.value;
    return fault.value;
  };
  const server = createLibraryReadServer({ read: answer }, { read: answer });
  registerOperationTools(server, answer);
  const client = new Client({ name: 'generated-boundary', version: '0.0.0' });
  const [host, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  await client.connect(remote);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    },
  };
}
const calls = [
  { name: 'library_libraries', arguments: { limit: 2 } },
  { name: 'tracker_records', arguments: { limit: 2 } },
  { name: 'library_result', arguments: { batchId: randomUUID() } },
];

test('tool failures carry only a reviewed code, never exception text, stack or content', async () => {
  const fault: { value: unknown } = { value: undefined },
    f = await connected(fault);
  try {
    for (const [error, expected] of [
      [new BridgeError('FORBIDDEN'), 'FORBIDDEN'],
      [new BridgeError('TIMEOUT'), 'TIMEOUT'],
      [new BridgeError('CONNECTION_CLOSED'), 'CONNECTION_CLOSED'],
      [new BridgeError('PRIVATE_TOKEN_OR_PATH'), 'INTERNAL_ERROR'],
      [new Error('private-marker C:\\Users\\secret'), 'INTERNAL_ERROR'],
    ] as const) {
      fault.value = error;
      for (const call of calls) {
        const result = await f.client.callTool(call);
        assert.equal(result.isError, true, call.name);
        assert.equal(result.structuredContent, undefined);
        assert.deepEqual(result.content, [{ type: 'text', text: expected }], call.name);
        assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TOKEN_OR_PATH|private-marker|secret|stack/);
      }
    }
    fault.value = new BridgeError('SOURCE_CORRUPT');
    assert.deepEqual((await f.client.callTool(calls[1]!)).content, [
      { type: 'text', text: 'SOURCE_CORRUPT' },
    ]);
    assert.deepEqual((await f.client.callTool(calls[0]!)).content, [
      { type: 'text', text: 'INTERNAL_ERROR' },
    ]);
  } finally {
    await f.close();
  }
});

test('malformed successful replies become INVALID_OUTPUT or INTERNAL_ERROR without leaking their content', async () => {
  const fault: { value: unknown } = { value: undefined },
    f = await connected(fault);
  try {
    for (const value of [
      { ...trackerPage(), privateMarker: 'must-not-leak' },
      { ...trackerPage(), data: { kind: 'records', records: [{ id: 'must-not-leak' }], hasMore: false } },
      { ...trackerPage(), data: { kind: 'detail', state: 'not-found' } },
      { ...trackerPage(), nextCursor: 'must-not-leak' },
    ]) {
      fault.value = value;
      const result = await f.client.callTool(calls[1]!);
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent, undefined);
      assert.deepEqual(result.content, [{ type: 'text', text: 'INVALID_OUTPUT' }]);
      assert.doesNotMatch(JSON.stringify(result), /must-not-leak/);
    }
    for (const value of [
      { privateMarker: 'must-not-leak' },
      { schema: 'library.read.result.v1', data: 'must-not-leak' },
    ]) {
      fault.value = value;
      for (const call of [calls[0]!, calls[2]!]) {
        const result = await f.client.callTool(call);
        assert.equal(result.isError, true, call.name);
        assert.equal(result.structuredContent, undefined);
        assert.doesNotMatch(JSON.stringify(result), /must-not-leak/);
      }
    }
    fault.value = trackerPage();
    assert.notEqual((await f.client.callTool(calls[1]!)).isError, true);
  } finally {
    await f.close();
  }
});

test('operation tools validate the discriminated batch and send only their fixed routes and fields', async () => {
  const target = { libraryID: 1, key: 'ABCDEFGH' };
  const batchId = randomUUID(),
    itemId = randomUUID();
  const item = { capability: 'note.create', parent: target, text: 'draft' };
  const collection = { libraryID: 1, key: 'COLL0001' };
  const duplicate = { libraryID: 1, key: 'DUPL0001' };
  const trash = { capability: 'item.trash', item: target };
  const deleteCollection = { capability: 'collection.delete', collection };
  const merge = { capability: 'item.merge', master: target, others: [duplicate] };
  const replace = { capability: 'note.replace', item: target, baseEtag: 'a'.repeat(64), text: 'replacement' };
  const metadata = {
    capability: 'metadata.edit',
    item: target,
    baseEtag: 'b'.repeat(64),
    fields: { title: 'New', extra: 'A\nB', DOI: null },
  };
  const identifier = {
    capability: 'item.add_by_identifier',
    library: 1,
    collection,
    identifier: { type: 'doi', value: 'https://doi.org/10.1234/Generated' },
  };
  const notebook = {
    capability: 'notebook.write',
    parent: target,
    sections: {},
    results: [result()],
    note: { item: { ...target, key: 'NOTE0001' }, baseEtag: 'c'.repeat(64) },
  };
  const myNotes = {
    capability: 'notebook.my-notes',
    parent: target,
    note: notebook.note,
    text: 'Personal note',
  };
  const changes = [
    item,
    { capability: 'note.append', item: target, baseEtag: 'a'.repeat(64), text: 'append' },
    replace,
    metadata,
    { ...metadata, fields: {}, creators: [] },
    {
      ...metadata,
      creators: [
        { creatorType: 'author', firstName: 'A', lastName: 'B' },
        { creatorType: 'editor', name: 'Group' },
      ],
    },
    { capability: 'item.tag.add', item: target, tag: ' project-a ' },
    { capability: 'item.tag.remove', item: target, tag: 'topic/name' },
    { capability: 'collection.item.add', collection, item: target },
    { capability: 'collection.item.remove', collection, item: target },
    { capability: 'collection.create', library: 1, name: 'Root collection' },
    { capability: 'collection.create', library: 1, parent: collection, name: 'Subcollection' },
    { capability: 'collection.rename', collection, name: 'Renamed' },
    identifier,
    { ...identifier, identifier: { type: 'isbn', value: '0-306-40615-2' } },
    notebook,
    myNotes,
    { ...myNotes, text: '', replace: true },
    trash,
    deleteCollection,
    merge,
  ];
  const outputs = [
    { capability: 'note.create', target },
    { capability: 'note.append', target },
    { capability: 'note.replace', target },
    { capability: 'metadata.edit', target, details: { fields: ['DOI', 'extra', 'title'], creators: false } },
    { capability: 'metadata.edit', target, details: { fields: [], creators: true } },
    { capability: 'metadata.edit', target, details: { fields: ['DOI', 'extra', 'title'], creators: true } },
    { capability: 'item.tag.add', target, details: { tag: 'project-a' } },
    { capability: 'item.tag.remove', target, details: { tag: 'topic/name' } },
    { capability: 'collection.item.add', target, details: { collection } },
    { capability: 'collection.item.remove', target, details: { collection } },
    {
      capability: 'collection.create',
      target: collection,
      details: { name: 'Root collection', parent: null },
    },
    {
      capability: 'collection.create',
      target: collection,
      details: { name: 'Subcollection', parent: collection },
    },
    { capability: 'collection.rename', target: collection, details: { name: 'Renamed' } },
    {
      capability: identifier.capability,
      target,
      details: { identifier: { type: 'doi', value: '10.1234/generated' }, duplicateKey: null },
    },
    {
      capability: identifier.capability,
      target: null,
      state: 'failed',
      failureCode: 'DUPLICATE',
      details: { identifier: { type: 'isbn', value: '9780306406157' }, duplicateKey: target.key },
    },
    { capability: notebook.capability, target },
    { capability: myNotes.capability, target: notebook.note.item, tier: 2 },
    { capability: myNotes.capability, target: notebook.note.item, tier: 2 },
    { capability: trash.capability, target, tier: 2, details: { trash: true } },
    {
      capability: deleteCollection.capability,
      target: collection,
      tier: 2,
      details: { itemCount: 1, subcollectionCount: 2 },
    },
    { capability: merge.capability, target, tier: 2, details: { others: [duplicate] } },
  ];
  const batch = {
    schema: 'library.operation.batch.v1',
    approval: null,
    batchId,
    state: 'pending',
    capabilities: [...new Set(outputs.map((row) => row.capability))],
    createdAt: 1,
    expiresAt: 1_800_001,
    finishedAt: null,
    retryAllowed: false,
    items: outputs.map((row, index) => ({
      itemId: index === 0 ? itemId : randomUUID(),
      tier: 1,
      state: 'pending',
      undoState: 'unavailable',
      failureCode: null,
      reverses: null,
      ...row,
    })),
  };
  const list = { schema: 'library.operation.list.v1', batches: [] };
  const seen: unknown[] = [];
  const server = createLibraryReadServer({ read: async () => ({}) }, { read: async () => ({}) });
  registerOperationTools(server, async (operation, fields) => {
    seen.push([operation, fields]);
    return operation === 'operation.list' ? list : batch;
  });
  const client = new Client({ name: 'generated-operations', version: '0.0.0' });
  const [host, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  await client.connect(remote);
  try {
    for (const [name, args, expected] of [
      ['library_prepare', { items: changes }, batch],
      ['library_result', { batchId }, batch],
      ['library_undo', { itemIds: [itemId] }, batch],
      ['library_operations', {}, list],
    ] as const) {
      const response = await client.callTool({ name, arguments: args });
      assert.deepEqual(response.structuredContent, expected, name);
    }
    assert.deepEqual(seen, [
      ['operation.prepare', { items: changes }],
      ['operation.result', { batchId }],
      ['operation.undo', { selection: { itemIds: [itemId] } }],
      ['operation.list', { limit: 20 }],
    ]);
    for (const [name, args] of [
      ['library_prepare', { items: [{ capability: 'trash.empty' }] }],
      ['library_prepare', { items: [{ capability: 'item.delete-permanently', item: target }] }],
      ['library_prepare', { items: [{ ...trash, recursive: true }] }],
      ['library_prepare', { items: [{ ...deleteCollection, deleteItems: true }] }],
      ['library_prepare', { items: [{ ...merge, others: [] }] }],
      ['library_prepare', { items: [{ ...merge, others: Array.from({ length: 10 }, () => duplicate) }] }],
      ['library_prepare', { items: [{ ...merge, others: [target] }] }],
      ['library_prepare', { items: [{ ...merge, others: [duplicate, duplicate] }] }],
      ['library_prepare', { items: [{ ...merge, others: [{ ...duplicate, libraryID: 2 }] }] }],
      ['library_prepare', { items: [{ ...merge, chosenFields: { title: 'untrusted' } }] }],
      ['library_prepare', { items: [{ capability: 'metadata.edit' }] }],
      ['library_prepare', { items: [{ ...notebook, html: '<table></table>' }] }],
      ['library_prepare', { items: [{ ...notebook, myNotes: 'Personal note' }] }],
      ['library_prepare', { items: [{ ...notebook, sections: { myNotes: ['Personal note'] } }] }],
      ['library_prepare', { items: [{ ...myNotes, results: notebook.results }] }],
      ['library_prepare', { items: [{ ...myNotes, text: '' }] }],
      ['library_prepare', { items: [{ ...myNotes, note: undefined }] }],
      ['library_prepare', { items: [{ ...notebook, tags: ['notebook/reviewed'] }] }],
      ['library_prepare', { items: [{ ...notebook, note: { ...notebook.note, baseEtag: 'bad' } }] }],
      ['library_prepare', { items: [{ ...notebook, results: [{ ...result(), html: 'private' }] }] }],
      [
        'library_prepare',
        { items: [{ ...notebook, results: [{ id: 'R1', fields: { power: { value: 1, unit: 'W' } } }] }] },
      ],
      [
        'library_prepare',
        { items: [{ ...notebook, results: [{ id: 'R1', fields: JSON.parse('{"__proto__":"x"}') }] }] },
      ],
      ['library_prepare', { items: [{ ...identifier, saveAttachments: true }] }],
      [
        'library_prepare',
        { items: [{ ...identifier, identifier: { ...identifier.identifier, host: 'x' } }] },
      ],
      [
        'library_prepare',
        { items: [{ ...identifier, identifier: { type: 'url', value: 'https://example.invalid/' } }] },
      ],
      [
        'library_prepare',
        { items: [{ ...identifier, identifier: { type: 'isbn', value: '9780306406158' } }] },
      ],
      ['library_prepare', { items: Array.from({ length: 11 }, () => identifier) }],
      ['library_prepare', { items: [{ ...replace, baseEtag: 'stale' }] }],
      ['library_prepare', { items: [{ ...replace, text: '\0' }] }],
      ['library_prepare', { items: [{ ...replace, parent: target }] }],
      ['library_prepare', { items: [{ ...metadata, baseEtag: 'bad' }] }],
      ['library_prepare', { items: [{ ...metadata, fields: {} }] }],
      ['library_prepare', { items: [{ ...metadata, fields: { dateModified: 'x' } }] }],
      ['library_prepare', { items: [{ ...metadata, fields: { title: 1 } }] }],
      [
        'library_prepare',
        { items: [{ ...metadata, fields: JSON.parse('{"title":"New","__proto__":"x"}') }] },
      ],
      ['library_prepare', { items: [{ ...metadata, fields: { title: 'A\nB' } }] }],
      ['library_prepare', { items: [{ ...metadata, fields: { extra: 'A\u2060B' } }] }],
      ['library_prepare', { items: [{ ...metadata, fields: { title: 'é'.repeat(32769) } }] }],
      ['library_prepare', { items: [{ ...metadata, text: 'unexpected' }] }],
      ['library_prepare', { items: [{ ...metadata, creators: null }] }],
      ['library_prepare', { items: [{ ...metadata, creators: [{ creatorType: 'author', lastName: 'B' }] }] }],
      [
        'library_prepare',
        {
          items: [
            { ...metadata, creators: [{ creatorType: 'author', name: 'A', firstName: 'A', lastName: 'B' }] },
          ],
        },
      ],
      [
        'library_prepare',
        { items: [{ ...metadata, creators: [{ creatorType: 'author', name: 'A', fieldMode: 1 }] }] },
      ],
      [
        'library_prepare',
        {
          items: [
            {
              ...metadata,
              creators: Array.from({ length: 101 }, () => ({ creatorType: 'author', name: 'A' })),
            },
          ],
        },
      ],
      ['library_prepare', { items: [{ ...item, token: 'not-an-argument' }] }],
      ['library_prepare', { items: [{ ...item, baseEtag: 'a'.repeat(64) }] }],
      ['library_prepare', { items: [{ capability: 'item.tag.add', item: target, tag: ' ' }] }],
      ['library_prepare', { items: [{ capability: 'item.tag.remove', item: target, tag: 'x'.repeat(256) }] }],
      ['library_prepare', { items: [{ capability: 'item.tag.add', item: target, tag: '\tnotebook' }] }],
      ['library_prepare', { items: [{ capability: 'item.tag.add', item: target, tag: 'notebook\u202E' }] }],
      ['library_prepare', { items: [{ capability: 'collection.create', library: 1, name: 'A\u2060B' }] }],
      [
        'library_prepare',
        { items: [{ capability: 'item.tag.remove', item: target, tag: 'notebook', type: 0 }] },
      ],
      ['library_prepare', { items: [{ capability: 'collection.item.add', item: target }] }],
      [
        'library_prepare',
        {
          items: [{ capability: 'collection.item.remove', collection, item: { ...target, path: 'private' } }],
        },
      ],
      ['library_prepare', { items: [{ capability: 'collection.create', library: 0, name: 'Root' }] }],
      ['library_prepare', { items: [{ capability: 'collection.create', library: target, name: 'Root' }] }],
      [
        'library_prepare',
        { items: [{ capability: 'collection.create', library: 1, parent: null, name: 'Root' }] },
      ],
      [
        'library_prepare',
        { items: [{ capability: 'collection.rename', collection: 'COLL0001', name: 'Renamed' }] },
      ],
      [
        'library_prepare',
        { items: [{ capability: 'collection.rename', collection, parent: collection, name: 'Renamed' }] },
      ],
      ['library_undo', { batchId, itemIds: [itemId] }],
      ['library_undo', { itemIds: [itemId, itemId] }],
    ] as const)
      assert.equal((await client.callTool({ name, arguments: args })).isError, true, name);
    assert.equal(seen.length, 4);
  } finally {
    await client.close();
    await server.close();
  }
});

test('notebook read tools map strict model arguments and project typed responses', async () => {
  const seen: unknown[] = [];
  const parent = { libraryID: 1, key: 'ABCDEFGH' };
  const note = { libraryID: 1, key: 'NOTE0001' };
  const powerResult = { ...result(), numberCells: { power: { text: '12500mW', baseValue: 12.5 } } };
  const envelope = {
    schema: 'library.read.result.v1',
    requestId: randomUUID(),
    instanceId: randomUUID(),
    providerId: 'zotero-library',
    revision: 1,
    coverage: { basis: 'authorized-local-library', network: false },
  };
  const queuePage = {
    state: 'page',
    total: 1,
    hasMore: false,
    rows: [{ type: 'notebook-queue', item: parent }],
  };
  const outputs = [
    {
      state: 'notebook-dictionary',
      libraryID: 1,
      notes: [],
      definitions: [],
      issues: [{ code: 'missing-dictionary' }],
    },
    {
      state: 'page',
      total: 1,
      hasMore: false,
      rows: [
        {
          type: 'notebook',
          item: parent,
          note,
          etag: 'a'.repeat(64),
          marker: null,
          status: 'unreviewed',
          sections: emptySections,
          results: [powerResult],
          issues: [],
        },
      ],
    },
    queuePage,
    queuePage,
    queuePage,
    { state: 'notebook-validation', issues: [], results: [powerResult] },
    { state: 'notebook-validation', issues: [], results: [powerResult] },
    { state: 'notebook-validation', issues: [{ code: 'unknown-field', leaked: 'private' }] },
    {
      state: 'notebook-validation',
      issues: [],
      results: [{ ...powerResult, numberCells: { power: { text: '12500mW', baseValue: 12500 } } }],
    },
    queuePage,
  ];
  const server = createLibraryReadServer({
    async read(query) {
      seen.push(query);
      return { ...envelope, data: outputs[seen.length - 1] };
    },
  });
  const client = new Client({ name: 'generated-notebook', version: '0.0.0' });
  const [host, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  await client.connect(remote);
  try {
    for (const [index, [name, args]] of (
      [
        ['notebook_dictionary', { libraryID: 1 }],
        ['notebook_list', { category: 'performance', collection: parent }],
        ['notebook_queue', { collection: parent }],
        ['notebook_queue', { items: [parent] }],
        ['notebook_queue', { collection: parent, items: [parent, parent] }],
        ['notebook_validate', { note }],
        ['notebook_validate', { libraryID: 1, results: [result()], sections: {} }],
      ] as const
    ).entries()) {
      const response = await client.callTool({ name, arguments: args });
      assert.deepEqual(response.structuredContent, { ...envelope, data: outputs[index] }, name);
    }
    for (const _ of [0, 1]) {
      const badOutput = await client.callTool({ name: 'notebook_validate', arguments: { note } });
      assert.deepEqual(badOutput.content, [{ type: 'text', text: 'INVALID_OUTPUT' }]);
    }
    const unselected = await client.callTool({ name: 'notebook_queue', arguments: { items: [note] } });
    assert.deepEqual(unselected.content, [{ type: 'text', text: 'INVALID_OUTPUT' }]);
    for (const [name, args] of [
      ['notebook_dictionary', { libraryID: 1, libraries: [1] }],
      ['notebook_list', { category: 'performance', collection: 'ABCDEFGH' }],
      ['notebook_list', { category: '', limit: 51 }],
      ['notebook_queue', {}],
      ['notebook_queue', { items: [] }],
      ['notebook_queue', { items: [parent.key] }],
      ['notebook_validate', { note, libraryID: 1, results: [result()], sections: {} }],
      ['notebook_validate', { libraryID: 1, results: [powerResult], sections: {} }],
      ['notebook_validate', { libraryID: 1, html: '<table></table>' }],
      ['notebook_validate', { note: { ...note, path: 'private' } }],
    ] as const) {
      const response = await client.callTool({ name, arguments: args }).catch(() => ({ isError: true }));
      assert.equal(response.isError, true, name);
    }
    assert.deepEqual(seen, [
      { kind: 'notebook-dictionary', libraryID: 1 },
      { kind: 'notebook-list', category: 'performance', collection: parent, limit: 50 },
      { kind: 'notebook-queue', collection: parent, limit: 50 },
      { kind: 'notebook-queue', items: [parent], limit: 50 },
      { kind: 'notebook-queue', collection: parent, items: [parent, parent], limit: 50 },
      { kind: 'notebook-validate', item: note },
      { kind: 'notebook-validate', libraryID: 1, results: [result()], sections: {} },
      { kind: 'notebook-validate', item: note },
      { kind: 'notebook-validate', item: note },
      { kind: 'notebook-queue', items: [note], limit: 50 },
    ]);
  } finally {
    await client.close();
    await server.close();
  }
});

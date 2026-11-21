import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { createLibraryReadServer } from '../src/library-read-mcp.js';
import { registerOperationTools } from '../src/note-mcp.js';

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
  const batch = {
    schema: 'library.operation.batch.v1',
    approval: null,
    batchId,
    state: 'pending',
    capabilities: ['note.create'],
    createdAt: 1,
    expiresAt: 1_800_001,
    finishedAt: null,
    retryAllowed: false,
    items: [
      {
        itemId,
        capability: 'note.create',
        tier: 1,
        target,
        state: 'pending',
        undoState: 'unavailable',
        failureCode: null,
        reverses: null,
      },
    ],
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
      [
        'library_prepare',
        {
          items: [
            item,
            { capability: 'note.append', item: target, baseEtag: 'a'.repeat(64), text: 'append' },
          ],
        },
        batch,
      ],
      ['library_result', { batchId }, batch],
      ['library_undo', { itemIds: [itemId] }, batch],
      ['library_operations', {}, list],
    ] as const) {
      const response = await client.callTool({ name, arguments: args });
      assert.deepEqual(response.structuredContent, expected, name);
    }
    assert.deepEqual(seen, [
      [
        'operation.prepare',
        {
          items: [
            item,
            { capability: 'note.append', item: target, baseEtag: 'a'.repeat(64), text: 'append' },
          ],
        },
      ],
      ['operation.result', { batchId }],
      ['operation.undo', { selection: { itemIds: [itemId] } }],
      ['operation.list', { limit: 20 }],
    ]);
    for (const [name, args] of [
      ['library_prepare', { items: [{ capability: 'trash.empty' }] }],
      ['library_prepare', { items: [{ capability: 'metadata.edit' }] }],
      ['library_prepare', { items: [{ ...item, token: 'not-an-argument' }] }],
      ['library_prepare', { items: [{ ...item, baseEtag: 'a'.repeat(64) }] }],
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

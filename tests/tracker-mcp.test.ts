import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createSyntheticServer } from '../src/synthetic-mcp.js';
import { trackerGatewayFixture } from './tracker-gateway-fixture.js';
import { BridgeError } from '../src/gateway.js';
import { validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';

async function connected(server: ReturnType<typeof createSyntheticServer>) {
  const client = new Client({ name: 'tracker-generated-contract', version: '0.0.0' });
  const [host, remote] = InMemoryTransport.createLinkedPair(); await server.connect(host); await client.connect(remote);
  return { client, async close() { await client.close(); await server.close(); } };
}
test('existing MCP entry exposes no Tracker tool unless a trusted reader is explicitly supplied', async () => {
  const f = await trackerGatewayFixture();
  const c = await connected(createSyntheticServer({ read: async () => ({}) }));
  try { assert.deepEqual((await c.client.listTools()).tools.map(tool => tool.name), ['synthetic_zotero_read']); }
  finally { await c.close(); f.close(); }
});

test('actual MCP independently grants Tracker, exposes reviewed schemas and pages opaque cursors across seven generated records', async () => {
  const f = await trackerGatewayFixture(); f.gateway.grant('one', ['synthetic.alpha']);
  const c = await connected(createSyntheticServer({ read: (source, signal, limit, cursor) => f.gateway.query('one', source, limit, cursor, signal) },
    { read: (signal, limit, cursor) => f.gateway.tracker.query('one', limit, cursor, signal) }));
  try {
    const tool = (await c.client.listTools()).tools.find(tool => tool.name === 'tracker_records')!; assert.ok(tool);
    assert.deepEqual(Object.keys(tool.inputSchema.properties!).sort(), ['cursor','limit']);
    const outputProperties = tool.outputSchema?.properties as Record<string, { const?: string }> | undefined;
    assert.equal(outputProperties?.providerId?.const, 'citation-tracker');
    const denied = await c.client.callTool({ name: 'tracker_records', arguments: { limit: 2 } });
    assert.equal(denied.isError, true); assert.deepEqual(denied.content, [{ type: 'text', text: 'FORBIDDEN' }]); assert.equal(f.calls.rows, 0);
    f.approve(); const records = []; let cursor: string | undefined;
    do {
      const result = await c.client.callTool({ name: 'tracker_records', arguments: { limit: 2, ...(cursor ? { cursor } : {}) } });
      assert.notEqual(result.isError, true); const page = validateTrackerPage(result.structuredContent, 2);
      assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(page) }]); records.push(...page.data); cursor = page.nextCursor;
    } while (cursor);
    assert.equal(records.length, 7); assert.equal(new Set(records.map(row => row.id)).size, 7);
    for (const argument of [{ clientId: 'other' }, { provider: 'synthetic.alpha' }, { authorized: true }, { limit: 51 }, { cursor: '' }]) {
      const rows: number = f.calls.rows;
      const result = await c.client.callTool({ name: 'tracker_records', arguments: { limit: 2, ...argument } });
      assert.equal(result.isError, true); assert.equal(f.calls.rows, rows);
    }
    const old = await c.client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'citation-tracker', limit: 2 } });
    assert.equal(old.isError, true);
    f.gateway.tracker.revoke('one');
    const revoked = await c.client.callTool({ name: 'tracker_records', arguments: {} }); assert.equal(revoked.isError, true);
    assert.deepEqual(revoked.content, [{ type: 'text', text: 'FORBIDDEN' }]); assert.equal(revoked.structuredContent, undefined);
    assert.notEqual((await c.client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } })).isError, true);
  } finally { await c.close(); f.close(); }
});

test('actual Tracker MCP failures expose only reviewed fixed codes and reject malformed successful output', async () => {
  let error: unknown = new Error('private-marker'); let malformed = false;
  const c = await connected(createSyntheticServer({ read: async () => ({}) }, { async read() { if (malformed) return { data: [] }; throw error; } }));
  try {
    for (const [fault, expected] of [[new BridgeError('SOURCE_CORRUPT'), 'SOURCE_CORRUPT'], [new BridgeError('SOURCE_RECOVERY_REQUIRED'), 'SOURCE_RECOVERY_REQUIRED'],
      [new BridgeError('TIMEOUT'), 'TIMEOUT'], [new BridgeError('BUSY'), 'BUSY'], [new BridgeError('PRIVATE_SECRET'), 'INTERNAL_ERROR'],
      [new Error('private-marker'), 'INTERNAL_ERROR']] as const) {
      error = fault; const result = await c.client.callTool({ name: 'tracker_records', arguments: { limit: 2 } });
      assert.equal(result.isError, true); assert.equal(result.structuredContent, undefined);
      assert.deepEqual(result.content, [{ type: 'text', text: expected }]); assert.doesNotMatch(JSON.stringify(result), /private-marker|PRIVATE_SECRET|stack/);
    }
    malformed = true; const result = await c.client.callTool({ name: 'tracker_records', arguments: {} });
    assert.equal(result.isError, true); assert.deepEqual(result.content, [{ type: 'text', text: 'INVALID_OUTPUT' }]);
  } finally { await c.close(); }
});

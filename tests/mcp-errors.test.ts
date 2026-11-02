import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createSyntheticServer } from '../src/synthetic-mcp.js';
import { PairingError } from '../src/pairing.js';
import { BridgeError } from '../src/gateway.js';

test('actual MCP tool errors preserve safe codes and never become empty success or leak unknown exceptions', async () => {
  let fault: Error = new Error('private-marker');
  const server = createSyntheticServer({ read: async () => { throw fault; } });
  const client = new Client({ name: 'synthetic-error-regression', version: '0.0.0' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport); await client.connect(clientTransport);
    for (const [error, expected] of [
      [new BridgeError('FORBIDDEN'), 'FORBIDDEN'], [new BridgeError('TIMEOUT'), 'TIMEOUT'],
      [new PairingError('UNSUPPORTED_CAPABILITY'), 'UNSUPPORTED_CAPABILITY'], [new PairingError('REMOTE_ERROR'), 'REMOTE_ERROR'],
      [new PairingError('PRIVATE_TOKEN_OR_PATH'), 'INTERNAL_ERROR'], [new BridgeError('PRIVATE_TOKEN_OR_PATH'), 'INTERNAL_ERROR'],
      [new Error('private-marker'), 'INTERNAL_ERROR']
    ] as const) {
      fault = error;
      const result = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha', limit: 1 } });
      assert.equal(result.isError, true); assert.equal(result.structuredContent, undefined);
      assert.deepEqual(result.content, [{ type: 'text', text: expected }]);
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TOKEN_OR_PATH|private-marker|stack/);
    }
  } finally { await client.close(); await server.close(); }
});

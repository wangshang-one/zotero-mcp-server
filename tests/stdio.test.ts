import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { syntheticPageSchema } from '../src/page-schema.js';

test('real stdio child discovers tool, pages synthetic records and rejects unauthorized source', { timeout: 15000 }, async () => {
  const client = new Client({ name: 'prototype-test', version: '0.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../src/main.js', import.meta.url)), '--synthetic'], stderr: 'pipe' });
  let stderr = ''; transport.stderr?.on('data', chunk => { stderr += String(chunk); });
  try {
    await client.connect(transport);
    const list = await client.listTools(); assert.equal(list.tools[0]?.name, 'synthetic_read');
    const result = await client.callTool({ name: 'synthetic_read', arguments: { provider: 'synthetic.alpha', limit: 2 } });
    assert.notEqual(result.isError, true);
    const page = syntheticPageSchema('synthetic.alpha', 2).parse(result.structuredContent);
    assert.equal(page.data.length, 2); assert.equal(page.synthetic, true); assert.ok(page.nextCursor);
    const denied = await client.callTool({ name: 'synthetic_read', arguments: { provider: 'synthetic.beta' } });
    assert.equal(denied.isError, true); assert.match(JSON.stringify(denied.content), /FORBIDDEN/);
    assert.equal(stderr, '');
  } finally { await client.close(); await transport.close(); }
});

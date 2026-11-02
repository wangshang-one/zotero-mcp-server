import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { BridgeError } from './gateway.js';
import { syntheticGateway } from './synthetic.js';
import { supportedNodeVersion, runtimeRequirement } from './runtime.js';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';

if (!supportedNodeVersion(process.versions.node)) {
  process.stderr.write(runtimeRequirement); process.exitCode = 2;
} else if (process.argv.slice(2).join(' ') !== '--synthetic') {
  process.stderr.write('Only --synthetic mode is implemented. No Zotero connection is available.\n');
  process.exitCode = 2;
} else {
  const gateway = syntheticGateway();
  const handle = serveStdio(() => {
    const server = new McpServer({ name: 'zotero-bridge-synthetic', version: '0.0.0' });
    server.registerTool('synthetic_read', {
      description: 'Read generated test records only. No Zotero or Tracker data is connected.',
      inputSchema: z.object({ provider: z.enum(['synthetic.alpha', 'synthetic.beta']),
        limit: z.number().int().min(1).max(200).default(50), cursor: z.string().max(100).optional() }).strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }, async ({ provider, limit, cursor }, context) => {
      try {
        const result = await gateway.query('synthetic-client', provider, limit, cursor, context.mcpReq.signal);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        const code = publicErrorCode(error instanceof BridgeError ? error.code : undefined);
        return { isError: true, content: [{ type: 'text', text: code }] };
      }
    });
    return server;
  }, { onerror: () => { process.stderr.write('MCP transport error\n'); } });
  process.once('SIGTERM', () => { void handle.close(); });
  process.once('SIGINT', () => { void handle.close(); });
}

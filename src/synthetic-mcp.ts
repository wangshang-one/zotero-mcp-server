import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { BridgeError } from './gateway.js';
import { PairingError } from './pairing.js';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { registerTrackerRecordsTool, type TrackerMCPReader } from './tracker-mcp.js';

type Reader = { read(source: 'synthetic.alpha' | 'synthetic.beta', signal: AbortSignal, limit?: number, cursor?: string): Promise<object> };
export function createSyntheticServer(reader: Reader, tracker?: TrackerMCPReader) {
  const server = new McpServer({ name: 'zotero-mcp-synthetic-profile', version: '0.0.0' });
  server.registerTool('synthetic_zotero_read', {
    description: 'Read generated records from an explicitly paired synthetic Zotero profile. No real library data.',
    inputSchema: z.object({ provider: z.enum(['synthetic.alpha','synthetic.beta']), limit: z.number().int().min(1).max(200).default(50), cursor: z.string().max(100).optional() }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  }, async ({ provider, limit, cursor }, context) => {
    try {
      const result = await reader.read(provider, context.mcpReq.signal, limit, cursor);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: publicErrorCode(error instanceof BridgeError || error instanceof PairingError ? error.code : undefined) }] };
    }
  });
  if (tracker) registerTrackerRecordsTool(server, tracker);
  return server;
}

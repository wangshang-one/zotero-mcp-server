import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { ProbeClient } from './probe-client.js';
import { BridgeError } from './gateway.js';
import { SocketProbeClient } from './socket-probe-client.js';
import { installProbeDiagnostics } from './probe-diagnostics.js';
import { supportedNodeVersion, runtimeRequirement } from './runtime.js';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';

if (process.send && process.argv[3] === '--lifecycle-diagnostics') installProbeDiagnostics();

// Test runner passes bootstrap material on a private inherited IPC channel,
// never through MCP arguments, shell arguments, environment variables or files.
if (!supportedNodeVersion(process.versions.node)) {
  process.stderr.write(runtimeRequirement); process.exitCode = 2;
  if (process.connected) process.disconnect();
} else if (!process.send || process.argv[2] !== '--synthetic-probe') {
  process.stderr.write('Synthetic probe requires its isolated test runner.\n');
  process.exitCode = 2;
} else {
  const deadline = setTimeout(() => { process.disconnect(); process.exitCode = 2; }, 5000);
  process.once('message', (message: unknown) => {
    clearTimeout(deadline);
    try {
      const config = z.object({ port: z.number().int(), token: z.string(), transport: z.literal('bounded-socket').optional() }).strict().parse(message);
      const bridge = config.transport ? new SocketProbeClient(config.port, config.token) : new ProbeClient(config.port, config.token);
      process.disconnect();
      serveStdio(() => {
        const server = new McpServer({ name: 'zotero-listener-probe', version: '0.0.0' });
        server.registerTool('synthetic_zotero_read', {
          description: 'Read fixed synthetic records from the isolated Zotero probe, never real library data.',
          inputSchema: z.object({ provider: z.enum(['synthetic.alpha', 'synthetic.beta']),
            limit: z.number().int().min(1).max(200).default(50), cursor: z.string().max(100).optional() }).strict(),
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        }, async ({ provider, limit, cursor }, context) => {
          try {
            if (!(bridge instanceof SocketProbeClient) && (limit !== 50 || cursor)) throw new BridgeError('UNSUPPORTED');
            const result = bridge instanceof SocketProbeClient ? await bridge.read(provider, context.mcpReq.signal, limit, cursor) :
              await bridge.read(provider, context.mcpReq.signal);
            return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
          } catch (error) {
            return { isError: true, content: [{ type: 'text', text: publicErrorCode(error instanceof BridgeError ? error.code : undefined) }] };
          }
        });
        return server;
      }, { onerror: () => { process.stderr.write('Probe protocol failure\n'); } });
    } catch { process.stderr.write('Invalid probe bootstrap\n'); if (process.connected) process.disconnect(); process.exitCode = 2; }
  });
}

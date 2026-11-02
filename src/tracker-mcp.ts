import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { trackerErrorCodes } from '../shared/tracker-records-gateway.sys.mjs';
import { validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';

export type TrackerMCPReader = { read(signal: AbortSignal, limit: number, cursor?: string): Promise<unknown> };
const trackerMCPErrorCodes = new Set([...trackerErrorCodes, 'UNAUTHENTICATED','NOT_ACTIVE','SERVICE_UNAVAILABLE',
  'STATE_STORE_UNAVAILABLE','INCOMPATIBLE_PROTOCOL','INSTANCE_MISMATCH','UNSUPPORTED_CAPABILITY','INVALID_RESPONSE',
  'REMOTE_ERROR','BRIDGE_UNAVAILABLE','CONNECTION_CLOSED']);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const instant = z.string().datetime({ precision: 3 });
const item = z.object({ libraryID: count.min(1), key: z.string().regex(/^[A-Z0-9]{8}$/) }).strict();
const history = z.discriminatedUnion('state', [z.object({ state: z.literal('uninitialized') }).strict(),
  z.object({ state: z.literal('ready'), knownCitations: count, unreadCitations: count, reportedTotal: count.nullable(), initializedAt: instant, lastCheckedAt: instant }).strict()]);
export const trackerRevisionSchema = z.object({ runtimeEpoch: z.string().regex(/^[a-f0-9]{32}$/), stateRevision: count, monitoringRevision: count, cacheRevision: count }).strict();
export const trackerRecordSchema = z.object({ id: z.string().max(64), item, seedWorkId: z.string().regex(/^W[1-9]\d{0,19}$/).nullable(),
  monitoring: z.enum(['none','direct','collection','both','unknown']), history,
  metadata: z.object({ availability: z.enum(['current','missing','corrupt','unavailable','stale','mismatch','not-requested']),
    title: z.string().max(512).nullable(), doi: z.string().max(256).nullable() }).strict() }).strict();
export const trackerMCPOutputSchema = z.object({ schema: z.literal('tracker.records.page.v1'), requestId: z.string().uuid(),
  providerId: z.literal('citation-tracker'), capabilityId: z.literal('tracker.records.read'), synthetic: z.literal(true), revision: trackerRevisionSchema,
  coverage: z.object({ basis: z.literal('tracker-collected-records'), returned: count.max(50), hasMore: z.boolean() }).strict(),
  data: z.array(trackerRecordSchema).max(50), nextCursor: z.string().min(1).max(100).optional() }).strict();

/** Explicit opt-in test entry. The default CLI/Socket bridge supplies no reader.
 * Client identity and permission bindings come from its trusted closure only. */
export function registerTrackerRecordsTool(server: McpServer, reader: TrackerMCPReader): void {
  server.registerTool('tracker_records', {
    description: 'Read generated Tracker citation summaries only. No real Tracker library is connected. Counts describe collected data, not the complete citation network.',
    inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(50), cursor: z.string().min(1).max(100).optional() }).strict(),
    outputSchema: trackerMCPOutputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  }, async ({ limit, cursor }, context) => {
    try {
      const result = trackerMCPOutputSchema.parse(validateTrackerPage(await reader.read(context.mcpReq.signal, limit, cursor), limit));
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const code = error instanceof BridgeError && trackerMCPErrorCodes.has(error.code) ? error.code : 'INTERNAL_ERROR';
      return { isError: true, content: [{ type: 'text', text: code }] };
    }
  });
}

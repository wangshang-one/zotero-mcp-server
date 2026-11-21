import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import {
  trackerErrorCodes,
  validateTrackerReadQuery,
  validateTrackerReadRecord,
  type TrackerReadQuery,
} from '../shared/tracker-read-contract.sys.mjs';
const item = z
  .object({
    libraryID: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    key: z.string().regex(/^[A-Z0-9]{8}$/),
  })
  .strict();
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  work = z.string().regex(/^W[1-9]\d{0,19}$/);
// Record and revision schemas keep their established definitions (and thus their advertised JSON Schema).
const recordCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const instant = z.string().datetime({ precision: 3 });
const recordItem = z
  .object({ libraryID: recordCount.min(1), key: z.string().regex(/^[A-Z0-9]{8}$/) })
  .strict();
const history = z.discriminatedUnion('state', [
  z.object({ state: z.literal('uninitialized') }).strict(),
  z
    .object({
      state: z.literal('ready'),
      knownCitations: recordCount,
      unreadCitations: recordCount,
      reportedTotal: recordCount.nullable(),
      initializedAt: instant,
      lastCheckedAt: instant,
    })
    .strict(),
]);
const trackerRevisionSchema = z
  .object({
    runtimeEpoch: z.string().regex(/^[a-f0-9]{32}$/),
    stateRevision: recordCount,
    monitoringRevision: recordCount,
    cacheRevision: recordCount,
  })
  .strict();
const trackerRecordSchema = z
  .object({
    id: z.string().max(64),
    item: recordItem,
    seedWorkId: z
      .string()
      .regex(/^W[1-9]\d{0,19}$/)
      .nullable(),
    monitoring: z.enum(['none', 'direct', 'collection', 'both', 'unknown']),
    history,
    metadata: z
      .object({
        availability: z.enum([
          'current',
          'missing',
          'corrupt',
          'unavailable',
          'stale',
          'mismatch',
          'not-requested',
        ]),
        title: z.string().max(512).nullable(),
        doi: z.string().max(256).nullable(),
      })
      .strict(),
  })
  .strict();
const data = z.union([
  z
    .object({
      kind: z.literal('records'),
      records: z.array(trackerRecordSchema).max(50),
      hasMore: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.literal('detail'), state: z.literal('present'), record: trackerRecordSchema }).strict(),
  z.object({ kind: z.enum(['detail', 'relations']), state: z.literal('not-found') }).strict(),
  z
    .object({
      kind: z.literal('relations'),
      state: z.literal('unavailable'),
      reason: z.enum(['not-persisted', 'uninitialized']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('relations'),
      state: z.literal('present'),
      basis: z.literal('persisted-citation-history'),
      completeNetwork: z.literal(false),
      totalCollected: count,
      hasMore: z.boolean(),
      edges: z
        .array(
          z
            .object({
              citingWorkId: work,
              citedWorkId: work,
              trackedItem: item,
              unread: z.boolean(),
              discoveredAt: z.null(),
            })
            .strict(),
        )
        .max(50),
    })
    .strict(),
]);
export const trackerReadOutputSchema = z
  .object({
    schema: z.literal('tracker.read.result.v1'),
    requestId: z.string().uuid(),
    providerId: z.literal('citation-tracker'),
    capabilityId: z.enum(['tracker.records.read', 'tracker.details.read', 'tracker.relations.read']),
    revision: trackerRevisionSchema,
    coverage: z
      .object({
        basis: z.literal('tracker-collected-records'),
        completeNetwork: z.literal(false),
        monitoring: z.enum(['current', 'unavailable']),
      })
      .strict(),
    data,
    nextCursor: z.string().min(1).max(100).optional(),
  })
  .strict();
export function decodeTrackerReadResult(value: unknown, input: TrackerReadQuery) {
  try {
    const query = validateTrackerReadQuery(input),
      page = trackerReadOutputSchema.parse(value),
      result = page.data;
    if (
      result.kind !== query.kind ||
      page.capabilityId !==
        (
          {
            records: 'tracker.records.read',
            detail: 'tracker.details.read',
            relations: 'tracker.relations.read',
          } as const
        )[query.kind] ||
      ('hasMore' in result ? result.hasMore : false) !== (page.nextCursor !== undefined)
    )
      throw new Error();
    if (result.kind === 'records' && query.kind === 'records') {
      result.records.forEach(validateTrackerReadRecord);
      if (result.records.length > query.limit || (result.hasMore && result.records.length !== query.limit))
        throw new Error();
      for (let i = 1; i < result.records.length; i++)
        if (result.records[i]!.id <= result.records[i - 1]!.id) throw new Error();
    }
    if (result.kind === 'detail' && result.state === 'present' && query.kind === 'detail') {
      validateTrackerReadRecord(result.record);
      if (JSON.stringify(result.record.item) !== JSON.stringify(query.item)) throw new Error();
    }
    if (result.kind === 'relations' && query.kind === 'relations') {
      if (result.state === 'present') {
        if (
          query.direction !== 'citations' ||
          result.edges.length > query.limit ||
          result.totalCollected < result.edges.length ||
          (result.hasMore && result.edges.length !== query.limit) ||
          new Set(result.edges.map((edge) => edge.citingWorkId)).size !== result.edges.length ||
          new Set(result.edges.map((edge) => edge.citedWorkId)).size > 1 ||
          result.edges.some((edge) => JSON.stringify(edge.trackedItem) !== JSON.stringify(query.item))
        )
          throw new Error();
      } else if (
        result.state === 'unavailable' &&
        result.reason !== (query.direction === 'references' ? 'not-persisted' : 'uninitialized')
      )
        throw new Error();
    }
    return page;
  } catch {
    throw new BridgeError('INVALID_OUTPUT');
  }
}
export type TrackerReadMCPReader = { read(query: TrackerReadQuery, signal: AbortSignal): Promise<unknown> };
const errors = new Set([
  ...trackerErrorCodes,
  'UNAUTHENTICATED',
  'NOT_ACTIVE',
  'SERVICE_UNAVAILABLE',
  'STATE_STORE_UNAVAILABLE',
  'INCOMPATIBLE_PROTOCOL',
  'INSTANCE_MISMATCH',
  'UNSUPPORTED_CAPABILITY',
  'INVALID_RESPONSE',
  'REMOTE_ERROR',
  'BRIDGE_UNAVAILABLE',
  'CONNECTION_CLOSED',
]);
/** Contract-4 tools, supplied by a trusted host closure. No implicit
 * connection/profile, grants or source registration. */
export function registerTrackerReadTools(server: McpServer, reader: TrackerReadMCPReader) {
  const page = {
    limit: z.number().int().min(1).max(50).default(50),
    cursor: z.string().min(1).max(100).optional(),
  };
  const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const call = async (query: TrackerReadQuery, signal: AbortSignal) => {
    try {
      const result = decodeTrackerReadResult(await reader.read(query, signal), query);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      return {
        isError: true as const,
        content: [
          {
            type: 'text' as const,
            text: error instanceof BridgeError && errors.has(error.code) ? error.code : 'INTERNAL_ERROR',
          },
        ],
      };
    }
  };
  server.registerTool(
    'tracker_records',
    {
      description:
        'Read collected Tracker records. Includes historical unmonitored items. Lists do not open caches or change unread/monitoring/sync state.',
      inputSchema: z.object(page).strict(),
      outputSchema: trackerReadOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'records', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'tracker_details',
    {
      description:
        'Read one Tracker record and bounded existing cache metadata. Missing, stale, corrupt and mismatched caches remain explicit; no network completion.',
      inputSchema: z.object({ item }).strict(),
      outputSchema: trackerReadOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'detail', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'tracker_relations',
    {
      description:
        'Read persisted citing-work to tracked-seed edges. Coverage is collected history, never the complete network. References/transient map expansions are unavailable; no network requests.',
      inputSchema: z.object({ item, direction: z.enum(['citations', 'references']), ...page }).strict(),
      outputSchema: trackerReadOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'relations', ...args }, context.mcpReq.signal),
  );
}

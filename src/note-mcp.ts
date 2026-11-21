import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';
import {
  capabilityCatalog,
  hashPattern,
  NOTE_TEXT_BYTES,
  utf8Bytes,
  isWriteCapability,
  type Capability,
} from '../shared/capability-catalog.sys.mjs';
import {
  BATCH_ITEMS,
  approvals,
  failures,
  states,
  undoStates,
  type OperationRoute,
} from '../shared/operation-log.sys.mjs';

const item = z.strictObject({
  libraryID: z.number().int().positive().safe(),
  key: z.string().regex(/^[A-Z0-9]{8}$/),
});
const inputFields = {
  item,
  etag: z.string().regex(hashPattern),
  noteText: z
    .string()
    .min(1)
    .max(NOTE_TEXT_BYTES)
    .refine((text) => text.trim().length > 0 && !text.includes('\0') && utf8Bytes(text) <= NOTE_TEXT_BYTES),
};
const writeCapabilities = (capabilityCatalog as readonly Capability[]).filter(isWriteCapability);
const changeSchemas = writeCapabilities.map((capability) =>
  z.strictObject({
    capability: z.literal(capability.id),
    ...Object.fromEntries(
      Object.entries(capability.inputSchema).map(([key, kind]) => [key, inputFields[kind]]),
    ),
  }),
);
const [firstChange, ...otherChanges] = changeSchemas;
if (!firstChange) throw new Error('MISSING_WRITE_CAPABILITY');
const changeInput = z.discriminatedUnion('capability', [firstChange, ...otherChanges]);
const uuid = z.string().uuid();
const capabilityId = z.enum(writeCapabilities.map((capability) => capability.id));
const size = z.number().int().min(1).max(BATCH_ITEMS);
const timestamp = z.number().int().nonnegative();
const batch = {
  batchId: uuid,
  approval: z.enum(approvals).nullable(),
  state: z.enum(states),
  capabilities: z.array(capabilityId).min(1).max(BATCH_ITEMS),
  createdAt: timestamp,
  finishedAt: timestamp.nullable(),
};
export const operationBatchSchema = z.strictObject({
  ...batch,
  schema: z.literal('library.operation.batch.v1'),
  expiresAt: timestamp,
  retryAllowed: z.literal(false),
  items: z
    .array(
      z.strictObject({
        itemId: uuid,
        capability: capabilityId,
        tier: z.union([z.literal(1), z.literal(2)]),
        target: item,
        state: z.enum(states),
        undoState: z.enum([...undoStates, 'pending']),
        reverses: uuid.nullable(),
        failureCode: z.enum(failures).nullable(),
      }),
    )
    .min(1)
    .max(BATCH_ITEMS),
});
export const operationListSchema = z.strictObject({
  schema: z.literal('library.operation.list.v1'),
  batches: z
    .array(
      z.strictObject({
        ...batch,
        itemCount: size,
        undoableItemCount: z.number().int().nonnegative().max(BATCH_ITEMS),
      }),
    )
    .max(BATCH_ITEMS),
});
const undoInput = z.union([
  z.strictObject({ batchId: uuid }),
  z.strictObject({
    itemIds: z
      .array(uuid)
      .min(1)
      .max(BATCH_ITEMS)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
]);

export type OperationCaller = (
  operation: OperationRoute,
  fields: object,
  signal: AbortSignal,
) => Promise<unknown>;
export function registerOperationTools(server: McpServer, call: OperationCaller) {
  const invoke = async (operation: OperationRoute, fields: object, signal: AbortSignal) => {
    try {
      const schema = operation === 'operation.list' ? operationListSchema : operationBatchSchema;
      const result = schema.parse(await call(operation, fields, signal));
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: error instanceof BridgeError ? publicErrorCode(error.code) : 'INTERNAL_ERROR',
          },
        ],
      };
    }
  };
  const annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  server.registerTool(
    'library_prepare',
    {
      description:
        'Prepare 1 to 50 note changes as one batch. Create uses parent and text; append uses item, text and a baseEtag from a Library note read. Zotero reviews the batch unless every item is eligible and its capability is enabled for automatic execution. Poll library_result for the durable outcome.',
      inputSchema: z.strictObject({ items: z.array(changeInput).min(1).max(BATCH_ITEMS) }),
      outputSchema: operationBatchSchema,
      annotations,
    },
    (args, context) => invoke('operation.prepare', args, context.mcpReq.signal),
  );
  server.registerTool(
    'library_result',
    {
      description:
        'Get your batch and item states. Reconcile an uncertain transaction from the current Zotero state. Inspect Zotero if it remains unknown. Never repeat a write automatically.',
      inputSchema: z.strictObject({ batchId: uuid }),
      outputSchema: operationBatchSchema,
      annotations,
    },
    (args, context) => invoke('operation.result', args, context.mcpReq.signal),
  );
  server.registerTool(
    'library_undo',
    {
      description:
        'Prepare an undo batch from one of your batch IDs or explicit item IDs. The inverse runs only against the saved after-state. Undo can trash a note this client created or restore the body before an append.',
      inputSchema: undoInput,
      outputSchema: operationBatchSchema,
      annotations: { ...annotations, destructiveHint: true },
    },
    (selection, context) => invoke('operation.undo', { selection }, context.mcpReq.signal),
  );
  server.registerTool(
    'library_operations',
    {
      description:
        'List your recent Library operation batches, their states and how many items are undoable. Use library_result for item IDs and outcomes.',
      inputSchema: z.strictObject({ limit: size.optional() }),
      outputSchema: operationListSchema,
      annotations,
    },
    ({ limit }, context) => invoke('operation.list', { limit: limit ?? 20 }, context.mcpReq.signal),
  );
}

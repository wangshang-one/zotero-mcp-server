import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';
export const noteIdentity = z
  .object({ libraryID: z.number().int().positive().safe(), key: z.string().regex(/^[A-Z0-9]{8}$/) })
  .strict();
export const noteOperationSchema = z
  .object({
    schema: z.literal('library.note.operation.v1'),
    operationId: z.string().uuid(),
    state: z.enum(['prepared', 'approved', 'executing', 'committed', 'cancelled', 'expired', 'unknown']),
    target: noteIdentity,
    expiresAt: z.number().int().nonnegative(),
    retryAllowed: z.literal(false),
    failureCode: z.enum(['STATE_CHANGED', 'FORBIDDEN', 'CANCELLED', 'NATIVE_FAILED']).optional(),
    kind: z.enum(['create', 'edit']).optional(),
    preview: z
      .object({
        target: noteIdentity,
        parent: noteIdentity.nullable(),
        before: z.string().max(65536).nullable(),
        after: z.string().max(65536),
        version: z.string().max(4096),
      })
      .strict()
      .optional(),
  })
  .strict();
export type NoteCaller = (
  operation: 'note.prepare' | 'note.execute' | 'note.status',
  fields: object,
  signal: AbortSignal,
) => Promise<unknown>;
export function registerNoteTools(server: McpServer, call: NoteCaller) {
  const invoke = async (operation: Parameters<NoteCaller>[0], fields: object, signal: AbortSignal) => {
    try {
      const result = noteOperationSchema.parse(await call(operation, fields, signal));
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
  server.registerTool(
    'library_prepare_note',
    {
      description:
        'Prepare one new child note or edit one existing note, using plain text (maximum 2500 UTF-8 bytes). Requires approved read/write access and note-reading permission. Does not write to Zotero. Review and confirm the exact preview in Zotero settings; model text is not confirmation. Expires after two minutes.',
      inputSchema: z.discriminatedUnion('kind', [
        z
          .object({ kind: z.literal('create'), parent: noteIdentity, text: z.string().min(1).max(2500) })
          .strict(),
        z.object({ kind: z.literal('edit'), item: noteIdentity, text: z.string().min(1).max(2500) }).strict(),
      ]),
      outputSchema: noteOperationSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (change, context) => invoke('note.prepare', { change }, context.mcpReq.signal),
  );
  const inputSchema = z.object({ operationId: z.string().uuid() }).strict();
  server.registerTool(
    'library_execute_note',
    {
      description:
        'Execute only a note preview already confirmed in Zotero. Never creates a second attempt for this operation ID. A committed change is not undone by cancellation. Unknown outcomes require manual inspection and cannot be retried.',
      inputSchema,
      outputSchema: noteOperationSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args, context) => invoke('note.execute', args, context.mcpReq.signal),
  );
  server.registerTool(
    'library_note_result',
    {
      description:
        'Query the durable outcome of your own note operation without repeating it. Unknown means inspect Zotero; it does not mean the change failed.',
      inputSchema,
      outputSchema: noteOperationSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    (args, context) => invoke('note.status', args, context.mcpReq.signal),
  );
}

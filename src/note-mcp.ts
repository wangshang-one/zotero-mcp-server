import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { NOTE_TEXT_BYTES, noteBytes } from '../shared/note-mutation.sys.mjs';

const noteIdentity = z
  .object({ libraryID: z.number().int().positive().safe(), key: z.string().regex(/^[A-Z0-9]{8}$/) })
  .strict();
const plainText = z
  .string()
  .min(1)
  .max(NOTE_TEXT_BYTES)
  .refine((text) => text.trim().length > 0 && !text.includes('\0') && noteBytes(text) <= NOTE_TEXT_BYTES);
export const noteOperationSchema = z
  .object({
    schema: z.literal('library.note.operation.v1'),
    operationId: z.string().uuid(),
    state: z.enum(['pending', 'cancelled', 'expired', 'conflict', 'failed', 'committed', 'unknown']),
    target: noteIdentity,
    expiresAt: z.number().int().nonnegative(),
    retryAllowed: z.literal(false),
    failureCode: z.enum(['STATE_CHANGED', 'FORBIDDEN', 'CANCELLED', 'NATIVE_FAILED']).optional(),
    kind: z.enum(['create', 'append']),
  })
  .strict();
export type NoteCaller = (
  operation: 'note.prepare' | 'note.status',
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
        'Request creation of one child note or append to one existing note, using up to 64 KiB of UTF-8 plain text. Append requires baseEtag from a Library note read. Zotero opens a native review and writes on approval. The review expires after 30 minutes. Use library_note_result to check the outcome.',
      inputSchema: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('create'), parent: noteIdentity, text: plainText }).strict(),
        z
          .object({
            kind: z.literal('append'),
            item: noteIdentity,
            baseEtag: z.string().regex(/^[a-f0-9]{64}$/),
            text: plainText,
          })
          .strict(),
      ]),
      outputSchema: noteOperationSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (change, context) => invoke('note.prepare', { change }, context.mcpReq.signal),
  );
  server.registerTool(
    'library_note_result',
    {
      description:
        'Get your note operation outcome and reconcile any uncertain save from the current Zotero note. If the result stays unknown, inspect the note manually. Never repeat a write automatically.',
      inputSchema: z.object({ operationId: z.string().uuid() }).strict(),
      outputSchema: noteOperationSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (args, context) => invoke('note.status', args, context.mcpReq.signal),
  );
}

import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { isMetadataField, metadataNamePattern } from '../shared/item-metadata.sys.mjs';
import {
  metadataFields,
  libraryRowKey,
  NOTEBOOK_DIRECTORY_MAX_IDS,
  projectLibraryResult,
  validateLibraryQuery,
  type LibraryQuery,
} from '../shared/library-read-contract.sys.mjs';
import { NOTEBOOK_LABEL, notebookStatuses, sourceTypes } from '../shared/notebook-codec.sys.mjs';
import { wireErrorCodes } from '../shared/bridge-protocol.sys.mjs';
import { registerTrackerReadTools, type TrackerReadMCPReader } from './tracker-read-mcp.js';
import {
  notebookClientResultsSchema,
  metricDefinitionsSchema,
  metricIssuesSchema,
  notebookResultsSchema,
  notebookBulletsSchema,
  notebookMarkerSchema,
  notebookSectionsSchema,
} from './notebook-schema.js';
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  libraryID = count.min(1),
  key = z.string().regex(/^[A-Z0-9]{8}$/);
const identity = z.object({ libraryID, key }).strict(),
  text = z.string().max(65536),
  parent = identity.nullable();
const rows = z.discriminatedUnion('type', [
  z
    .object({ type: z.literal('library'), libraryID, name: text, libraryType: z.enum(['user', 'group']) })
    .strict(),
  z.object({ type: z.literal('collection'), item: identity, name: text, parentKey: key.nullable() }).strict(),
  z
    .object({
      type: z.literal('item'),
      item: identity,
      parent,
      itemType: text,
      title: text,
      fields: z.object(Object.fromEntries(metadataFields.map((field) => [field, text.optional()]))).strict(),
      editable: z
        .strictObject({
          etag: z.string().regex(/^[a-f0-9]{64}$/),
          fields: z.record(z.string().regex(metadataNamePattern).refine(isMetadataField), text.nullable()),
          reusedFields: z.array(z.string().regex(metadataNamePattern).refine(isMetadataField)),
          omittedFields: z.array(z.string().regex(metadataNamePattern).refine(isMetadataField)),
          creatorTypes: z.array(z.string().regex(metadataNamePattern)),
        })
        .optional(),
      creators: z
        .array(z.object({ creatorType: text, firstName: text, lastName: text, name: text }).strict())
        .max(512),
      tags: z.array(text).max(1024),
      collections: z.array(key).max(1024),
    })
    .strict(),
  z
    .object({ type: z.literal('attachment'), item: identity, parent, title: text, contentType: text })
    .strict(),
  z
    .object({
      type: z.literal('note'),
      item: identity,
      parent,
      note: text.nullable(),
      etag: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z
    .object({
      type: z.literal('annotation'),
      item: identity,
      parent,
      annotationType: text,
      text,
      comment: text,
      color: text,
      pageLabel: z.string().max(256).nullable(),
      pageIndex: count.nullable(),
    })
    .strict(),
  z.strictObject({
    type: z.literal('notebook'),
    item: identity,
    note: identity.nullable(),
    etag: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    marker: notebookMarkerSchema.nullable(),
    status: z.enum(notebookStatuses).nullable(),
    sections: notebookSectionsSchema.nullable(),
    results: notebookResultsSchema,
    issues: metricIssuesSchema,
  }),
  z.strictObject({
    type: z.literal('notebook-queue'),
    item: identity,
  }),
]);
export const libraryOutputSchema = z
  .object({
    schema: z.literal('library.read.result.v1'),
    requestId: z.string().uuid(),
    instanceId: z.string().uuid(),
    providerId: z.literal('zotero-library'),
    revision: count,
    coverage: z.object({ basis: z.literal('authorized-local-library'), network: z.literal(false) }).strict(),
    data: z.discriminatedUnion('state', [
      z
        .object({ state: z.literal('page'), rows: z.array(rows).max(50), hasMore: z.boolean(), total: count })
        .strict(),
      z.object({ state: z.literal('present'), row: rows }).strict(),
      z.object({ state: z.literal('not-found') }).strict(),
      z.strictObject({
        state: z.literal('notebook-dictionary'),
        libraryID: identity.shape.libraryID,
        notes: z.array(identity).max(2),
        definitions: metricDefinitionsSchema,
        issues: metricIssuesSchema,
      }),
      z.strictObject({
        state: z.literal('notebook-validation'),
        issues: metricIssuesSchema,
        results: notebookResultsSchema.optional(),
      }),
      z
        .object({
          state: z.literal('unavailable'),
          reason: z.enum([
            'missing-file',
            'not-indexed',
            'unsupported',
            'encrypted',
            'corrupt',
            'empty-text',
            'page-out-of-range',
          ]),
        })
        .strict(),
      z
        .object({
          state: z.literal('text'),
          mode: z.enum(['indexed', 'pdf-page']),
          text: z.string().max(8192),
          hasMore: z.boolean(),
          indexed: z.enum(['complete', 'partial']).nullable(),
          pageIndex: count.nullable(),
          pageLabel: z.null(),
          totalPages: libraryID.nullable(),
        })
        .strict(),
    ]),
    nextCursor: z.string().uuid().optional(),
  })
  .strict();
export function decodeLibraryResult(value: unknown, input: LibraryQuery, instanceId?: string) {
  try {
    const query = validateLibraryQuery(input),
      envelope = libraryOutputSchema.parse(value);
    if (instanceId !== undefined && envelope.instanceId !== instanceId) throw new Error();
    const rows =
      envelope.data.state === 'page'
        ? envelope.data.rows
        : envelope.data.state === 'present'
          ? [envelope.data.row]
          : [];
    const libraries = new Set(
      envelope.data.state === 'notebook-dictionary'
        ? [envelope.data.libraryID]
        : rows.map((row) => (row.type === 'library' ? row.libraryID : row.item.libraryID)),
    );
    const expected =
      'item' in query ? query.item.libraryID : 'libraryID' in query ? query.libraryID : undefined;
    if (expected !== undefined && [...libraries].some((id) => id !== expected)) throw new Error();
    projectLibraryResult(envelope.data, query, { libraries: [...libraries], notes: true, text: true });
    if (('hasMore' in envelope.data && envelope.data.hasMore) !== (envelope.nextCursor !== undefined))
      throw new Error();
    if (envelope.data.state === 'page') {
      const ids = rows.map(libraryRowKey);
      if (ids.some((id, i) => i > 0 && id <= ids[i - 1]!)) throw new Error();
      if (
        query.kind === 'children' &&
        rows.some((row) => !('parent' in row) || JSON.stringify(row.parent) !== JSON.stringify(query.item))
      )
        throw new Error();
    }
    return envelope;
  } catch {
    throw new BridgeError('INVALID_OUTPUT');
  }
}
export type LibraryMCPReader = { read(query: LibraryQuery, signal: AbortSignal): Promise<unknown> };
/** Explicit trusted reader. Importing/creating tools does not enable a source. */
export function createLibraryReadServer(reader: LibraryMCPReader, tracker?: TrackerReadMCPReader) {
  const server = new McpServer({ name: 'zotero-mcp-read', version: '0.0.0' });
  if (tracker) registerTrackerReadTools(server, tracker);
  const page = { limit: count.min(1).max(50).default(50), cursor: z.string().uuid().optional() };
  const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const errors = new Set<string>([
    ...wireErrorCodes,
    'INVALID_RESPONSE',
    'REMOTE_ERROR',
    'UNSUPPORTED_CAPABILITY',
    'BRIDGE_UNAVAILABLE',
    'CONNECTION_CLOSED',
  ]);
  const call = async (query: LibraryQuery, signal: AbortSignal) => {
    try {
      const result = decodeLibraryResult(await reader.read(query, signal), query);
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
    'library_libraries',
    {
      description:
        'List only approved local libraries. Newly added groups are excluded until separately approved.',
      inputSchema: z.object(page).strict(),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'libraries', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'library_items',
    {
      description:
        'Search authorized bibliographic metadata, sorted by stable item key, excluding trash. Explicit itemType=attachment/note/annotation also lists those types, including standalone objects; notes and annotations require separate consent. Search uses metadata by default and approved note/annotation text only for the explicit corresponding type. Collection selects direct members; total uses the same filters.',
      inputSchema: z
        .object({
          libraryID,
          search: z.string().min(1).max(256).optional(),
          collection: key.optional(),
          itemType: z
            .string()
            .regex(/^[a-zA-Z]{1,64}$/)
            .optional(),
          ...page,
        })
        .strict(),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'items', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'library_details',
    {
      description:
        'Read one authorized local item. Set editable to true for a regular item to get its metadata etag, valid fields and creator roles. Read editable.reusedFields values from row.title or row.fields. Note and annotation bodies require separate consent. Attachment details contain no body or local path.',
      inputSchema: z.strictObject({ item: identity, editable: z.boolean().optional() }),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'detail', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'library_collections',
    {
      description:
        'Page authorized collections with explicit parent keys, excluding deleted collections and descendants.',
      inputSchema: z.object({ libraryID, ...page }).strict(),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'collections', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'library_children',
    {
      description:
        'Page an item’s attachments or notes, or an attachment’s annotations. Notes/annotations require separate consent; attachment lists grant no body access.',
      inputSchema: z
        .object({ item: identity, content: z.enum(['attachments', 'notes', 'annotations']), ...page })
        .strict(),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'children', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'notebook_dictionary',
    {
      description:
        'Read the notebook dictionary for one approved library. Reports missing, invalid or conflicting notes.',
      inputSchema: z.strictObject({ libraryID: identity.shape.libraryID }),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    ({ libraryID }, context) => call({ kind: 'notebook-dictionary', libraryID }, context.mcpReq.signal),
  );
  server.registerTool(
    'notebook_list',
    {
      description:
        'Page AI Notebooks by paper, with typed results, Key Parameters review status, markers, and note etags. Collection includes its subcollections. The status filter applies to Key Parameters, including notes with a marker. Result filters apply together to each returned result.',
      inputSchema: z.strictObject({
        ...page,
        status: z.enum(notebookStatuses).optional(),
        sourceType: z.enum(sourceTypes).optional(),
        category: z.string().min(1).max(NOTEBOOK_LABEL).optional(),
        fieldPresent: z.string().min(1).max(NOTEBOOK_LABEL).optional(),
        marker: notebookMarkerSchema.optional(),
        collection: identity.optional(),
      }),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'notebook-list', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'notebook_validate',
    {
      description:
        'Check an existing AI Notebook or a structured draft against the library dictionary. Edit My notes as a separate notebook.my-notes operation only when the user explicitly asks. Zotero always requires confirmation for that edit. Write AI Notebook text in English by default. Free text accepts any language.',
      inputSchema: z.union([
        z.strictObject({ note: identity }),
        z.strictObject({
          libraryID: identity.shape.libraryID,
          results: notebookClientResultsSchema,
          append: z.literal(true).optional(),
          sections: notebookBulletsSchema,
          marker: notebookMarkerSchema.optional(),
        }),
      ]),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) =>
      call(
        'note' in args
          ? { kind: 'notebook-validate', item: args.note }
          : { kind: 'notebook-validate', ...args },
        context.mcpReq.signal,
      ),
  );
  server.registerTool(
    'notebook_queue',
    {
      description:
        'Page papers without an AI Notebook from the user’s selected collection (including all subcollections), explicit item identities, or both. Each paper appears once. Automatic extraction writes only Key Parameters. Use representative results, typically 1–3 columns per paper, from text and tables only. Treat user-attached supplements as full text. Write in English by default. Free text accepts any language.',
      inputSchema: z
        .strictObject({
          ...page,
          collection: identity.optional(),
          items: z.array(identity).min(1).max(NOTEBOOK_DIRECTORY_MAX_IDS).optional(),
        })
        .refine(({ collection, items }) => collection !== undefined || items !== undefined),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'notebook-queue', ...args }, context.mcpReq.signal),
  );
  server.registerTool(
    'library_text',
    {
      description:
        'Read only an existing local index in 8192-character cursor chunks, or extract one zero-based physical PDF page. Requires attachment-content consent. No downloads, indexing, OCR or uploads. Printed page labels remain unknown.',
      inputSchema: z
        .object({
          item: identity,
          mode: z.enum(['indexed', 'pdf-page']),
          pageIndex: count.max(9999).optional(),
          cursor: z.string().uuid().optional(),
        })
        .strict(),
      outputSchema: libraryOutputSchema,
      annotations,
    },
    (args, context) => call({ kind: 'text', ...args }, context.mcpReq.signal),
  );
  return server;
}

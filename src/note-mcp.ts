import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { NOTEBOOK_MY_NOTES } from '../shared/notebook-codec.sys.mjs';
import {
  notebookBulletsSchema,
  notebookClientResultsSchema,
  notebookMarkerSchema,
} from './notebook-schema.js';
import {
  ADD_BY_IDENTIFIER,
  IDENTIFIER_BATCH_ITEMS,
  IDENTIFIER_LENGTH,
  identifierAddCount,
  identifierInput,
  identifierTypes,
} from '../shared/item-identifier.sys.mjs';
import {
  capabilityCatalog,
  hashPattern,
  MAX_MERGE_OTHERS,
  NOTE_TEXT_BYTES,
  operationName,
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
import {
  CREATOR_NAME_LENGTH,
  MAX_CREATORS,
  METADATA_TEXT_BYTES,
  isMetadataField,
  isMetadataText,
  metadataNamePattern,
} from '../shared/item-metadata.sys.mjs';

const item = z.strictObject({
  libraryID: z.number().int().positive().safe(),
  key: z.string().regex(/^[A-Z0-9]{8}$/),
});
const name = z.string().refine((value) => {
  try {
    operationName(value);
    return true;
  } catch {
    return false;
  }
}, 'Expected a name or tag of 1 to 255 characters after trimming. Soft hyphen, ZWNJ, ZWJ and emoji tag characters are allowed. Other control and format characters are refused.');
const creatorType = z.string().regex(metadataNamePattern);
const creatorName = z
  .string()
  .max(CREATOR_NAME_LENGTH)
  .refine((text) => isMetadataText('', text));
const creator = z.union([
  z.strictObject({ creatorType, name: creatorName.refine((name) => !!name.trim()) }),
  z
    .strictObject({ creatorType, firstName: creatorName, lastName: creatorName })
    .refine(({ firstName, lastName }) => !!(firstName.trim() || lastName.trim())),
]);
const identifier = z
  .strictObject({
    type: z.enum(identifierTypes),
    value: z.string().min(1).max(IDENTIFIER_LENGTH),
  })
  .refine((value) => {
    try {
      identifierInput(value);
      return true;
    } catch {
      return false;
    }
  }, 'Expected a valid DOI, ISBN, PMID or arXiv identifier.');
const noteText = z
  .string()
  .min(1)
  .max(NOTE_TEXT_BYTES)
  .refine((text) => text.trim().length > 0 && !text.includes('\0') && utf8Bytes(text) <= NOTE_TEXT_BYTES);
const notebookNote = z.strictObject({ item, baseEtag: z.string().regex(hashPattern) });
const inputFields = {
  item,
  mergeItems: z.array(item).min(1).max(MAX_MERGE_OTHERS),
  identifier,
  optionalCollection: item.optional(),
  library: z.number().int().positive().safe(),
  name,
  etag: z.string().regex(hashPattern),
  noteText,
  metadataFields: z.preprocess(
    // Zod's record parser silently drops this property before checking its keys.
    (value) => (Object.hasOwn(value ?? {}, '__proto__') ? undefined : value),
    z
      .record(
        z.string().regex(metadataNamePattern).refine(isMetadataField),
        z.string().max(METADATA_TEXT_BYTES).nullable(),
      )
      .refine((fields) =>
        Object.entries(fields).every(([field, text]) => text === null || isMetadataText(field, text)),
      ),
  ),
  optionalCreators: z.array(creator).max(MAX_CREATORS).optional(),
  notebookResults: notebookClientResultsSchema,
  notebookSections: notebookBulletsSchema,
  optionalNotebookMarker: notebookMarkerSchema.optional(),
  optionalNotebookAppend: z.literal(true).optional(),
  notebookNote,
  myNotesText: z.union([noteText, z.literal('')]),
  optionalMyNotesReplace: z.literal(true).optional(),
  optionalNotebookNote: notebookNote.optional(),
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
const changeInput = z
  .discriminatedUnion('capability', [firstChange, ...otherChanges])
  .refine(
    (value) =>
      value.capability !== 'metadata.edit' ||
      ('creators' in value && !!value.creators) ||
      ('fields' in value && Object.keys(value.fields as object).length > 0),
  )
  .refine(
    (value) =>
      value.capability !== NOTEBOOK_MY_NOTES ||
      ('text' in value && value.text !== '') ||
      ('replace' in value && value.replace === true),
    'Empty My notes text requires replace: true.',
  )
  .refine((value) => {
    if (value.capability !== 'item.merge') return true;
    const { master, others } = value as unknown as {
      master: z.infer<typeof item>;
      others: z.infer<typeof inputFields.mergeItems>;
    };
    return (
      others.every((other) => other.libraryID === master.libraryID) &&
      new Set([master.key, ...others.map(({ key }) => key)]).size === others.length + 1
    );
  }, 'Expected distinct merge targets in the same library.');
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
const itemResult = {
  itemId: uuid,
  tier: z.union([z.literal(1), z.literal(2)]),
  target: item,
  state: z.enum(states),
  undoState: z.enum([...undoStates, 'pending']),
  reverses: uuid.nullable(),
  failureCode: z.enum(failures).nullable(),
};
const detailsSchemas = {
  [ADD_BY_IDENTIFIER]: z.strictObject({
    identifier,
    duplicateKey: item.shape.key.nullable(),
  }),
  'item.tag.add': z.strictObject({ tag: name }),
  'item.tag.remove': z.strictObject({ tag: name }),
  'collection.item.add': z.strictObject({ collection: item }),
  'collection.item.remove': z.strictObject({ collection: item }),
  'collection.create': z.strictObject({ name, parent: item.nullable() }),
  'collection.rename': z.strictObject({ name }),
  'item.trash': z.strictObject({ trash: z.literal(true) }),
  'collection.delete': z.strictObject({
    itemCount: z.number().int().nonnegative().safe(),
    subcollectionCount: z.number().int().nonnegative().safe(),
  }),
  'item.merge': z.strictObject({ others: inputFields.mergeItems }),
  'metadata.edit': z.strictObject({
    fields: z.array(z.string().regex(metadataNamePattern).refine(isMetadataField)),
    creators: z.boolean(),
  }),
};
const resultItems = writeCapabilities.map(({ id, tier }) => {
  const details = detailsSchemas[id as keyof typeof detailsSchemas];
  return z.strictObject({
    ...itemResult,
    ...(tier === 2 ? { tier: z.literal(2) } : {}),
    ...(id === ADD_BY_IDENTIFIER ? { target: item.nullable() } : {}),
    capability: z.literal(id),
    ...(details ? { details } : {}),
  });
});
const [firstResult, ...otherResults] = resultItems;
if (!firstResult) throw new Error('MISSING_WRITE_CAPABILITY');
export const operationBatchSchema = z.strictObject({
  ...batch,
  schema: z.literal('library.operation.batch.v1'),
  expiresAt: timestamp,
  retryAllowed: z.literal(false),
  items: z
    .array(z.discriminatedUnion('capability', [firstResult, ...otherResults]))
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
        'Prepare 1 to 50 Library changes, including up to 10 metadata-only adds by DOI, ISBN, PMID or arXiv ID. Identifier adds look up metadata online and refuse DOI or ISBN duplicates. Use notebook_dictionary and notebook_list for notebook.write. Automatic extraction writes only Key Parameters. Use representative results, typically 1–3 columns per paper. Take values from text and tables only. Treat user-attached supplements as full text. Write Innovations, Breakthroughs and Limitations only when the user asks, with empty results and no marker to keep Key Parameters. Use the separate notebook.my-notes operation only when the user explicitly asks. It always requires per-item confirmation in Zotero. It appends by default. Set replace: true to replace the section text, or send empty text with replace: true to clear it. Write AI Notebook text in English by default. Free text accepts any language. Get collection identities from library_collections and edit etags from library_details (editable: true for metadata). Metadata edits always open review. Eligible tier 1 writes can run automatically with opt-in and undo. Group writes, edits to user notes, item trash, collection deletion and duplicate merge require Tier 2 allowed and an individual tick in Zotero. Poll library_result for the outcome.',
      inputSchema: z.strictObject({
        items: z
          .array(changeInput)
          .min(1)
          .max(BATCH_ITEMS)
          .refine(
            (items) => identifierAddCount(items) <= IDENTIFIER_BATCH_ITEMS,
            'At most 10 identifier adds per batch.',
          ),
      }),
      outputSchema: operationBatchSchema,
      annotations: { ...annotations, openWorldHint: true, destructiveHint: true },
    },
    (args, context) => invoke('operation.prepare', args, context.mcpReq.signal),
  );
  server.registerTool(
    'library_result',
    {
      description:
        'Get your batch and item states, including identifier lookup failures, existing keys for duplicate refusals and created item keys. Reconcile an uncertain transaction from the current Zotero state. Inspect Zotero if it remains unknown. Never repeat a write automatically.',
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
        'Prepare a reviewed undo batch from one of your batch IDs or explicit item IDs. Undo checks the saved after-state before reversing changes, restoring from Trash or undoing a duplicate merge. TARGET_GONE means that an item or collection needed for undo has been permanently removed. Tier 2 undo also needs Tier 2 allowed.',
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
        'List your recent Library operation batches, including metadata-only identifier adds, their states and how many items are undoable. Use library_result for item IDs and outcomes.',
      inputSchema: z.strictObject({ limit: size.optional() }),
      outputSchema: operationListSchema,
      annotations,
    },
    ({ limit }, context) => invoke('operation.list', { limit: limit ?? 20 }, context.mcpReq.signal),
  );
}

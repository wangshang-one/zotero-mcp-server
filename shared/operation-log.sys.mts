import { BridgeError } from './gateway-error.sys.mjs';
import {
  ADD_BY_IDENTIFIER,
  IDENTIFIER_BATCH_ITEMS,
  identifierAddCount,
  identifierInput,
  type Identifier,
} from './item-identifier.sys.mjs';
import {
  isCreator,
  isMetadataField,
  METADATA_PREVIEW_LENGTH,
  NOTE_HISTORY_LENGTH,
  parseMetadataBefore,
  type MetadataPreview,
} from './item-metadata.sys.mjs';
import {
  allowsAutomatic,
  etag,
  MAX_MERGE_OTHERS,
  operationName,
  utf8Bytes,
  writeCapability,
  type Capability,
} from './capability-catalog.sys.mjs';
import {
  exact,
  libraryItem,
  libraryIdentity,
  validateLibraryBinding,
  type LibraryItem,
  type LibraryIdentity,
  type LibraryBinding,
} from './library-read-contract.sys.mjs';
import {
  METRICS_BYTES,
  METRICS_FIELDS,
  METRICS_MARKER,
  METRICS_RESULTS,
  METRICS_WRITE,
  metricsReviewChanged,
  metricsTopicTag,
  metricTopic,
  reservedMetricsTag,
  REVIEWED_TAG,
  UNREVIEWED_TAG,
  type MetricsPreview,
  type MetricTagState,
} from './metrics-codec.sys.mjs';

export const BATCH_ITEMS = 50;
export const HOURLY_ITEMS = 200;
export const HOUR_MS = 60 * 60 * 1000;
export const REVIEW_MS = 30 * 60 * 1000;
export const RETENTION_MS = 30 * 24 * HOUR_MS;
export const PENDING_BATCHES = 8;
export const TERMINAL_BATCHES = 50;
export const CLIENT_LIMIT = 128;
export const CLIENT_LOG_BYTES = 2 * 1024 * 1024;
export const BEFORE_BYTES = 1024 * 1024;
export const PREVIOUS_NAME_BYTES = 4 * 1024;
export const OPERATION_LOG_BYTES = CLIENT_LIMIT * (CLIENT_LOG_BYTES + 1) + 4096;
export const OPERATIONS_CAPABILITY = 'library.operations.v1';
export const operationFields = {
  'operation.prepare': 'items',
  'operation.result': 'batchId',
  'operation.undo': 'selection',
  'operation.list': 'limit',
} as const;
export type OperationRoute = keyof typeof operationFields;

export const states = [
  'pending',
  'cancelled',
  'expired',
  'conflict',
  'failed',
  'committed',
  'unknown',
] as const;
export type OperationState = (typeof states)[number];
export const undoStates = ['unavailable', 'available', 'undone', 'evicted'] as const;
export type UndoState = (typeof undoStates)[number];
export const lookupFailures = ['NOT_FOUND', 'LOOKUP_FAILED', 'TIMEOUT', 'DUPLICATE'] as const;
export type LookupFailure = (typeof lookupFailures)[number];
export const failures = [
  'STATE_CHANGED',
  'TARGET_GONE',
  'FORBIDDEN',
  'CANCELLED',
  'NATIVE_FAILED',
  ...lookupFailures,
] as const;
export type Failure = (typeof failures)[number];
export const identifierPreviewFields = ['title', 'creators', 'year', 'publication', 'itemType'] as const;
export type IdentifierPreview = Record<(typeof identifierPreviewFields)[number], string | null>;
export type IdentifierDetails = {
  identifier: Identifier;
  preview: IdentifierPreview | null;
  duplicateKey: string | null;
};
export type LibraryChangeDetails =
  | { tag: string }
  | { collection: LibraryItem }
  | { name: string; parent: LibraryItem | null }
  | { name: string; previousName: string | null };
export type MetricsWriteDetails = {
  metrics: {
    parent: LibraryItem;
    topic: string;
    created: boolean;
    siblings: string;
    beforeTags: MetricTagState;
    afterTags: MetricTagState;
    preview: MetricsPreview | null;
  };
};
export type DestructiveDetails =
  | { trash: true }
  | { collectionTrash: { itemCount: number; subcollectionCount: number }; preview: string[] | null }
  | { merge: LibraryItem[]; preview: { titles: string[]; fields: MetadataPreview[] } | null };

export function isDestructiveDetails(details: WriteDetails | null): details is DestructiveDetails {
  return details !== null && ('trash' in details || 'collectionTrash' in details || 'merge' in details);
}

export type WriteDetails =
  | LibraryChangeDetails
  | DestructiveDetails
  | IdentifierDetails
  | MetricsWriteDetails
  | { metadata: (MetadataPreview | { field: string })[] }
  | { replacement: { beforeHTML: string | null; afterHTML: string } | null };
export const BATCH_PREVIEW_BYTES = 64 * 1024;
export function isLibraryChangeDetails(details: WriteDetails | null): details is LibraryChangeDetails {
  return (
    details !== null &&
    !isDestructiveDetails(details) &&
    !('metadata' in details || 'replacement' in details || 'identifier' in details || 'metrics' in details)
  );
}

export function itemNoteEffect(capability: Capability, details: WriteDetails | null) {
  if (!('noteEffect' in capability)) return undefined;
  return capability.noteEffect === 'metrics'
    ? details && 'metrics' in details && details.metrics.created
      ? 'create'
      : 'edit'
    : capability.noteEffect;
}
export function identifierRefusal(row: Pick<OperationItem, 'capability' | 'state' | 'failureCode'>) {
  return (
    row.capability === ADD_BY_IDENTIFIER &&
    row.state === 'failed' &&
    lookupFailures.includes(row.failureCode as LookupFailure)
  );
}
export type NoteTransition = { before: string; after: string };
export function targetsItem(details: WriteDetails | null) {
  return details !== null && ('tag' in details || 'collection' in details);
}
export function copyDetails(details: WriteDetails): WriteDetails {
  if (isDestructiveDetails(details)) return structuredClone(details);
  if ('metrics' in details) return { metrics: structuredClone(details.metrics) };
  if ('identifier' in details)
    return {
      ...details,
      identifier: { ...details.identifier },
      preview: details.preview && { ...details.preview },
    };
  if ('metadata' in details) return { metadata: details.metadata.map((entry) => ({ ...entry })) };
  if ('replacement' in details) return { replacement: details.replacement && { ...details.replacement } };
  if ('collection' in details) return { collection: { ...details.collection } };
  if ('parent' in details) return { name: details.name, parent: details.parent && { ...details.parent } };
  return { ...details };
}
export type OperationItem = {
  id: string;
  capability: string;
  tier: 1 | 2;
  subject: LibraryItem;
  target: LibraryItem;
  identity: LibraryIdentity;
  details: WriteDetails | null;
  baseGuard: string | null;
  before: string | null;
  afterHash: string;
  afterGuard: string | null;
  noteTransition: NoteTransition | null;
  reverses: string | null;
  state: OperationState;
  undoState: UndoState;
  failureCode: Failure | null;
};
export const approvals = ['automatic', 'user'] as const;
export type Batch = {
  id: string;
  client: string;
  capabilities: string[];
  approval: (typeof approvals)[number] | null;
  operatorUndo: boolean;
  state: OperationState;
  createdAt: number;
  expiresAt: number;
  finishedAt: number | null;
  items: OperationItem[];
};
export type ClientGrant = {
  binding: LibraryBinding;
  enabled: boolean;
  automaticCapabilities: string[];
  tier2Allowed: boolean;
};
export type ClientLog = {
  client: string;
  grant: ClientGrant | null;
  batches: Batch[];
  rate: { at: number; count: number }[];
};
const FORMAT = 'zotero-mcp-operation-log';
const SCHEMA = 2;
export type OperationLog = {
  schemaVersion: typeof SCHEMA;
  format: typeof FORMAT;
  instanceId: string;
  clients: ClientLog[];
};
export interface OperationStore {
  load(): Promise<unknown>;
  save(value: OperationLog): Promise<void>;
}
export const emptyLog = (instanceId: string): OperationLog => ({
  schemaVersion: SCHEMA,
  format: FORMAT,
  instanceId,
  clients: [],
});
export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export function batchArray(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > BATCH_ITEMS)
    throw new BridgeError('INVALID_INPUT');
  return value;
}
export type UndoSelection = { batchId: string } | { itemIds: string[] };
export function undoSelection(value: unknown): UndoSelection {
  const raw = exact(value, '', 'batchId,itemIds');
  if (Object.keys(raw).length !== 1) throw new BridgeError('INVALID_INPUT');
  if (uuid(raw.batchId)) return { batchId: raw.batchId };
  const ids = batchArray(raw.itemIds);
  if (!ids.every(uuid) || new Set(ids).size !== ids.length) throw new BridgeError('INVALID_INPUT');
  return { itemIds: ids };
}
const isOpen = (state: OperationState) => state === 'pending' || state === 'unknown';
const isState = (value: unknown): value is OperationState => states.includes(value as OperationState);
export const capabilityIds = (items: readonly OperationItem[]) => [
  ...new Set(items.map((item) => item.capability)),
];
export const itemKey = (item: LibraryItem) => item.libraryID + ':' + item.key;
export function mutationKey({ details, target }: Pick<OperationItem, 'details' | 'target'>) {
  const key = itemKey(target);
  if (details && 'collectionTrash' in details) return 'collection:' + key;
  if (!isLibraryChangeDetails(details)) return 'item:' + key;
  if ('tag' in details) return 'tag:' + key + ':' + details.tag;
  if ('collection' in details) return 'membership:' + itemKey(details.collection) + ':' + key;
  return 'collection:' + key;
}
export function independentTargets(items: readonly OperationItem[]) {
  if (items.length > 1 && items.some(({ capability }) => capability === 'item.merge')) return false;
  items = items.filter((item) => !identifierRefusal(item));
  if (new Set(items.map(mutationKey)).size !== items.length) return false;
  const destructiveKeys = new Set(
    items.flatMap(({ details, target }) => (details && 'trash' in details ? [itemKey(target)] : [])),
  );
  if (
    items.some(({ details, target, subject }) => {
      if (isDestructiveDetails(details)) return false;
      if (isLibraryChangeDetails(details))
        return targetsItem(details) && destructiveKeys.has(itemKey(target));
      return (
        destructiveKeys.has(itemKey(target)) ||
        destructiveKeys.has(itemKey(subject)) ||
        (details && 'metrics' in details && destructiveKeys.has(itemKey(details.metrics.parent)))
      );
    })
  )
    return false;
  const addedTags = items.flatMap(({ capability, target, details, reverses }) =>
    details && 'tag' in details && (capability === 'item.tag.add') !== !!reverses
      ? [itemKey(target) + ':' + details.tag.normalize()]
      : [],
  );
  if (new Set(addedTags).size !== addedTags.length) return false;
  const metricsParents = items.flatMap(({ details }) =>
    details && 'metrics' in details ? [itemKey(details.metrics.parent)] : [],
  );
  if (new Set(metricsParents).size !== metricsParents.length) return false;
  const parents = new Set(metricsParents);
  if (
    items.some(
      ({ details, target }) =>
        details &&
        'tag' in details &&
        (reservedMetricsTag(details.tag) || metricsTopicTag(details.tag)) &&
        parents.has(itemKey(target)),
    )
  )
    return false;
  const trashedCollections = new Set(
    items
      .filter(
        (row) =>
          row.capability === 'collection.delete' || (row.capability === 'collection.create' && row.reverses),
      )
      .map((row) => itemKey(row.target)),
  );
  const trashedItems = new Set(
    items
      .filter(
        (row) =>
          row.reverses &&
          (row.capability === 'note.create' ||
            row.capability === ADD_BY_IDENTIFIER ||
            (row.details && 'metrics' in row.details && row.details.metrics.created)),
      )
      .map((row) => itemKey(row.target)),
  );
  return !items.some(
    ({ details, target }) =>
      details &&
      (('tag' in details && trashedItems.has(itemKey(target))) ||
        ('collection' in details &&
          (trashedItems.has(itemKey(target)) || trashedCollections.has(itemKey(details.collection))))),
  );
}
const bytes = (value: unknown) => utf8Bytes(JSON.stringify(value));
export const beforeBytes = (value: string) => bytes(value);
export const batchBytes = (batch: Batch) => bytes(batch);
export function withoutHistoryPreview(details: WriteDetails | null): WriteDetails | null {
  if (details && ('merge' in details || 'collectionTrash' in details) && details.preview)
    return { ...details, preview: null };
  if (details && 'metrics' in details && details.metrics.preview)
    return { metrics: { ...details.metrics, preview: null } };
  if (details && 'metadata' in details && details.metadata.some((entry) => 'before' in entry))
    return { metadata: details.metadata.map(({ field }) => ({ field })) };
  if (details && 'replacement' in details && details.replacement) return { replacement: null };
  if (details && 'identifier' in details && details.preview) return { ...details, preview: null };
  return details;
}

export function historyPreviewBytes(details: WriteDetails | null, minimal = withoutHistoryPreview(details)) {
  return details === minimal ? 0 : bytes(details) - bytes(minimal);
}

type Relations = Record<string, string[]>;
export type MergeBefore = {
  master: Record<string, unknown>;
  affected: {
    key: string;
    parent: string | null;
    deleted: boolean;
    note: string | null;
    relations: Relations;
  }[];
};

export function parseCollectionTrashBefore(value: string, key: string) {
  const keys: unknown = JSON.parse(value);
  if (!Array.isArray(keys) || keys[0] !== key || new Set(keys).size !== keys.length) invalid();
  return keys.map((key) => libraryItem({ libraryID: 1, key }).key);
}

export function parseMergeBefore(value: string, target: LibraryItem, others: LibraryItem[]): MergeBefore {
  const { master, affected } = exact(JSON.parse(value), 'master,affected');
  const relations = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
    for (const [predicate, uris] of Object.entries(value))
      if (
        !/^[a-z]+:[a-z]+$/i.test(predicate) ||
        !Array.isArray(uris) ||
        !uris.every((uri) => typeof uri === 'string')
      )
        invalid();
    return value as Relations;
  };
  if (!master || typeof master !== 'object' || Array.isArray(master) || !Array.isArray(affected)) invalid();
  const json = master as Record<string, unknown>;
  if (
    json.key !== target.key ||
    typeof json.itemType !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9]*$/.test(json.itemType) ||
    typeof json.version !== 'number' ||
    !Number.isSafeInteger(json.version) ||
    json.version < 0 ||
    !Array.isArray(json.creators) ||
    !json.creators.every((creator) => isCreator(creator, false)) ||
    !Array.isArray(json.tags) ||
    !Array.isArray(json.collections) ||
    (json.deleted !== undefined && json.deleted !== false) ||
    (json.inPublications !== undefined && typeof json.inPublications !== 'boolean') ||
    ['dateAdded', 'dateModified'].some(
      (field) => json[field] !== undefined && typeof json[field] !== 'string',
    ) ||
    ['parentItem', 'note', 'linkMode', 'path', 'filename'].some((field) => Object.hasOwn(json, field))
  )
    invalid();
  const properties = new Set([
    'key',
    'itemType',
    'version',
    'creators',
    'tags',
    'collections',
    'relations',
    'deleted',
    'inPublications',
    'dateAdded',
    'dateModified',
  ]);
  for (const [field, value] of Object.entries(json))
    if (!properties.has(field) && (!isMetadataField(field) || typeof value !== 'string')) invalid();
  for (const tag of json.tags) {
    const { tag: name, type } = exact(tag, 'tag', 'type');
    if (typeof name !== 'string' || (type !== undefined && type !== 0 && type !== 1)) invalid();
  }
  relations(json.relations);
  json.collections.forEach((key) => libraryItem({ libraryID: target.libraryID, key }));
  const keys = new Set([target.key]);
  const rows = affected.map((entry) => {
    const row = exact(entry, 'key,parent,deleted,note,relations');
    const { key } = libraryItem({ libraryID: target.libraryID, key: row.key });
    const parent =
      row.parent === null ? null : libraryItem({ libraryID: target.libraryID, key: row.parent }).key;
    if (
      keys.has(key) ||
      typeof row.deleted !== 'boolean' ||
      (row.note !== null && typeof row.note !== 'string')
    )
      invalid();
    keys.add(key);
    return { key, parent, deleted: row.deleted, note: row.note, relations: relations(row.relations) };
  });
  if (others.some(({ key }) => !rows.some((row) => row.key === key && row.parent === null && !row.deleted)))
    invalid();
  return { master: json, affected: rows };
}
export function reservedBytes(log: ClientLog) {
  // Reserve room to seal an after-guard, settle a failure and flip grant flags.
  const grant = log.grant;
  const switches = grant ? Number(grant.enabled) + Number(grant.tier2Allowed) : 0;
  let growth = switches;
  for (const batch of log.batches) {
    if (!isOpen(batch.state)) continue;
    growth += 40; // Includes setting the approval mode before execution.
    for (const item of batch.items) {
      if (isOpen(item.state)) {
        growth += item.afterGuard === null ? 92 : 30;
        if (item.afterGuard === null && targetsItem(item.details)) growth += 148;
      }
    }
  }
  return bytes(log) + growth;
}
function invalid(): never {
  throw new BridgeError('STATE_STORE_UNAVAILABLE');
}
function validPreview(value: unknown, limit: number): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= limit);
}

function validateMetricsDetails(value: unknown, libraryID: number): MetricsWriteDetails {
  const { metrics } = exact(value, 'metrics');
  const raw = exact(metrics, 'parent,topic,created,siblings,beforeTags,afterTags,preview');
  const parent = libraryItem(raw.parent);
  if (parent.libraryID !== libraryID || !metricTopic(raw.topic) || typeof raw.created !== 'boolean')
    invalid();
  const topic = raw.topic;
  const tags = (value: unknown): MetricTagState => {
    if (!Array.isArray(value) || value.length > 4) invalid();
    return value.map((entry, index) => {
      if (!Array.isArray(entry) || entry.length !== 2) invalid();
      const [tag, type] = entry;
      if (
        (tag !== 'metrics' && tag !== REVIEWED_TAG && tag !== UNREVIEWED_TAG && tag !== 'topic/' + topic) ||
        (type !== 0 && type !== 1) ||
        (index > 0 && value[index - 1][0] >= tag)
      )
        invalid();
      return [tag, type];
    });
  };
  const beforeTags = tags(raw.beforeTags),
    afterTags = tags(raw.afterTags);
  const beforeReview = beforeTags.find(([tag]) => tag === REVIEWED_TAG);
  const afterReview = afterTags.find(([tag]) => tag === REVIEWED_TAG);
  if (beforeReview && afterReview && beforeReview[1] !== afterReview[1]) invalid();
  const grid = (value: unknown): string[][] | null => {
    if (value === null) return null;
    if (
      !Array.isArray(value) ||
      value.length < 1 ||
      value.length > METRICS_FIELDS + 1 ||
      !Array.isArray(value[0]) ||
      value[0][0] !== METRICS_MARKER ||
      value[0].length < 2 ||
      value[0].length > METRICS_RESULTS + 1 ||
      value.some(
        (row) =>
          !Array.isArray(row) ||
          row.length !== value[0].length ||
          row.some((cell) => typeof cell !== 'string'),
      ) ||
      bytes(value) > METRICS_BYTES
    )
      invalid();
    return value;
  };
  let preview = null;
  if (raw.preview !== null) {
    const { before, after } = exact(raw.preview, 'before,after');
    preview = { before: grid(before), after: grid(after) };
    if (!preview.before && !preview.after) invalid();
  }
  return {
    metrics: {
      parent,
      topic,
      created: raw.created,
      siblings: etag(raw.siblings),
      beforeTags,
      afterTags,
      preview,
    },
  };
}

function validateDetails(value: unknown, capability: string, libraryID: number): WriteDetails | null {
  const name = (value: unknown) => {
    const trimmed = operationName(value);
    if (trimmed !== value) invalid();
    return trimmed;
  };
  const collection = (value: unknown) => {
    const identity = libraryItem(value);
    if (identity.libraryID !== libraryID) invalid();
    return identity;
  };
  switch (capability) {
    case 'item.trash': {
      if (exact(value, 'trash').trash !== true) invalid();
      return { trash: true };
    }
    case 'collection.delete': {
      const { collectionTrash, preview } = exact(value, 'collectionTrash,preview');
      const { itemCount, subcollectionCount } = exact(collectionTrash, 'itemCount,subcollectionCount');
      if (
        typeof itemCount !== 'number' ||
        !Number.isSafeInteger(itemCount) ||
        itemCount < 0 ||
        typeof subcollectionCount !== 'number' ||
        !Number.isSafeInteger(subcollectionCount) ||
        subcollectionCount < 0
      )
        invalid();
      if (
        preview !== null &&
        (!Array.isArray(preview) ||
          preview.length > Math.min(subcollectionCount, BATCH_ITEMS) ||
          !preview.every(
            (entry) => typeof entry === 'string' && validPreview(entry, METADATA_PREVIEW_LENGTH),
          ))
      )
        invalid();
      return { collectionTrash: { itemCount, subcollectionCount }, preview };
    }
    case 'item.merge': {
      const { merge, preview } = exact(value, 'merge,preview');
      if (!Array.isArray(merge) || !merge.length || merge.length > MAX_MERGE_OTHERS) invalid();
      const others = merge.map(collection);
      if (new Set(others.map(({ key }) => key)).size !== others.length) invalid();
      if (preview === null) return { merge: others, preview };
      const { titles, fields } = exact(preview, 'titles,fields');
      if (
        !Array.isArray(titles) ||
        titles.length !== others.length ||
        !titles.every((title) => typeof title === 'string' && validPreview(title, METADATA_PREVIEW_LENGTH)) ||
        !Array.isArray(fields) ||
        fields.length > BATCH_ITEMS
      )
        invalid();
      const values = fields.map((entry) => {
        const { field, before, after } = exact(entry, 'field,before,after');
        if (
          typeof field !== 'string' ||
          field.length > METADATA_PREVIEW_LENGTH ||
          !validPreview(before, METADATA_PREVIEW_LENGTH) ||
          !validPreview(after, METADATA_PREVIEW_LENGTH)
        )
          invalid();
        return { field, before, after };
      });
      return { merge: others, preview: { titles, fields: values } };
    }
    case METRICS_WRITE:
      return validateMetricsDetails(value, libraryID);
    case ADD_BY_IDENTIFIER: {
      const { identifier: input, preview, duplicateKey } = exact(value, 'identifier,preview,duplicateKey');
      const identifier = identifierInput(input);
      if (identifier.value !== (input as Identifier).value) invalid();
      if (duplicateKey !== null && (typeof duplicateKey !== 'string' || !/^[A-Z0-9]{8}$/.test(duplicateKey)))
        invalid();
      if (preview === null) return { identifier, preview, duplicateKey };
      const parts = exact(preview, identifierPreviewFields.join(','));
      if (identifierPreviewFields.some((field) => !validPreview(parts[field], METADATA_PREVIEW_LENGTH)))
        invalid();
      return { identifier, preview: parts as IdentifierPreview, duplicateKey };
    }
    case 'metadata.edit': {
      const { metadata } = exact(value, 'metadata');
      if (!Array.isArray(metadata) || !metadata.length) invalid();
      const hasPreview = Object.hasOwn(metadata[0] ?? {}, 'before');
      const entries = metadata.map((entry): MetadataPreview | { field: string } => {
        const { field, before, after, rawBefore, rawAfter } = hasPreview
          ? exact(entry, 'field,before,after', 'rawBefore,rawAfter')
          : exact(entry, 'field');
        if (typeof field !== 'string' || !(field === 'creators' || isMetadataField(field))) invalid();
        if (!hasPreview) return { field };
        if (!validPreview(before, METADATA_PREVIEW_LENGTH) || !validPreview(after, METADATA_PREVIEW_LENGTH))
          invalid();
        if (rawBefore === undefined && rawAfter === undefined) return { field, before, after };
        if (
          field === 'creators' ||
          !validPreview(rawBefore, METADATA_PREVIEW_LENGTH) ||
          !validPreview(rawAfter, METADATA_PREVIEW_LENGTH)
        )
          invalid();
        return { field, before, after, rawBefore, rawAfter };
      });
      const fields = entries.map(({ field }) => field).filter((field) => field !== 'creators');
      if (
        entries.some(({ field }, index) => field === 'creators' && index !== entries.length - 1) ||
        fields.some((field, index) => index > 0 && field <= fields[index - 1]!)
      )
        invalid();
      return { metadata: entries };
    }
    case 'note.replace': {
      const { replacement } = exact(value, 'replacement');
      if (replacement === null) return { replacement };
      const { beforeHTML, afterHTML } = exact(replacement, 'beforeHTML,afterHTML');
      if (
        !validPreview(beforeHTML, NOTE_HISTORY_LENGTH) ||
        typeof afterHTML !== 'string' ||
        afterHTML.length > NOTE_HISTORY_LENGTH
      )
        invalid();
      return { replacement: { beforeHTML, afterHTML } };
    }
    case 'item.tag.add':
    case 'item.tag.remove':
      return { tag: name(exact(value, 'tag').tag) };
    case 'collection.item.add':
    case 'collection.item.remove':
      return { collection: collection(exact(value, 'collection').collection) };
    case 'collection.create': {
      const raw = exact(value, 'name,parent');
      return { name: name(raw.name), parent: raw.parent === null ? null : collection(raw.parent) };
    }
    case 'collection.rename': {
      const raw = exact(value, 'name,previousName');
      if (
        raw.previousName !== null &&
        (typeof raw.previousName !== 'string' || utf8Bytes(raw.previousName) > PREVIOUS_NAME_BYTES)
      )
        invalid();
      return { name: name(raw.name), previousName: raw.previousName };
    }
    default:
      if (value !== null) invalid();
      return null;
  }
}
function validateItem(value: unknown, catalog: readonly Capability[]): OperationItem {
  const row = exact(
    value,
    'id,capability,tier,subject,target,identity,details,baseGuard,before,afterHash,afterGuard,noteTransition,reverses,state,undoState,failureCode',
  );
  const capability = writeCapability(catalog, row.capability);
  const target = libraryItem(row.target);
  const details = validateDetails(row.details, capability.id, target.libraryID);
  const missingName = details && 'previousName' in details && details.previousName === null;
  const inverse = row.reverses !== null;
  const noteEffect = itemNoteEffect(capability, details);
  const metrics = details && 'metrics' in details ? details.metrics : null;
  if (metrics) {
    const writtenTags = new Set((inverse ? metrics.beforeTags : metrics.afterTags).map(([tag]) => tag));
    if (
      !writtenTags.has('metrics') ||
      !writtenTags.has('topic/' + metrics.topic) ||
      writtenTags.has(REVIEWED_TAG) === writtenTags.has(UNREVIEWED_TAG) ||
      (metricsReviewChanged(metrics.beforeTags, metrics.afterTags) && row.tier !== 2)
    )
      invalid();
  }
  const storesBefore =
    !inverse && capability.undo !== 'none' && capability.undo.storesBefore && !(metrics && metrics.created);
  const mayRetainBefore =
    storesBefore && (row.state === 'pending' || row.state === 'unknown' || row.undoState === 'available');
  if (
    !uuid(row.id) ||
    (row.tier !== 2 && row.tier !== capability.tier) ||
    !isState(row.state) ||
    (inverse && (!uuid(row.reverses) || capability.undo === 'none')) ||
    (row.before !== null && (typeof row.before !== 'string' || beforeBytes(row.before) > BEFORE_BYTES)) ||
    (row.before !== null && !mayRetainBefore) ||
    (storesBefore && row.undoState === 'available' && row.before === null) ||
    (missingName && (inverse || row.undoState !== 'unavailable')) ||
    (row.undoState === 'evicted' && !storesBefore) ||
    !undoStates.includes(row.undoState as UndoState) ||
    ((row.state !== 'committed' || inverse || capability.undo === 'none') &&
      row.undoState !== 'unavailable') ||
    (row.state === 'committed' &&
      !inverse &&
      capability.undo !== 'none' &&
      !storesBefore &&
      !missingName &&
      row.undoState === 'unavailable') ||
    ((row.state === 'pending' || row.state === 'conflict') && row.afterGuard !== null) ||
    (row.state === 'committed' && row.afterGuard === null) ||
    (row.failureCode !== null && !failures.includes(row.failureCode as Failure)) ||
    (row.state === 'conflict' &&
      row.failureCode !== 'STATE_CHANGED' &&
      row.failureCode !== 'DUPLICATE' &&
      !(inverse && isDestructiveDetails(details) && row.failureCode === 'TARGET_GONE')) ||
    (row.failureCode === 'TARGET_GONE' && row.state !== 'conflict') ||
    (row.state !== 'conflict' && row.state !== 'failed' && row.failureCode !== null)
  )
    invalid();
  if (
    (lookupFailures.includes(row.failureCode as LookupFailure) &&
      (capability.id !== ADD_BY_IDENTIFIER || inverse)) ||
    (details &&
      'identifier' in details &&
      (details.duplicateKey !== null) !== (row.failureCode === 'DUPLICATE')) ||
    (row.state === 'failed' &&
      lookupFailures.includes(row.failureCode as LookupFailure) &&
      row.afterGuard !== null)
  )
    invalid();
  if (details && 'metadata' in details && typeof row.before === 'string')
    parseMetadataBefore(
      row.before,
      details.metadata.map(({ field }) => field),
    );
  if (details && 'merge' in details) {
    if (details.merge.some(({ key }) => key === target.key)) invalid();
    if (typeof row.before === 'string') parseMergeBefore(row.before, target, details.merge);
  }
  if (details && 'collectionTrash' in details && typeof row.before === 'string')
    parseCollectionTrashBefore(row.before, target.key);
  const subject = libraryItem(row.subject),
    identity = libraryIdentity(row.identity);
  if (
    subject.libraryID !== target.libraryID ||
    identity.libraryID !== target.libraryID ||
    (identity.type === 'group' && row.tier !== 2)
  )
    invalid();
  let noteTransition = null;
  if (row.noteTransition !== null) {
    if (!targetsItem(details) || row.afterGuard === null) invalid();
    const raw = exact(row.noteTransition, 'before,after');
    noteTransition = { before: etag(raw.before), after: etag(raw.after) };
  }
  const baseGuard = row.baseGuard === null ? null : etag(row.baseGuard);
  const creates =
    noteEffect === 'create' || capability.id === 'collection.create' || capability.id === ADD_BY_IDENTIFIER;
  if ((inverse || noteEffect === 'edit' || (details && !creates)) && baseGuard === null) invalid();
  if (!inverse && creates && baseGuard !== null) invalid();
  if (isLibraryChangeDetails(details) && row.afterGuard !== null && row.afterGuard !== row.afterHash)
    invalid();
  if (details) {
    const expected =
      !inverse && metrics
        ? metrics.parent
        : !inverse && 'parent' in details && details.parent
          ? details.parent
          : target;
    if (itemKey(subject) !== itemKey(expected)) invalid();
    if (metrics?.parent.key === target.key) invalid();
    if ('parent' in details && details.parent?.key === target.key) invalid();
    if ('previousName' in details && details.previousName === details.name) invalid();
  }
  return {
    id: row.id,
    capability: capability.id,
    tier: row.tier as 1 | 2,
    subject,
    target,
    identity,
    details,
    baseGuard,
    before: row.before,
    afterHash: etag(row.afterHash),
    afterGuard: row.afterGuard === null ? null : etag(row.afterGuard),
    noteTransition,
    reverses: row.reverses as string | null,
    state: row.state,
    undoState: row.undoState as UndoState,
    failureCode: row.failureCode as Failure | null,
  };
}
const includesState = (items: readonly OperationItem[], state: OperationState) =>
  items.some((item) => item.state === state);
export function batchState(items: readonly OperationItem[]): OperationState {
  // A cancelled tick does not determine the outcome of the selected items.
  const admitted = items.filter((item) => !identifierRefusal(item));
  if (!admitted.length) return 'failed';
  return (
    (['pending', 'unknown', 'conflict', 'failed', 'expired', 'committed'] as const).find((state) =>
      includesState(admitted, state),
    ) ?? 'cancelled'
  );
}
function validateBatch(value: unknown, client: string, catalog: readonly Capability[]): Batch {
  const row = exact(
    value,
    'id,client,capabilities,approval,operatorUndo,state,createdAt,expiresAt,finishedAt,items',
  );
  const items = batchArray(row.items).map((item) => validateItem(item, catalog));
  const capabilities = capabilityIds(items);
  if (
    !uuid(row.id) ||
    row.client !== client ||
    identifierAddCount(items.filter(({ reverses }) => reverses === null)) > IDENTIFIER_BATCH_ITEMS ||
    !isState(row.state) ||
    row.state !== batchState(items) ||
    (row.approval !== null && row.approval !== 'automatic' && row.approval !== 'user') ||
    (row.state === 'pending' && row.approval !== null) ||
    (['unknown', 'committed', 'conflict', 'failed'].includes(row.state) &&
      row.approval === null &&
      !items.every(identifierRefusal)) ||
    typeof row.operatorUndo !== 'boolean' ||
    (row.operatorUndo && items.some((item) => item.reverses === null)) ||
    (row.approval === 'automatic' &&
      items.some((item) => !identifierRefusal(item) && (item.tier !== 1 || item.reverses !== null))) ||
    !timestamp(row.createdAt) ||
    row.expiresAt !== row.createdAt + REVIEW_MS ||
    (isOpen(row.state)
      ? row.finishedAt !== null
      : !timestamp(row.finishedAt) || row.finishedAt < row.createdAt) ||
    JSON.stringify(row.capabilities) !== JSON.stringify(capabilities) ||
    !independentTargets(items) ||
    items.some((item) => (item.reverses === null) !== (items[0]!.reverses === null)) ||
    items.some(
      (item) =>
        item.state !== 'cancelled' &&
        !identifierRefusal(item) &&
        item.state !== row.state &&
        !(row.state === 'conflict' && item.state === 'failed'),
    )
  )
    invalid();
  return {
    id: row.id,
    client,
    capabilities,
    approval: row.approval,
    operatorUndo: row.operatorUndo,
    state: row.state,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    finishedAt: row.finishedAt as number | null,
    items,
  };
}
export function validateLog(
  value: unknown,
  instanceId: string,
  catalog: readonly Capability[],
): OperationLog {
  if (
    value &&
    typeof value === 'object' &&
    'schemaVersion' in value &&
    (value.schemaVersion !== SCHEMA || !('format' in value) || value.format !== FORMAT)
  )
    throw new BridgeError('RE_PAIR_REQUIRED');
  try {
    const raw = exact(value, 'schemaVersion,format,instanceId,clients');
    if (
      raw.schemaVersion !== SCHEMA ||
      raw.format !== FORMAT ||
      raw.instanceId !== instanceId ||
      !Array.isArray(raw.clients) ||
      raw.clients.length > CLIENT_LIMIT
    )
      invalid();
    const ids = new Set<string>();
    const unique = (id: string) => {
      if (ids.has(id)) invalid();
      ids.add(id);
    };
    const clients = raw.clients.map((value): ClientLog => {
      const row = exact(value, 'client,grant,batches,rate');
      if (
        !uuid(row.client) ||
        !Array.isArray(row.batches) ||
        !Array.isArray(row.rate) ||
        row.rate.length > HOURLY_ITEMS
      )
        invalid();
      const client = row.client;
      unique(client);
      let grant = null;
      if (row.grant !== null) {
        const raw = exact(row.grant, 'binding,enabled,automaticCapabilities,tier2Allowed');
        const binding = validateLibraryBinding(raw.binding);
        if (
          !binding.scope.notes ||
          typeof raw.enabled !== 'boolean' ||
          !Array.isArray(raw.automaticCapabilities) ||
          (!raw.enabled && raw.automaticCapabilities.length !== 0) ||
          raw.automaticCapabilities.length > catalog.length ||
          new Set(raw.automaticCapabilities).size !== raw.automaticCapabilities.length ||
          raw.automaticCapabilities.some(
            (id) => !catalog.some((entry) => entry.id === id && allowsAutomatic(entry)),
          ) ||
          typeof raw.tier2Allowed !== 'boolean'
        )
          invalid();
        grant = {
          binding,
          enabled: raw.enabled,
          automaticCapabilities: raw.automaticCapabilities as string[],
          tier2Allowed: raw.tier2Allowed,
        };
      }
      const batches = row.batches.map((value) => validateBatch(value, client, catalog));
      if (
        batches.filter((batch) => batch.state === 'pending' && !batch.operatorUndo).length >
          PENDING_BATCHES ||
        batches.filter((batch) => !isOpen(batch.state)).length > TERMINAL_BATCHES
      )
        invalid();
      for (const batch of batches) {
        unique(batch.id);
        for (const item of batch.items) unique(item.id);
      }
      const rate = row.rate.map((value) => {
        const raw = exact(value, 'at,count');
        if (!timestamp(raw.at) || !timestamp(raw.count) || raw.count < 1 || raw.count > BATCH_ITEMS)
          invalid();
        return { at: raw.at, count: raw.count };
      });
      if (rate.reduce((sum, entry) => sum + entry.count, 0) > HOURLY_ITEMS) invalid();
      const result = { client, grant, batches, rate };
      if (reservedBytes(result) > CLIENT_LOG_BYTES) invalid();
      return result;
    });
    return { ...emptyLog(instanceId), clients };
  } catch {
    return invalid();
  }
}

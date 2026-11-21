/** Library contract 1, carried only by the version 1 bridge.
 * Scope is a durable part of consent, never supplied by model arguments. */
import { BridgeError } from './gateway-error.sys.mjs';
import { isMetadataField, metadataNamePattern, type MetadataFields } from './item-metadata.sys.mjs';
import {
  NOTEBOOK_LABEL,
  NOTEBOOK_CELL,
  NOTEBOOK_FIELDS,
  NOTEBOOK_DICTIONARY_FIELDS,
  metricIssueCodes,
  metricResultsInput,
  metricResultsOutput,
  metricCategories,
  metricLabel,
  notebookBulletsInput,
  notebookMarkers,
  notebookStatuses,
  sourceTypes,
  metricTypes,
  type MetricDefinition,
  type MetricIssue,
  type MetricReadResult,
  type MetricResult,
  type NotebookDraft,
  type NotebookMarker,
  type NotebookSections,
  type NotebookStatus,
} from './notebook-codec.sys.mjs';
export type LibraryItem = { libraryID: number; key: string };
export const NOTEBOOK_DIRECTORY_MAX_IDS = 10000;
export function noteEtag(
  item: LibraryItem & { dateModified: string },
  html: string,
  hash: (text: string) => string,
) {
  return hash(JSON.stringify([item.libraryID, item.key, item.dateModified, html]));
}
export type LibraryScope = { libraries: number[]; notes: boolean; text: boolean };
export type LibraryIdentity = { libraryID: number; type: 'user' | 'group'; groupID: number | null };
export type LibraryDirectoryEntry = {
  libraryID: number;
  name: string;
  libraryType: 'user' | 'group';
  identity: LibraryIdentity;
};
export const libraryOwner = 'zotero-mcp-server@wangshang-one';
export const libraryCapabilities = Object.freeze([
  'library.metadata.read',
  'library.notes.read',
  'library.text.read',
] as const);
export type LibraryBinding = {
  providerId: 'zotero-library';
  owner: typeof libraryOwner;
  contractVersion: 1;
  api: 'library.read.api.v1';
  capabilities: readonly string[];
  scope: LibraryScope;
  identities: readonly LibraryIdentity[];
};
export function exact(value: unknown, required: string, optional = ''): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BridgeError('INVALID_INPUT');
  const raw = value as Record<string, unknown>,
    keys = required ? required.split(',') : [];
  if (
    keys.some((key) => !Object.hasOwn(raw, key)) ||
    Object.keys(raw).some((key) => ![...keys, ...optional.split(',').filter(Boolean)].includes(key))
  )
    throw new BridgeError('INVALID_INPUT');
  return raw;
}
export const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
export function libraryItem(value: unknown): LibraryItem {
  const raw = exact(value, 'libraryID,key');
  if (!positive(raw.libraryID) || typeof raw.key !== 'string' || !/^[A-Z0-9]{8}$/.test(raw.key))
    throw new BridgeError('INVALID_INPUT');
  return { libraryID: raw.libraryID, key: raw.key };
}
export function libraryScope(value: unknown): LibraryScope {
  const raw = exact(value, 'libraries,notes,text');
  if (
    !Array.isArray(raw.libraries) ||
    raw.libraries.length > 64 ||
    raw.libraries.some((id) => !positive(id)) ||
    new Set(raw.libraries).size !== raw.libraries.length ||
    typeof raw.notes !== 'boolean' ||
    typeof raw.text !== 'boolean'
  )
    throw new BridgeError('INVALID_INPUT');
  return {
    libraries: [...(raw.libraries as number[])].sort((a, b) => a - b),
    notes: raw.notes,
    text: raw.text,
  };
}
export function libraryIdentity(value: unknown): LibraryIdentity {
  const raw = exact(value, 'libraryID,type,groupID');
  if (
    !positive(raw.libraryID) ||
    (raw.type !== 'user' && raw.type !== 'group') ||
    (raw.type === 'user' ? raw.groupID !== null : !positive(raw.groupID))
  )
    throw new BridgeError('INVALID_INPUT');
  return { libraryID: raw.libraryID, type: raw.type, groupID: raw.groupID as number | null };
}
export function libraryBinding(scope: LibraryScope, identities: readonly LibraryIdentity[]): LibraryBinding {
  const checked = libraryScope(scope);
  if (!Array.isArray(identities) || identities.length !== checked.libraries.length)
    throw new BridgeError('INVALID_PROVIDER');
  const pins = identities.map(libraryIdentity).sort((a, b) => a.libraryID - b.libraryID);
  if (pins.some((pin, i) => pin.libraryID !== checked.libraries[i]))
    throw new BridgeError('INVALID_PROVIDER');
  return Object.freeze({
    providerId: 'zotero-library',
    owner: libraryOwner,
    contractVersion: 1,
    api: 'library.read.api.v1',
    capabilities: Object.freeze([...libraryCapabilities]),
    scope: Object.freeze({ ...checked, libraries: Object.freeze(checked.libraries) as unknown as number[] }),
    identities: Object.freeze(pins.map((pin) => Object.freeze(pin))),
  });
}
export function validateLibraryBinding(value: unknown): LibraryBinding {
  try {
    const raw = exact(value, 'providerId,owner,contractVersion,api,capabilities,scope,identities'),
      binding = libraryBinding(libraryScope(raw.scope), raw.identities as LibraryIdentity[]);
    for (const key of ['providerId', 'owner', 'contractVersion', 'api', 'capabilities'] as const)
      if (JSON.stringify(raw[key]) !== JSON.stringify(binding[key])) throw new Error();
    return binding;
  } catch {
    throw new BridgeError('INVALID_PROVIDER');
  }
}
export function intersectLibraryScope(first: LibraryScope, second: LibraryScope): LibraryScope {
  return {
    libraries: first.libraries.filter((id) => second.libraries.includes(id)),
    notes: first.notes && second.notes,
    text: first.text && second.text,
  };
}
type Page = { limit: number; cursor?: string };
export type LibraryQuery =
  | ({ kind: 'libraries' } & Page)
  | ({ kind: 'items'; libraryID: number; search?: string; collection?: string; itemType?: string } & Page)
  | ({ kind: 'collections'; libraryID: number } & Page)
  | { kind: 'detail'; item: LibraryItem; editable?: boolean }
  | ({ kind: 'children'; item: LibraryItem; content: 'attachments' | 'notes' | 'annotations' } & Page)
  | ({ kind: 'notebook-list'; collection?: LibraryItem } & NotebookFilters & Page)
  | ({ kind: 'notebook-queue'; collection?: LibraryItem; items?: LibraryItem[] } & Page)
  | { kind: 'notebook-dictionary'; libraryID: number }
  | { kind: 'notebook-validate'; item: LibraryItem }
  | ({ kind: 'notebook-validate'; libraryID: number } & NotebookDraft)
  | { kind: 'text'; item: LibraryItem; mode: 'indexed' | 'pdf-page'; pageIndex?: number; cursor?: string };
export type LibrarySourceQuery = LibraryQuery & { offset: number };
export const isNotebookQuery = (query: LibraryQuery) => query.kind.startsWith('notebook-');
type NotebookFilters = {
  status?: NotebookStatus;
  sourceType?: (typeof sourceTypes)[number];
  category?: string;
  fieldPresent?: string;
  marker?: NotebookMarker;
};

export function matchesNotebookFilter({ fields }: MetricResult, query: NotebookFilters) {
  const source = fields['source type'] === 'abstract only' ? 'abstract' : fields['source type'];
  return (
    (!query.sourceType || source === query.sourceType) &&
    (!query.category || metricCategories(fields.categories).includes(query.category)) &&
    (!query.fieldPresent ||
      (Object.hasOwn(fields, query.fieldPresent) &&
        fields[query.fieldPresent] !== null &&
        fields[query.fieldPresent] !== ''))
  );
}
export function validateLibraryQuery(value: unknown): LibraryQuery {
  try {
    const raw = exact(
      value,
      'kind',
      'libraryID,item,limit,cursor,search,collection,itemType,content,mode,pageIndex,editable,results,sections,append,marker,status,sourceType,category,fieldPresent,items',
    );
    if (
      raw.kind === 'notebook-dictionary' ||
      raw.kind === 'notebook-validate' ||
      raw.kind === 'notebook-list' ||
      raw.kind === 'notebook-queue'
    ) {
      if (raw.kind === 'notebook-dictionary') {
        exact(raw, 'kind,libraryID');
        if (!positive(raw.libraryID)) throw new Error();
        return { kind: raw.kind, libraryID: raw.libraryID };
      }
      if (raw.kind === 'notebook-validate') {
        if ('item' in raw) {
          exact(raw, 'kind,item');
          return { kind: raw.kind, item: libraryItem(raw.item) };
        }
        exact(raw, 'kind,libraryID,results,sections', 'append,marker');
        if (
          !positive(raw.libraryID) ||
          ('append' in raw && raw.append !== true) ||
          ('marker' in raw && !notebookMarkers.includes(raw.marker as NotebookMarker))
        )
          throw new Error();
        return {
          kind: raw.kind,
          libraryID: raw.libraryID,
          results: metricResultsInput(raw.results),
          sections: notebookBulletsInput(raw.sections),
          ...(raw.append === true ? { append: true } : {}),
          ...('marker' in raw ? { marker: raw.marker as NotebookMarker } : {}),
        };
      }
      if (raw.kind === 'notebook-queue') exact(raw, 'kind,limit', 'collection,items,cursor');
      else exact(raw, 'kind,limit', 'collection,cursor,status,sourceType,category,fieldPresent,marker');
      if (
        !positive(raw.limit) ||
        raw.limit > 50 ||
        ('cursor' in raw && (typeof raw.cursor !== 'string' || !/^[a-f0-9-]{36}$/.test(raw.cursor)))
      )
        throw new Error();
      const page = {
        limit: raw.limit,
        ...('cursor' in raw ? { cursor: raw.cursor as string } : {}),
      };
      if (raw.kind === 'notebook-queue') {
        const collection = 'collection' in raw ? libraryItem(raw.collection) : undefined;
        const items = new Map<string, LibraryItem>();
        if ('items' in raw) {
          if (!Array.isArray(raw.items) || !raw.items.length || raw.items.length > NOTEBOOK_DIRECTORY_MAX_IDS)
            throw new Error();
          for (const value of raw.items) {
            const item = libraryItem(value);
            items.set(libraryRowKey({ type: raw.kind, item }), item);
          }
        }
        if (!collection && !items.size) throw new Error();
        return {
          kind: raw.kind,
          ...page,
          ...(collection && { collection }),
          ...(items.size && { items: [...items.values()] }),
        };
      }
      const filters: NotebookFilters = {};
      for (const [key, allowed] of [
        ['status', notebookStatuses],
        ['sourceType', sourceTypes],
        ['marker', notebookMarkers],
      ] as const) {
        if (key in raw && !(allowed as readonly unknown[]).includes(raw[key])) throw new Error();
      }
      for (const key of ['category', 'fieldPresent'] as const) {
        if (!(key in raw)) continue;
        const value = raw[key];
        if (typeof value !== 'string' || !metricLabel(value) || (key === 'category' && value.includes('|')))
          throw new Error();
        filters[key] = value;
      }
      if ('status' in raw) filters.status = raw.status as NotebookFilters['status'];
      if ('sourceType' in raw) filters.sourceType = raw.sourceType as NotebookFilters['sourceType'];
      if ('marker' in raw) filters.marker = raw.marker as NotebookMarker;
      return {
        kind: raw.kind,
        ...page,
        ...filters,
        ...('collection' in raw ? { collection: libraryItem(raw.collection) } : {}),
      };
    }
    const required =
      raw.kind === 'libraries'
        ? 'kind,limit'
        : raw.kind === 'items' || raw.kind === 'collections'
          ? 'kind,libraryID,limit'
          : raw.kind === 'children'
            ? 'kind,item,content,limit'
            : raw.kind === 'detail'
              ? 'kind,item'
              : raw.kind === 'text'
                ? 'kind,item,mode'
                : '';
    if (!required) throw new Error();
    exact(
      raw,
      required,
      raw.kind === 'items'
        ? 'search,collection,itemType,cursor'
        : raw.kind === 'text'
          ? 'pageIndex,cursor'
          : raw.kind === 'detail'
            ? 'editable'
            : 'cursor',
    );
    if ('libraryID' in raw && !positive(raw.libraryID)) throw new Error();
    if ('item' in raw) libraryItem(raw.item);
    if ('editable' in raw && typeof raw.editable !== 'boolean') throw new Error();
    if ('limit' in raw && (!positive(raw.limit) || raw.limit > 50)) throw new Error();
    if ('cursor' in raw && (typeof raw.cursor !== 'string' || !/^[a-f0-9-]{36}$/.test(raw.cursor)))
      throw new Error();
    if ('search' in raw && (typeof raw.search !== 'string' || !raw.search.trim() || raw.search.length > 256))
      throw new Error();
    if ('collection' in raw && (typeof raw.collection !== 'string' || !/^[A-Z0-9]{8}$/.test(raw.collection)))
      throw new Error();
    if ('itemType' in raw && (typeof raw.itemType !== 'string' || !/^[a-zA-Z]{1,64}$/.test(raw.itemType)))
      throw new Error();
    if (raw.kind === 'children' && !['attachments', 'notes', 'annotations'].includes(raw.content as string))
      throw new Error();
    if (
      raw.kind === 'text' &&
      (!['indexed', 'pdf-page'].includes(raw.mode as string) ||
        (raw.mode === 'indexed'
          ? 'pageIndex' in raw
          : !Number.isSafeInteger(raw.pageIndex) ||
            (raw.pageIndex as number) < 0 ||
            (raw.pageIndex as number) >= 10000 ||
            'cursor' in raw))
    )
      throw new Error();
    const normalized: Record<string, unknown> = { kind: raw.kind };
    for (const key of [
      'libraryID',
      'item',
      'editable',
      'content',
      'mode',
      'pageIndex',
      'search',
      'collection',
      'itemType',
      'limit',
      'cursor',
    ])
      if (Object.hasOwn(raw, key)) normalized[key] = key === 'item' ? libraryItem(raw.item) : raw[key];
    return normalized as LibraryQuery;
  } catch {
    throw new BridgeError('INVALID_INPUT');
  }
}
export const metadataFields = [
  'abstractNote',
  'date',
  'DOI',
  'url',
  'publicationTitle',
  'volume',
  'issue',
  'pages',
  'publisher',
  'ISBN',
  'ISSN',
  'language',
  'extra',
] as const;
export type LibraryRow =
  | { type: 'library'; libraryID: number; name: string; libraryType: 'user' | 'group' }
  | { type: 'collection'; item: LibraryItem; name: string; parentKey: string | null }
  | {
      type: 'item';
      item: LibraryItem;
      parent: LibraryItem | null;
      itemType: string;
      title: string;
      fields: Record<string, string>;
      editable?: {
        etag: string;
        fields: MetadataFields;
        reusedFields: string[];
        omittedFields: string[];
        creatorTypes: string[];
      };
      creators: { creatorType: string; firstName: string; lastName: string; name: string }[];
      tags: string[];
      collections: string[];
    }
  | { type: 'attachment'; item: LibraryItem; parent: LibraryItem | null; title: string; contentType: string }
  | { type: 'note'; item: LibraryItem; parent: LibraryItem | null; note: string | null; etag: string }
  | {
      type: 'notebook';
      item: LibraryItem;
      note: LibraryItem | null;
      etag: string | null;
      marker: NotebookMarker | null;
      status: NotebookStatus | null;
      sections: NotebookSections | null;
      results: MetricReadResult[];
      issues: MetricIssue[];
    }
  | { type: 'notebook-queue'; item: LibraryItem }
  | {
      type: 'annotation';
      item: LibraryItem;
      parent: LibraryItem | null;
      annotationType: string;
      text: string;
      comment: string;
      color: string;
      pageLabel: string | null;
      pageIndex: number | null;
    };
export type LibraryResult =
  | { state: 'page'; rows: LibraryRow[]; hasMore: boolean; total: number }
  | { state: 'present'; row: LibraryRow }
  | { state: 'not-found' }
  | {
      state: 'notebook-dictionary';
      libraryID: number;
      notes: LibraryItem[];
      definitions: MetricDefinition[];
      issues: MetricIssue[];
    }
  | { state: 'notebook-validation'; issues: MetricIssue[]; results?: MetricReadResult[] }
  | {
      state: 'text';
      mode: 'indexed' | 'pdf-page';
      text: string;
      hasMore: boolean;
      indexed: 'complete' | 'partial' | null;
      pageIndex: number | null;
      pageLabel: null;
      totalPages: number | null;
    }
  | {
      state: 'unavailable';
      reason:
        | 'missing-file'
        | 'not-indexed'
        | 'unsupported'
        | 'encrypted'
        | 'corrupt'
        | 'empty-text'
        | 'page-out-of-range';
    };
function boundedString(value: unknown, max = 65536): asserts value is string {
  if (typeof value !== 'string') throw new BridgeError('INVALID_OUTPUT');
  if (value.length > max) throw new BridgeError('RESULT_TOO_LARGE');
}
export function projectLibraryRow(value: unknown, scope: LibraryScope, editable = false): LibraryRow {
  const raw = value as Record<string, unknown>;
  if (raw?.type === 'notebook-queue') {
    exact(raw, 'type,item');
    const item = libraryItem(raw.item);
    if (!scope.notes || !scope.libraries.includes(item.libraryID)) throw new BridgeError('INVALID_OUTPUT');
    return { type: raw.type, item };
  }
  if (raw?.type === 'notebook') {
    exact(raw, 'type,item,note,etag,marker,status,sections,results,issues');
    const item = libraryItem(raw.item);
    const note = raw.note === null ? null : libraryItem(raw.note);
    if (
      !scope.notes ||
      !scope.libraries.includes(item.libraryID) ||
      (note !== null && (note.libraryID !== item.libraryID || note.key === item.key)) ||
      (note === null ? raw.etag !== null : typeof raw.etag !== 'string' || !/^[a-f0-9]{64}$/.test(raw.etag))
    )
      throw new BridgeError('INVALID_OUTPUT');
    const etag = raw.etag as string | null;
    const results = metricResultsOutput(raw.results);
    const marker = raw.marker as NotebookMarker | null;
    const status = raw.status as NotebookStatus | null;
    if (
      (marker !== null && (!notebookMarkers.includes(marker) || results.length)) ||
      (status !== null && !notebookStatuses.includes(status)) ||
      (status === null) !== (raw.sections === null) ||
      results.some(({ fields }) => Object.hasOwn(fields, 'status')) ||
      (raw.sections === null && (marker || results.length)) ||
      (!note && raw.sections !== null)
    )
      throw new BridgeError('INVALID_OUTPUT');
    const sections = raw.sections === null ? null : projectMetricSections(raw.sections);
    return {
      type: 'notebook',
      item,
      note,
      etag,
      marker,
      status,
      sections,
      results,
      issues: projectMetricIssues(raw.issues),
    };
  }
  const shape =
    raw?.type === 'library'
      ? 'type,libraryID,name,libraryType'
      : raw?.type === 'collection'
        ? 'type,item,name,parentKey'
        : raw?.type === 'item'
          ? 'type,item,parent,itemType,title,fields,creators,tags,collections'
          : raw?.type === 'attachment'
            ? 'type,item,parent,title,contentType'
            : raw?.type === 'note'
              ? 'type,item,parent,note,etag'
              : raw?.type === 'annotation'
                ? 'type,item,parent,annotationType,text,comment,color,pageLabel,pageIndex'
                : '';
  if (!shape) throw new BridgeError('INVALID_OUTPUT');
  exact(raw, editable && raw.type === 'item' ? shape + ',editable' : shape);
  const id = raw.type === 'library' ? raw.libraryID : libraryItem(raw.item).libraryID;
  if (!scope.libraries.includes(id as number)) throw new BridgeError('INVALID_OUTPUT');
  if ('parent' in raw && raw.parent !== null && libraryItem(raw.parent).libraryID !== id)
    throw new BridgeError('INVALID_OUTPUT');
  if (raw.type === 'library' && !['user', 'group'].includes(raw.libraryType as string))
    throw new BridgeError('INVALID_OUTPUT');
  if (
    raw.type === 'collection' &&
    raw.parentKey !== null &&
    (typeof raw.parentKey !== 'string' || !/^[A-Z0-9]{8}$/.test(raw.parentKey))
  )
    throw new BridgeError('INVALID_OUTPUT');
  for (const key of [
    'name',
    'title',
    'contentType',
    'itemType',
    'annotationType',
    'text',
    'comment',
    'color',
  ])
    if (key in raw) boundedString(raw[key]);
  if (raw.type === 'item') {
    const fields = exact(raw.fields, '', metadataFields.join(','));
    Object.values(fields).forEach((value) => boundedString(value));
    if (Object.hasOwn(raw, 'editable')) {
      const {
        etag,
        fields: extraFields,
        reusedFields,
        omittedFields,
        creatorTypes,
      } = exact(raw.editable, 'etag,fields,reusedFields,omittedFields,creatorTypes');
      if (
        typeof etag !== 'string' ||
        !/^[a-f0-9]{64}$/.test(etag) ||
        !extraFields ||
        typeof extraFields !== 'object' ||
        Array.isArray(extraFields) ||
        !Array.isArray(reusedFields) ||
        !reusedFields.every(
          (field) =>
            typeof field === 'string' &&
            isMetadataField(field) &&
            (field === 'title' || Object.hasOwn(fields, field)) &&
            !Object.hasOwn(extraFields, field),
        ) ||
        !Array.isArray(omittedFields) ||
        !omittedFields.every(
          (field) =>
            typeof field === 'string' &&
            isMetadataField(field) &&
            !Object.hasOwn(extraFields, field) &&
            !reusedFields.includes(field),
        ) ||
        !Array.isArray(creatorTypes) ||
        !creatorTypes.every((type) => typeof type === 'string' && metadataNamePattern.test(type))
      )
        throw new BridgeError('INVALID_OUTPUT');
      for (const [field, value] of Object.entries(extraFields)) {
        if (!isMetadataField(field)) throw new BridgeError('INVALID_OUTPUT');
        if (value !== null) boundedString(value);
      }
    }
    if (
      !Array.isArray(raw.creators) ||
      raw.creators.length > 512 ||
      !Array.isArray(raw.tags) ||
      raw.tags.length > 1024 ||
      !Array.isArray(raw.collections) ||
      raw.collections.length > 1024
    )
      throw new BridgeError('RESULT_TOO_LARGE');
    for (const creator of raw.creators)
      Object.values(exact(creator, 'creatorType,firstName,lastName,name')).forEach((value) =>
        boundedString(value, 4096),
      );
    raw.tags.forEach((value) => boundedString(value, 4096));
    raw.collections.forEach((key) => {
      if (typeof key !== 'string' || !/^[A-Z0-9]{8}$/.test(key)) throw new BridgeError('INVALID_OUTPUT');
    });
  }
  if ((raw.type === 'note' || raw.type === 'annotation') && !scope.notes)
    throw new BridgeError('INVALID_OUTPUT');
  if (raw.type === 'note') {
    if (typeof raw.etag !== 'string' || !/^[a-f0-9]{64}$/.test(raw.etag))
      throw new BridgeError('INVALID_OUTPUT');
    if (raw.note !== null) boundedString(raw.note);
  }
  if (raw.type === 'annotation') {
    if (raw.pageLabel !== null) boundedString(raw.pageLabel, 256);
    if (raw.pageIndex !== null && (!Number.isSafeInteger(raw.pageIndex) || (raw.pageIndex as number) < 0))
      throw new BridgeError('INVALID_OUTPUT');
  }
  const copy = JSON.parse(JSON.stringify(raw));
  if ('item' in copy) copy.item = libraryItem(copy.item);
  if ('parent' in copy && copy.parent !== null) copy.parent = libraryItem(copy.parent);
  return copy as LibraryRow;
}
export function projectLibraryResult(
  value: unknown,
  query: LibraryQuery,
  scope: LibraryScope,
): LibraryResult {
  try {
    const raw = value as Record<string, unknown>;
    if (raw?.state === 'page') {
      exact(raw, 'state,rows,hasMore,total');
      if (
        !('limit' in query) ||
        !Array.isArray(raw.rows) ||
        raw.rows.length > query.limit ||
        typeof raw.hasMore !== 'boolean' ||
        !Number.isSafeInteger(raw.total) ||
        (raw.total as number) < raw.rows.length ||
        (raw.hasMore && raw.rows.length !== query.limit)
      )
        throw new Error();
      const rows = raw.rows.map((row) => projectLibraryRow(row, scope)),
        expected =
          query.kind === 'libraries'
            ? 'library'
            : query.kind === 'collections'
              ? 'collection'
              : query.kind === 'items'
                ? ['attachment', 'note', 'annotation'].includes(query.itemType ?? '')
                  ? query.itemType
                  : 'item'
                : query.kind === 'children'
                  ? ({ attachments: 'attachment', notes: 'note', annotations: 'annotation' } as const)[
                      query.content
                    ]
                  : query.kind === 'notebook-list'
                    ? 'notebook'
                    : query.kind === 'notebook-queue'
                      ? 'notebook-queue'
                      : '';
      const selectedItems =
        query.kind === 'notebook-queue'
          ? new Set(query.items?.map((item) => libraryRowKey({ type: query.kind, item })))
          : undefined;
      if (
        (query.kind === 'notebook-queue' &&
          (raw.total as number) >
            (query.collection ? NOTEBOOK_DIRECTORY_MAX_IDS : (selectedItems?.size ?? 0))) ||
        rows.some(
          (row) =>
            row.type !== expected ||
            (row.type === 'notebook-queue' &&
              query.kind === 'notebook-queue' &&
              row.item.libraryID !== query.collection?.libraryID &&
              !selectedItems?.has(libraryRowKey(row))) ||
            (row.type === 'notebook' &&
              query.kind === 'notebook-list' &&
              ((query.collection && row.item.libraryID !== query.collection.libraryID) ||
                (query.marker !== undefined && row.marker !== query.marker) ||
                (query.status !== undefined && row.status !== query.status) ||
                ((query.sourceType || query.category || query.fieldPresent) &&
                  (!row.results.length ||
                    row.results.some((result) => !matchesNotebookFilter(result, query)))))),
        )
      )
        throw new Error();
      return { state: 'page', rows, hasMore: raw.hasMore, total: raw.total as number };
    }
    if (raw?.state === 'not-found') {
      exact(raw, 'state');
      if (
        query.kind !== 'detail' &&
        query.kind !== 'children' &&
        query.kind !== 'text' &&
        !(query.kind === 'notebook-validate' && 'item' in query)
      )
        throw new Error();
      return { state: 'not-found' };
    }
    if (query.kind === 'notebook-dictionary' && scope.notes) {
      exact(raw, 'state,libraryID,notes,definitions,issues');
      if (
        raw.state !== 'notebook-dictionary' ||
        raw.libraryID !== query.libraryID ||
        !scope.libraries.includes(query.libraryID) ||
        !Array.isArray(raw.notes) ||
        raw.notes.length > 2 ||
        !Array.isArray(raw.definitions) ||
        raw.definitions.length > NOTEBOOK_DICTIONARY_FIELDS
      )
        throw new Error();
      const notes = raw.notes.map(libraryItem);
      if (
        notes.some(({ libraryID }) => libraryID !== query.libraryID) ||
        new Set(notes.map((item) => JSON.stringify(item))).size !== notes.length
      )
        throw new Error();
      const issues = projectMetricIssues(raw.issues);
      if ((notes.length !== 1 && !issues.length) || (issues.length && raw.definitions.length))
        throw new Error();
      return {
        state: raw.state,
        libraryID: query.libraryID,
        notes,
        definitions: raw.definitions.map(projectDefinition),
        issues,
      };
    }
    if (query.kind === 'notebook-validate' && scope.notes) {
      exact(raw, 'state,issues', 'results');
      if (raw.state !== 'notebook-validation') throw new Error();
      return {
        state: raw.state,
        issues: projectMetricIssues(raw.issues),
        ...('results' in raw ? { results: metricResultsOutput(raw.results) } : {}),
      };
    }
    if (raw?.state === 'present') {
      exact(raw, 'state,row');
      if (query.kind !== 'detail') throw new Error();
      const row = projectLibraryRow(raw.row, scope, query.editable === true);
      if (!('item' in row) || JSON.stringify(row.item) !== JSON.stringify(query.item)) throw new Error();
      return { state: 'present', row };
    }
    if (query.kind !== 'text') throw new Error();
    if (raw?.state === 'unavailable') {
      exact(raw, 'state,reason');
      if (
        ![
          'missing-file',
          'not-indexed',
          'unsupported',
          'encrypted',
          'corrupt',
          'empty-text',
          'page-out-of-range',
        ].includes(raw.reason as string)
      )
        throw new Error();
      return {
        state: 'unavailable',
        reason: raw.reason as Extract<LibraryResult, { state: 'unavailable' }>['reason'],
      };
    }
    exact(raw, 'state,mode,text,hasMore,indexed,pageIndex,pageLabel,totalPages');
    boundedString(raw.text, 8192);
    if (
      raw.state !== 'text' ||
      !scope.text ||
      raw.mode !== query.mode ||
      typeof raw.hasMore !== 'boolean' ||
      raw.pageLabel !== null ||
      (raw.totalPages !== null && !positive(raw.totalPages)) ||
      (raw.mode === 'indexed'
        ? !['complete', 'partial'].includes(raw.indexed as string) || raw.pageIndex !== null
        : raw.indexed !== null ||
          raw.pageIndex !== query.pageIndex ||
          raw.hasMore !== false ||
          !positive(raw.totalPages) ||
          (raw.pageIndex as number) >= raw.totalPages)
    )
      throw new Error();
    return JSON.parse(JSON.stringify(raw)) as LibraryResult;
  } catch (error) {
    if (error instanceof BridgeError && error.code === 'RESULT_TOO_LARGE') throw error;
    throw new BridgeError('INVALID_OUTPUT');
  }
}

function projectMetricIssues(value: unknown): MetricIssue[] {
  if (!Array.isArray(value) || value.length > 2 * NOTEBOOK_FIELDS * 50) throw new Error();
  return value.map((entry) => {
    const raw = exact(entry, 'code', 'field,result');
    if (!metricIssueCodes.includes(raw.code as MetricIssue['code'])) throw new Error();
    for (const key of ['field', 'result'])
      if (key in raw && (typeof raw[key] !== 'string' || raw[key].length > NOTEBOOK_LABEL)) throw new Error();
    return raw as MetricIssue;
  });
}

function projectMetricSections(value: unknown): NotebookSections {
  const raw = exact(value, 'innovations,breakthroughs,limitations');
  const keys = ['innovations', 'breakthroughs', 'limitations'] as const;
  const bullets = notebookBulletsInput(
    Object.fromEntries(keys.map((key) => [key, exact(raw[key], 'bullets').bullets])),
    false,
  );
  return Object.fromEntries(keys.map((key) => [key, { bullets: bullets[key] }])) as NotebookSections;
}

function projectDefinition(value: unknown): MetricDefinition {
  const raw = exact(value, 'name,category,unit,type,allowed,description');
  if (
    typeof raw.name !== 'string' ||
    raw.name.length < 1 ||
    raw.name.length > NOTEBOOK_LABEL ||
    typeof raw.category !== 'string' ||
    !metricLabel(raw.category) ||
    raw.category.includes('|') ||
    typeof raw.unit !== 'string' ||
    raw.unit.length > NOTEBOOK_LABEL ||
    !metricTypes.includes(raw.type as MetricDefinition['type']) ||
    !Array.isArray(raw.allowed) ||
    raw.allowed.some((value) => typeof value !== 'string' || value.length > NOTEBOOK_CELL) ||
    typeof raw.description !== 'string' ||
    raw.description.length > NOTEBOOK_CELL
  )
    throw new Error();
  return raw as MetricDefinition;
}

export function libraryRowKey(
  row:
    | Pick<Extract<LibraryRow, { type: 'library' }>, 'type' | 'libraryID'>
    | { type: Exclude<LibraryRow['type'], 'library'>; item: LibraryItem },
) {
  if (row.type === 'library') return String(row.libraryID).padStart(16, '0');
  if (row.type === 'notebook' || row.type === 'notebook-queue')
    return String(row.item.libraryID).padStart(16, '0') + ':' + row.item.key;
  return row.item.key;
}
export type LibraryEnvelope = {
  schema: 'library.read.result.v1';
  requestId: string;
  instanceId: string;
  providerId: 'zotero-library';
  revision: number;
  coverage: { basis: 'authorized-local-library'; network: false };
  data: LibraryResult;
  nextCursor?: string;
};
export interface LibraryReadAPI {
  identity(libraryID: number): LibraryIdentity | undefined;
  revision(): number;
  read(
    query: LibrarySourceQuery,
    scope: LibraryScope,
    signal: AbortSignal,
    check: () => void,
  ): Promise<unknown>;
  close(): void;
}

import { identifierChange } from './capability-catalog.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import {
  doiValue,
  isbnValues,
  LOOKUP_MS,
  type Identifier,
  type IdentifierLookup,
  type IdentifierMetadata,
} from './item-identifier.sys.mjs';
import { creatorSummary, editableMetadata } from './item-metadata-native.sys.mjs';
import {
  isCreator,
  isMetadataField,
  isMetadataText,
  MAX_CREATORS,
  METADATA_PREVIEW_LENGTH,
  METADATA_TEXT_BYTES,
  previewExcerpt,
  type Creator,
} from './item-metadata.sys.mjs';
import type { NativeLibraryChanges } from './library-change-native.sys.mjs';
import type { LibraryItem } from './library-read-contract.sys.mjs';
import { BatchConflict, type Command, type PreparedChange } from './note-mutation.sys.mjs';
import type {
  IdentifierDetails,
  IdentifierPreview,
  LookupFailure,
  OperationItem,
} from './operation-log.sys.mjs';

type Check = () => void;
type Target = OperationItem & { details: IdentifierDetails };
type Schedule = (callback: () => void, ms: number) => () => void;
const translatorKeys = { doi: 'DOI', isbn: 'ISBN', pmid: 'PMID', arxiv: 'arXiv' } as const;
const itemData = ['primaryData', 'creators', 'tags', 'itemData', 'collections', 'relations', 'childItems'];
const mismatch = (): never => {
  throw new BridgeError('STATE_CHANGED');
};

function duplicateValues(doi: string[], isbn: string) {
  return [
    ...new Set([
      ...doi.flatMap((raw) => {
        const value = doiValue(raw);
        return value ? ['doi:' + value] : [];
      }),
      ...isbnValues(isbn).map((value) => 'isbn:' + value),
    ]),
  ];
}

function duplicateValuesFromExtra(extra: string) {
  return [...extra.matchAll(/^(DOI|ISBN):[ \t]*(.+)$/gim)].flatMap(([, field, value]) =>
    field!.toUpperCase() === 'DOI' ? duplicateValues([value!], '') : duplicateValues([], value!),
  );
}

function lookupDeadline(callback: () => void, ms: number) {
  const signal = AbortSignal.timeout(ms);
  signal.addEventListener('abort', callback, { once: true });
  return () => signal.removeEventListener('abort', callback);
}

export class NativeIdentifierAdds {
  constructor(
    private readonly zotero: any,
    private readonly hash: (text: string) => string,
    private readonly collections: NativeLibraryChanges,
    private readonly schedule: Schedule = lookupDeadline,
  ) {}

  async lookup(identifier: Identifier, signal: AbortSignal): Promise<IdentifierLookup> {
    let stopped = signal.aborted;
    let abort: () => void;
    let cancelTimer: () => void;
    const deadline = new Promise<never>((_, reject) => {
      const stop = (code: string) => {
        stopped = true;
        reject(new BridgeError(code));
      };
      abort = () => stop('CANCELLED');
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      cancelTimer = this.schedule(() => stop('TIMEOUT'), LOOKUP_MS);
    });
    const translate = async () => {
      try {
        if (stopped) return [];
        const search = new this.zotero.Translate.Search();
        search.setIdentifier({ [translatorKeys[identifier.type]]: identifier.value });
        // Search's final error is always ERROR_NO_RESULTS, even after a network exception.
        // Observe translator errors before that conversion and stop fallback after cancellation.
        let lookupFailed = false;
        const complete = search.complete.bind(search);
        search.complete = (success: unknown, error: any) => {
          if (stopped) return;
          if (
            success === false &&
            error &&
            error !== search.ERROR_NO_RESULTS &&
            error.status !== 404 &&
            error.status !== 410
          )
            lookupFailed = true;
          return complete(success, error);
        };
        const translators = await search.getTranslators();
        if (stopped || !translators.length) return [];
        search.setTranslator(translators);
        try {
          return (await search.translate({
            libraryID: false,
            saveAttachments: false,
            saveNotes: false,
          })) as any[];
        } catch (error) {
          if (!lookupFailed && error === search.ERROR_NO_RESULTS) return [];
          throw error;
        }
      } catch {
        throw new BridgeError('LOOKUP_FAILED');
      }
    };
    try {
      return { items: await Promise.race([deadline, translate()]) };
    } catch (error) {
      if (signal.aborted) throw new BridgeError('CANCELLED');
      return {
        failureCode: error instanceof BridgeError && error.code === 'TIMEOUT' ? 'TIMEOUT' : 'LOOKUP_FAILED',
      };
    } finally {
      stopped = true;
      cancelTimer!();
      signal.removeEventListener('abort', abort!);
    }
  }

  private bibliographicData(raw: any, identifier: Identifier) {
    if (!raw || typeof raw.itemType !== 'string') return;
    const type = this.zotero.ItemTypes.getID(raw.itemType);
    if (!type || !new this.zotero.Item(type).isRegularItem()) return;
    // Explicitly copy Zotero fields and creator names. Translator-supplied child objects,
    // relationships, tags, local paths, IDs and collection memberships never reach fromJSON.
    const json: IdentifierMetadata['json'] = { itemType: raw.itemType };
    const omitted = new Set<string>();
    const itemFields = this.zotero.ItemFields;
    const fieldForType = (id: number) => {
      const mappedID = itemFields.isValidForType(id, type)
        ? id
        : itemFields.getFieldIDFromTypeAndBase(type, id);
      return Number.isInteger(mappedID) ? (itemFields.getName(mappedID) as string) : undefined;
    };
    const metadataText = (field: string, value: unknown) => {
      const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
      return typeof text === 'string' && isMetadataText(field, text) ? text : undefined;
    };
    const setField = (field: string, text: string | undefined) => {
      const fieldID = itemFields.getID(field);
      if (!Number.isInteger(fieldID) || fieldID < 0) return;
      const name = fieldForType(fieldID);
      if (!name || text === undefined) omitted.add(field);
      else if (name === field || !Object.hasOwn(json, name)) json[name] = text;
    };
    for (const [field, value] of Object.entries(raw)) {
      if (!isMetadataField(field) || field === 'DOI' || field === 'ISBN') continue;
      setField(
        field,
        field === 'accessDate' && value === 'CURRENT_TIMESTAMP' ? undefined : metadataText(field, value),
      );
    }
    if (Object.hasOwn(raw, 'creators')) {
      const creatorTypes = this.zotero.CreatorTypes;
      const roles = new Set(creatorTypes.getTypesForItemType(type).map(({ name }: { name: string }) => name));
      const primaryID = creatorTypes.getPrimaryIDForType(type);
      const primary = primaryID ? creatorTypes.getName(primaryID) : undefined;
      const creators: Creator[] = [];
      if (!Array.isArray(raw.creators)) omitted.add('creators');
      else {
        for (const creator of raw.creators) {
          if (creators.length === MAX_CREATORS) {
            omitted.add('creators');
            break;
          }
          const { creatorType = primary, firstName, lastName, name, fieldMode } = creator ?? {};
          const candidate =
            fieldMode === 1 || name !== undefined
              ? { creatorType, name: name ?? lastName }
              : { creatorType, firstName: firstName ?? '', lastName: lastName ?? '' };
          if (
            (fieldMode === undefined || fieldMode === 0 || fieldMode === 1) &&
            isCreator(candidate, true) &&
            roles.has(candidate.creatorType)
          )
            creators.push(candidate);
          else omitted.add('creators');
        }
      }
      if (creators.length) json.creators = creators;
    }
    const doi = doiValue(metadataText('DOI', raw.DOI) ?? '');
    if (Object.hasOwn(raw, 'DOI') && !doi) omitted.add('DOI');
    const isbns = isbnValues(metadataText('ISBN', raw.ISBN) ?? '');
    if (Object.hasOwn(raw, 'ISBN') && !isbns.length) omitted.add('ISBN');
    const fallback: { field: 'DOI' | 'ISBN'; value: string }[] = [];
    const storeIdentifiers = (field: 'DOI' | 'ISBN', found: string[]) => {
      const requested = identifier.type === field.toLowerCase() ? identifier.value : undefined;
      const values = requested ? [...new Set([requested, ...found])] : found;
      if (!values.length) return;
      const name = fieldForType(itemFields.getID(field));
      if (name) {
        const text = field === 'DOI' ? values[0]! : values.join(' ');
        const valid = metadataText(field, text);
        json[name] = valid ?? values[0]!;
        if (valid === undefined) omitted.add(field);
        return;
      }
      for (const value of values) {
        const entry = { field, value };
        if (value === requested) fallback.unshift(entry);
        else fallback.push(entry);
      }
    };
    storeIdentifiers('DOI', doi ? [doi] : []);
    storeIdentifiers('ISBN', isbns);
    if (fallback.length) {
      const extra = typeof json.extra === 'string' ? json.extra : '';
      const existing = new Set(duplicateValuesFromExtra(extra));
      const encoder = new TextEncoder();
      let bytes = 0;
      const lines = fallback.flatMap(({ field, value }) => {
        const line = field + ': ' + value;
        const next = bytes + encoder.encode(line).length + Number(bytes > 0);
        if (next > METADATA_TEXT_BYTES) {
          omitted.add(field);
          return [];
        }
        bytes = next;
        return [{ line, present: existing.has(field.toLowerCase() + ':' + value) }];
      });
      const combined = [extra, ...lines.filter(({ present }) => !present).map(({ line }) => line)]
        .filter(Boolean)
        .join('\n');
      if (isMetadataText('extra', combined)) json.extra = combined;
      else {
        json.extra = lines.map(({ line }) => line).join('\n');
        omitted.add('extra');
      }
    }
    return { json, omitted, doi, isbns };
  }

  private populate(item: any, json: IdentifierMetadata['json']) {
    item.fromJSON(json);
    if (!item.isRegularItem()) throw new BridgeError('LOOKUP_FAILED');
    return item;
  }

  private preview(item: any): IdentifierPreview {
    const excerpt = (text: string) => previewExcerpt(text || null, METADATA_PREVIEW_LENGTH);
    return {
      title: excerpt(String(item.getDisplayTitle() || '')),
      creators: excerpt(creatorSummary((item.getCreatorsJSON() as Creator[]).slice(0, MAX_CREATORS))),
      year: /^\d{4}/.exec(item.getField('date', true, true))?.[0] || null,
      publication: excerpt(
        String(
          item.getField('publicationTitle', false, true) || item.getField('publisher', false, true) || '',
        ),
      ),
      itemType: excerpt(this.zotero.ItemTypes.getLocalizedString(item.itemTypeID) || item.itemType),
    };
  }

  private async duplicate(libraryID: number, values: string[], check: Check) {
    if (!values.length) return undefined;
    const fields = ['DOI', 'ISBN', 'extra'].map((name) => this.zotero.ItemFields.getID(name));
    // Read fields from the current transaction, including any earlier save in this selection.
    const rows = await this.zotero.DB.queryAsync(
      `SELECT items.key, itemData.fieldID, itemDataValues.value
       FROM items JOIN itemData USING (itemID) JOIN itemDataValues USING (valueID)
       WHERE items.libraryID = ? AND itemData.fieldID IN (?, ?, ?)
       AND items.itemID NOT IN (SELECT itemID FROM deletedItems)
       ORDER BY items.itemID`,
      [libraryID, ...fields],
    );
    check();
    const wanted = new Set(values);
    for (const row of rows) {
      const { key, fieldID, value } = row;
      const candidates =
        fieldID === fields[0]
          ? duplicateValues([String(value)], '')
          : fieldID === fields[1]
            ? duplicateValues([], String(value))
            : duplicateValuesFromExtra(String(value));
      if (candidates.some((candidate) => wanted.has(candidate))) return key as string;
    }
    return undefined;
  }

  async prepare(command: Command, check: Check, lookup?: IdentifierLookup): Promise<PreparedChange> {
    const { libraryID } = command.subject;
    if (command.source) {
      const source = command.source;
      if (!source.afterGuard || !source.details || !('identifier' in source.details))
        throw new BridgeError('FORBIDDEN');
      const item = await this.getItem(source.target, check);
      return {
        target: source.target,
        baseGuard: source.afterGuard,
        before: null,
        afterHash: source.afterHash,
        details: source.details,
        preview: {
          parentTitle: null,
          beforeHTML: null,
          afterHTML: null,
          text: null,
          identifierPreview:
            item && item.isRegularItem() && !item.hasChanged() ? this.preview(item) : undefined,
        },
      };
    }
    const { identifier, collection } = identifierChange(command.input);
    const destination = await this.collections.itemDestination(libraryID, collection, check);
    const target = { libraryID, key: this.zotero.Utilities.generateObjectKey() as string };
    if (await this.zotero.Items.getByLibraryAndKeyAsync(libraryID, target.key)) mismatch();
    check();
    const details: IdentifierDetails = { identifier, preview: null, duplicateKey: null };
    const prepared: PreparedChange = {
      target,
      before: null,
      baseGuard: null,
      afterHash: this.hash(JSON.stringify(identifier)),
      details,
      preview: {
        parentTitle: null,
        beforeHTML: null,
        afterHTML: null,
        text: null,
        labels: { collectionPath: destination.path },
      },
    };
    const refuse = (failureCode: LookupFailure, duplicateKey?: string) => ({
      ...prepared,
      failureCode,
      details: { ...details, duplicateKey: duplicateKey ?? null },
    });
    const inputValues =
      identifier.type === 'doi' || identifier.type === 'isbn'
        ? [identifier.type + ':' + identifier.value]
        : [];
    const existing = await this.duplicate(libraryID, inputValues, check);
    if (existing) return refuse('DUPLICATE', existing);
    if (!lookup) return prepared;
    if ('failureCode' in lookup) return refuse(lookup.failureCode);
    let json: IdentifierMetadata['json'];
    let preview: IdentifierPreview;
    let omissions: string | null;
    let values: string[];
    try {
      let candidate;
      for (const raw of lookup.items) {
        candidate = this.bibliographicData(raw, identifier);
        if (candidate) break;
      }
      if (!candidate) return refuse('NOT_FOUND');
      json = candidate.json;
      omissions = previewExcerpt([...candidate.omitted].sort().join(', ') || null, METADATA_PREVIEW_LENGTH);
      const item = this.populate(new this.zotero.Item(this.zotero.ItemTypes.getID(json.itemType)), json);
      values = [
        ...new Set([
          ...inputValues,
          ...(candidate.doi ? ['doi:' + candidate.doi] : []),
          ...candidate.isbns.map((isbn) => 'isbn:' + isbn),
          ...duplicateValues([String(item.getField('DOI'))], String(item.getField('ISBN'))),
          ...duplicateValuesFromExtra(String(item.getField('extra'))),
        ]),
      ];
      preview = this.preview(item);
    } catch {
      check();
      return refuse('LOOKUP_FAILED');
    }
    check();
    const match = await this.duplicate(libraryID, values, check);
    if (match) return refuse('DUPLICATE', match);
    details.preview = preview;
    prepared.preview.identifierPreview = preview;
    if (omissions) prepared.preview.identifierOmissions = omissions;
    return { ...prepared, identifierMetadata: { json, duplicateValues: values } };
  }

  private async getItem(target: LibraryItem, check: Check) {
    const item = await this.zotero.Items.getByLibraryAndKeyAsync(target.libraryID, target.key);
    check();
    if (!item || !item.isRegularItem() || item.hasChanged()) return item;
    for (const type of itemData) {
      await item.loadDataType(type);
      check();
    }
    await item.reload(itemData, true);
    check();
    return item;
  }

  private fingerprint(item: any) {
    const sort = (values: unknown[]) => [...values].sort();
    const etag = this.hash(
      JSON.stringify([
        editableMetadata(this.zotero, item, this.hash).etag,
        item.dateAdded,
        item.dateModified,
        Boolean(item.deleted),
        Boolean(item.inPublications),
        sort(
          item
            .getTags()
            .map(({ tag, type }: { tag: string; type: number }) => JSON.stringify([tag, type ?? 0])),
        ),
        sort(item.getCollections(true)),
        Object.entries(item.getRelations())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([predicate, values]) => [predicate, sort(values as string[])]),
        sort(item.getNotes(true)),
        sort(item.getAttachments(true)),
      ]),
    );
    return { afterGuard: etag, afterHash: etag };
  }

  async preflight(command: Command, row: Target, metadata: IdentifierMetadata | undefined, check: Check) {
    const { libraryID } = row.target;
    const item = await this.getItem(row.target, check);
    if (row.reverses) {
      if (!this.zotero.Libraries.get(libraryID)?.editable || (item && !item.isEditable()))
        throw new BridgeError('FORBIDDEN');
      if (
        !item ||
        !item.isRegularItem() ||
        item.hasChanged() ||
        item.deleted ||
        this.fingerprint(item).afterGuard !== row.baseGuard
      )
        mismatch();
      return { identifierAdd: true as const, item, destination: null, duplicateKey: undefined };
    }
    if (item) mismatch();
    if (!metadata) throw new BridgeError('NATIVE_FAILED');
    const { collection } = identifierChange(command.input);
    const { collection: destination } = await this.collections.itemDestination(libraryID, collection, check);
    const duplicateKey = await this.duplicate(libraryID, metadata.duplicateValues, check);
    return { identifierAdd: true as const, item: null, destination, duplicateKey };
  }

  async apply(
    row: Target,
    state: Awaited<ReturnType<NativeIdentifierAdds['preflight']>>,
    metadata: IdentifierMetadata | undefined,
    check: Check,
    saveStarted: () => void,
    track: (object: any, types: string[], manager?: any) => void,
  ) {
    let { item } = state;
    if (row.reverses) {
      // A selected earlier mutation can also change the target during the transaction.
      if (this.fingerprint(item).afterGuard !== row.baseGuard) throw new BatchConflict([row.id]);
      track(item, itemData);
      item.deleted = true;
    } else {
      if (!metadata) throw new BridgeError('NATIVE_FAILED');
      const duplicateKey = await this.duplicate(row.target.libraryID, metadata.duplicateValues, check);
      if (duplicateKey) throw new BatchConflict([], new Map([[row.id, duplicateKey]]));
      item = new this.zotero.Item(this.zotero.ItemTypes.getID(metadata.json.itemType));
      item.libraryID = row.target.libraryID;
      item.key = row.target.key;
      await item.loadPrimaryData();
      check();
      track(item, [], this.zotero.Items);
      this.populate(item, metadata.json);
      if (state.destination) {
        track(state.destination, ['childItems']);
        item.addToCollection(state.destination.id);
      }
    }
    saveStarted();
    if (!(await item.save())) throw new BridgeError('NATIVE_FAILED');
    await item.reload(itemData, true);
    check();
    return this.fingerprint(item);
  }

  async reconcile(row: OperationItem, check: Check) {
    const item = await this.getItem(row.target, check);
    if (!item) return row.reverses ? 'unknown' : 'failed';
    if (!item.isRegularItem() || item.hasChanged()) return 'unknown';
    const { afterGuard } = this.fingerprint(item);
    if (Boolean(item.deleted) === !!row.reverses && afterGuard === row.afterGuard) return 'committed';
    if (!item.deleted && afterGuard === row.baseGuard) return 'failed';
    return 'unknown';
  }
}

import { metadataChange } from './capability-catalog.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import {
  isMetadataField,
  METADATA_PREVIEW_LENGTH,
  metadataSelection,
  parseMetadataBefore,
  previewExcerpt,
  type Creator,
  type MetadataPreview,
  type MetadataValues,
} from './item-metadata.sys.mjs';
import type { LibraryItem } from './library-read-contract.sys.mjs';
import type { Command, PreparedChange } from './note-mutation.sys.mjs';
import type { OperationItem } from './operation-log.sys.mjs';

type Hash = (text: string) => string;
type Check = () => void;
type NativeCreator = { creatorType: string; name?: string; firstName?: string; lastName?: string };
const dataTypes = ['itemData', 'creators'];
const editTypes = ['primaryData', ...dataTypes];
const mismatch = (): never => {
  throw new BridgeError('STATE_CHANGED');
};

function fieldNames(zotero: any, item: any): string[] {
  return zotero.ItemFields.getItemTypeFields(item.itemTypeID)
    .map((id: number) => zotero.ItemFields.getName(id))
    .filter(isMetadataField)
    .sort();
}

function creatorTypes(zotero: any, item: any): string[] {
  return zotero.CreatorTypes.getTypesForItemType(item.itemTypeID).map(({ name }: { name: string }) => name);
}

function fieldValue(item: any, field: string, raw = true): string | null {
  const value = item.getField(field, raw);
  return value === false || value === '' || value == null ? null : String(value);
}

function snapshot(item: any, selection: string[], raw = true): MetadataValues {
  return {
    fields: Object.fromEntries(
      selection.filter((field) => field !== 'creators').map((field) => [field, fieldValue(item, field, raw)]),
    ),
    ...(selection.includes('creators')
      ? {
          creators: item.getCreatorsJSON().map(
            (creator: NativeCreator): Creator =>
              typeof creator.name === 'string'
                ? { creatorType: creator.creatorType, name: creator.name }
                : {
                    creatorType: creator.creatorType,
                    firstName: creator.firstName ?? '',
                    lastName: creator.lastName ?? '',
                  },
          ),
        }
      : {}),
  };
}

function metadataEtag(item: any, fields: string[], hash: Hash) {
  return hash(
    JSON.stringify([item.libraryID, item.key, item.itemType, snapshot(item, [...fields, 'creators'])]),
  );
}

export function editableMetadata(zotero: any, item: any, hash: Hash) {
  const names = fieldNames(zotero, item);
  return {
    etag: metadataEtag(item, names, hash),
    fields: snapshot(item, names, false).fields,
    creatorTypes: creatorTypes(zotero, item),
  };
}

function setValues(item: any, { fields, creators }: MetadataValues) {
  for (const [field, value] of Object.entries(fields)) item.setField(field, value ?? false);
  if (creators) item.setCreators(creators);
}

export function creatorSummary(creators: Creator[]) {
  const part = (name: string) => (/[,"]/.test(name) ? JSON.stringify(name) : name);
  return creators
    .map((creator) => {
      const name =
        'name' in creator
          ? `${part(creator.name)} [single field]`
          : `${part(creator.lastName)},${creator.firstName ? ' ' + part(creator.firstName) : ''}`;
      return `${name} (${creator.creatorType})`;
    })
    .join(', ');
}

function validAccessDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}(?: (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/.test(value)) return false;
  const day = value.slice(0, 10);
  const date = new Date(day);
  return !Number.isNaN(date.valueOf()) && date.toISOString().startsWith(day);
}

function fieldPreview(field: string, current: any, proposed: any): MetadataPreview {
  const before = fieldValue(current, field, false);
  const after = fieldValue(proposed, field, false);
  const rawBefore = fieldValue(current, field);
  const rawAfter = fieldValue(proposed, field);
  return {
    field,
    before,
    after,
    ...(rawBefore !== before || rawAfter !== after ? { rawBefore, rawAfter } : {}),
  };
}

export class NativeItemMetadata {
  constructor(
    private readonly zotero: any,
    private readonly hash: Hash,
  ) {}

  private desired(command: Command, selection: string[]): MetadataValues {
    return command.source
      ? parseMetadataBefore(command.source.before!, selection)
      : metadataChange(command.input);
  }

  private async inspect(target: LibraryItem, check: Check, newEdit = false) {
    const item = await this.zotero.Items.getByLibraryAndKeyAsync(target.libraryID, target.key);
    check();
    if (!item || item.hasChanged()) mismatch();
    await item.reload(['primaryData'], true);
    check();
    if (item.deleted || item.hasChanged()) mismatch();
    if (!item.isRegularItem()) throw new BridgeError(newEdit ? 'INVALID_INPUT' : 'STATE_CHANGED');
    for (const type of dataTypes) {
      await item.loadDataType(type);
      check();
    }
    await item.reload(dataTypes, true);
    check();
    if (item.hasChanged()) mismatch();
    return { item, fields: fieldNames(this.zotero, item) };
  }

  private editable(item: any) {
    if (!item.isEditable() || !this.zotero.Libraries.get(item.libraryID)?.editable)
      throw new BridgeError('FORBIDDEN');
  }

  private selectedGuard(item: any, selection: string[]) {
    return this.hash(JSON.stringify([item.itemType, snapshot(item, selection)]));
  }

  async prepare(command: Command, check: Check): Promise<PreparedChange> {
    const source = command.source;
    const edit = source ? undefined : metadataChange(command.input);
    const target = source?.target ?? edit!.item;
    const { item, fields } = await this.inspect(target, check, !!edit);
    this.editable(item);
    const details = source?.details;
    if (source && (!source.before || !source.afterGuard || !details || !('metadata' in details)))
      throw new BridgeError('FORBIDDEN');
    const selection = source ? this.selection(source) : metadataSelection(edit!);
    const desired = edit ?? this.desired(command, selection);
    const roles = desired.creators ? new Set(creatorTypes(this.zotero, item)) : null;
    const valid =
      Object.keys(desired.fields).every((field) => fields.includes(field)) &&
      (!desired.creators || desired.creators.every(({ creatorType }) => roles!.has(creatorType)));
    if (!valid) throw new BridgeError(source ? 'STATE_CHANGED' : 'INVALID_INPUT');
    if (edit) {
      const { ItemFields, Date } = this.zotero;
      for (const [field, value] of Object.entries(edit.fields)) {
        if (value === null) continue;
        const text = value.trim();
        if (
          field === 'accessDate'
            ? !validAccessDate(text)
            : ItemFields.isDate(ItemFields.getID(field)) && Date.isMultipart(text)
        )
          throw new BridgeError('INVALID_INPUT');
      }
    }

    const baseGuard = source?.afterHash ?? edit!.baseEtag;
    if (!source && metadataEtag(item, fields, this.hash) !== baseGuard) mismatch();

    // Use Zotero's setters to preview and verify the saved state, including normalized legacy values on undo.
    const proposed = new this.zotero.Item(item.itemTypeID);
    try {
      setValues(proposed, desired);
    } catch {
      throw new BridgeError(source ? 'STATE_CHANGED' : 'INVALID_INPUT');
    }
    const before = snapshot(item, selection);
    const after = snapshot(proposed, selection);
    const afterHash = this.selectedGuard(proposed, selection);
    if (source && afterHash === baseGuard && this.selectedGuard(item, selection) === baseGuard)
      throw new BridgeError('NOTHING_TO_UNDO');
    if (edit && typeof edit.fields.accessDate === 'string' && after.fields.accessDate === null)
      throw new BridgeError('INVALID_INPUT');
    if (
      !source &&
      (Object.keys(after.fields).some((field) => before.fields[field] === after.fields[field]) ||
        (after.creators && JSON.stringify(before.creators) === JSON.stringify(after.creators)))
    )
      throw new BridgeError('INVALID_INPUT');

    const metadata = selection.map(
      (field): MetadataPreview =>
        field === 'creators'
          ? { field, before: creatorSummary(before.creators!), after: creatorSummary(after.creators!) }
          : fieldPreview(field, item, proposed),
    );
    const excerpt = (value: string | null) => previewExcerpt(value, METADATA_PREVIEW_LENGTH);
    return {
      target,
      baseGuard,
      before: source ? null : JSON.stringify(before),
      afterHash,
      details: {
        metadata: metadata.map(({ field, before, after, rawBefore, rawAfter }) => ({
          field,
          before: excerpt(before),
          after: excerpt(after),
          ...(rawBefore !== undefined && rawAfter !== undefined
            ? { rawBefore: excerpt(rawBefore), rawAfter: excerpt(rawAfter) }
            : {}),
        })),
      },
      preview: {
        parentTitle: null,
        beforeHTML: null,
        afterHTML: null,
        text: null,
        labels: { itemTitle: this.title(item) },
        metadata,
      },
    };
  }

  private guard(row: OperationItem, item: any, fields: string[], selection: string[]) {
    if (selection.some((field) => field !== 'creators' && !fields.includes(field))) mismatch();
    return row.reverses ? this.selectedGuard(item, selection) : metadataEtag(item, fields, this.hash);
  }

  async preflight(row: OperationItem, check: Check) {
    const { item, fields } = await this.inspect(row.target, check);
    this.editable(item);
    const selection = this.selection(row);
    if (this.guard(row, item, fields, selection) !== row.baseGuard) mismatch();
    return { item, metadataSelection: selection };
  }

  private selection({ details }: OperationItem) {
    if (!details || !('metadata' in details)) throw new BridgeError('NATIVE_FAILED');
    return details.metadata.map(({ field }) => field);
  }

  async apply(
    command: Command,
    row: OperationItem,
    { item, metadataSelection: selection }: Awaited<ReturnType<NativeItemMetadata['preflight']>>,
    check: Check,
    saveStarted: () => void,
    track: (object: any, types: string[]) => void,
  ) {
    track(item, editTypes);
    setValues(item, this.desired(command, selection));
    saveStarted();
    if (!(await item.save())) throw new BridgeError('NATIVE_FAILED');
    await item.reload(editTypes, true);
    check();
    const afterHash = this.selectedGuard(item, selection);
    if (afterHash !== row.afterHash) throw new BridgeError('NATIVE_FAILED');
    return { afterHash, afterGuard: metadataEtag(item, fieldNames(this.zotero, item), this.hash) };
  }

  async reconcile(row: OperationItem, check: Check) {
    const { item, fields } = await this.inspect(row.target, check);
    const selection = this.selection(row);
    if (
      row.afterGuard !== null &&
      metadataEtag(item, fields, this.hash) === row.afterGuard &&
      this.selectedGuard(item, selection) === row.afterHash
    )
      return 'committed';
    return this.guard(row, item, fields, selection) === row.baseGuard ? 'failed' : 'unknown';
  }

  async describe(row: OperationItem, check: Check) {
    const { item } = await this.inspect(row.target, check);
    return { itemTitle: this.title(item) };
  }

  private title(item: any) {
    return previewExcerpt(String(item.getDisplayTitle()), METADATA_PREVIEW_LENGTH)!;
  }
}

import { BridgeError } from './gateway-error.sys.mjs';
import {
  exact,
  libraryItem,
  positive,
  validateLibraryQuery,
  type LibraryItem,
} from './library-read-contract.sys.mjs';
import { validateTrackerReadQuery } from './tracker-read-contract.sys.mjs';
import {
  hasDisallowedControls,
  metadataCreatorsInput,
  metadataFieldsInput,
  type Creator,
  type MetadataFields,
} from './item-metadata.sys.mjs';
import { ADD_BY_IDENTIFIER, identifierInput, type Identifier } from './item-identifier.sys.mjs';
import {
  NOTEBOOK_MY_NOTES,
  NOTEBOOK_WRITE,
  metricResultsInput,
  notebookBulletsInput,
  notebookMarkers,
  type MetricResult,
  type NotebookBullets,
  type NotebookMarker,
} from './notebook-codec.sys.mjs';

export const NOTE_TEXT_BYTES = 64 * 1024;
export const hashPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
export const utf8Bytes = (value: string) => encoder.encode(value).length;

export function noteText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.includes('\0') ||
    utf8Bytes(value) > NOTE_TEXT_BYTES
  )
    throw new BridgeError('INVALID_INPUT');
  return value;
}
export function etag(value: unknown): string {
  if (typeof value !== 'string' || !hashPattern.test(value)) throw new BridgeError('INVALID_INPUT');
  return value;
}

export function operationName(value: unknown): string {
  if (typeof value !== 'string' || hasDisallowedControls(value)) throw new BridgeError('INVALID_INPUT');
  const name = value.trim();
  if (!name.length || name.length > 255) throw new BridgeError('INVALID_INPUT');
  return name;
}

type InputField =
  | 'item'
  | 'mergeItems'
  | 'optionalCollection'
  | 'library'
  | 'name'
  | 'noteText'
  | 'etag'
  | 'metadataFields'
  | 'optionalCreators'
  | 'identifier'
  | 'notebookResults'
  | 'notebookSections'
  | 'optionalNotebookAppend'
  | 'optionalNotebookMarker'
  | 'notebookNote'
  | 'myNotesText'
  | 'optionalMyNotesReplace'
  | 'optionalNotebookNote';
type FieldValue = {
  item: LibraryItem;
  mergeItems: LibraryItem[];
  optionalCollection: LibraryItem | undefined;
  library: number;
  name: string;
  noteText: string;
  etag: string;
  metadataFields: MetadataFields;
  optionalCreators: Creator[] | undefined;
  identifier: Identifier;
  notebookResults: MetricResult[];
  notebookSections: NotebookBullets;
  optionalNotebookAppend: true | undefined;
  optionalNotebookMarker: NotebookMarker | undefined;
  notebookNote: { item: LibraryItem; baseEtag: string };
  myNotesText: string;
  optionalMyNotesReplace: true | undefined;
  optionalNotebookNote: { item: LibraryItem; baseEtag: string } | undefined;
};
type Fields = Readonly<Record<string, InputField>>;
type Input<F extends Fields> = { [K in keyof F]: FieldValue[F[K]] };
type UndoStrategy = 'none' | { action: string; storesBefore: boolean };
type WriteCapability = {
  id: string;
  tier: 1 | 2;
  autoAllowed: boolean;
  noteEffect?: 'create' | 'edit' | 'notebook';
  inputSchema: Fields;
  objects: readonly string[];
  undo: UndoStrategy;
  targetField: string;
};
export type Capability =
  | (WriteCapability & ({ tier: 1; undo: Exclude<UndoStrategy, 'none'> } | { tier: 2; autoAllowed: false }))
  | {
      id: string;
      tier: 0 | 'reserved';
      autoAllowed: false;
      inputSchema: ((input: unknown) => unknown) | null;
      objects: readonly string[];
      undo: 'none';
    };

const noteCapabilities = [
  {
    id: 'note.create',
    tier: 1,
    autoAllowed: true,
    noteEffect: 'create',
    inputSchema: { parent: 'item', text: 'noteText' },
    objects: ['regular-item', 'child-note'],
    undo: { action: 'trash-created-note', storesBefore: false },
    targetField: 'parent',
  },
  {
    id: 'note.append',
    tier: 1,
    autoAllowed: true,
    noteEffect: 'edit',
    inputSchema: { item: 'item', baseEtag: 'etag', text: 'noteText' },
    objects: ['note'],
    undo: { action: 'restore-note-html', storesBefore: true },
    targetField: 'item',
  },
  {
    id: 'note.replace',
    tier: 1,
    autoAllowed: true,
    noteEffect: 'edit',
    inputSchema: { item: 'item', baseEtag: 'etag', text: 'noteText' },
    objects: ['note'],
    undo: { action: 'restore-note-html', storesBefore: true },
    targetField: 'item',
  },
] as const satisfies readonly Capability[];

const metadataEdit = {
  id: 'metadata.edit',
  tier: 1,
  autoAllowed: false,
  inputSchema: { item: 'item', baseEtag: 'etag', fields: 'metadataFields', creators: 'optionalCreators' },
  objects: ['item-metadata'],
  undo: { action: 'restore-metadata', storesBefore: true },
  targetField: 'item',
} as const satisfies Capability;

const identifierAdd = {
  id: ADD_BY_IDENTIFIER,
  tier: 1,
  autoAllowed: true,
  inputSchema: { library: 'library', collection: 'optionalCollection', identifier: 'identifier' },
  objects: ['regular-item'],
  undo: { action: 'trash-created-item', storesBefore: false },
  targetField: 'library',
} as const satisfies Capability;

const notebookWrite = {
  id: NOTEBOOK_WRITE,
  tier: 1,
  autoAllowed: true,
  noteEffect: 'notebook',
  inputSchema: {
    parent: 'item',
    results: 'notebookResults',
    sections: 'notebookSections',
    marker: 'optionalNotebookMarker',
    append: 'optionalNotebookAppend',
    note: 'optionalNotebookNote',
  },
  objects: ['regular-item', 'child-note'],
  undo: { action: 'restore-notebook-note', storesBefore: true },
  targetField: 'parent',
} as const satisfies Capability;

const notebookMyNotes = {
  id: NOTEBOOK_MY_NOTES,
  tier: 2,
  autoAllowed: false,
  noteEffect: 'notebook',
  inputSchema: {
    parent: 'item',
    note: 'notebookNote',
    text: 'myNotesText',
    replace: 'optionalMyNotesReplace',
  },
  objects: ['regular-item', 'child-note'],
  undo: { action: 'restore-notebook-note', storesBefore: true },
  targetField: 'parent',
} as const satisfies Capability;

const libraryChanges = [
  {
    id: 'item.tag.add',
    tier: 1,
    autoAllowed: true,
    inputSchema: { item: 'item', tag: 'name' },
    objects: ['item-tag'],
    undo: { action: 'remove-added-manual-tag', storesBefore: false },
    targetField: 'item',
  },
  {
    id: 'item.tag.remove',
    tier: 1,
    autoAllowed: true,
    inputSchema: { item: 'item', tag: 'name' },
    objects: ['item-tag'],
    undo: { action: 'restore-removed-manual-tag', storesBefore: false },
    targetField: 'item',
  },
  {
    id: 'collection.item.add',
    tier: 1,
    autoAllowed: true,
    inputSchema: { collection: 'item', item: 'item' },
    objects: ['collection-membership'],
    undo: { action: 'remove-added-membership', storesBefore: false },
    targetField: 'item',
  },
  {
    id: 'collection.item.remove',
    tier: 1,
    autoAllowed: true,
    inputSchema: { collection: 'item', item: 'item' },
    objects: ['collection-membership'],
    undo: { action: 'restore-removed-membership', storesBefore: false },
    targetField: 'item',
  },
  {
    id: 'collection.create',
    tier: 1,
    autoAllowed: true,
    inputSchema: { library: 'library', parent: 'optionalCollection', name: 'name' },
    objects: ['collection'],
    undo: { action: 'trash-created-empty-collection', storesBefore: false },
    targetField: 'library',
  },
  {
    id: 'collection.rename',
    tier: 1,
    autoAllowed: true,
    inputSchema: { collection: 'item', name: 'name' },
    objects: ['collection'],
    undo: { action: 'restore-collection-name', storesBefore: false },
    targetField: 'collection',
  },
] as const satisfies readonly Capability[];

const destructiveChanges = [
  {
    id: 'item.trash',
    tier: 2,
    autoAllowed: false,
    inputSchema: { item: 'item' },
    objects: ['regular-item', 'note', 'attachment'],
    undo: { action: 'restore-trashed-item', storesBefore: false },
    targetField: 'item',
  },
  {
    id: 'collection.delete',
    tier: 2,
    autoAllowed: false,
    inputSchema: { collection: 'item' },
    objects: ['collection'],
    undo: { action: 'restore-trashed-collections', storesBefore: true },
    targetField: 'collection',
  },
  {
    id: 'item.merge',
    tier: 2,
    autoAllowed: false,
    inputSchema: { master: 'item', others: 'mergeItems' },
    objects: ['regular-item'],
    undo: { action: 'reverse-item-merge', storesBefore: true },
    targetField: 'master',
  },
] as const satisfies readonly Capability[];

export const MAX_MERGE_OTHERS = 9;

export const capabilityCatalog = [
  {
    id: 'library.read',
    tier: 0,
    autoAllowed: false,
    inputSchema: validateLibraryQuery,
    objects: ['library'],
    undo: 'none',
  },
  {
    id: 'tracker.read',
    tier: 0,
    autoAllowed: false,
    inputSchema: validateTrackerReadQuery,
    objects: ['tracker-record'],
    undo: 'none',
  },
  ...noteCapabilities,
  ...libraryChanges,
  ...destructiveChanges,
  metadataEdit,
  identifierAdd,
  notebookWrite,
  notebookMyNotes,
  {
    id: 'trash.empty',
    tier: 'reserved',
    autoAllowed: false,
    inputSchema: null,
    objects: ['trash'],
    undo: 'none',
  },
  {
    id: 'item.delete-permanently',
    tier: 'reserved',
    autoAllowed: false,
    inputSchema: null,
    objects: ['item'],
    undo: 'none',
  },
  {
    id: 'plugin.permissions',
    tier: 'reserved',
    autoAllowed: false,
    inputSchema: null,
    objects: ['permissions'],
    undo: 'none',
  },
  {
    id: 'client.grants',
    tier: 'reserved',
    autoAllowed: false,
    inputSchema: null,
    objects: ['grants'],
    undo: 'none',
  },
  {
    id: 'client.credentials',
    tier: 'reserved',
    autoAllowed: false,
    inputSchema: null,
    objects: ['credentials'],
    undo: 'none',
  },
  {
    id: 'sync.settings',
    tier: 'reserved',
    autoAllowed: false,
    inputSchema: null,
    objects: ['sync-settings'],
    undo: 'none',
  },
  {
    id: 'account.settings',
    tier: 'reserved',
    autoAllowed: false,
    inputSchema: null,
    objects: ['account-settings'],
    undo: 'none',
  },
] as const satisfies readonly Capability[];

export function isWriteCapability(
  capability: Capability,
): capability is Extract<Capability, WriteCapability> {
  return (capability.tier === 1 || capability.tier === 2) && capability.inputSchema !== null;
}

export function allowsAutomatic(capability: Capability) {
  return (
    isWriteCapability(capability) &&
    capability.tier === 1 &&
    capability.autoAllowed &&
    !capability.id.startsWith('metadata.')
  );
}

export function writeCapability(catalog: readonly Capability[], id: unknown) {
  const capability = catalog.find((row) => row.id === id);
  if (!capability || !isWriteCapability(capability)) throw new BridgeError('INVALID_INPUT');
  return capability;
}

const NEW_NAME_CAPABILITIES = new Set(['item.tag.add', 'collection.create', 'collection.rename']);

function notebookNote(value: unknown) {
  const raw = exact(value, 'item,baseEtag');
  return { item: libraryItem(raw.item), baseEtag: etag(raw.baseEtag) };
}

export function validateWrite(item: unknown, capability: WriteCapability) {
  const fields = Object.entries(capability.inputSchema);
  const required = fields.filter(([, kind]) => !kind.startsWith('optional')).map(([key]) => key);
  const optional = fields.filter(([, kind]) => kind.startsWith('optional')).map(([key]) => key);
  const raw = exact(item, ['capability', ...required].join(','), optional.join(','));
  if (raw.capability !== capability.id) throw new BridgeError('INVALID_INPUT');
  const validators = {
    item: libraryItem,
    mergeItems(value: unknown) {
      if (!Array.isArray(value) || !value.length || value.length > MAX_MERGE_OTHERS)
        throw new BridgeError('INVALID_INPUT');
      return Array.from(value, libraryItem);
    },
    optionalCollection: libraryItem,
    library(value: unknown) {
      if (!positive(value)) throw new BridgeError('INVALID_INPUT');
      return value;
    },
    // New tag and collection names must already be NFC: Zotero may normalize on save, which would
    // break the after-save guard. Removal keeps exact matching so existing decomposed tags stay removable.
    name: (value: unknown) => {
      const name = operationName(value);
      if (!NEW_NAME_CAPABILITIES.has(capability.id) || name === name.normalize('NFC')) return name;
      throw new BridgeError('INVALID_INPUT');
    },
    noteText,
    etag,
    metadataFields: metadataFieldsInput,
    optionalCreators: metadataCreatorsInput,
    identifier: identifierInput,
    notebookResults: metricResultsInput,
    notebookSections: notebookBulletsInput,
    optionalNotebookAppend(value: unknown) {
      if (value !== true) throw new BridgeError('INVALID_INPUT');
      return true as const;
    },
    optionalNotebookMarker(value: unknown) {
      if (!notebookMarkers.includes(value as NotebookMarker)) throw new BridgeError('INVALID_INPUT');
      return value as NotebookMarker;
    },
    notebookNote,
    myNotesText: (value: unknown) => (value === '' ? value : noteText(value)),
    optionalMyNotesReplace(value: unknown) {
      if (value !== true) throw new BridgeError('INVALID_INPUT');
      return true as const;
    },
    optionalNotebookNote: notebookNote,
  };
  const input: Record<string, unknown> & { capability: string } = {
    capability: capability.id,
    ...Object.fromEntries(
      fields
        .filter(([key]) => Object.hasOwn(raw, key))
        .map(([key, kind]) => [key, validators[kind](raw[key])]),
    ),
  };
  if (
    capability.id === metadataEdit.id &&
    !Object.keys(input.fields as MetadataFields).length &&
    !input.creators
  )
    throw new BridgeError('INVALID_INPUT');
  if (capability.id === NOTEBOOK_MY_NOTES && input.text === '' && !input.replace)
    throw new BridgeError('INVALID_INPUT');
  if (capability.id === 'item.merge') {
    const master = input.master as LibraryItem;
    const others = input.others as LibraryItem[];
    if (others.some((item) => item.libraryID !== master.libraryID)) throw new BridgeError('FORBIDDEN');
    if (new Set([master.key, ...others.map(({ key }) => key)]).size !== others.length + 1)
      throw new BridgeError('INVALID_INPUT');
  }
  return input;
}

type NoteCapability = (typeof noteCapabilities)[number];
type LibraryCapability = (typeof libraryChanges)[number];
type DestructiveCapability = (typeof destructiveChanges)[number];
type Change<C extends NoteCapability | LibraryCapability | DestructiveCapability> = C extends
  | NoteCapability
  | LibraryCapability
  | DestructiveCapability
  ? { capability: C['id'] } & Input<C['inputSchema']>
  : never;
export type NoteChange = Change<NoteCapability>;
export function noteChange(value: unknown): NoteChange {
  const id = (value as { capability?: unknown })?.capability;
  return validateWrite(value, writeCapability(noteCapabilities, id)) as NoteChange;
}

export function metadataChange(value: unknown) {
  return validateWrite(value, metadataEdit) as { capability: 'metadata.edit' } & Input<
    typeof metadataEdit.inputSchema
  >;
}

export function identifierChange(value: unknown) {
  return validateWrite(value, identifierAdd) as { capability: typeof ADD_BY_IDENTIFIER } & Input<
    typeof identifierAdd.inputSchema
  >;
}

export function notebookChange(value: unknown) {
  return validateWrite(value, notebookWrite) as { capability: typeof NOTEBOOK_WRITE } & Input<
    typeof notebookWrite.inputSchema
  >;
}

export function notebookMyNotesChange(value: unknown) {
  return validateWrite(value, notebookMyNotes) as { capability: typeof NOTEBOOK_MY_NOTES } & Input<
    typeof notebookMyNotes.inputSchema
  >;
}

export type LibraryChange = Change<LibraryCapability>;
export const libraryChangeIds = libraryChanges.map(({ id }) => id);
export function libraryChange(value: unknown): LibraryChange {
  const id = (value as { capability?: unknown })?.capability;
  return validateWrite(value, writeCapability(libraryChanges, id)) as LibraryChange;
}

export const destructiveChangeIds = destructiveChanges.map(({ id }) => id);
export function destructiveChange(value: unknown): Change<DestructiveCapability> {
  const id = (value as { capability?: unknown })?.capability;
  return validateWrite(value, writeCapability(destructiveChanges, id)) as Change<DestructiveCapability>;
}

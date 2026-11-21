import { BridgeError } from './gateway-error.sys.mjs';
import { exact, libraryItem, validateLibraryQuery, type LibraryItem } from './library-read-contract.sys.mjs';
import { validateTrackerReadQuery } from './tracker-read-contract.sys.mjs';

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

type InputField = 'item' | 'noteText' | 'etag';
type FieldValue = { item: LibraryItem; noteText: string; etag: string };
type Fields = Readonly<Record<string, InputField>>;
type Input<F extends Fields> = { [K in keyof F]: FieldValue[F[K]] };
type UndoStrategy = 'none' | { action: string; storesBefore: boolean };
type WriteCapability = {
  id: string;
  tier: 1 | 2;
  autoAllowed: boolean;
  noteEffect?: 'create' | 'edit';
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
    }
  | {
      id: 'metadata.edit';
      tier: 1;
      autoAllowed: false;
      inputSchema: null;
      objects: readonly string[];
      undo: Exclude<UndoStrategy, 'none'>;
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
] as const satisfies readonly Capability[];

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
  {
    id: 'metadata.edit',
    tier: 1,
    autoAllowed: false,
    inputSchema: null,
    objects: ['item-metadata'],
    undo: { action: 'restore-metadata', storesBefore: true },
  },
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

export function validateWrite(item: unknown, capability: WriteCapability) {
  const fields = Object.entries(capability.inputSchema);
  const raw = exact(item, ['capability', ...fields.map(([key]) => key)].join(','));
  if (raw.capability !== capability.id) throw new BridgeError('INVALID_INPUT');
  const validators = { item: libraryItem, noteText, etag };
  return {
    capability: capability.id,
    ...Object.fromEntries(fields.map(([key, kind]) => [key, validators[kind](raw[key])])),
  };
}

type NoteCapability = (typeof noteCapabilities)[number];
type Change<C extends NoteCapability> = C extends NoteCapability
  ? { capability: C['id'] } & Input<C['inputSchema']>
  : never;
export type NoteChange = Change<NoteCapability>;
export function noteChange(value: unknown): NoteChange {
  const id = (value as { capability?: unknown })?.capability;
  return validateWrite(value, writeCapability(noteCapabilities, id)) as NoteChange;
}

import { BridgeError } from './gateway-error.sys.mjs';

export const METADATA_TEXT_BYTES = 64 * 1024;
export const CREATOR_NAME_LENGTH = 4096;
export const MAX_CREATORS = 100;
export const metadataNamePattern = /^[A-Za-z][A-Za-z0-9]*$/;
const reservedFields = new Set([
  'itemType',
  'dateAdded',
  'dateModified',
  'key',
  'version',
  'constructor',
  'creators',
]);
const encoder = new TextEncoder();

export function isMetadataField(field: string) {
  return metadataNamePattern.test(field) && !reservedFields.has(field);
}

// Emoji tag characters are allowed only inside a flag sequence (black flag, tag characters, cancel
// tag). Elsewhere they are invisible and could make look-alike tags or carry hidden text.
const flagSequence = /\u{1F3F4}[\u{E0020}-\u{E007E}]{1,30}\u{E007F}/gu;
export function hasDisallowedControls(value: string) {
  return /[\p{Cc}\p{Cf}]/u.test(
    value.replace(flagSequence, '\u{1F3F4}').replace(/[\u00AD\u200C\u200D]/gu, ''),
  );
}

export function isMetadataText(field: string, value: string) {
  const text = field === 'abstractNote' || field === 'extra' ? value.replace(/[\r\n]/g, '') : value;
  return !hasDisallowedControls(text) && encoder.encode(value).length <= METADATA_TEXT_BYTES;
}

export type Creator = { creatorType: string } & ({ name: string } | { firstName: string; lastName: string });
export type MetadataFields = Record<string, string | null>;
export type MetadataValues = { fields: MetadataFields; creators?: Creator[] };
export type MetadataPreview = {
  field: string;
  before: string | null;
  after: string | null;
  rawBefore?: string | null;
  rawAfter?: string | null;
};

export function metadataFieldsInput(value: unknown): MetadataFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BridgeError('INVALID_INPUT');
  return Object.fromEntries(
    Object.entries(value).map(([field, text]) => {
      if (
        !isMetadataField(field) ||
        !(text === null || (typeof text === 'string' && isMetadataText(field, text)))
      )
        throw new BridgeError('INVALID_INPUT');
      return [field, text];
    }),
  );
}

export function isCreator(value: unknown, input: boolean): value is Creator {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { creatorType, ...names } = value as Record<string, unknown>;
  if (typeof creatorType !== 'string' || !metadataNamePattern.test(creatorType)) return false;
  const keys = Object.keys(names);
  if (
    !(keys.length === 1 && keys[0] === 'name') &&
    !(keys.length === 2 && Object.hasOwn(names, 'firstName') && Object.hasOwn(names, 'lastName'))
  )
    return false;
  const values = Object.values(names);
  return (
    values.every(
      (name) =>
        typeof name === 'string' &&
        (!input || (name.length <= CREATOR_NAME_LENGTH && isMetadataText('', name))),
    ) &&
    (!input || values.some((name) => (name as string).trim()))
  );
}

export function metadataCreatorsInput(value: unknown): Creator[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_CREATORS ||
    !value.every((creator) => isCreator(creator, true))
  )
    throw new BridgeError('INVALID_INPUT');
  return value;
}

export function metadataSelection(values: MetadataValues) {
  return [...Object.keys(values.fields).sort(), ...(values.creators ? ['creators'] : [])];
}

export function parseMetadataBefore(value: string, selection: string[]): MetadataValues {
  const raw = JSON.parse(value);
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => key !== 'fields' && key !== 'creators') ||
    !raw.fields ||
    typeof raw.fields !== 'object' ||
    Array.isArray(raw.fields) ||
    !Object.values(raw.fields).every((field) => field === null || typeof field === 'string') ||
    (Object.hasOwn(raw, 'creators') &&
      (!Array.isArray(raw.creators) ||
        !raw.creators.every((creator: unknown) => isCreator(creator, false)))) ||
    JSON.stringify(metadataSelection(raw)) !== JSON.stringify(selection)
  )
    throw new BridgeError('STATE_STORE_UNAVAILABLE');
  return raw;
}

export const METADATA_PREVIEW_LENGTH = 160;
export const NOTE_HISTORY_LENGTH = 2048;
export function previewExcerpt(text: string | null, length: number) {
  return text !== null && text.length > length ? text.slice(0, length - 1) + '…' : text;
}

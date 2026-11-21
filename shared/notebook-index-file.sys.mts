import { notebookStatuses, type NotebookStatus } from './notebook-codec.sys.mjs';

const INDEX_FORMAT = 2;
// Bump when the codec or indexing rules change which notes or statuses are recorded.
const INDEX_RULES = 3;
export const NOTEBOOK_INDEX_LIMIT = 4 * 1024 * 1024;

export type NotebookIndexIO = {
  profile: string;
  now(): number;
  read(maxBytes: number): Promise<string | undefined>;
  write(text: string): Promise<void>;
};
export type IndexEnvironment = {
  profile: string;
  userID: number | null;
  libraries: [libraryID: number, groupID: number | null][];
};
export type IndexRow = [
  libraryID: number,
  id: number,
  key: string,
  parentID: number,
  parentKey: string,
  modified: number,
  version: number,
  review: NotebookStatus | '!',
];
type Snapshot = { watermark: number; rows: IndexRow[] };
const key = (value: unknown) => typeof value === 'string' && /^[0-9A-Z]{8}$/.test(value);
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export async function loadNotebookIndex(
  io: NotebookIndexIO,
  environment: IndexEnvironment,
): Promise<Snapshot | undefined> {
  try {
    const text = await io.read(NOTEBOOK_INDEX_LIMIT);
    if (!text) return;
    const { format, rules, identity, watermark, rows } = JSON.parse(text);
    if (
      format !== INDEX_FORMAT ||
      rules !== INDEX_RULES ||
      JSON.stringify(identity) !== JSON.stringify(environment) ||
      !integer(watermark) ||
      watermark > Math.floor(io.now() / 1000) ||
      !Array.isArray(rows)
    )
      return;
    const ids = new Set<number>();
    const keys = new Set<string>();
    const libraries = new Set(environment.libraries.map(([id]) => id));
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 8) return;
      const [libraryID, id, noteKey, parentID, parentKey, modified, version, review] = row;
      const identity = libraryID + ':' + noteKey;
      if (
        !libraries.has(libraryID) ||
        !integer(id) ||
        !id ||
        !integer(parentID) ||
        !parentID ||
        parentID === id ||
        !key(noteKey) ||
        !key(parentKey) ||
        noteKey === parentKey ||
        !integer(modified) ||
        !integer(version) ||
        (review !== '!' && !notebookStatuses.includes(review)) ||
        ids.has(id) ||
        keys.has(identity)
      )
        return;
      ids.add(id);
      keys.add(identity);
    }
    return { watermark, rows };
  } catch {
    // A missing, unreadable or damaged cache can always be regenerated.
    return undefined;
  }
}

export async function saveNotebookIndex(io: NotebookIndexIO, identity: IndexEnvironment, snapshot: Snapshot) {
  const text = JSON.stringify({ format: INDEX_FORMAT, rules: INDEX_RULES, identity, ...snapshot });
  if (new TextEncoder().encode(text).length > NOTEBOOK_INDEX_LIMIT)
    throw new Error('AI Notebook index exceeds its file budget');
  await io.write(text);
}

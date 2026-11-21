import { NOTEBOOK_RESULTS, metricStatuses } from './notebook-codec.sys.mjs';

const INDEX_FORMAT = 1;
// Bump when the codec or indexing rules change which notes or statuses are recorded.
const INDEX_RULES = 2;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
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
  review: string,
];
type Snapshot = { watermark: number; rows: IndexRow[] };
const key = (value: unknown) => typeof value === 'string' && /^[0-9A-Z]{8}$/.test(value);
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

// The first character gives the number of statuses. Each remaining character
// packs three two-bit statuses. The final three slots are the sections in order.
export function encodeReview(results: string[], sections: string[]) {
  const codes = [...results, ...sections].map((status) =>
    metricStatuses.findIndex((value) => value === status),
  );
  let text = alphabet[codes.length]!;
  for (let i = 0; i < codes.length; i += 3)
    text += alphabet[codes[i]! | ((codes[i + 1] ?? 0) << 2) | ((codes[i + 2] ?? 0) << 4)];
  return text;
}

function reviewCodes(text: string) {
  const count = alphabet.indexOf(text.charAt(0));
  if (count < 3 || count > NOTEBOOK_RESULTS + 3 || text.length !== 1 + Math.ceil(count / 3)) return;
  const codes = [];
  for (let i = 1; i < text.length; i++) {
    const packed = alphabet.indexOf(text.charAt(i));
    if (packed < 0) return;
    codes.push(packed & 3, (packed >> 2) & 3, packed >> 4);
  }
  if (codes.slice(count).some(Boolean) || codes.slice(count - 3, count).some((code) => code > 1)) return;
  return codes.slice(0, count);
}

export function countReview(text: string) {
  const codes = reviewCodes(text);
  if (!codes) return { unreviewed: 0, reviewed: 0, issues: 1 };
  const unreviewed = codes.filter((code) => code === 0).length;
  return { unreviewed, reviewed: codes.length - unreviewed, issues: 0 };
}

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
        typeof review !== 'string' ||
        (review !== '!' && !reviewCodes(review)) ||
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

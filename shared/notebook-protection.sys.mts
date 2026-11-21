import { BridgeError } from './gateway-error.sys.mjs';
import type { LibraryIdentity } from './library-read-contract.sys.mjs';
import { NOTEBOOK_BULLETS, NOTEBOOK_RESULTS } from './notebook-codec.sys.mjs';

export const NOTEBOOK_PROTECTION_BYTES = 4 * 1024 * 1024;
// Keep the format-1 budget for existing files that still contain bullet fingerprints.
const MAX_PARTS = NOTEBOOK_RESULTS + 3 * NOTEBOOK_BULLETS;
const digest = /^[a-f0-9]{64}$/;

export type NotebookProtectionIO = {
  load(): Promise<unknown>;
  save(value: unknown): Promise<void>;
  moveToBackup(): Promise<void>;
};

export function notebookProtectionKey(
  { libraryID, groupID }: LibraryIdentity,
  key: string,
  hash: (text: string) => string,
) {
  return hash(JSON.stringify([libraryID, groupID, key]));
}

export class NotebookProtectionError extends BridgeError {}

export class NotebookProtectionStore {
  private tail: Promise<unknown> = Promise.resolve();
  unavailable = false;

  constructor(private readonly io: NotebookProtectionIO) {}

  private queue<T>(task: () => Promise<T>) {
    const result = this.tail.then(task);
    this.tail = result.catch(() => {});
    return result;
  }

  private async load() {
    try {
      const file = await this.io.load();
      this.unavailable = false;
      if (file === undefined) return new Map<string, string[]>();
      if (!file || typeof file !== 'object' || Object.keys(file).sort().join(',') !== 'format,notes')
        throw new Error();
      const { format, notes } = file as { format: unknown; notes: unknown };
      if (format !== 1 || !Array.isArray(notes)) throw new Error();
      const records = new Map<string, string[]>();
      for (const row of notes) {
        if (!Array.isArray(row) || row.length !== 2) throw new Error();
        const [key, parts] = row;
        if (
          typeof key !== 'string' ||
          !digest.test(key) ||
          records.has(key) ||
          !Array.isArray(parts) ||
          !parts.length ||
          parts.length > MAX_PARTS ||
          parts.some((part) => typeof part !== 'string' || !digest.test(part)) ||
          new Set(parts).size !== parts.length
        )
          throw new Error();
        records.set(key, parts);
      }
      return records;
    } catch {
      this.unavailable = true;
      throw new NotebookProtectionError('STATE_STORE_UNAVAILABLE');
    }
  }

  read(key: string) {
    return this.queue(async () => new Set((await this.load()).get(key)));
  }

  private async save(records: Map<string, string[]>) {
    const file = { format: 1, notes: [...records] };
    if (new TextEncoder().encode(JSON.stringify(file)).length > NOTEBOOK_PROTECTION_BYTES)
      throw new NotebookProtectionError('RESULT_TOO_LARGE');
    try {
      await this.io.save(file);
    } catch {
      this.unavailable = true;
      throw new NotebookProtectionError('STATE_STORE_UNAVAILABLE');
    }
  }

  replace(entries: ReadonlyMap<string, string[]>) {
    return this.queue(async () => {
      if ([...entries.values()].some((parts) => parts.length > MAX_PARTS))
        throw new NotebookProtectionError('RESULT_TOO_LARGE');
      const records = await this.load();
      for (const [key, parts] of entries) {
        if (parts.length) records.set(key, parts);
        else records.delete(key);
      }
      await this.save(records);
    });
  }

  prune(entries: ReadonlyMap<string, ReadonlySet<string>>) {
    return this.queue(async () => {
      const records = await this.load();
      let changed = false;
      for (const [key, present] of entries) {
        const previous = records.get(key);
        if (!previous) continue;
        const parts = previous.filter((part) => present.has(part));
        if (parts.length === previous.length) continue;
        if (parts.length) records.set(key, parts);
        else records.delete(key);
        changed = true;
      }
      if (changed) await this.save(records);
    });
  }

  reset() {
    return this.queue(async () => {
      try {
        await this.io.moveToBackup();
        this.unavailable = false;
      } catch {
        this.unavailable = true;
        throw new NotebookProtectionError('STATE_STORE_UNAVAILABLE');
      }
    });
  }
}

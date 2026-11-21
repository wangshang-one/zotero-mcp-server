/** Limited note mutations. This is a durable at-most-one-attempt ledger, not
 * an atomic transaction spanning Zotero and plugin files. Unknown never retries. */
import { BridgeError } from './gateway-error.sys.mjs';
import {
  exact,
  libraryItem,
  validateLibraryBinding,
  type LibraryItem,
  type LibraryBinding,
} from './library-read-contract.sys.mjs';
export type NoteChange =
  | { kind: 'create'; parent: LibraryItem; text: string }
  | { kind: 'edit'; item: LibraryItem; text: string };
export function noteChange(value: unknown): NoteChange {
  const raw = exact(value, 'kind,text', 'parent,item');
  if (
    typeof raw.text !== 'string' ||
    !raw.text.trim() ||
    new TextEncoder().encode(raw.text).length > 2500 ||
    raw.text.includes('\0')
  )
    throw new BridgeError('INVALID_INPUT');
  if (raw.kind === 'create') {
    exact(raw, 'kind,parent,text');
    return { kind: 'create', parent: libraryItem(raw.parent), text: raw.text };
  }
  if (raw.kind === 'edit') {
    exact(raw, 'kind,item,text');
    return { kind: 'edit', item: libraryItem(raw.item), text: raw.text };
  }
  throw new BridgeError('INVALID_INPUT');
}
export type NotePreview = {
  target: LibraryItem;
  parent: LibraryItem | null;
  before: string | null;
  after: string;
  version: string;
};
export type NoteOperation = {
  id: string;
  client: string;
  epoch: string;
  binding: LibraryBinding;
  change: NoteChange;
  preview: NotePreview;
  expiresAt: number;
  state: 'prepared' | 'approved' | 'executing' | 'committed' | 'cancelled' | 'expired' | 'unknown';
  failureCode?: 'STATE_CHANGED' | 'FORBIDDEN' | 'CANCELLED' | 'NATIVE_FAILED';
};
export type NoteLedger = {
  schemaVersion: 1;
  instanceId: string;
  format: 'zotero-mcp-note-ledger';
  grants: { client: string; binding: LibraryBinding; enabled: boolean }[];
  operations: NoteOperation[];
};
export interface NoteStore {
  load(): Promise<unknown>;
  save(value: NoteLedger): Promise<void>;
}
export interface NoteAdapter {
  prepare(change: NoteChange, check: () => void): Promise<NotePreview>;
  execute(change: NoteChange, preview: NotePreview, check: () => void): Promise<void>;
}
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
function validate(value: unknown, instanceId: string): NoteLedger {
  if (
    value &&
    typeof value === 'object' &&
    'schemaVersion' in value &&
    (value.schemaVersion !== 1 || !('format' in value) || value.format !== 'zotero-mcp-note-ledger')
  )
    throw new BridgeError('RE_PAIR_REQUIRED');
  const raw = exact(value, 'format,schemaVersion,instanceId,grants,operations');
  if (
    raw.instanceId !== instanceId ||
    !Array.isArray(raw.grants) ||
    raw.grants.length > 128 ||
    !Array.isArray(raw.operations) ||
    raw.operations.length > 256
  )
    throw new BridgeError('STATE_STORE_UNAVAILABLE');
  const grants = raw.grants.map((value) => {
    const row = exact(value, 'client,binding,enabled');
    if (!uuid(row.client) || typeof row.enabled !== 'boolean')
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    return { client: row.client, binding: validateLibraryBinding(row.binding), enabled: row.enabled };
  });
  const operations = raw.operations.map((value) => {
    const row = exact(value, 'id,client,epoch,binding,change,preview,expiresAt,state', 'failureCode'),
      preview = exact(row.preview, 'target,parent,before,after,version');
    if (
      row.failureCode !== undefined &&
      (!['STATE_CHANGED', 'FORBIDDEN', 'CANCELLED', 'NATIVE_FAILED'].includes(row.failureCode as string) ||
        row.state !== 'unknown')
    )
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    if (
      !uuid(row.id) ||
      !uuid(row.client) ||
      !uuid(row.epoch) ||
      !Number.isSafeInteger(row.expiresAt) ||
      (row.expiresAt as number) < 0 ||
      !['prepared', 'approved', 'executing', 'committed', 'cancelled', 'expired', 'unknown'].includes(
        row.state as string,
      ) ||
      !(preview.before === null || typeof preview.before === 'string') ||
      typeof preview.after !== 'string' ||
      typeof preview.version !== 'string' ||
      preview.version.length > 4096 ||
      [preview.before, preview.after].some(
        (text) => typeof text === 'string' && new TextEncoder().encode(text).length > 65536,
      )
    )
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    return {
      id: row.id,
      client: row.client,
      epoch: row.epoch,
      binding: validateLibraryBinding(row.binding),
      change: noteChange(row.change),
      preview: {
        target: libraryItem(preview.target),
        parent: preview.parent === null ? null : libraryItem(preview.parent),
        before: preview.before as string | null,
        after: preview.after,
        version: preview.version,
      },
      expiresAt: row.expiresAt as number,
      state: row.state as NoteOperation['state'],
      ...(row.failureCode ? { failureCode: row.failureCode as NoteOperation['failureCode'] } : {}),
    };
  });
  if (
    new Set(grants.map((row) => row.client)).size !== grants.length ||
    new Set(operations.map((row) => row.id)).size !== operations.length
  )
    throw new BridgeError('STATE_STORE_UNAVAILABLE');
  return { schemaVersion: 1, format: 'zotero-mcp-note-ledger', instanceId, grants, operations };
}
export class NoteMutations {
  private value: NoteLedger;
  private epoch: string;
  private tail: Promise<void> = Promise.resolve();
  private faulted = false;
  private closed = false;
  private ready = false;
  private queued = 0;
  private readonly changing = new Map<string, symbol>();
  constructor(
    private readonly ports: {
      instanceId: string;
      id(): string;
      now(): number;
      store: NoteStore;
      adapter: NoteAdapter;
      access(client: string, item: LibraryItem): LibraryBinding;
    },
  ) {
    this.epoch = ports.id();
    this.value = {
      schemaVersion: 1,
      instanceId: ports.instanceId,
      format: 'zotero-mcp-note-ledger',
      grants: [],
      operations: [],
    };
  }
  private queue<T>(action: () => Promise<T>): Promise<T> {
    if (this.closed || this.faulted || this.queued >= 16)
      return Promise.reject(new BridgeError(this.queued >= 16 ? 'BUSY' : 'STATE_STORE_UNAVAILABLE'));
    this.queued++;
    const result = this.tail.then(() => {
      if (this.closed || this.faulted) throw new BridgeError('STATE_STORE_UNAVAILABLE');
      return action();
    });
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result.finally(() => {
      this.queued--;
    });
  }
  private async persist() {
    try {
      const snapshot = validate(this.value, this.ports.instanceId);
      if (new TextEncoder().encode(JSON.stringify(snapshot)).length > 1024 * 1024) throw new Error();
      await this.ports.store.save(snapshot);
    } catch {
      this.faulted = true;
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    }
  }
  async initialize() {
    return this.queue(async () => {
      if (this.ready) throw new BridgeError('STATE_STORE_UNAVAILABLE');
      const loaded = await this.ports.store.load();
      if (loaded !== undefined) this.value = validate(loaded, this.ports.instanceId);
      for (const row of this.value.operations) {
        if (row.state === 'executing') row.state = 'unknown';
        else if (row.state === 'prepared' || row.state === 'approved') row.state = 'expired';
      }
      await this.persist();
      this.ready = true;
    });
  }
  private get available() {
    return this.ready && !this.closed && !this.faulted;
  }
  granted(client: string) {
    return this.available && this.value.grants.some((row) => row.client === client && row.enabled);
  }
  canWrite(client: string, binding?: LibraryBinding) {
    return (
      !this.changing.has(client) &&
      this.granted(client) &&
      (binding === undefined ||
        JSON.stringify(this.value.grants.find((row) => row.client === client)?.binding) ===
          JSON.stringify(binding))
    );
  }
  private authorized(client: string, change: NoteChange, binding?: LibraryBinding) {
    if (!this.canWrite(client)) throw new BridgeError('FORBIDDEN');
    const item = change.kind === 'create' ? change.parent : change.item,
      current = this.ports.access(client, item),
      grant = this.value.grants.find((row) => row.client === client);
    if (
      !current.scope.notes ||
      !grant ||
      JSON.stringify(grant.binding) !== JSON.stringify(current) ||
      (binding && JSON.stringify(binding) !== JSON.stringify(current))
    )
      throw new BridgeError('FORBIDDEN');
    return current;
  }
  /** Trusted settings rebind writes to the current effective Library scope. */
  setClientWrite(client: string, enabled: boolean, binding?: LibraryBinding) {
    return this.updateClientWrite(client, enabled ? 'enable' : 'pause', binding);
  }
  revokeClient(client: string) {
    return this.updateClientWrite(client, 'revoke');
  }
  private updateClientWrite(client: string, action: 'enable' | 'pause' | 'revoke', binding?: LibraryBinding) {
    const change = Symbol();
    this.changing.set(client, change);
    return this.queue(async () => {
      if (!this.available || !uuid(client)) throw new BridgeError('FORBIDDEN');
      const grant = this.value.grants.find((row) => row.client === client);
      if (action === 'enable') {
        if (!binding?.scope.notes) throw new BridgeError('FORBIDDEN');
        if (!grant && this.value.grants.length >= 128) throw new BridgeError('NOTE_WRITE_GRANT_LIMIT');
        const current = validateLibraryBinding(binding);
        if (grant) {
          grant.binding = current;
          grant.enabled = true;
        } else this.value.grants.push({ client, binding: current, enabled: true });
      } else {
        if (!grant) return;
        if (action === 'revoke') this.value.grants = this.value.grants.filter((row) => row !== grant);
        else grant.enabled = false;
        for (const row of this.value.operations)
          if (row.client === client && (row.state === 'prepared' || row.state === 'approved'))
            row.state = 'cancelled';
      }
      await this.persist();
    }).finally(() => {
      if (this.changing.get(client) === change) this.changing.delete(client);
    });
  }
  prepare(client: string, input: unknown, signal: AbortSignal) {
    const change = noteChange(input);
    return this.queue(async () => {
      const binding = this.authorized(client, change);
      if (this.value.operations.length >= 256) throw new BridgeError('BUSY');
      const check = () => {
        if (signal.aborted) throw new BridgeError('CANCELLED');
        this.authorized(client, change, binding);
      };
      check();
      const preview = await this.ports.adapter.prepare(change, check);
      check();
      const row: NoteOperation = {
        id: this.ports.id(),
        client,
        epoch: this.epoch,
        binding,
        change,
        preview,
        expiresAt: this.ports.now() + 120000,
        state: 'prepared',
      };
      this.value.operations.push(row);
      await this.persist();
      return this.result(row, true);
    });
  }
  private find(client: string, id: unknown) {
    if (!uuid(id)) throw new BridgeError('INVALID_INPUT');
    const row = this.value.operations.find((row) => row.id === id && row.client === client);
    if (!row) throw new BridgeError('FORBIDDEN');
    return row;
  }
  private result(row: NoteOperation, preview = false) {
    return {
      schema: 'library.note.operation.v1' as const,
      operationId: row.id,
      state: row.state,
      target: { ...row.preview.target },
      expiresAt: row.expiresAt,
      ...(row.failureCode ? { failureCode: row.failureCode } : {}),
      ...(preview ? { preview: JSON.parse(JSON.stringify(row.preview)), kind: row.change.kind } : {}),
      retryAllowed: false as const,
    };
  }
  pending() {
    if (!this.available) return [];
    return this.value.operations
      .filter(
        (row) => this.canWrite(row.client) && row.state === 'prepared' && row.expiresAt > this.ports.now(),
      )
      .map((row) => ({
        id: row.id,
        client: row.client,
        kind: row.change.kind,
        expiresAt: row.expiresAt,
        preview: JSON.parse(JSON.stringify(row.preview)) as NotePreview,
      }));
  }
  confirm(id: string, client: string, accept: boolean) {
    return this.queue(async () => {
      const row = this.find(client, id);
      if (row.state !== 'prepared' || row.epoch !== this.epoch || row.expiresAt <= this.ports.now())
        throw new BridgeError('STATE_CHANGED');
      this.authorized(client, row.change, row.binding);
      row.state = accept ? 'approved' : 'cancelled';
      await this.persist();
    });
  }
  status(client: string, id: unknown) {
    return this.queue(async () => {
      const row = this.find(client, id);
      this.ports.access(client, row.preview.target);
      if (['prepared', 'approved'].includes(row.state) && row.expiresAt <= this.ports.now()) {
        row.state = 'expired';
        await this.persist();
      }
      return this.result(row);
    });
  }
  execute(client: string, id: unknown, signal: AbortSignal) {
    return this.queue(async () => {
      const row = this.find(client, id);
      this.authorized(client, row.change, row.binding);
      if (['committed', 'cancelled', 'expired', 'unknown'].includes(row.state)) return this.result(row);
      if (row.state !== 'approved') throw new BridgeError('NOT_APPROVED');
      if (row.expiresAt <= this.ports.now() || row.epoch !== this.epoch) {
        row.state = 'expired';
        await this.persist();
        return this.result(row);
      }
      const check = () => {
        if (signal.aborted) throw new BridgeError('CANCELLED');
        this.authorized(client, row.change, row.binding);
        if (row.expiresAt <= this.ports.now()) throw new BridgeError('STATE_CHANGED');
      };
      check();
      row.state = 'executing';
      await this.persist();
      // No awaiting after an uncertain attempt can reset this to approved.
      try {
        check();
        await this.ports.adapter.execute(row.change, row.preview, check);
        row.state = 'committed';
      } catch (error) {
        row.state = 'unknown';
        row.failureCode =
          error instanceof BridgeError && ['STATE_CHANGED', 'FORBIDDEN', 'CANCELLED'].includes(error.code)
            ? (error.code as NoteOperation['failureCode'])
            : 'NATIVE_FAILED';
      }
      await this.persist();
      return this.result(row);
    });
  }
  async close() {
    this.closed = true;
    await this.tail;
  }
}

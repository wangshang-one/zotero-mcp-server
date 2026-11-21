/** Durable, at-most-one-attempt note changes. Only native confirmation can write. */
import { BridgeError } from './gateway-error.sys.mjs';
import {
  exact,
  libraryIdentity,
  libraryItem,
  validateLibraryBinding,
  type LibraryItem,
  type LibraryBinding,
  type LibraryIdentity,
} from './library-read-contract.sys.mjs';

const hashPattern = /^[a-f0-9]{64}$/;
export const NOTE_TEXT_BYTES = 64 * 1024;
export const NOTE_BEFORE_BYTES = 1024 * 1024;
export const NOTE_LEDGER_BYTES = 2 * 1024 * 1024;
const REVIEW_MS = 30 * 60 * 1000;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const TERMINAL_LIMIT = 200;
const CLIENT_TERMINAL_LIMIT = 50;
const PENDING_LIMIT = 8;
const PEER_RESERVE_BYTES = 8 * 1024;
const FINALIZATION_BYTES = 64;
const encoder = new TextEncoder();
export const noteBytes = (value: string) => encoder.encode(value).length;

export type NoteChange =
  | { kind: 'create'; parent: LibraryItem; text: string }
  | { kind: 'append'; item: LibraryItem; baseEtag: string; text: string };

export function noteChange(value: unknown): NoteChange {
  const raw = exact(value, 'kind,text', 'parent,item,baseEtag');
  if (
    typeof raw.text !== 'string' ||
    !raw.text.trim() ||
    noteBytes(raw.text) > NOTE_TEXT_BYTES ||
    raw.text.includes('\0')
  )
    throw new BridgeError('INVALID_INPUT');
  if (raw.kind === 'create') {
    exact(raw, 'kind,parent,text');
    return { kind: 'create', parent: libraryItem(raw.parent), text: raw.text };
  }
  if (raw.kind === 'append') {
    exact(raw, 'kind,item,baseEtag,text');
    if (typeof raw.baseEtag !== 'string' || !hashPattern.test(raw.baseEtag))
      throw new BridgeError('INVALID_INPUT');
    return { kind: 'append', item: libraryItem(raw.item), baseEtag: raw.baseEtag, text: raw.text };
  }
  throw new BridgeError('INVALID_INPUT');
}

type Fingerprint = { hash: string; bytes: number };
export type NotePreview = {
  target: LibraryItem;
  parentTitle: string | null;
  beforeHTML: string | null;
  after: Fingerprint;
};
const terminalStates = ['cancelled', 'expired', 'conflict', 'failed', 'committed'] as const;
type TerminalState = (typeof terminalStates)[number];
export type NoteState = 'pending' | 'unknown' | TerminalState;
type FailureCode = 'STATE_CHANGED' | 'FORBIDDEN' | 'CANCELLED' | 'NATIVE_FAILED';
type OperationFields = {
  id: string;
  client: string;
  kind: NoteChange['kind'];
  target: LibraryItem;
  identity: LibraryIdentity;
  expiresAt: number;
  base: Fingerprint | null;
  after: Fingerprint | null;
};
type NoteOperation = OperationFields &
  (
    | { state: 'pending' | 'unknown'; finishedAt: null; failureCode?: never }
    | { state: TerminalState; finishedAt: number; failureCode?: FailureCode }
  );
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
function ledgerBytes(value: NoteLedger) {
  return noteBytes(JSON.stringify(value));
}
function reservedLedgerBytes(value: NoteLedger) {
  // Leave room to settle each pending/unknown row and switch each enabled grant off.
  const open = value.operations.filter((row) => row.finishedAt === null).length;
  return (
    ledgerBytes(value) + open * FINALIZATION_BYTES + value.grants.filter((grant) => grant.enabled).length
  );
}
export interface NoteAdapter {
  prepare(change: NoteChange, check: () => void): Promise<NotePreview>;
  execute(
    change: NoteChange,
    preview: NotePreview,
    check: () => void,
    armSave: () => Promise<void>,
    saveStarted: () => void,
  ): Promise<void>;
  reconcile(
    row: Pick<NoteOperation, 'kind' | 'target' | 'base' | 'after'>,
    check: () => void,
  ): Promise<'committed' | 'failed' | 'unknown'>;
}
type PendingPayload = { binding: LibraryBinding; change: NoteChange; preview: NotePreview };
export type NoteReview = Pick<NoteOperation, 'id' | 'client' | 'kind' | 'target' | 'expiresAt'> &
  Pick<NotePreview, 'beforeHTML' | 'parentTitle'> & { text: string };

const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function fingerprint(value: unknown, max: number) {
  if (value === null) return null;
  const raw = exact(value, 'hash,bytes');
  if (typeof raw.hash !== 'string' || !hashPattern.test(raw.hash) || !timestamp(raw.bytes) || raw.bytes > max)
    throw new BridgeError('STATE_STORE_UNAVAILABLE');
  return { hash: raw.hash, bytes: raw.bytes };
}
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
    raw.format !== 'zotero-mcp-note-ledger' ||
    raw.schemaVersion !== 1 ||
    raw.instanceId !== instanceId ||
    !Array.isArray(raw.grants) ||
    raw.grants.length > 128 ||
    !Array.isArray(raw.operations)
  )
    throw new BridgeError('STATE_STORE_UNAVAILABLE');
  const grants = raw.grants.map((value) => {
    const row = exact(value, 'client,binding,enabled');
    if (!uuid(row.client) || typeof row.enabled !== 'boolean')
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    return { client: row.client, binding: validateLibraryBinding(row.binding), enabled: row.enabled };
  });
  const pendingCounts = new Map<string, number>();
  const operations = raw.operations.map((value): NoteOperation => {
    const row = exact(
      value,
      'id,client,kind,target,identity,expiresAt,base,after,state,finishedAt',
      'failureCode',
    );
    if (
      !uuid(row.id) ||
      !uuid(row.client) ||
      !timestamp(row.expiresAt) ||
      (row.kind !== 'create' && row.kind !== 'append')
    )
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    const base = fingerprint(row.base, NOTE_BEFORE_BYTES);
    const after = fingerprint(row.after, NOTE_BEFORE_BYTES + 7 * NOTE_TEXT_BYTES + 7);
    if (
      (row.kind === 'create' && base !== null) ||
      (row.kind === 'append' && !base && row.state !== 'conflict') ||
      (!after && row.state !== 'conflict')
    )
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    const identity = libraryIdentity(row.identity);
    const target = libraryItem(row.target);
    if (identity.libraryID !== target.libraryID) throw new BridgeError('STATE_STORE_UNAVAILABLE');
    const common: OperationFields = {
      id: row.id,
      client: row.client,
      kind: row.kind,
      target,
      identity,
      expiresAt: row.expiresAt,
      base,
      after,
    };
    if (row.state === 'pending') {
      const count = (pendingCounts.get(row.client) ?? 0) + 1;
      if (count > PENDING_LIMIT) throw new BridgeError('STATE_STORE_UNAVAILABLE');
      pendingCounts.set(row.client, count);
    }
    if (row.state === 'pending' || row.state === 'unknown') {
      if (row.finishedAt !== null || 'failureCode' in row) throw new BridgeError('STATE_STORE_UNAVAILABLE');
      return { ...common, state: row.state, finishedAt: null };
    }
    if (!terminalStates.includes(row.state as TerminalState) || !timestamp(row.finishedAt))
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    const failureCode = row.failureCode;
    if (
      failureCode !== undefined &&
      failureCode !== 'STATE_CHANGED' &&
      failureCode !== 'FORBIDDEN' &&
      failureCode !== 'CANCELLED' &&
      failureCode !== 'NATIVE_FAILED'
    )
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    return {
      ...common,
      state: row.state as TerminalState,
      finishedAt: row.finishedAt,
      ...(failureCode ? { failureCode } : {}),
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
  private tail: Promise<void> = Promise.resolve();
  private faulted = false;
  private closed = false;
  private ready = false;
  private queued = 0;
  private cancelMaintenance?: () => void;
  private readonly payloads = new Map<string, PendingPayload>();
  private readonly changing = new Map<string, symbol>();

  constructor(
    private readonly ports: {
      instanceId: string;
      id(): string;
      now(): number;
      schedule(callback: () => void, ms: number): () => void;
      store: NoteStore;
      adapter: NoteAdapter;
      access(client: string, item: LibraryItem): LibraryBinding;
    },
  ) {
    this.value = {
      schemaVersion: 1,
      instanceId: ports.instanceId,
      format: 'zotero-mcp-note-ledger',
      grants: [],
      operations: [],
    };
  }

  private queue<T>(action: () => Promise<T>, maintenance = false): Promise<T> {
    if (this.closed || this.faulted) return Promise.reject(new BridgeError('STATE_STORE_UNAVAILABLE'));
    if (!maintenance && this.queued >= 16) return Promise.reject(new BridgeError('BUSY'));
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

  private finish(row: NoteOperation, state: TerminalState, failureCode?: FailureCode): NoteOperation {
    const now = this.ports.now();
    const finishedAt = state === 'expired' ? Math.min(now, row.expiresAt) : now;
    const finished = { ...row, state, finishedAt, ...(failureCode ? { failureCode } : {}) };
    this.payloads.delete(row.id);
    this.value.operations = this.value.operations.filter((operation) => operation.id !== row.id);
    this.value.operations.push(finished);
    return finished;
  }

  private prune(restart = false) {
    const now = this.ports.now();
    const expired = this.value.operations.filter(
      (row) => row.state === 'pending' && (restart || row.expiresAt <= now),
    );
    for (const row of expired) this.finish(row, 'expired');
    const terminal = this.value.operations
      .filter((row) => row.finishedAt !== null)
      .sort((a, b) => a.finishedAt! - b.finishedAt!);
    const keep = new Set<NoteOperation>();
    const counts = new Map<string, number>();
    for (const row of terminal.reverse()) {
      if (keep.size === TERMINAL_LIMIT || row.finishedAt! + RETENTION_MS <= now) break;
      const count = counts.get(row.client) ?? 0;
      if (count >= CLIENT_TERMINAL_LIMIT) continue;
      keep.add(row);
      counts.set(row.client, count + 1);
    }
    this.value.operations = this.value.operations.filter((row) => row.finishedAt === null || keep.has(row));
    return expired.length > 0 || keep.size !== terminal.length;
  }

  private scheduleMaintenance() {
    this.cancelMaintenance?.();
    if (this.closed) return;
    let deadline = Infinity;
    for (const row of this.value.operations) {
      if (row.state === 'pending') deadline = Math.min(deadline, row.expiresAt);
      if (row.finishedAt !== null) deadline = Math.min(deadline, row.finishedAt + RETENTION_MS);
    }
    if (deadline === Infinity) return;
    const delay = Math.max(0, Math.min(deadline - this.ports.now(), 24 * 60 * 60 * 1000));
    this.cancelMaintenance = this.ports.schedule(() => {
      void this.queue(async () => {
        if (this.prune()) await this.persist();
        else this.scheduleMaintenance();
      }, true).catch(() => {});
    }, delay);
  }

  private async persist() {
    // A save marker is written while its Zotero transaction is open. Pending
    // and unknown rows are never evicted to make space for a terminal result.
    this.prune();
    try {
      const snapshot = validate(this.value, this.ports.instanceId);
      if (ledgerBytes(snapshot) > NOTE_LEDGER_BYTES) throw new BridgeError('STATE_STORE_UNAVAILABLE');
      await this.ports.store.save(snapshot);
    } catch {
      this.faulted = true;
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    }
    this.scheduleMaintenance();
  }

  initialize() {
    return this.queue(async () => {
      if (this.ready) throw new BridgeError('STATE_STORE_UNAVAILABLE');
      const loaded = await this.ports.store.load();
      if (loaded !== undefined) {
        const snapshot = validate(loaded, this.ports.instanceId);
        if (ledgerBytes(snapshot) > NOTE_LEDGER_BYTES) throw new BridgeError('STATE_STORE_UNAVAILABLE');
        this.value = snapshot;
      }
      this.prune(true);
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
    const current = this.ports.access(client, change.kind === 'create' ? change.parent : change.item);
    if (
      !current.scope.notes ||
      !this.canWrite(client, current) ||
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
        const nextGrant = { client, binding: current, enabled: true };
        const grants = grant
          ? this.value.grants.map((entry) => (entry === grant ? nextGrant : entry))
          : [...this.value.grants, nextGrant];
        if (reservedLedgerBytes({ ...this.value, grants }) > NOTE_LEDGER_BYTES) throw new BridgeError('BUSY');
        this.value.grants = grants;
      } else {
        if (!grant) return;
        if (action === 'revoke') this.value.grants = this.value.grants.filter((row) => row !== grant);
        else grant.enabled = false;
        for (const row of this.value.operations)
          if (row.client === client && row.state === 'pending') this.finish(row, 'cancelled');
      }
      await this.persist();
    }, true).finally(() => {
      if (this.changing.get(client) === change) this.changing.delete(client);
    });
  }

  prepare(client: string, input: unknown, signal: AbortSignal) {
    const change = noteChange(input);
    return this.queue(async () => {
      const binding = this.authorized(client, change);
      const libraryID = (change.kind === 'create' ? change.parent : change.item).libraryID;
      const identity = binding.identities.find((entry) => entry.libraryID === libraryID);
      if (!identity) throw new BridgeError('FORBIDDEN');
      if (this.prune()) await this.persist();
      if (
        this.value.operations.filter((row) => row.client === client && row.state === 'pending').length >=
        PENDING_LIMIT
      )
        throw new BridgeError('BUSY');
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
        kind: change.kind,
        target: preview.target,
        identity,
        base:
          change.kind === 'append' ? { hash: change.baseEtag, bytes: noteBytes(preview.beforeHTML!) } : null,
        after: preview.after,
        expiresAt: this.ports.now() + REVIEW_MS,
        state: 'pending',
        finishedAt: null,
      };
      const counts = new Map<string, number>();
      for (const operation of this.value.operations)
        counts.set(operation.client, (counts.get(operation.client) ?? 0) + 1);
      const own = counts.get(client) ?? 0;
      const hasMostRows = own > 0 && [...counts.values()].every((count) => count <= own);
      const limit = NOTE_LEDGER_BYTES - (hasMostRows ? PEER_RESERVE_BYTES : 0);
      const operations = [...this.value.operations, row];
      if (reservedLedgerBytes({ ...this.value, operations }) > limit) throw new BridgeError('BUSY');
      this.value.operations = operations;
      this.payloads.set(row.id, { binding, change, preview });
      await this.persist();
      return this.result(row);
    });
  }

  private find(client: string, id: unknown) {
    if (!uuid(id)) throw new BridgeError('INVALID_INPUT');
    const row = this.value.operations.find((row) => row.id === id && row.client === client);
    if (!row) throw new BridgeError('FORBIDDEN');
    return row;
  }

  private result(row: NoteOperation) {
    return {
      schema: 'library.note.operation.v1' as const,
      operationId: row.id,
      state: row.state,
      kind: row.kind,
      target: { ...row.target },
      expiresAt: row.expiresAt,
      ...(row.failureCode ? { failureCode: row.failureCode } : {}),
      retryAllowed: false as const,
    };
  }

  pending(): NoteReview[] {
    if (!this.available) return [];
    return this.value.operations.flatMap((row) => {
      if (row.state !== 'pending' || row.expiresAt <= this.ports.now()) return [];
      const payload = this.payloads.get(row.id);
      if (!payload) return [];
      try {
        this.authorized(row.client, payload.change, payload.binding);
      } catch {
        return [];
      }
      const { id, client, kind, expiresAt, target } = row;
      const { beforeHTML, parentTitle } = payload.preview;
      return [
        {
          id,
          client,
          kind,
          expiresAt,
          target: { ...target },
          beforeHTML,
          parentTitle,
          text: payload.change.text,
        },
      ];
    });
  }

  confirm(id: string, client: string, accept: boolean) {
    return this.queue(async () => {
      if (this.prune()) await this.persist();
      const row = this.find(client, id);
      if (row.state !== 'pending') return this.result(row);
      const payload = this.payloads.get(row.id)!;
      const { change, preview, binding } = payload;
      if (!accept) {
        const result = this.finish(row, 'cancelled');
        await this.persist();
        return this.result(result);
      }
      const check = () => {
        if (row.expiresAt <= this.ports.now()) throw new ReviewExpired();
        this.authorized(client, change, binding);
      };
      let saveStarted = false;
      let result: NoteOperation;
      try {
        check();
        await this.ports.adapter.execute(
          change,
          preview,
          check,
          async () => {
            // A crash from this point requires read-only reconciliation.
            this.value.operations = this.value.operations.map((entry) =>
              entry === row ? { ...row, state: 'unknown' } : entry,
            );
            this.payloads.delete(row.id);
            await this.persist();
          },
          () => {
            saveStarted = true;
          },
        );
        result = this.finish(row, 'committed');
      } catch (error) {
        if (this.faulted) throw error;
        if (saveStarted) return this.result(this.find(client, id));
        const code = error instanceof BridgeError ? error.code : undefined;
        result =
          error instanceof ReviewExpired
            ? this.finish(row, 'expired')
            : code === 'STATE_CHANGED'
              ? this.finish(row, 'conflict', code)
              : this.finish(
                  row,
                  'failed',
                  code === 'FORBIDDEN' || code === 'CANCELLED' ? code : 'NATIVE_FAILED',
                );
      }
      await this.persist();
      return this.result(result);
    }, true);
  }

  status(client: string, id: unknown) {
    return this.queue(async () => {
      if (this.prune()) await this.persist();
      const row = this.find(client, id);
      const check = () => {
        if (!this.available) throw new BridgeError('FORBIDDEN');
        const access = this.ports.access(client, row.target);
        if (
          !access.scope.notes ||
          !access.identities.some((entry) => JSON.stringify(entry) === JSON.stringify(row.identity))
        )
          throw new BridgeError('FORBIDDEN');
      };
      check();
      if (row.state !== 'unknown') return this.result(row);
      let state: Awaited<ReturnType<NoteAdapter['reconcile']>>;
      try {
        state = await this.ports.adapter.reconcile(row, check);
      } catch {
        state = 'unknown';
      }
      check();
      if (state === 'unknown') return this.result(row);
      const result = this.finish(row, state);
      await this.persist();
      check();
      return this.result(result);
    });
  }

  async close() {
    this.closed = true;
    this.cancelMaintenance?.();
    await this.tail;
    this.payloads.clear();
  }
}

class ReviewExpired extends Error {}

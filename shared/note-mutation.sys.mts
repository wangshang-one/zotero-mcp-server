/** Coordinates durable, at-most-one-attempt Library operation batches. */
import { BridgeError } from './gateway-error.sys.mjs';
import type { MetadataPreview } from './item-metadata.sys.mjs';
import {
  allowsAutomatic,
  capabilityCatalog,
  validateWrite,
  writeCapability,
  type Capability,
} from './capability-catalog.sys.mjs';
import {
  libraryItem,
  validateLibraryBinding,
  type LibraryBinding,
  type LibraryIdentity,
  type LibraryItem,
} from './library-read-contract.sys.mjs';
import {
  BATCH_ITEMS,
  BATCH_PREVIEW_BYTES,
  BEFORE_BYTES,
  CLIENT_LIMIT,
  CLIENT_LOG_BYTES,
  HOUR_MS,
  HOURLY_ITEMS,
  PENDING_BATCHES,
  RETENTION_MS,
  REVIEW_MS,
  TERMINAL_BATCHES,
  batchArray,
  batchBytes,
  batchState,
  beforeBytes,
  capabilityIds,
  copyDetails,
  emptyLog,
  historyPreviewBytes,
  independentTargets,
  itemKey,
  mutationKey,
  reservedBytes,
  targetsItem,
  undoSelection,
  uuid,
  validateLog,
  withoutHistoryPreview,
  type Batch,
  type ClientLog,
  type Failure,
  type OperationItem,
  type OperationLog,
  type OperationStore,
  type NoteTransition,
  type WriteDetails,
} from './operation-log.sys.mjs';

type Subject = { libraryID: number; key?: string };
export type Command =
  | { capability: string; subject: Subject; input: unknown; source?: never }
  | { capability: string; subject: LibraryItem; source: OperationItem; undoGuard?: string; input?: never };
export type ChangePreview = {
  parentTitle: string | null;
  beforeHTML: string | null;
  afterHTML: string | null;
  text: string | null;
  labels?: OperationLabels;
  metadata?: MetadataPreview[];
};
export type OperationLabels = { itemTitle?: string; collectionPath?: string; previousName?: string };
export function describeChange(
  target: LibraryItem,
  capability: string,
  reverses: string | null,
  details: WriteDetails,
  labels?: OperationLabels,
  metadata?: MetadataPreview[],
) {
  const title = labels?.itemTitle || itemKey(target);
  const add = capability.endsWith('.add') !== !!reverses;
  const field = (label: string, text: string | null, html = false) => ({ label, text, html });
  if ('metadata' in details) {
    const stored = details.metadata.filter((entry): entry is MetadataPreview => 'before' in entry);
    return {
      key: 'zmp-change-metadata-edit',
      fields: [field('zmp-change-item', title)],
      metadata: metadata ?? stored,
      previewMissing: !metadata && !stored.length,
    };
  }
  if ('replacement' in details)
    return {
      key: reverses ? 'zmp-note-restore' : 'zmp-note-replace',
      fields: [
        field('zmp-change-item', title),
        ...(details.replacement
          ? [
              field('zmp-change-from', details.replacement.beforeHTML, true),
              field('zmp-change-to', details.replacement.afterHTML, true),
            ]
          : []),
      ],
      previewMissing: !details.replacement,
    };
  if ('tag' in details)
    return {
      key: add ? 'zmp-change-tag-add' : 'zmp-change-tag-remove',
      fields: [field('zmp-change-item', title), field('zmp-change-tag', details.tag)],
    };
  if ('collection' in details)
    return {
      key: add ? 'zmp-change-membership-add' : 'zmp-change-membership-remove',
      fields: [
        field('zmp-change-item', title),
        field('zmp-change-path', labels?.collectionPath || itemKey(details.collection)),
      ],
    };
  if ('parent' in details)
    return {
      key: reverses ? 'zmp-change-collection-trash' : 'zmp-change-collection-create',
      fields: [field('zmp-change-path', labels?.collectionPath || details.name)],
    };
  const previous = labels?.previousName ?? details.previousName;
  return {
    key: 'zmp-change-collection-rename',
    fields: [
      field('zmp-change-path', labels?.collectionPath || itemKey(target)),
      field('zmp-change-from', reverses ? details.name : previous),
      field('zmp-change-to', reverses ? previous : details.name),
    ],
  };
}
export type PreparedChange = {
  target: LibraryItem;
  baseGuard: string | null;
  before: string | null;
  afterHash: string;
  details?: WriteDetails;
  preview: ChangePreview;
};
type Work = { command: Command; row: OperationItem; preview: ChangePreview };
export type AppliedChange = { afterHash: string; afterGuard: string; noteTransition?: NoteTransition };
export interface OperationAdapter {
  prepare(command: Command, check: () => void): Promise<PreparedChange>;
  execute(
    work: readonly Work[],
    check: () => void,
    arm: () => Promise<void>,
    saveStarted: () => void,
    seal: (after: readonly AppliedChange[]) => Promise<void>,
  ): Promise<void>;
  reconcile(rows: readonly OperationItem[], check: () => void): Promise<'committed' | 'failed' | 'unknown'>;
  describe?(row: OperationItem, check: () => void): Promise<OperationLabels>;
}
export class BatchConflict extends Error {
  constructor(readonly ids: readonly string[]) {
    super('STATE_CHANGED');
  }
}

type Pending = { work: Work[]; binding: LibraryBinding | undefined; automatic: boolean };

export type OperationReview = Pick<Batch, 'id' | 'client' | 'expiresAt' | 'operatorUndo'> & {
  items: (Pick<OperationItem, 'id' | 'capability' | 'tier' | 'target' | 'reverses' | 'details'> &
    ChangePreview & { undoable: boolean })[];
};
type SettleState = Exclude<OperationItem['state'], 'pending' | 'unknown'>;
class ReviewExpired extends Error {}

export class LibraryOperations {
  private value: OperationLog;
  private tail: Promise<void> = Promise.resolve();
  private faulted = false;
  private closed = false;
  private ready = false;
  private queued = 0;
  private cancelMaintenance?: () => void;
  private readonly pendingWork = new Map<string, Pending>();
  private readonly changing = new Map<string, symbol>();
  private readonly catalog: readonly Capability[];

  constructor(
    private readonly ports: {
      instanceId: string;
      id(): string;
      now(): number;
      schedule(callback: () => void, ms: number): () => void;
      store: OperationStore;
      adapter: OperationAdapter;
      access(client: string): LibraryBinding;
      libraryIdentity(libraryID: number): LibraryIdentity | undefined;
      catalog?: readonly Capability[];
    },
  ) {
    this.value = emptyLog(ports.instanceId);
    this.catalog = ports.catalog ?? capabilityCatalog;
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

  private get available() {
    return this.ready && !this.closed && !this.faulted;
  }

  private log(client: string) {
    return this.value.clients.find((row) => row.client === client);
  }

  private replace(log: ClientLog, previous = this.log(log.client)) {
    this.value.clients = previous
      ? this.value.clients.map((entry) => (entry === previous ? log : entry))
      : [...this.value.clients, log];
  }

  private updateBatch(batch: Batch) {
    const log = this.log(batch.client)!;
    log.batches = log.batches.map((row) => (row.id === batch.id ? batch : row));
  }

  private finish(
    batch: Batch,
    state: SettleState,
    selected = new Set(
      batch.items.filter((item) => ['pending', 'unknown'].includes(item.state)).map((item) => item.id),
    ),
    failureCode: Failure | null = null,
    conflicts: readonly string[] = [],
  ) {
    const reversed = new Set<string>();
    const items = batch.items.map((item): OperationItem => {
      if (!selected.has(item.id)) return { ...item, state: 'cancelled', before: null };
      if (state === 'committed' && item.reverses) reversed.add(item.reverses);
      const undoable = state === 'committed' && this.canUndo(item);
      const matched = conflicts.includes(item.id);
      return {
        ...item,
        state: state === 'conflict' && !matched ? 'failed' : state,
        failureCode: state === 'conflict' ? (matched ? 'STATE_CHANGED' : 'CANCELLED') : failureCode,
        before: undoable ? item.before : null,
        undoState: undoable ? 'available' : 'unavailable',
      };
    });
    const now = Math.max(this.ports.now(), batch.createdAt);
    const result = {
      ...batch,
      items,
      state: batchState(items),
      finishedAt: state === 'expired' ? Math.min(now, batch.expiresAt) : now,
    };
    this.pendingWork.delete(batch.id);
    const log = this.log(batch.client)!;
    // Append to keep retention stable when multiple batches settle at the same timestamp.
    log.batches = [...log.batches.filter((entry) => entry.id !== batch.id), result];
    if (reversed.size) {
      log.batches = log.batches.map((entry) => {
        if (!entry.items.some((item) => reversed.has(item.id))) return entry;
        return {
          ...entry,
          items: entry.items.map((item) =>
            reversed.has(item.id) ? { ...item, before: null, undoState: 'undone' } : item,
          ),
        };
      });
    }
    return result;
  }

  private prune(restart = false) {
    const now = this.ports.now();
    let changed = false;
    for (const log of this.value.clients) {
      for (const batch of log.batches) {
        if (batch.state === 'pending' && (restart || batch.expiresAt <= now)) {
          this.finish(batch, 'expired');
          changed = true;
        }
      }
      // Batches that can still be undone outrank cancelled, failed or expired ones, so pausing a client
      // or a burst of junk batches cannot push out the undo records settings undo depends on.
      const undoable = (batch: Batch) => (batch.items.some((item) => item.undoState === 'available') ? 1 : 0);
      const terminal = log.batches
        .filter((batch) => batch.finishedAt !== null)
        .sort(
          (a, b) =>
            undoable(b) - undoable(a) ||
            b.finishedAt! - a.finishedAt! ||
            log.batches.indexOf(b) - log.batches.indexOf(a),
        );
      const keep = new Set(
        terminal.filter((batch) => batch.finishedAt! + RETENTION_MS > now).slice(0, TERMINAL_BATCHES),
      );
      const batches = log.batches.filter((batch) => batch.finishedAt === null || keep.has(batch));
      const rate = log.rate.filter((entry) => entry.at + HOUR_MS > now);
      changed ||= batches.length !== log.batches.length || rate.length !== log.rate.length;
      log.batches = batches;
      log.rate = rate;
    }
    const clients = this.value.clients.filter((log) => log.grant || log.batches.length || log.rate.length);
    changed ||= clients.length !== this.value.clients.length;
    this.value.clients = clients;
    return changed;
  }

  private maintenance() {
    this.cancelMaintenance?.();
    if (this.closed) return;
    let deadline = Infinity;
    for (const log of this.value.clients) {
      for (const batch of log.batches) {
        if (batch.state === 'pending') deadline = Math.min(deadline, batch.expiresAt);
        if (batch.finishedAt !== null) deadline = Math.min(deadline, batch.finishedAt + RETENTION_MS);
      }
      for (const entry of log.rate) deadline = Math.min(deadline, entry.at + HOUR_MS);
    }
    if (deadline === Infinity) return;
    const delay = Math.max(0, Math.min(deadline - this.ports.now(), 24 * HOUR_MS));
    this.cancelMaintenance = this.ports.schedule(() => {
      void this.queue(async () => {
        if (this.prune()) await this.persist();
        else this.maintenance();
      }, true).catch(() => {});
    }, delay);
  }

  private async persist() {
    this.prune();
    try {
      await this.ports.store.save(validateLog(this.value, this.ports.instanceId, this.catalog));
    } catch {
      this.faulted = true;
      throw new BridgeError('STATE_STORE_UNAVAILABLE');
    }
    this.maintenance();
  }

  initialize() {
    return this.queue(async () => {
      if (this.ready) throw new BridgeError('STATE_STORE_UNAVAILABLE');
      const loaded = await this.ports.store.load();
      if (loaded !== undefined) this.value = validateLog(loaded, this.ports.instanceId, this.catalog);
      this.prune(true);
      await this.persist();
      this.ready = true;
    });
  }

  settings(client: string) {
    const grant = this.available ? this.log(client)?.grant : undefined;
    return {
      enabled: grant?.enabled ?? false,
      automaticCapabilities: [...(grant?.automaticCapabilities ?? [])],
      tier2Allowed: grant?.tier2Allowed ?? false,
    };
  }

  canWrite(client: string, binding?: LibraryBinding) {
    const grant = this.available && this.log(client)?.grant;
    return (
      !!grant &&
      grant.enabled &&
      !this.changing.has(client) &&
      (!binding || JSON.stringify(grant.binding) === JSON.stringify(binding))
    );
  }

  private authorized(
    client: string,
    items: readonly { subject: Subject; tier: 1 | 2 }[],
    binding?: LibraryBinding,
  ) {
    if (!this.canWrite(client)) throw new BridgeError('FORBIDDEN');
    const current = this.ports.access(client);
    const tier2Allowed = this.settings(client).tier2Allowed;
    if (
      !current.scope.notes ||
      !this.canWrite(client, current) ||
      (binding && JSON.stringify(binding) !== JSON.stringify(current)) ||
      items.some(
        ({ subject, tier }) =>
          !current.scope.libraries.includes(subject.libraryID) ||
          (!tier2Allowed &&
            (tier === 2 ||
              current.identities.some(
                (identity) => identity.libraryID === subject.libraryID && identity.type === 'group',
              ))),
      )
    )
      throw new BridgeError('FORBIDDEN');
    return current;
  }

  private changeGrant(client: string, action: () => Promise<void>) {
    const change = Symbol();
    this.changing.set(client, change);
    return this.queue(async () => {
      if (!this.available || !uuid(client)) throw new BridgeError('FORBIDDEN');
      if (this.prune()) await this.persist();
      await action();
    }, true).finally(() => {
      if (this.changing.get(client) === change) this.changing.delete(client);
    });
  }

  setClientWrite(client: string, enabled: boolean, binding?: LibraryBinding) {
    return this.changeGrant(client, async () => {
      let log = this.log(client);
      if (enabled) {
        if (!binding?.scope.notes) throw new BridgeError('FORBIDDEN');
        if (!log && this.value.clients.length >= CLIENT_LIMIT)
          throw new BridgeError('NOTE_WRITE_GRANT_LIMIT');
        log ??= { client, grant: null, batches: [], rate: [] };
        const next = {
          ...log,
          grant: { ...this.settings(client), binding: validateLibraryBinding(binding), enabled: true },
        };
        if (reservedBytes(next) > CLIENT_LOG_BYTES) throw new BridgeError('BUSY');
        this.replace(next);
      } else {
        if (!log?.grant) return;
        // Pausing resets every elevated permission; re-enabling restores plain reviewed writes only.
        log.grant.enabled = false;
        log.grant.automaticCapabilities = [];
        log.grant.tier2Allowed = false;
        for (const batch of log.batches)
          if (batch.state === 'pending' && !batch.operatorUndo) this.finish(batch, 'cancelled');
      }
      await this.persist();
    });
  }

  setClientAutomatic(client: string, capabilityId: string, enabled: boolean) {
    return this.changeGrant(client, async () => {
      const log = this.log(client);
      if (!log?.grant?.enabled) throw new BridgeError('FORBIDDEN');
      if (!allowsAutomatic(writeCapability(this.catalog, capabilityId))) throw new BridgeError('FORBIDDEN');
      const allowed = new Set(log.grant.automaticCapabilities);
      if (enabled) allowed.add(capabilityId);
      else allowed.delete(capabilityId);
      const next = { ...log, grant: { ...log.grant, automaticCapabilities: [...allowed].sort() } };
      if (reservedBytes(next) > CLIENT_LOG_BYTES) throw new BridgeError('BUSY');
      this.replace(next);
      if (!enabled) {
        for (const batch of next.batches) {
          if (
            batch.state === 'pending' &&
            batch.capabilities.includes(capabilityId) &&
            this.pendingWork.get(batch.id)?.automatic
          )
            this.finish(batch, 'cancelled');
        }
      }
      await this.persist();
    });
  }

  setClientTier2(client: string, enabled: boolean) {
    return this.changeGrant(client, async () => {
      const log = this.log(client);
      if (!log?.grant?.enabled) throw new BridgeError('FORBIDDEN');
      log.grant.tier2Allowed = enabled;
      if (!enabled) {
        for (const batch of log.batches) {
          if (batch.state === 'pending' && !batch.operatorUndo && batch.items.some((item) => item.tier === 2))
            this.finish(batch, 'cancelled');
        }
      }
      await this.persist();
    });
  }

  revokeClient(client: string) {
    return this.changeGrant(client, async () => {
      const log = this.log(client);
      if (!log?.grant) return;
      log.grant = null;
      for (const batch of log.batches)
        if (batch.state === 'pending' && !batch.operatorUndo) this.finish(batch, 'cancelled');
      await this.persist();
    });
  }

  prepare(client: string, input: unknown, signal: AbortSignal) {
    return this.queue(async () => {
      if (!this.canWrite(client)) throw new BridgeError('FORBIDDEN');
      const targets = new Set<string>();
      const commands = batchArray(input).map((item): Command => {
        const capability = writeCapability(this.catalog, (item as { capability?: unknown })?.capability);
        const input = validateWrite(item, capability) as Record<string, unknown>;
        const subject =
          capability.id === 'collection.create'
            ? input.parent === undefined
              ? { libraryID: input.library as number }
              : libraryItem(input.parent)
            : libraryItem(input[capability.targetField]);
        const collection = input.collection === undefined ? null : libraryItem(input.collection);
        if (
          (capability.id === 'collection.create' && subject.libraryID !== input.library) ||
          (collection && collection.libraryID !== subject.libraryID)
        )
          throw new BridgeError('FORBIDDEN');
        const details =
          typeof input.tag === 'string'
            ? { tag: input.tag }
            : collection && capability.id.startsWith('collection.item.')
              ? { collection }
              : null;
        if (details || capability.id === 'metadata.edit') {
          const key = mutationKey({ target: libraryItem(subject), details });
          if (targets.has(key)) throw new BridgeError('INVALID_INPUT');
          targets.add(key);
        }
        return {
          capability: capability.id,
          subject,
          input,
        };
      });
      return this.prepareBatch(client, commands, signal);
    });
  }

  private find(client: string, id: unknown) {
    if (!uuid(id)) throw new BridgeError('INVALID_INPUT');
    const row = this.log(client)?.batches.find((row) => row.id === id);
    if (!row || !this.available) throw new BridgeError('FORBIDDEN');
    return row;
  }

  undo(client: string, input: unknown, signal: AbortSignal) {
    return this.queue(() => this.prepareUndo(client, input, signal, false));
  }

  undoFromSettings(client: string, input: unknown) {
    return this.queue(() => this.prepareUndo(client, input, new AbortController().signal, true), true);
  }

  private async prepareUndo(client: string, input: unknown, signal: AbortSignal, operatorUndo: boolean) {
    if (!this.available || (!operatorUndo && !this.canWrite(client))) throw new BridgeError('FORBIDDEN');
    const selection = undoSelection(input);
    if (this.prune()) await this.persist();
    const log = this.log(client);
    if (!log) throw new BridgeError('FORBIDDEN');
    const active = this.heldUndo(client);
    const usable = (item: OperationItem) => item.undoState === 'available';
    let rows: readonly OperationItem[];
    if ('batchId' in selection) {
      const batch = this.find(client, selection.batchId);
      if (!operatorUndo) this.readable(batch.client, batch.items);
      rows = batch.items.filter(usable);
    } else {
      const items = new Map(
        log.batches.flatMap((batch) => batch.items.map((item) => [item.id, item] as const)),
      );
      rows = selection.itemIds.map((id) => {
        const item = items.get(id);
        if (!item || !usable(item)) throw new BridgeError('FORBIDDEN');
        return item;
      });
    }
    if (!rows.length) throw new BridgeError('FORBIDDEN');
    if (rows.some((item) => active.has(item.id))) throw new BridgeError('BUSY');
    if (!operatorUndo) this.readable(client, rows);
    return this.prepareBatch(
      client,
      rows.map((source) => ({
        capability: source.capability,
        subject: source.target,
        source,
        undoGuard: writeCapability(this.catalog, source.capability).noteEffect
          ? this.noteChain(client, source.target, source.identity, source)
          : undefined,
      })),
      signal,
      operatorUndo,
    );
  }

  private canUndo(item: OperationItem) {
    const { undo } = writeCapability(this.catalog, item.capability);
    const details = item.details;
    return (
      !item.reverses &&
      undo !== 'none' &&
      (!undo.storesBefore || item.before !== null) &&
      !(details && 'previousName' in details && details.previousName === null)
    );
  }

  private canRunAutomatically(client: string, items: readonly OperationItem[]) {
    const allowed = this.log(client)?.grant?.automaticCapabilities;
    return items.every(
      (item) =>
        item.tier === 1 &&
        allowsAutomatic(writeCapability(this.catalog, item.capability)) &&
        this.canUndo(item) &&
        allowed?.includes(item.capability),
    );
  }

  private ownsNote(client: string, target: LibraryItem, identity: LibraryIdentity, baseGuard: string | null) {
    return baseGuard !== null && this.noteChain(client, target, identity) === baseGuard;
  }

  private noteChain(client: string, target: LibraryItem, identity: LibraryIdentity, origin?: OperationItem) {
    const key = itemKey(target);
    const now = this.ports.now();
    const pinned = JSON.stringify(identity);
    let found = !origin;
    let tip: string | null = null;
    for (const batch of this.log(client)?.batches ?? []) {
      if (batch.finishedAt !== null && batch.finishedAt + RETENTION_MS <= now) continue;
      const rows = batch.items.filter(
        (item) =>
          (item.state === 'committed' || item.state === 'unknown') &&
          itemKey(item.target) === key &&
          JSON.stringify(item.identity) === pinned,
      );
      if (!found) {
        if (rows.some(({ id }) => id === origin!.id)) {
          found = true;
          tip = origin!.afterGuard;
        }
        continue;
      }
      const note = rows.find((item) => writeCapability(this.catalog, item.capability).noteEffect);
      const auxiliary = rows.filter((item) => targetsItem(item.details));
      if (note?.state === 'unknown' || auxiliary.some((item) => item.state === 'unknown')) return undefined;
      const recorded = auxiliary.flatMap((item) => (item.noteTransition ? [item.noteTransition] : []));
      const transition = note ? { before: note.baseGuard, after: note.afterGuard } : recorded[0];
      if (!transition) continue;
      if (recorded.some(({ before, after }) => before !== transition.before || after !== transition.after))
        return undefined;
      const create = note && writeCapability(this.catalog, note.capability).noteEffect === 'create';
      // Ownership starts with a creation and cannot be recovered by tagging externally edited content.
      if (
        (!origin && note?.tier === 2) ||
        (create && note.reverses) ||
        (tip === null && !create) ||
        tip !== transition.before
      )
        return undefined;
      tip = transition.after;
    }
    return tip ?? undefined;
  }

  private async prepareBatch(client: string, commands: Command[], signal: AbortSignal, operatorUndo = false) {
    if (this.prune()) await this.persist();
    const log = this.log(client)!;
    if (
      !operatorUndo &&
      log.batches.filter((row) => row.state === 'pending' && !row.operatorUndo).length >= PENDING_BATCHES
    )
      throw new BridgeError('BUSY');
    if (
      !operatorUndo &&
      log.rate.reduce((sum, entry) => sum + entry.count, 0) + commands.length > HOURLY_ITEMS
    )
      throw new BridgeError('RATE_LIMIT');
    const policies = commands.map((command) => writeCapability(this.catalog, command.capability));
    const subjects = commands.map(({ subject, source }, i) => ({
      subject,
      tier: source?.tier ?? policies[i]!.tier,
    }));
    const binding = operatorUndo ? undefined : this.authorized(client, subjects);
    const sources = commands.flatMap(({ source }) => (source ? [source] : []));
    const check = () => {
      if (signal.aborted) throw new BridgeError('CANCELLED');
      if (operatorUndo) this.checkOperatorTargets(sources);
      else this.authorized(client, subjects, binding);
    };
    const work: Work[] = [];
    let undoBytes = 0;
    let previewBytes = 0;
    const targets = new Set<string>();
    check();
    for (const [i, command] of commands.entries()) {
      const capability = policies[i]!;
      const prepared = await this.ports.adapter.prepare(command, check).catch(async (error: unknown) => {
        if (command.source && error instanceof BridgeError && error.code === 'NOTHING_TO_UNDO') {
          check();
          const source = command.source;
          const original = log.batches.find((batch) => batch.items.includes(source));
          if (original) {
            this.updateBatch({
              ...original,
              items: original.items.map((item) =>
                item === source ? { ...item, before: null, undoState: 'unavailable' } : item,
              ),
            });
            await this.persist();
          }
        }
        throw error;
      });
      check();
      const identity = operatorUndo
        ? command.source?.identity
        : binding?.identities.find((entry) => entry.libraryID === prepared.target.libraryID);
      if (
        !identity ||
        prepared.target.libraryID !== command.subject.libraryID ||
        (command.source && JSON.stringify(identity) !== JSON.stringify(command.source.identity))
      )
        throw new BridgeError('FORBIDDEN');
      let details = prepared.details ?? null;
      const historyBytes = historyPreviewBytes(details);
      if (command.source || previewBytes + historyBytes > BATCH_PREVIEW_BYTES)
        details = withoutHistoryPreview(details);
      else previewBytes += historyBytes;
      const key = mutationKey({ target: prepared.target, details });
      if (targets.has(key)) throw new BridgeError('INVALID_INPUT');
      targets.add(key);
      const guardedNote = capability.noteEffect === 'edit';
      const tier =
        identity.type === 'group' ||
        subjects[i]!.tier === 2 ||
        (guardedNote && !this.ownsNote(client, prepared.target, identity, prepared.baseGuard))
          ? 2
          : 1;
      subjects[i]!.tier = tier;
      check();
      const size = prepared.before === null ? 0 : beforeBytes(prepared.before);
      const retainsBefore = size <= BEFORE_BYTES && undoBytes + size <= CLIENT_LOG_BYTES;
      if (retainsBefore) undoBytes += size;
      const row: OperationItem = {
        id: this.ports.id(),
        capability: capability.id,
        tier,
        subject: command.subject.key === undefined ? prepared.target : libraryItem(command.subject),
        target: prepared.target,
        identity,
        details,
        baseGuard: prepared.baseGuard,
        before: retainsBefore ? prepared.before : null,
        afterHash: prepared.afterHash,
        afterGuard: null,
        noteTransition: null,
        reverses: command.source?.id ?? null,
        state: 'pending',
        undoState: 'unavailable',
        failureCode: null,
      };
      const preview =
        retainsBefore || capability.id === 'note.replace'
          ? prepared.preview
          : { ...prepared.preview, beforeHTML: null };
      work.push({ command, row, preview });
    }
    const now = this.ports.now(),
      items = work.map((entry) => entry.row);
    if (!independentTargets(items)) throw new BridgeError('INVALID_INPUT');
    const batch: Batch = {
      id: this.ports.id(),
      client,
      capabilities: capabilityIds(items),
      approval: null,
      operatorUndo,
      state: 'pending',
      createdAt: now,
      expiresAt: now + REVIEW_MS,
      finishedAt: null,
      items,
    };
    const next = {
      ...log,
      batches: [...log.batches, batch],
      rate: operatorUndo ? log.rate : [...log.rate, { at: now, count: items.length }],
    };
    this.makeRoom(next, work);
    const automatic = !operatorUndo && this.canRunAutomatically(client, items);
    this.replace(next);
    this.pendingWork.set(batch.id, { work, binding, automatic });
    await this.persist();
    if (signal.aborted) {
      const result = this.finish(batch, 'cancelled');
      await this.persist();
      return this.result(result);
    }
    if (automatic) {
      // Return the durable ID before execution, which can outlast the socket request.
      void this.queue(async () => {
        const live = this.find(client, batch.id);
        if (live.state === 'pending')
          await this.execute(
            live,
            items.map((item) => item.id),
            true,
          );
      }, true).catch(() => {});
    }
    return this.result(batch);
  }

  private makeRoom(log: ClientLog, incoming: Work[]) {
    let size = reservedBytes(log);
    if (size <= CLIENT_LOG_BYTES) return;
    // Review snapshots live separately. Removing history excerpts never removes a guard or inverse.
    const terminal = log.batches
      .filter((batch) => batch.finishedAt !== null)
      .sort((a, b) => a.finishedAt! - b.finishedAt!);
    const olderOpen = log.batches.slice(0, -1).filter((batch) => batch.finishedAt === null);
    const withoutPreviews = new Map<string, Batch>();
    const strip = (item: OperationItem) => {
      if (size <= CLIENT_LOG_BYTES) return item.details;
      const minimal = withoutHistoryPreview(item.details);
      size -= historyPreviewBytes(item.details, minimal);
      return minimal;
    };
    const stripBatches = (batches: Batch[]) => {
      for (const batch of batches) {
        if (size <= CLIENT_LOG_BYTES) break;
        const items = batch.items.map((item) => {
          const details = strip(item);
          return details === item.details ? item : { ...item, details };
        });
        if (items.some((item, index) => item !== batch.items[index]))
          withoutPreviews.set(batch.id, { ...batch, items });
      }
    };
    stripBatches(terminal);
    for (const { row } of [...incoming].reverse()) row.details = strip(row);
    stripBatches(olderOpen);
    log.batches = log.batches.map((batch) => withoutPreviews.get(batch.id) ?? batch);
    if (size <= CLIENT_LOG_BYTES) return;
    const pinned = new Set(
      log.batches
        .filter((batch) => batch.finishedAt === null)
        .flatMap((batch) =>
          batch.items.filter((item) => item.state !== 'cancelled').map((item) => item.reverses),
        ),
    );
    const candidates = log.batches
      .filter((batch) => batch.state === 'committed')
      .sort((a, b) => a.finishedAt! - b.finishedAt!);
    const evicted = new Map<string, number>();
    for (const batch of candidates) {
      for (const item of batch.items) {
        if (item.before === null || item.undoState !== 'available' || pinned.has(item.id)) continue;
        const released = beforeBytes(item.before) - 2; // Null and the shorter undo-state label.
        if (released === 0) continue;
        evicted.set(item.id, released);
        size -= released;
        if (size <= CLIENT_LOG_BYTES) break;
      }
      if (size <= CLIENT_LOG_BYTES) break;
    }
    const discarded = new Map<Work, { before: string; released: number }>();
    for (const work of [...incoming].reverse()) {
      if (size <= CLIENT_LOG_BYTES) break;
      const { row } = work;
      if (row.before === null) continue;
      const released = beforeBytes(row.before) - 4;
      if (released <= 0) continue;
      size -= released;
      discarded.set(work, { before: row.before, released });
      row.before = null;
    }
    const needsBatchEviction = size > CLIENT_LOG_BYTES;
    if (size > CLIENT_LOG_BYTES) {
      const dropped = new Set<string>();
      for (const original of terminal) {
        const batch = withoutPreviews.get(original.id) ?? original;
        if (batch.items.some((item) => item.undoState === 'available' && !evicted.has(item.id))) continue;
        // The incoming batch stays in the array, so each removed batch also frees a comma.
        size -= batchBytes(batch) + 1;
        for (const item of batch.items) {
          size += evicted.get(item.id) ?? 0;
          evicted.delete(item.id);
        }
        dropped.add(batch.id);
        if (size <= CLIENT_LOG_BYTES) break;
      }
      if (size > CLIENT_LOG_BYTES) throw new BridgeError('BUSY');
      log.batches = log.batches.filter((batch) => !dropped.has(batch.id));
    }
    // Keep older undo data if discarding an incoming value already freed enough space.
    for (const [id, released] of [...evicted].reverse()) {
      if (size + released > CLIENT_LOG_BYTES) continue;
      size += released;
      evicted.delete(id);
    }
    for (const [{ row, preview }, { before, released }] of [...discarded].reverse()) {
      if (needsBatchEviction && size + released <= CLIENT_LOG_BYTES) {
        row.before = before;
        size += released;
      } else if (row.capability !== 'note.replace') {
        preview.beforeHTML = null;
      }
    }
    log.batches = log.batches.map((batch) =>
      batch.items.some((item) => evicted.has(item.id))
        ? {
            ...batch,
            items: batch.items.map((item) =>
              evicted.has(item.id) ? { ...item, before: null, undoState: 'evicted' } : item,
            ),
          }
        : batch,
    );
  }

  pending(): OperationReview[] {
    if (!this.available) return [];
    return this.value.clients
      .flatMap((log) =>
        log.batches.flatMap((batch) => {
          if (batch.state !== 'pending' || batch.expiresAt <= this.ports.now()) return [];
          const payload = this.pendingWork.get(batch.id);
          if (!payload || payload.automatic) return [];
          try {
            if (batch.operatorUndo) this.checkOperatorTargets(batch.items);
            else this.authorized(batch.client, batch.items, payload.binding);
          } catch {
            return [];
          }
          return [
            {
              id: batch.id,
              client: batch.client,
              expiresAt: batch.expiresAt,
              operatorUndo: batch.operatorUndo,
              items: payload.work.map(({ row, preview }) => ({
                id: row.id,
                capability: row.capability,
                tier: row.tier,
                target: { ...row.target },
                reverses: row.reverses,
                details: row.details && copyDetails(row.details),
                undoable: this.canUndo(row),
                ...preview,
              })),
            },
          ];
        }),
      )
      .sort((a, b) => a.expiresAt - b.expiresAt);
  }

  confirm(id: string, client: string, itemIds: string[]) {
    return this.queue(async () => {
      if (this.prune()) await this.persist();
      const batch = this.find(client, id);
      return batch.state === 'pending' ? this.execute(batch, itemIds, false) : this.result(batch);
    }, true);
  }

  private async execute(batch: Batch, itemIds: string[], automatic: boolean) {
    const payload = this.pendingWork.get(batch.id)!;
    const selected = new Set(itemIds);
    const work = payload.work.filter(({ row }) => selected.has(row.id));
    if (selected.size !== itemIds.length || work.length !== selected.size || automatic !== payload.automatic)
      throw new BridgeError('INVALID_INPUT');
    if (!work.length) {
      const result = this.finish(batch, 'cancelled');
      await this.persist();
      return this.result(result);
    }
    const rows = work.map(({ row }) => row);
    const check = () => {
      if (batch.expiresAt <= this.ports.now()) throw new ReviewExpired();
      if (automatic && !this.canRunAutomatically(batch.client, rows)) throw new BridgeError('FORBIDDEN');
      if (batch.operatorUndo) this.checkOperatorTargets(rows);
      else this.authorized(batch.client, rows, payload.binding);
    };
    let saving = false;
    let current: Batch = { ...batch, approval: automatic ? 'automatic' : 'user' };
    let result: Batch;
    try {
      check();
      await this.ports.adapter.execute(
        work,
        check,
        async () => {
          if (
            !batch.operatorUndo &&
            rows.some(
              (row) =>
                row.tier === 1 &&
                writeCapability(this.catalog, row.capability).noteEffect === 'edit' &&
                !this.ownsNote(batch.client, row.target, row.identity, row.baseGuard),
            )
          )
            throw new BridgeError('FORBIDDEN');
          // The marker is durable before the adapter touches a Zotero item.
          current = {
            ...current,
            state: 'unknown',
            items: batch.items.map((item) =>
              selected.has(item.id)
                ? { ...item, state: 'unknown' }
                : { ...item, state: 'cancelled', before: null },
            ),
          };
          this.updateBatch(current);
          this.pendingWork.delete(batch.id);
          await this.persist();
        },
        () => {
          saving = true;
        },
        async (after) => {
          if (after.length !== work.length) throw new BridgeError('NATIVE_FAILED');
          const fingerprints = new Map(work.map(({ row }, index) => [row.id, after[index]!] as const));
          current = {
            ...current,
            items: current.items.map((item) => ({ ...item, ...fingerprints.get(item.id) })),
          };
          this.updateBatch(current);
          // Capture the native, possibly normalized etags while COMMIT is still gated.
          await this.persist();
        },
      );
      result = this.finish(current, 'committed', selected);
    } catch (error) {
      if (this.faulted) throw error;
      if (saving) return this.result(current);
      const code = error instanceof BridgeError ? error.code : undefined;
      result =
        error instanceof BatchConflict
          ? this.finish(current, 'conflict', selected, null, error.ids)
          : error instanceof ReviewExpired
            ? this.finish(current, 'expired', selected)
            : this.finish(
                current,
                'failed',
                selected,
                code === 'FORBIDDEN' || code === 'CANCELLED' ? code : 'NATIVE_FAILED',
              );
    }
    await this.persist();
    return this.result(result);
  }

  private checkOperatorTargets(rows: readonly OperationItem[]) {
    // A native operator can reverse logged effects without reactivating their client's grant.
    if (
      !this.available ||
      rows.some(
        (row) =>
          JSON.stringify(this.ports.libraryIdentity(row.target.libraryID)) !== JSON.stringify(row.identity),
      )
    )
      throw new BridgeError('FORBIDDEN');
  }

  private readable(client: string, rows: readonly OperationItem[]) {
    const access = this.ports.access(client);
    if (
      !access.scope.notes ||
      rows.some(
        (row) =>
          !access.identities.some((identity) => JSON.stringify(identity) === JSON.stringify(row.identity)),
      )
    )
      throw new BridgeError('FORBIDDEN');
  }

  private heldUndo(client: string) {
    return new Set(
      this.log(client)
        ?.batches.filter((batch) => batch.finishedAt === null)
        .flatMap((batch) =>
          batch.items.filter((item) => item.state !== 'cancelled').map((item) => item.reverses),
        ),
    );
  }

  private result(batch: Batch) {
    const held = this.heldUndo(batch.client);
    return {
      schema: 'library.operation.batch.v1' as const,
      batchId: batch.id,
      approval: batch.approval,
      state: batch.state,
      capabilities: [...batch.capabilities],
      createdAt: batch.createdAt,
      expiresAt: batch.expiresAt,
      finishedAt: batch.finishedAt,
      retryAllowed: false as const,
      items: batch.items.map(
        ({ id, capability, tier, target, state, undoState, failureCode, reverses, details }) => ({
          itemId: id,
          capability,
          tier,
          target: { ...target },
          state,
          undoState: undoState === 'available' && held.has(id) ? ('pending' as const) : undoState,
          failureCode,
          reverses,
          ...(!details || 'replacement' in details
            ? {}
            : {
                details:
                  'metadata' in details
                    ? {
                        fields: details.metadata
                          .map(({ field }) => field)
                          .filter((field) => field !== 'creators'),
                        creators: details.metadata.some(({ field }) => field === 'creators'),
                      }
                    : 'previousName' in details
                      ? { name: details.name }
                      : copyDetails(details),
              }),
        }),
      ),
    };
  }

  status(client: string, id: unknown) {
    return this.queue(async () => {
      if (this.prune()) await this.persist();
      const batch = this.find(client, id);
      const check = () => this.readable(batch.client, batch.items);
      check();
      if (batch.state !== 'unknown') return this.result(batch);
      let state: Awaited<ReturnType<OperationAdapter['reconcile']>>;
      try {
        state = await this.ports.adapter.reconcile(
          batch.items.filter((item) => item.state === 'unknown'),
          check,
        );
      } catch {
        state = 'unknown';
      }
      check();
      if (state === 'unknown') return this.result(batch);
      const result = this.finish(batch, state);
      await this.persist();
      check();
      return this.result(result);
    });
  }

  private recent(client: string, operator = false) {
    if (!this.available) return [];
    return [...(this.log(client)?.batches ?? [])]
      .reverse()
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((batch) => {
        if (batch.finishedAt !== null && batch.finishedAt + RETENTION_MS <= this.ports.now()) return false;
        try {
          if (operator) this.checkOperatorTargets(batch.items);
          else this.readable(batch.client, batch.items);
          return true;
        } catch {
          return false;
        }
      });
  }

  list(client: string, limit: unknown) {
    return this.queue(async () => {
      if (!this.available) throw new BridgeError('FORBIDDEN');
      this.ports.access(client);
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > BATCH_ITEMS)
        throw new BridgeError('INVALID_INPUT');
      if (this.prune()) await this.persist();
      const held = this.heldUndo(client);
      return {
        schema: 'library.operation.list.v1' as const,
        batches: this.recent(client)
          .slice(0, limit)
          .map((batch) => ({
            batchId: batch.id,
            approval: batch.approval,
            state: batch.state,
            capabilities: [...batch.capabilities],
            createdAt: batch.createdAt,
            finishedAt: batch.finishedAt,
            itemCount: batch.items.length,
            undoableItemCount: batch.items.filter(
              (item) => item.undoState === 'available' && !held.has(item.id),
            ).length,
          })),
      };
    });
  }

  history(client: string) {
    // Open batches are bounded separately (pending slots, held undo, byte budget); the cap applies to
    // finished batches so open ones never hide retained undoable history.
    let terminal = 0;
    return this.recent(client, true)
      .filter((batch) => batch.finishedAt === null || terminal++ < TERMINAL_BATCHES)
      .map((batch) => this.result(batch));
  }

  describeBatch(client: string, batchId: string) {
    return this.queue(async () => {
      const rows = this.find(client, batchId).items;
      const check = () => this.checkOperatorTargets(rows);
      check();
      const descriptions = new Map<string, { details: WriteDetails; labels?: OperationLabels }>();
      for (const row of rows) {
        if (!row.details) continue;
        const labels = await this.ports.adapter.describe?.(row, check).catch(() => undefined);
        check();
        descriptions.set(row.id, { details: copyDetails(row.details), labels });
      }
      return descriptions;
    });
  }

  async close() {
    this.closed = true;
    this.cancelMaintenance?.();
    await this.tail;
    this.pendingWork.clear();
  }
}
export type OperationResult = Awaited<ReturnType<LibraryOperations['status']>>;

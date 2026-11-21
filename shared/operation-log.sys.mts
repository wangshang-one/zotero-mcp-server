import { BridgeError } from './gateway-error.sys.mjs';
import {
  allowsAutomatic,
  etag,
  utf8Bytes,
  writeCapability,
  type Capability,
} from './capability-catalog.sys.mjs';
import {
  exact,
  libraryItem,
  libraryIdentity,
  validateLibraryBinding,
  type LibraryItem,
  type LibraryIdentity,
  type LibraryBinding,
} from './library-read-contract.sys.mjs';

export const BATCH_ITEMS = 50;
export const HOURLY_ITEMS = 200;
export const HOUR_MS = 60 * 60 * 1000;
export const REVIEW_MS = 30 * 60 * 1000;
export const RETENTION_MS = 30 * 24 * HOUR_MS;
export const PENDING_BATCHES = 8;
export const TERMINAL_BATCHES = 50;
export const CLIENT_LIMIT = 128;
export const CLIENT_LOG_BYTES = 2 * 1024 * 1024;
export const BEFORE_BYTES = 1024 * 1024;
export const OPERATION_LOG_BYTES = CLIENT_LIMIT * (CLIENT_LOG_BYTES + 1) + 4096;
export const OPERATIONS_CAPABILITY = 'library.operations.v1';
export const operationFields = {
  'operation.prepare': 'items',
  'operation.result': 'batchId',
  'operation.undo': 'selection',
  'operation.list': 'limit',
} as const;
export type OperationRoute = keyof typeof operationFields;

export const states = [
  'pending',
  'cancelled',
  'expired',
  'conflict',
  'failed',
  'committed',
  'unknown',
] as const;
export type OperationState = (typeof states)[number];
export const undoStates = ['unavailable', 'available', 'undone', 'evicted'] as const;
export type UndoState = (typeof undoStates)[number];
export const failures = ['STATE_CHANGED', 'FORBIDDEN', 'CANCELLED', 'NATIVE_FAILED'] as const;
export type Failure = (typeof failures)[number];
export type OperationItem = {
  id: string;
  capability: string;
  tier: 1 | 2;
  subject: LibraryItem;
  target: LibraryItem;
  identity: LibraryIdentity;
  baseEtag: string | null;
  before: string | null;
  afterHash: string;
  afterEtag: string | null;
  reverses: string | null;
  state: OperationState;
  undoState: UndoState;
  failureCode: Failure | null;
};
export const approvals = ['automatic', 'user'] as const;
export type Batch = {
  id: string;
  client: string;
  capabilities: string[];
  approval: (typeof approvals)[number] | null;
  operatorUndo: boolean;
  state: OperationState;
  createdAt: number;
  expiresAt: number;
  finishedAt: number | null;
  items: OperationItem[];
};
export type ClientGrant = {
  binding: LibraryBinding;
  enabled: boolean;
  automaticCapabilities: string[];
  tier2Allowed: boolean;
};
export type ClientLog = {
  client: string;
  grant: ClientGrant | null;
  batches: Batch[];
  rate: { at: number; count: number }[];
};
const FORMAT = 'zotero-mcp-operation-log';
export type OperationLog = {
  schemaVersion: 1;
  format: typeof FORMAT;
  instanceId: string;
  clients: ClientLog[];
};
export interface OperationStore {
  load(): Promise<unknown>;
  save(value: OperationLog): Promise<void>;
}
export const emptyLog = (instanceId: string): OperationLog => ({
  schemaVersion: 1,
  format: FORMAT,
  instanceId,
  clients: [],
});
export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export function batchArray(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > BATCH_ITEMS)
    throw new BridgeError('INVALID_INPUT');
  return value;
}
export type UndoSelection = { batchId: string } | { itemIds: string[] };
export function undoSelection(value: unknown): UndoSelection {
  const raw = exact(value, '', 'batchId,itemIds');
  if (Object.keys(raw).length !== 1) throw new BridgeError('INVALID_INPUT');
  if (uuid(raw.batchId)) return { batchId: raw.batchId };
  const ids = batchArray(raw.itemIds);
  if (!ids.every(uuid) || new Set(ids).size !== ids.length) throw new BridgeError('INVALID_INPUT');
  return { itemIds: ids };
}
const isOpen = (state: OperationState) => state === 'pending' || state === 'unknown';
const isState = (value: unknown): value is OperationState => states.includes(value as OperationState);
export const capabilityIds = (items: readonly OperationItem[]) => [
  ...new Set(items.map((item) => item.capability)),
];
export const itemKey = (item: LibraryItem) => item.libraryID + ':' + item.key;
const bytes = (value: unknown) => utf8Bytes(JSON.stringify(value));
export const beforeBytes = (value: string) => bytes(value);
export function reservedBytes(log: ClientLog) {
  // Reserve room to seal an after-etag, settle a failure and flip grant flags.
  const grant = log.grant;
  const switches = grant ? Number(grant.enabled) + Number(grant.tier2Allowed) : 0;
  let growth = switches;
  for (const batch of log.batches) {
    if (!isOpen(batch.state)) continue;
    growth += 40; // Includes setting the approval mode before execution.
    for (const item of batch.items) {
      if (isOpen(item.state)) growth += item.afterEtag === null ? 92 : 30;
    }
  }
  return bytes(log) + growth;
}
function invalid(): never {
  throw new BridgeError('STATE_STORE_UNAVAILABLE');
}
function validateItem(value: unknown, catalog: readonly Capability[]): OperationItem {
  const row = exact(
    value,
    'id,capability,tier,subject,target,identity,baseEtag,before,afterHash,afterEtag,reverses,state,undoState,failureCode',
  );
  const capability = writeCapability(catalog, row.capability);
  const inverse = row.reverses !== null;
  const storesBefore = !inverse && capability.undo !== 'none' && capability.undo.storesBefore;
  const mayRetainBefore =
    storesBefore && (row.state === 'pending' || row.state === 'unknown' || row.undoState === 'available');
  if (
    !uuid(row.id) ||
    (row.tier !== 2 && row.tier !== capability.tier) ||
    !isState(row.state) ||
    (inverse && (!uuid(row.reverses) || capability.undo === 'none')) ||
    (row.before !== null && (typeof row.before !== 'string' || beforeBytes(row.before) > BEFORE_BYTES)) ||
    (row.before !== null && !mayRetainBefore) ||
    (storesBefore && row.undoState === 'available' && row.before === null) ||
    (row.undoState === 'evicted' && !storesBefore) ||
    !undoStates.includes(row.undoState as UndoState) ||
    ((row.state !== 'committed' || inverse || capability.undo === 'none') &&
      row.undoState !== 'unavailable') ||
    (row.state === 'committed' &&
      !inverse &&
      capability.undo !== 'none' &&
      !storesBefore &&
      row.undoState === 'unavailable') ||
    ((row.state === 'pending' || row.state === 'conflict') && row.afterEtag !== null) ||
    (row.state === 'committed' && row.afterEtag === null) ||
    (row.failureCode !== null && !failures.includes(row.failureCode as Failure)) ||
    (row.state === 'conflict' && row.failureCode !== 'STATE_CHANGED') ||
    (row.state !== 'conflict' && row.state !== 'failed' && row.failureCode !== null)
  )
    invalid();
  const subject = libraryItem(row.subject),
    target = libraryItem(row.target),
    identity = libraryIdentity(row.identity);
  if (
    subject.libraryID !== target.libraryID ||
    identity.libraryID !== target.libraryID ||
    (identity.type === 'group' && row.tier !== 2)
  )
    invalid();
  const baseEtag = row.baseEtag === null ? null : etag(row.baseEtag);
  if ((inverse || capability.id === 'note.append') && baseEtag === null) invalid();
  if (!inverse && capability.id === 'note.create' && baseEtag !== null) invalid();
  return {
    id: row.id,
    capability: capability.id,
    tier: row.tier as 1 | 2,
    subject,
    target,
    identity,
    baseEtag,
    before: row.before,
    afterHash: etag(row.afterHash),
    afterEtag: row.afterEtag === null ? null : etag(row.afterEtag),
    reverses: row.reverses as string | null,
    state: row.state,
    undoState: row.undoState as UndoState,
    failureCode: row.failureCode as Failure | null,
  };
}
const includesState = (items: readonly OperationItem[], state: OperationState) =>
  items.some((item) => item.state === state);
export function batchState(items: readonly OperationItem[]): OperationState {
  // A cancelled tick does not determine the outcome of the selected items.
  return (
    (['pending', 'unknown', 'conflict', 'failed', 'expired', 'committed'] as const).find((state) =>
      includesState(items, state),
    ) ?? 'cancelled'
  );
}
function validateBatch(value: unknown, client: string, catalog: readonly Capability[]): Batch {
  const row = exact(
    value,
    'id,client,capabilities,approval,operatorUndo,state,createdAt,expiresAt,finishedAt,items',
  );
  const items = batchArray(row.items).map((item) => validateItem(item, catalog));
  const capabilities = capabilityIds(items);
  if (
    !uuid(row.id) ||
    row.client !== client ||
    !isState(row.state) ||
    row.state !== batchState(items) ||
    (row.approval !== null && row.approval !== 'automatic' && row.approval !== 'user') ||
    (row.state === 'pending' && row.approval !== null) ||
    (['unknown', 'committed', 'conflict', 'failed'].includes(row.state) && row.approval === null) ||
    typeof row.operatorUndo !== 'boolean' ||
    (row.operatorUndo && items.some((item) => item.reverses === null)) ||
    (row.approval === 'automatic' && items.some((item) => item.tier !== 1 || item.reverses !== null)) ||
    !timestamp(row.createdAt) ||
    row.expiresAt !== row.createdAt + REVIEW_MS ||
    (isOpen(row.state)
      ? row.finishedAt !== null
      : !timestamp(row.finishedAt) || row.finishedAt < row.createdAt) ||
    JSON.stringify(row.capabilities) !== JSON.stringify(capabilities) ||
    new Set(items.map((item) => itemKey(item.target))).size !== items.length ||
    items.some((item) => (item.reverses === null) !== (items[0]!.reverses === null)) ||
    items.some(
      (item) =>
        item.state !== 'cancelled' &&
        item.state !== row.state &&
        !(row.state === 'conflict' && item.state === 'failed'),
    )
  )
    invalid();
  return {
    id: row.id,
    client,
    capabilities,
    approval: row.approval,
    operatorUndo: row.operatorUndo,
    state: row.state,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    finishedAt: row.finishedAt as number | null,
    items,
  };
}
export function validateLog(
  value: unknown,
  instanceId: string,
  catalog: readonly Capability[],
): OperationLog {
  if (
    value &&
    typeof value === 'object' &&
    'schemaVersion' in value &&
    (value.schemaVersion !== 1 || !('format' in value) || value.format !== FORMAT)
  )
    throw new BridgeError('RE_PAIR_REQUIRED');
  try {
    const raw = exact(value, 'schemaVersion,format,instanceId,clients');
    if (
      raw.schemaVersion !== 1 ||
      raw.format !== FORMAT ||
      raw.instanceId !== instanceId ||
      !Array.isArray(raw.clients) ||
      raw.clients.length > CLIENT_LIMIT
    )
      invalid();
    const ids = new Set<string>();
    const unique = (id: string) => {
      if (ids.has(id)) invalid();
      ids.add(id);
    };
    const clients = raw.clients.map((value): ClientLog => {
      const row = exact(value, 'client,grant,batches,rate');
      if (
        !uuid(row.client) ||
        !Array.isArray(row.batches) ||
        !Array.isArray(row.rate) ||
        row.rate.length > HOURLY_ITEMS
      )
        invalid();
      const client = row.client;
      unique(client);
      let grant = null;
      if (row.grant !== null) {
        const raw = exact(row.grant, 'binding,enabled,automaticCapabilities,tier2Allowed');
        const binding = validateLibraryBinding(raw.binding);
        if (
          !binding.scope.notes ||
          typeof raw.enabled !== 'boolean' ||
          !Array.isArray(raw.automaticCapabilities) ||
          (!raw.enabled && raw.automaticCapabilities.length !== 0) ||
          raw.automaticCapabilities.length > catalog.length ||
          new Set(raw.automaticCapabilities).size !== raw.automaticCapabilities.length ||
          raw.automaticCapabilities.some(
            (id) => !catalog.some((entry) => entry.id === id && allowsAutomatic(entry)),
          ) ||
          typeof raw.tier2Allowed !== 'boolean'
        )
          invalid();
        grant = {
          binding,
          enabled: raw.enabled,
          automaticCapabilities: raw.automaticCapabilities as string[],
          tier2Allowed: raw.tier2Allowed,
        };
      }
      const batches = row.batches.map((value) => validateBatch(value, client, catalog));
      if (
        batches.filter((batch) => batch.state === 'pending' && !batch.operatorUndo).length >
          PENDING_BATCHES ||
        batches.filter((batch) => !isOpen(batch.state)).length > TERMINAL_BATCHES
      )
        invalid();
      for (const batch of batches) {
        unique(batch.id);
        for (const item of batch.items) unique(item.id);
      }
      const rate = row.rate.map((value) => {
        const raw = exact(value, 'at,count');
        if (!timestamp(raw.at) || !timestamp(raw.count) || raw.count < 1 || raw.count > BATCH_ITEMS)
          invalid();
        return { at: raw.at, count: raw.count };
      });
      if (rate.reduce((sum, entry) => sum + entry.count, 0) > HOURLY_ITEMS) invalid();
      const result = { client, grant, batches, rate };
      if (reservedBytes(result) > CLIENT_LOG_BYTES) invalid();
      return result;
    });
    return { ...emptyLog(instanceId), clients };
  } catch {
    return invalid();
  }
}

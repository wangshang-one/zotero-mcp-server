/** Tracker read contract 4. Distinct from generated records contract 3. */
import { BridgeError } from './gateway-error.sys.mjs';
import { exact, trackerStamp } from './tracker-records-contract.sys.mjs';
import { validateTrackerFixtureRecord, type TrackerFixtureStamp } from './tracker-read-probe.sys.mjs';
export const trackerReadOwner = 'zotero-citation-tracker@wangshang-one';
export const trackerReadCapabilities = Object.freeze(['tracker.records.read','tracker.details.read','tracker.relations.read'] as const);
export const trackerReadBinding = Object.freeze({ providerId: 'citation-tracker' as const, owner: trackerReadOwner,
  contractVersion: 4 as const, api: 'tracker.read.api.v1' as const, capabilities: trackerReadCapabilities });
export type TrackerReadBinding = typeof trackerReadBinding;
export type TrackerReadItem = { libraryID: number; key: string };
export type TrackerReadQuery = { kind: 'records'; limit: number; cursor?: string } | { kind: 'detail'; item: TrackerReadItem } |
  { kind: 'relations'; item: TrackerReadItem; direction: 'citations' | 'references'; limit: number; cursor?: string };
export type TrackerSourceQuery = { kind: 'records'; offset: number; limit: number } | { kind: 'detail'; item: TrackerReadItem } |
  { kind: 'relations'; item: TrackerReadItem; direction: 'citations' | 'references'; offset: number; limit: number };
export interface TrackerReadAPI {
  readonly contract: string; readonly capabilities: readonly string[]; readonly runtimeEpoch: string; readonly disposed: boolean;
  stamp(): TrackerFixtureStamp;
  onDispose(listener: () => void): () => void;
  read(query: TrackerSourceQuery, revision: TrackerFixtureStamp, signal: AbortSignal, maxBytes: number, assertAuthorized: () => void): Promise<unknown>;
}
export function validateTrackerReadBinding(value: unknown): TrackerReadBinding {
  try { const raw = exact(value, 'providerId,owner,contractVersion,api,capabilities');
    if (Object.entries(trackerReadBinding).some(([key, expected]) => JSON.stringify(raw[key]) !== JSON.stringify(expected))) throw new Error();
    return trackerReadBinding;
  } catch { throw new BridgeError('INVALID_PROVIDER'); }
}
export function validateTrackerReadAPI(api: TrackerReadAPI): void {
  if (!api || api.contract !== trackerReadBinding.api || api.disposed !== false ||
    JSON.stringify(api.capabilities) !== JSON.stringify(trackerReadCapabilities) || !/^[a-f0-9]{32}$/.test(api.runtimeEpoch) ||
    typeof api.stamp !== 'function' || typeof api.onDispose !== 'function' || typeof api.read !== 'function') throw new BridgeError('INVALID_PROVIDER');
}
export function readItem(value: unknown): TrackerReadItem {
  const item = exact(value, 'libraryID,key');
  if (!Number.isSafeInteger(item.libraryID) || (item.libraryID as number) < 1 || typeof item.key !== 'string' || !/^[A-Z0-9]{8}$/.test(item.key)) throw new BridgeError('INVALID_INPUT');
  return { libraryID: item.libraryID as number, key: item.key };
}
export function validateTrackerReadQuery(value: unknown): TrackerReadQuery {
  try { const raw = value as Record<string, unknown>;
    const keys = raw?.kind === 'records' ? 'kind,limit' : raw?.kind === 'relations' ? 'kind,item,direction,limit' : 'kind,item';
    exact(raw, keys + (raw?.cursor === undefined ? '' : ',cursor'));
    if (raw.kind === 'detail') { if (raw.cursor !== undefined) throw new Error(); return { kind: 'detail', item: readItem(raw.item) }; }
    if (!Number.isSafeInteger(raw.limit) || (raw.limit as number) < 1 || (raw.limit as number) > 50 ||
      (raw.cursor !== undefined && (typeof raw.cursor !== 'string' || !raw.cursor || raw.cursor.length > 100))) throw new Error();
    const page = { limit: raw.limit as number, ...(raw.cursor === undefined ? {} : { cursor: raw.cursor as string }) };
    if (raw.kind === 'records') return { kind: 'records', ...page };
    if (raw.kind !== 'relations' || !['citations','references'].includes(raw.direction as string)) throw new Error();
    return { kind: 'relations', item: readItem(raw.item), direction: raw.direction as 'citations' | 'references', ...page };
  } catch { throw new BridgeError('INVALID_INPUT'); }
}
function row(value: unknown) {
  const raw = exact(value, 'item,seedWorkId,monitoring,history'), item = readItem(raw.item);
  const record = validateTrackerReadRecord({ ...raw, id: `ct-item:${item.libraryID}:${item.key}`,
    metadata: { availability: 'not-requested', title: null, doi: null } });
  return record;
}
/** Contract 4 intentionally permits a summary to omit cache reads even for an
 * initialized history. Contract 3's stricter fixture semantics stay unchanged. */
export function validateTrackerReadRecord(value: unknown) {
  const raw = exact(value, 'id,item,seedWorkId,monitoring,history,metadata');
  const metadata = exact(raw.metadata, 'availability,title,doi');
  if (!['current','missing','corrupt','unavailable','stale','mismatch','not-requested'].includes(metadata.availability as string) ||
    (metadata.title !== null && (typeof metadata.title !== 'string' || metadata.title.length > 512)) ||
    (metadata.doi !== null && (typeof metadata.doi !== 'string' || metadata.doi.length > 256)) ||
    (metadata.availability !== 'current' && (metadata.title !== null || metadata.doi !== null))) throw new BridgeError('INVALID_OUTPUT');
  const state = (raw.history as { state?: unknown })?.state;
  const record = validateTrackerFixtureRecord({ ...raw, metadata: { availability: state === 'uninitialized' ? 'not-requested' : 'missing', title: null, doi: null } });
  if (state === 'uninitialized' && metadata.availability !== 'not-requested') throw new BridgeError('INVALID_OUTPUT');
  return { ...record, metadata: { availability: metadata.availability as typeof record.metadata.availability,
    title: metadata.title as string | null, doi: metadata.doi as string | null } };
}
const work = (value: unknown): value is string => typeof value === 'string' && /^W[1-9]\d{0,19}$/.test(value);
export type TrackerReadData = ReturnType<typeof projectTrackerReadData>;
/** Copy/project all source output. A source cannot smuggle fields into MCP. */
export function projectTrackerReadData(value: unknown, query: TrackerSourceQuery, revision: TrackerFixtureStamp) {
  try {
    const envelope = exact(value, 'revision,monitoring,result');
    if (!['current','unavailable'].includes(envelope.monitoring as string)) throw new Error();
    if (JSON.stringify(trackerStamp(envelope.revision)) !== JSON.stringify(revision)) throw new Error();
    if (query.kind === 'records') {
      const page = exact(envelope.result, 'rows,hasMore');
      if (!Array.isArray(page.rows) || page.rows.length > query.limit || typeof page.hasMore !== 'boolean' || (page.hasMore && page.rows.length !== query.limit)) throw new Error();
      const records = page.rows.map(row);
      for (let i = 1; i < records.length; i++) if (records[i]!.id <= records[i-1]!.id) throw new Error();
      return { kind: 'records' as const, records, hasMore: page.hasMore };
    }
    const raw = envelope.result as Record<string, unknown>;
    if (raw?.state === 'not-found') { exact(raw, 'state'); return { kind: query.kind, state: 'not-found' as const }; }
    if (query.kind === 'detail') {
      exact(raw, 'state,record,metadata'); if (raw.state !== 'present') throw new Error();
      const record = row(raw.record), metadata = raw.metadata as Record<string, unknown>;
      if (JSON.stringify(record.item) !== JSON.stringify(query.item)) throw new Error();
      let availability: 'current' | 'missing' | 'corrupt' | 'unavailable' | 'stale' | 'mismatch';
      let title: string | null = null, doi: string | null = null;
      if (metadata?.state === 'present') {
        exact(metadata, 'state,item,seedWorkId,checkedAt,title,doi');
        if (JSON.stringify(readItem(metadata.item)) !== JSON.stringify(query.item) || metadata.seedWorkId !== record.seedWorkId ||
          record.history.state !== 'ready' || metadata.checkedAt !== record.history.lastCheckedAt ||
          (metadata.title !== null && typeof metadata.title !== 'string') || (metadata.doi !== null && typeof metadata.doi !== 'string')) throw new Error();
        if ((typeof metadata.title === 'string' && metadata.title.length > 512) || (typeof metadata.doi === 'string' && metadata.doi.length > 256)) throw new BridgeError('RESULT_TOO_LARGE');
        availability = 'current'; title = metadata.title as string | null; doi = metadata.doi as string | null;
      } else {
        exact(metadata, 'state');
        if (!['missing','corrupt','unavailable','stale','mismatch'].includes(metadata.state as string)) throw new Error();
        availability = metadata.state as typeof availability;
      }
      return { kind: 'detail' as const, state: 'present' as const, record: { ...record, metadata: { availability: record.history.state === 'uninitialized' ? 'not-requested' as const : availability, title, doi } } };
    }
    if (raw?.state === 'unavailable') {
      exact(raw, 'state,reason'); if (raw.reason !== (query.direction === 'references' ? 'not-persisted' : 'uninitialized')) throw new Error();
      return { kind: 'relations' as const, state: 'unavailable' as const, reason: raw.reason as 'not-persisted' | 'uninitialized' };
    }
    exact(raw, 'state,basis,completeNetwork,totalCollected,hasMore,edges');
    if (raw.state !== 'present' || raw.basis !== 'persisted-citation-history' || raw.completeNetwork !== false || query.direction !== 'citations' ||
      !Number.isSafeInteger(raw.totalCollected) || (raw.totalCollected as number) < 0 || typeof raw.hasMore !== 'boolean' ||
      !Array.isArray(raw.edges) || raw.edges.length > query.limit || (raw.hasMore && raw.edges.length !== query.limit) ||
      query.offset + raw.edges.length > (raw.totalCollected as number) || raw.hasMore !== (query.offset + raw.edges.length < (raw.totalCollected as number))) throw new Error();
    const seen = new Set<string>();
    const edges = raw.edges.map(value => { const edge = exact(value, 'citingWorkId,citedWorkId,trackedItem,unread,discoveredAt');
      if (!work(edge.citingWorkId) || !work(edge.citedWorkId) || seen.has(edge.citingWorkId) ||
        JSON.stringify(readItem(edge.trackedItem)) !== JSON.stringify(query.item) || typeof edge.unread !== 'boolean' || edge.discoveredAt !== null) throw new Error();
      seen.add(edge.citingWorkId);
      return { citingWorkId: edge.citingWorkId, citedWorkId: edge.citedWorkId, trackedItem: { ...query.item }, unread: edge.unread, discoveredAt: null };
    });
    return { kind: 'relations' as const, state: 'present' as const, basis: 'persisted-citation-history' as const, completeNetwork: false as const,
      totalCollected: raw.totalCollected as number, hasMore: raw.hasMore, edges };
  } catch (error) { if (error instanceof BridgeError && error.code === 'RESULT_TOO_LARGE') throw error; throw new BridgeError('INVALID_OUTPUT'); }
}
export type TrackerReadEnvelope = { schema: 'tracker.read.result.v1'; requestId: string; providerId: 'citation-tracker';
  capabilityId: typeof trackerReadCapabilities[number]; revision: TrackerFixtureStamp;
  coverage: { basis: 'tracker-collected-records'; completeNetwork: false; monitoring: 'current' | 'unavailable' }; data: TrackerReadData; nextCursor?: string };

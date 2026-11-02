/** Generated-data contract probe only. Not registered by the host, Gateway or
 * MCP. A real Tracker adapter must implement its own bounded, strict read port;
 * this module never imports Tracker code or opens a profile/cache file. */
export type TrackerFixtureStamp = { runtimeEpoch: string; stateRevision: number; monitoringRevision: number; cacheRevision: number };
export type TrackerFixtureItem = { libraryID: number; key: string };
export type TrackerFixtureHistory = { state: 'uninitialized' } | { state: 'ready'; knownCitations: number; unreadCitations: number;
  reportedTotal: number | null; initializedAt: string; lastCheckedAt: string };
export type TrackerFixtureRow = { item: TrackerFixtureItem; seedWorkId: string | null;
  monitoring: 'none' | 'direct' | 'collection' | 'both' | 'unknown'; history: TrackerFixtureHistory };
export type TrackerFixtureCache = { state: 'missing' | 'corrupt' | 'unavailable' | 'stale' | 'mismatch' } |
  { state: 'present'; item: TrackerFixtureItem; seedWorkId: string; checkedAt: string; title: string | null; doi: string | null };
export interface TrackerFixturePort {
  readonly syntheticOnly: true;
  stamp(): { state: 'ready'; revision: TrackerFixtureStamp } | { state: 'initializing' | 'unavailable' | 'corrupt' | 'recovery-required' };
  rows(offset: number, limit: number, signal: AbortSignal): Promise<{ rows: TrackerFixtureRow[]; hasMore: boolean }>;
  cache(row: Readonly<TrackerFixtureRow>, signal: AbortSignal, maxBytes: number): Promise<TrackerFixtureCache>;
}
type Code = 'INVALID_INPUT' | 'INVALID_OUTPUT' | 'FORBIDDEN' | 'PROVIDER_UNAVAILABLE' | 'SOURCE_CORRUPT' |
  'SOURCE_RECOVERY_REQUIRED' | 'PROVIDER_FAILED' | 'STATE_CHANGED' | 'CANCELLED' | 'TIMEOUT' | 'RESULT_TOO_LARGE';
export class TrackerFixtureError extends Error { constructor(public readonly code: Code) { super(code); } }
export type TrackerFixtureContinuation = { offset: number; after: string; revision: TrackerFixtureStamp };
export type TrackerFixtureQuery = { limit: number; continuation?: TrackerFixtureContinuation };
type CacheAvailability = Exclude<TrackerFixtureCache['state'], 'present'> | 'current' | 'stale' | 'mismatch' | 'not-requested';
export type TrackerFixtureRecord = { id: string; item: TrackerFixtureItem; seedWorkId: string | null;
  monitoring: TrackerFixtureRow['monitoring']; history: TrackerFixtureHistory;
  metadata: { availability: CacheAvailability; title: string | null; doi: string | null } };
export type TrackerFixturePage = { schema: 'tracker.fixture.records.v1'; synthetic: true; revision: TrackerFixtureStamp;
  records: TrackerFixtureRecord[]; next: TrackerFixtureContinuation | null };
type Runtime = { now(): number; schedule(callback: () => void, milliseconds: number): () => void };
function fail(code: Code): never { throw new TrackerFixtureError(code); }
function object(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== keys.split(',').sort().join(',')) return fail('INVALID_OUTPUT');
  return value as Record<string, unknown>;
}
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const work = (value: unknown): value is string => typeof value === 'string' && /^W[1-9]\d{0,19}$/.test(value);
const instant = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
function item(value: unknown): TrackerFixtureItem {
  const raw = object(value, 'libraryID,key');
  if (!count(raw.libraryID) || raw.libraryID < 1 || typeof raw.key !== 'string' || !/^[A-Z0-9]{8}$/.test(raw.key)) return fail('INVALID_OUTPUT');
  return { libraryID: raw.libraryID, key: raw.key };
}
function stamp(value: unknown): TrackerFixtureStamp {
  const raw = object(value, 'runtimeEpoch,stateRevision,monitoringRevision,cacheRevision');
  if (typeof raw.runtimeEpoch !== 'string' || !/^[a-f0-9]{32}$/.test(raw.runtimeEpoch) ||
    !count(raw.stateRevision) || !count(raw.monitoringRevision) || !count(raw.cacheRevision)) return fail('INVALID_OUTPUT');
  return { runtimeEpoch: raw.runtimeEpoch, stateRevision: raw.stateRevision, monitoringRevision: raw.monitoringRevision, cacheRevision: raw.cacheRevision };
}
export { stamp as validateTrackerFixtureStamp };
export function readTrackerFixtureRevision(port: TrackerFixturePort): TrackerFixtureStamp {
  const state = port.stamp();
  if (state && typeof (state as unknown as { then?: unknown }).then === 'function') {
    void Promise.resolve(state).catch(() => {}); return fail('INVALID_OUTPUT');
  }
  if (state.state !== 'ready') {
    object(state, 'state');
    return fail(state.state === 'corrupt' ? 'SOURCE_CORRUPT' : state.state === 'recovery-required' ? 'SOURCE_RECOVERY_REQUIRED' : 'PROVIDER_UNAVAILABLE');
  }
  object(state, 'state,revision'); return stamp(state.revision);
}
function row(value: unknown): TrackerFixtureRow {
  const raw = object(value, 'item,seedWorkId,monitoring,history');
  const target = item(raw.item);
  if ((raw.seedWorkId !== null && !work(raw.seedWorkId)) || !['none','direct','collection','both','unknown'].includes(raw.monitoring as string)) return fail('INVALID_OUTPUT');
  const historyValue = raw.history as Record<string, unknown> | null;
  let history: TrackerFixtureHistory;
  if (historyValue?.state === 'uninitialized') { object(historyValue, 'state'); history = { state: 'uninitialized' }; }
  else {
    const h = object(historyValue, 'state,knownCitations,unreadCitations,reportedTotal,initializedAt,lastCheckedAt');
    if (h.state !== 'ready' || !work(raw.seedWorkId) || !count(h.knownCitations) || !count(h.unreadCitations) || h.unreadCitations > h.knownCitations ||
      (h.reportedTotal !== null && !count(h.reportedTotal)) || !instant(h.initializedAt) || !instant(h.lastCheckedAt) || h.lastCheckedAt < h.initializedAt) return fail('INVALID_OUTPUT');
    history = { state: 'ready', knownCitations: h.knownCitations, unreadCitations: h.unreadCitations, reportedTotal: h.reportedTotal,
      initializedAt: h.initializedAt, lastCheckedAt: h.lastCheckedAt };
  }
  return { item: target, seedWorkId: raw.seedWorkId as string | null, monitoring: raw.monitoring as TrackerFixtureRow['monitoring'], history };
}
function metadata(value: unknown, record: TrackerFixtureRow): TrackerFixtureRecord['metadata'] {
  const cache = value as Record<string, unknown> | null;
  if (cache && ['missing','corrupt','unavailable','stale','mismatch'].includes(cache.state as string)) {
    object(cache, 'state'); return { availability: cache.state as CacheAvailability, title: null, doi: null };
  }
  const c = object(cache, 'state,item,seedWorkId,checkedAt,title,doi'), target = item(c.item);
  if (c.state !== 'present' || !work(c.seedWorkId) || !instant(c.checkedAt) ||
    (c.title !== null && (typeof c.title !== 'string' || c.title.length > 512)) ||
    (c.doi !== null && (typeof c.doi !== 'string' || c.doi.length > 256))) return fail('INVALID_OUTPUT');
  const availability = target.libraryID !== record.item.libraryID || target.key !== record.item.key || c.seedWorkId !== record.seedWorkId ? 'mismatch' :
    record.history.state !== 'ready' || c.checkedAt !== record.history.lastCheckedAt ? 'stale' : 'current';
  return { availability, title: availability === 'current' ? c.title as string | null : null, doi: availability === 'current' ? c.doi as string | null : null };
}
/** Strict detached projection reused by the reviewed records contract. */
export function validateTrackerFixtureRecord(value: unknown): TrackerFixtureRecord {
  const raw = object(value, 'id,item,seedWorkId,monitoring,history,metadata');
  const source = row({ item: raw.item, seedWorkId: raw.seedWorkId, monitoring: raw.monitoring, history: raw.history });
  if (raw.id !== `ct-item:${source.item.libraryID}:${source.item.key}`) fail('INVALID_OUTPUT');
  const m = object(raw.metadata, 'availability,title,doi');
  if (!['current','missing','corrupt','unavailable','stale','mismatch','not-requested'].includes(m.availability as string) ||
    (m.title !== null && (typeof m.title !== 'string' || m.title.length > 512)) ||
    (m.doi !== null && (typeof m.doi !== 'string' || m.doi.length > 256)) ||
    (m.availability !== 'current' && (m.title !== null || m.doi !== null)) ||
    (source.history.state === 'uninitialized') !== (m.availability === 'not-requested')) fail('INVALID_OUTPUT');
  return { id: raw.id as string, ...source, metadata: { availability: m.availability as CacheAvailability, title: m.title as string | null, doi: m.doi as string | null } };
}

/** Local continuation is deliberately not a wire cursor. Future production
 * paging must use the center's client/grant/generation-bound opaque cursors. */
export class TrackerFixtureReader {
  constructor(private readonly port: TrackerFixturePort, private readonly assertAuthorized: () => void,
    private readonly runtime: Runtime, private readonly limits = { timeoutMs: 1000, maxBytes: 4000 }) {
    if (port.syntheticOnly !== true || !count(limits.timeoutMs) || limits.timeoutMs < 1 || !count(limits.maxBytes) || limits.maxBytes < 1) fail('INVALID_INPUT');
    this.limits = Object.freeze({ ...limits });
  }
  async read(query: TrackerFixtureQuery, signal: AbortSignal, observeTask?: (task: Promise<unknown>) => void): Promise<TrackerFixturePage> {
    let continuation: TrackerFixtureContinuation | undefined;
    try {
      object(query, query.continuation === undefined ? 'limit' : 'limit,continuation');
      if (!count(query.limit) || query.limit < 1 || query.limit > 50) fail('INVALID_INPUT');
      if (query.continuation !== undefined) {
        const c = object(query.continuation, 'offset,after,revision');
        if (!count(c.offset) || c.offset < 1 || typeof c.after !== 'string' || c.after.length > 64 || !/^ct-item:[1-9]\d*:[A-Z0-9]{8}$/.test(c.after)) fail('INVALID_INPUT');
        continuation = { offset: c.offset, after: c.after, revision: stamp(c.revision) };
      }
    } catch { return fail('INVALID_INPUT'); }
    const limit = query.limit;
    const abort = new AbortController(), deadline = this.runtime.now() + this.limits.timeoutMs;
    let timeout = false, reject!: (error: TrackerFixtureError) => void;
    const cancelled = new Promise<never>((_, no) => { reject = no; });
    const stop = () => { abort.abort(); reject(new TrackerFixtureError(timeout ? 'TIMEOUT' : 'CANCELLED')); };
    const cancelTimer = this.runtime.schedule(() => { timeout = true; stop(); }, this.limits.timeoutMs);
    signal.addEventListener('abort', stop, { once: true }); if (signal.aborted) stop();
    const check = () => {
      if (abort.signal.aborted || signal.aborted) fail(timeout ? 'TIMEOUT' : 'CANCELLED');
      if (this.runtime.now() >= deadline) fail('TIMEOUT');
      this.assertAuthorized();
      if (this.port.syntheticOnly !== true) fail('PROVIDER_UNAVAILABLE');
    };
    const current = () => {
      check(); return readTrackerFixtureRevision(this.port);
    };
    const run = async (): Promise<TrackerFixturePage> => {
      const revision = current(), same = () => { if (JSON.stringify(current()) !== JSON.stringify(revision)) fail('STATE_CHANGED'); };
      if (continuation && JSON.stringify(continuation.revision) !== JSON.stringify(revision)) fail('STATE_CHANGED');
      const offset = continuation?.offset ?? 0;
      const page = await this.port.rows(offset, limit, abort.signal); same(); object(page, 'rows,hasMore');
      if (!Array.isArray(page.rows) || page.rows.length > limit || typeof page.hasMore !== 'boolean' ||
        (page.hasMore && page.rows.length !== limit) || (continuation && !page.rows.length)) fail('INVALID_OUTPUT');
      const sourceRows = page.rows.map(row), hasMore = page.hasMore;
      const records: TrackerFixtureRecord[] = []; let previous = continuation?.after ?? '';
      for (const source of sourceRows) {
        same(); const id = `ct-item:${source.item.libraryID}:${source.item.key}`;
        if (id <= previous) fail('INVALID_OUTPUT'); previous = id;
        // Freeze a detached projection, never pass a mutable state object back
        // into a reader. No cache access for an uninitialized citation history.
        Object.freeze(source.item); Object.freeze(source.history); Object.freeze(source);
        const cached = source.history.state === 'uninitialized' ? { availability: 'not-requested' as const, title: null, doi: null } :
          metadata(await this.port.cache(source, abort.signal, this.limits.maxBytes), source);
        same(); records.push({ id, ...source, metadata: cached });
      }
      same(); const nextOffset = offset + records.length;
      if (!count(nextOffset)) fail('INVALID_OUTPUT');
      const result: TrackerFixturePage = { schema: 'tracker.fixture.records.v1', synthetic: true, revision,
        records, next: hasMore ? { offset: nextOffset, after: previous, revision: { ...revision } } : null };
      if (new TextEncoder().encode(JSON.stringify(result)).byteLength > this.limits.maxBytes) fail('RESULT_TOO_LARGE');
      return result;
    };
    const task = run();
    // The center can retain a concurrency slot until the physical source task
    // settles, even while this reader promptly returns a cancellation/timeout.
    void task.catch(() => {});
    try { observeTask?.(task); return await Promise.race([task, cancelled]); }
    catch (error) { throw error instanceof TrackerFixtureError ? error : new TrackerFixtureError('PROVIDER_FAILED'); }
    finally { cancelTimer(); signal.removeEventListener('abort', stop); }
  }
}

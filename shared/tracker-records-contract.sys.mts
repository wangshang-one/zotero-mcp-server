/** Reviewed Tracker records contract v3, exercised only with generated inputs.
 * This is a local opt-in extension, not the Socket bridge's advertised v2. */
import { TRACKER_FIXTURE_OWNER } from './tracker-registration-probe.sys.mjs';
import { validateTrackerFixtureRecord, validateTrackerFixtureStamp, type TrackerFixtureStamp,
  type TrackerFixturePage, type TrackerFixtureQuery, type TrackerFixtureRecord } from './tracker-read-probe.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
export const trackerProviderId = 'citation-tracker';
export const trackerCapability = Object.freeze({ id: 'tracker.records.read', version: 1, kind: 'read', content: 'tracker-citation-summaries',
  network: 'none', pagination: 'revision-bound', inputSchema: 'tracker.records.query.v1', outputSchema: 'tracker.records.page.v1' } as const);
export type TrackerBinding = { readonly providerId: typeof trackerProviderId; readonly owner: typeof TRACKER_FIXTURE_OWNER;
  readonly contractVersion: 3; readonly capabilities: readonly (typeof trackerCapability)[] };
export type TrackerDescriptor = { readonly id: typeof trackerProviderId; readonly owner: typeof TRACKER_FIXTURE_OWNER;
  readonly pluginVersion: string; readonly contractVersion: 3; readonly capabilities: readonly (typeof trackerCapability)[]; readonly syntheticOnly: true };
export type TrackerContext = { readonly requestId: string; readonly clientId: string; readonly providerId: typeof trackerProviderId;
  readonly capabilityId: 'tracker.records.read'; readonly generation: string; readonly grantRevision: number;
  readonly revision: Readonly<TrackerFixtureStamp>; readonly deadlineAt: number; readonly maxResultBytes: number; readonly synthetic: true };
export interface TrackerProvider extends TrackerDescriptor {
  revision(): TrackerFixtureStamp;
  onDispose(listener: () => void): () => void;
  read(query: TrackerFixtureQuery, signal: AbortSignal, context: TrackerContext, assertAuthorized: () => void): Promise<TrackerFixturePage>;
}
export type TrackerPage = { schema: 'tracker.records.page.v1'; requestId: string; providerId: typeof trackerProviderId; capabilityId: 'tracker.records.read';
  synthetic: true; revision: TrackerFixtureStamp; coverage: { basis: 'tracker-collected-records'; returned: number; hasMore: boolean };
  data: TrackerFixtureRecord[]; nextCursor?: string };
export function exact(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== keys.split(',').sort().join(','))
    throw new BridgeError('INVALID_OUTPUT');
  return value as Record<string, unknown>;
}
export function validateTrackerBinding(value: unknown): TrackerBinding {
  try {
    const b = exact(value, 'providerId,owner,contractVersion,capabilities');
    if (b.providerId !== trackerProviderId || b.owner !== TRACKER_FIXTURE_OWNER || b.contractVersion !== 3 || !Array.isArray(b.capabilities) || b.capabilities.length !== 1)
      throw new Error();
    const capability = exact(b.capabilities[0], Object.keys(trackerCapability).join(','));
    if (Object.entries(trackerCapability).some(([key, expected]) => capability[key] !== expected)) throw new Error();
    return Object.freeze({ providerId: trackerProviderId, owner: TRACKER_FIXTURE_OWNER, contractVersion: 3,
      capabilities: Object.freeze([trackerCapability]) });
  } catch { throw new BridgeError('INVALID_PROVIDER'); }
}
export function describeTracker(provider: TrackerProvider, trustedOwner: string): TrackerDescriptor {
  if (trustedOwner !== TRACKER_FIXTURE_OWNER || provider?.owner !== trustedOwner) throw new BridgeError('OWNER_MISMATCH');
  validateTrackerBinding({ providerId: provider.id, owner: provider.owner, contractVersion: provider.contractVersion, capabilities: provider.capabilities });
  if (provider.syntheticOnly !== true || typeof provider.pluginVersion !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(provider.pluginVersion) ||
    provider.pluginVersion.length > 64 || typeof provider.revision !== 'function' || typeof provider.read !== 'function' || typeof provider.onDispose !== 'function')
    throw new BridgeError('INVALID_PROVIDER');
  return Object.freeze({ id: trackerProviderId, owner: TRACKER_FIXTURE_OWNER, pluginVersion: provider.pluginVersion, contractVersion: 3,
    capabilities: Object.freeze([trackerCapability]), syntheticOnly: true });
}
export function trackerBinding(descriptor: TrackerDescriptor): TrackerBinding {
  return validateTrackerBinding({ providerId: descriptor.id, owner: descriptor.owner, contractVersion: descriptor.contractVersion, capabilities: descriptor.capabilities });
}
export function trackerStamp(value: unknown): TrackerFixtureStamp {
  try {
    if (value && typeof value === 'object' && typeof (value as { then?: unknown }).then === 'function') {
      void Promise.resolve(value).catch(() => {}); throw new Error();
    }
    return validateTrackerFixtureStamp(value);
  } catch { throw new BridgeError('INVALID_OUTPUT'); }
}
export function projectTrackerSourcePage(value: unknown, query: TrackerFixtureQuery, revision: TrackerFixtureStamp): TrackerFixturePage {
  try {
    const page = exact(value, 'schema,synthetic,revision,records,next');
    if (page.schema !== 'tracker.fixture.records.v1' || page.synthetic !== true || JSON.stringify(trackerStamp(page.revision)) !== JSON.stringify(revision) ||
      !Array.isArray(page.records) || page.records.length > query.limit) throw new Error();
    const records = page.records.map(validateTrackerFixtureRecord);
    let previous = query.continuation?.after ?? '';
    for (const record of records) { if (record.id <= previous) throw new Error(); previous = record.id; }
    let next: TrackerFixturePage['next'] = null;
    if (page.next !== null) {
      const n = exact(page.next, 'offset,after,revision');
      if (records.length !== query.limit || n.offset !== (query.continuation?.offset ?? 0) + records.length || n.after !== previous ||
        JSON.stringify(trackerStamp(n.revision)) !== JSON.stringify(revision)) throw new Error();
      // Retain the private source-issued cursor identity. It never leaves the center.
      next = page.next as TrackerFixturePage['next'];
    }
    if (query.continuation && !records.length) throw new Error();
    return { schema: 'tracker.fixture.records.v1', synthetic: true, revision: { ...revision }, records, next };
  } catch { throw new BridgeError('INVALID_OUTPUT'); }
}
export function validateTrackerPage(value: unknown, limit = 50): TrackerPage {
  try {
    const raw = value as Record<string, unknown>;
    exact(raw, raw?.nextCursor === undefined ? 'schema,requestId,providerId,capabilityId,synthetic,revision,coverage,data' :
      'schema,requestId,providerId,capabilityId,synthetic,revision,coverage,data,nextCursor');
    const coverage = exact(raw.coverage, 'basis,returned,hasMore');
    if (raw.schema !== 'tracker.records.page.v1' || raw.providerId !== trackerProviderId || raw.capabilityId !== 'tracker.records.read' || raw.synthetic !== true ||
      typeof raw.requestId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(raw.requestId) ||
      coverage.basis !== 'tracker-collected-records' || !Array.isArray(raw.data) || raw.data.length > limit || coverage.returned !== raw.data.length ||
      typeof coverage.hasMore !== 'boolean' || coverage.hasMore !== (raw.nextCursor !== undefined) ||
      (raw.nextCursor !== undefined && (typeof raw.nextCursor !== 'string' || !raw.nextCursor || raw.nextCursor.length > 100))) throw new Error();
    const data = raw.data.map(validateTrackerFixtureRecord);
    for (let i = 1; i < data.length; i++) if (data[i]!.id <= data[i - 1]!.id) throw new Error();
    if (coverage.hasMore && data.length !== limit) throw new Error();
    return { schema: 'tracker.records.page.v1', requestId: raw.requestId, providerId: trackerProviderId, capabilityId: 'tracker.records.read', synthetic: true,
      revision: trackerStamp(raw.revision), coverage: { basis: 'tracker-collected-records', returned: data.length, hasMore: coverage.hasMore }, data,
      ...(raw.nextCursor === undefined ? {} : { nextCursor: raw.nextCursor as string }) };
  } catch { throw new BridgeError('INVALID_OUTPUT'); }
}

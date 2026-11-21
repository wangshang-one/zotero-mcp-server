import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  trackerStamp,
  validateTrackerReadRecord,
  projectTrackerReadData,
} from '../shared/tracker-read-contract.sys.mjs';

const invalid = (error: unknown) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === 'INVALID_OUTPUT';
const stamp = { runtimeEpoch: 'e'.repeat(32), stateRevision: 1, monitoringRevision: 2, cacheRevision: 3 };
const ready = () => ({
  id: 'ct-item:1:ITEM0000',
  item: { libraryID: 1, key: 'ITEM0000' },
  seedWorkId: 'W100',
  monitoring: 'direct',
  history: {
    state: 'ready',
    knownCitations: 7,
    unreadCitations: 1,
    reportedTotal: 100,
    initializedAt: '2026-10-28T00:00:00.000Z',
    lastCheckedAt: '2026-10-30T00:00:00.000Z',
  },
  metadata: { availability: 'missing', title: null, doi: null },
});
const fresh = () => ({
  ...ready(),
  seedWorkId: null,
  history: { state: 'uninitialized' },
  metadata: { availability: 'not-requested', title: null, doi: null },
});
const withHistory = (patch: object) => ({ ...ready(), history: { ...ready().history, ...patch } });

test('valid ready and uninitialized records pass and are copied', () => {
  for (const value of [
    ready(),
    fresh(),
    withHistory({ reportedTotal: null }),
    withHistory({ unreadCitations: 7 }),
    { ...ready(), metadata: { availability: 'current', title: 'Title', doi: '10.1/x' } },
    { ...ready(), monitoring: 'unknown' },
  ]) {
    const record = validateTrackerReadRecord(value);
    assert.deepEqual(record, value);
    assert.notEqual(record, value);
  }
});

test('malformed citation histories are refused', () => {
  for (const value of [
    withHistory({ unreadCitations: 8 }),
    withHistory({ knownCitations: -1 }),
    withHistory({ knownCitations: 1.5 }),
    withHistory({ reportedTotal: -1 }),
    withHistory({ lastCheckedAt: '2026-10-27T00:00:00.000Z' }),
    withHistory({ initializedAt: '2026-10-28T00:00:00Z' }),
    withHistory({ lastCheckedAt: '2026-02-30T00:00:00.000Z' }),
    withHistory({ state: 'stale' }),
    withHistory({ extra: true }),
    { ...ready(), history: null },
    { ...ready(), seedWorkId: null },
    { ...fresh(), history: { state: 'uninitialized', knownCitations: 0 } },
  ])
    assert.throws(() => validateTrackerReadRecord(value), invalid, JSON.stringify(value.history));
});

test('record identity, work IDs, monitoring and metadata are strict', () => {
  for (const value of [
    { ...ready(), id: 'ct-item:1:ITEM0001' },
    { ...ready(), item: { libraryID: 0, key: 'ITEM0000' }, id: 'ct-item:0:ITEM0000' },
    { ...ready(), item: { libraryID: 1, key: 'item0000' }, id: 'ct-item:1:item0000' },
    { ...ready(), seedWorkId: 'W0' },
    { ...ready(), seedWorkId: 'X100' },
    { ...ready(), monitoring: 'all' },
    { ...ready(), extra: true },
    { ...ready(), metadata: { availability: 'missing', title: 'leak', doi: null } },
    { ...ready(), metadata: { availability: 'current', title: 'x'.repeat(513), doi: null } },
    { ...ready(), metadata: { availability: 'current', title: null, doi: 'x'.repeat(257) } },
    { ...ready(), metadata: { availability: 'fresh', title: null, doi: null } },
    { ...fresh(), metadata: { availability: 'missing', title: null, doi: null } },
  ])
    assert.throws(() => validateTrackerReadRecord(value), invalid, JSON.stringify(value));
});

test('revision stamps are exact, and a thenable stamp is refused without an unhandled rejection', async () => {
  assert.deepEqual(trackerStamp(stamp), stamp);
  for (const value of [
    { ...stamp, runtimeEpoch: 'short' },
    { ...stamp, stateRevision: -1 },
    { ...stamp, cacheRevision: 1.5 },
    { ...stamp, extra: 1 },
    null,
    [stamp],
    Promise.reject(new Error('private')),
    { then() {} },
  ])
    assert.throws(() => trackerStamp(value), invalid);
  await new Promise((resolve) => setImmediate(resolve));
});

test('record pages are ordered, bounded and keep the requested page size', () => {
  const row = (key: string) => ({
    item: { libraryID: 1, key },
    seedWorkId: 'W100',
    monitoring: 'direct',
    history: ready().history,
  });
  const query = { kind: 'records' as const, offset: 0, limit: 2 };
  const page = (rows: unknown[], hasMore = false) => ({
    revision: stamp,
    monitoring: 'current',
    result: { rows, hasMore },
  });
  assert.equal(
    projectTrackerReadData(page([row('ITEM0000'), row('ITEM0001')], true), query, stamp).kind,
    'records',
  );
  for (const value of [
    page([row('ITEM0001'), row('ITEM0000')]),
    page([row('ITEM0000'), row('ITEM0000')]),
    page([row('ITEM0000')], true),
    page([row('ITEM0000'), row('ITEM0001'), row('ITEM0002')]),
    { ...page([]), revision: { ...stamp, cacheRevision: 4 } },
    { ...page([]), monitoring: 'stale' },
    page([{ ...row('ITEM0000'), history: { ...ready().history, unreadCitations: 9 } }]),
  ]) {
    assert.throws(() => projectTrackerReadData(value, query, stamp), invalid);
  }
});

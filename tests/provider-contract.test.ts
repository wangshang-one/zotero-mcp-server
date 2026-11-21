import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gateway } from '../shared/gateway-core.sys.mjs';
import { trackerReadBinding, type TrackerReadAPI } from '../shared/tracker-read-contract.sys.mjs';
import type { LibraryReadAPI } from '../shared/library-read-contract.sys.mjs';
import { runtime } from './library-fixture.js';

const signal = () => new AbortController().signal;
const stamp = { runtimeEpoch: 'a'.repeat(32), stateRevision: 1, monitoringRevision: 1, cacheRevision: 1 };
function trackerAPI(reads = { count: 0 }): TrackerReadAPI {
  return {
    contract: 'tracker.read.api.v1',
    capabilities: trackerReadBinding.capabilities,
    runtimeEpoch: stamp.runtimeEpoch,
    disposed: false,
    stamp: () => ({ ...stamp }),
    onDispose: () => () => {},
    async read() {
      reads.count++;
      return { revision: { ...stamp }, monitoring: 'current', result: { rows: [], hasMore: false } };
    },
  };
}
function libraryAPI(calls = { reads: 0, closed: 0 }): LibraryReadAPI {
  return {
    identity: () => ({ libraryID: 1, type: 'user', groupID: null }),
    revision: () => 1,
    async read() {
      calls.reads++;
      throw new Error('not reached');
    },
    close() {
      calls.closed++;
    },
  } as unknown as LibraryReadAPI;
}

test('gateway budgets accept only positive safe integers', () => {
  for (const limits of [
    { timeoutMs: 0 },
    { maxActive: 1.5 },
    { maxClient: -1 },
    { maxProvider: Number.MAX_SAFE_INTEGER + 1 },
    { maxResultBytes: Number.NaN },
  ]) {
    assert.throws(() => new Gateway(runtime, limits), /INVALID_LIMITS/);
  }
  new Gateway(runtime, {
    timeoutMs: 1,
    maxActive: 1,
    maxClient: 1,
    maxProvider: 1,
    maxResultBytes: 1,
  }).close();
});

test('Library registration validates the source port without reading data and cannot be replaced or removed by an obsolete handle', () => {
  const g = new Gateway(runtime),
    calls = { reads: 0, closed: 0 };
  try {
    for (const patch of [{ identity: undefined }, { revision: 1 }, { read: undefined }, { close: 'no' }]) {
      assert.throws(
        () => g.libraryRead.register({ ...libraryAPI(calls), ...patch } as unknown as LibraryReadAPI),
        /INVALID_PROVIDER/,
      );
    }
    const first = libraryAPI(calls),
      remove = g.libraryRead.register(first);
    assert.throws(() => g.libraryRead.register(libraryAPI(calls)), /PROVIDER_CONFLICT/);
    remove();
    remove();
    assert.equal(calls.closed, 1);
    const second = libraryAPI(calls);
    g.libraryRead.register(second);
    remove();
    assert.equal(calls.closed, 1);
    assert.equal(g.libraryRead.getBinding()?.providerId, 'zotero-library');
    assert.equal(calls.reads, 0);
  } finally {
    g.close();
  }
  assert.throws(() => g.libraryRead.register(libraryAPI()), /PROVIDER_CONFLICT/);
});

test('Tracker registration checks the fixed owner, exact API contract and association before accepting a source', () => {
  const g = new Gateway(runtime),
    reads = { count: 0 };
  try {
    assert.throws(
      () => g.trackerRead.register(trackerAPI(reads), 'other-owner@example.invalid', () => {}),
      /OWNER_MISMATCH/,
    );
    for (const patch of [
      { contract: 'tracker.read.api.v0' },
      { capabilities: ['tracker.records.read'] },
      { runtimeEpoch: 'short' },
      { disposed: true },
      { read: undefined },
    ]) {
      assert.throws(
        () =>
          g.trackerRead.register(
            { ...trackerAPI(reads), ...patch } as unknown as TrackerReadAPI,
            trackerReadBinding.owner,
            () => {},
          ),
        /INVALID_PROVIDER/,
      );
    }
    assert.throws(
      () =>
        g.trackerRead.register(trackerAPI(reads), trackerReadBinding.owner, () => {
          throw new Error('ASSOCIATION_CHANGED');
        }),
      /ASSOCIATION_CHANGED/,
    );
    assert.equal(g.trackerRead.getBinding(), undefined);
    const remove = g.trackerRead.register(trackerAPI(reads), trackerReadBinding.owner, () => {});
    assert.throws(
      () => g.trackerRead.register(trackerAPI(reads), trackerReadBinding.owner, () => {}),
      /PROVIDER_CONFLICT/,
    );
    assert.equal(g.trackerRead.getBinding(), trackerReadBinding);
    remove();
    remove();
    assert.equal(g.trackerRead.getBinding(), undefined);
    assert.equal(reads.count, 0);
  } finally {
    g.close();
  }
});

test('result byte budgets include the envelope even when the data set is empty', async () => {
  const reference = new Gateway(runtime);
  reference.trackerRead.register(trackerAPI(), trackerReadBinding.owner, () => {});
  reference.trackerRead.grant('client', trackerReadBinding);
  const empty = await reference.trackerRead.query('client', { kind: 'records', limit: 2 }, signal()),
    size = Buffer.byteLength(JSON.stringify(empty));
  reference.close();
  const bounded = new Gateway(runtime, { maxResultBytes: size - 1 });
  bounded.trackerRead.register(trackerAPI(), trackerReadBinding.owner, () => {});
  bounded.trackerRead.grant('client', trackerReadBinding);
  try {
    await assert.rejects(
      bounded.trackerRead.query('client', { kind: 'records', limit: 2 }, signal()),
      /RESULT_TOO_LARGE/,
    );
  } finally {
    bounded.close();
  }
  const exact = new Gateway(runtime, { maxResultBytes: size });
  exact.trackerRead.register(trackerAPI(), trackerReadBinding.owner, () => {});
  exact.trackerRead.grant('client', trackerReadBinding);
  try {
    assert.equal(
      (await exact.trackerRead.query('client', { kind: 'records', limit: 2 }, signal())).data.kind,
      'records',
    );
  } finally {
    exact.close();
  }
});

test('revoking one client cancels only its reads and keeps other clients served', async () => {
  const g = new Gateway(runtime);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const api = trackerAPI(),
    read = api.read;
  let first = true;
  api.read = async (...args) => {
    if (first) {
      first = false;
      await gate;
    }
    return read(...args);
  };
  g.trackerRead.register(api, trackerReadBinding.owner, () => {});
  g.trackerRead.grant('one', trackerReadBinding);
  g.trackerRead.grant('two', trackerReadBinding);
  try {
    const pending = g.trackerRead.query('one', { kind: 'records', limit: 2 }, signal());
    await new Promise((resolve) => setImmediate(resolve));
    g.revokeClient('one');
    await assert.rejects(pending, /FORBIDDEN/);
    assert.equal(
      (await g.trackerRead.query('two', { kind: 'records', limit: 2 }, signal())).data.kind,
      'records',
    );
    await assert.rejects(g.trackerRead.query('one', { kind: 'records', limit: 2 }, signal()), /FORBIDDEN/);
  } finally {
    release();
    g.close();
  }
  assert.throws(() => g.revokeClient('two'), /PROVIDER_UNAVAILABLE/);
});

test('revoking a client aborts its Tracker reads while the grant still exists, then removes the grant', async () => {
  const g = new Gateway(runtime),
    api = trackerAPI();
  let observed: string | undefined, entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  api.read = (_query, _revision, readSignal, _maxBytes, assertAuthorized) =>
    new Promise((_resolve, reject) => {
      readSignal.addEventListener(
        'abort',
        () => {
          try {
            assertAuthorized();
            observed = 'authorized';
          } catch (error) {
            observed = (error as { code?: string }).code;
          }
          reject(readSignal.reason);
        },
        { once: true },
      );
      entered();
    });
  g.trackerRead.register(api, trackerReadBinding.owner, () => {});
  g.trackerRead.grant('one', trackerReadBinding);
  try {
    const pending = g.trackerRead.query('one', { kind: 'records', limit: 2 }, signal());
    await started;
    g.revokeClient('one');
    await assert.rejects(pending, /FORBIDDEN/);
    assert.equal(observed, 'authorized');
    await assert.rejects(g.trackerRead.query('one', { kind: 'records', limit: 2 }, signal()), /FORBIDDEN/);
  } finally {
    g.close();
  }
});

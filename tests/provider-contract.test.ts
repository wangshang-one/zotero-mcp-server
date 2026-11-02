import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gateway } from '../src/gateway.js';
import { fixture } from '../src/synthetic.js';
import { readCapability } from '../shared/provider-contract.sys.mjs';
import { syntheticPageSchema } from '../src/page-schema.js';

test('provider registration validates trusted owner, version and reviewed read-only schemas without reading data', () => {
  const g = new Gateway(); let reads = 0, statuses = 0;
  const valid = { ...fixture('alpha'), read: async () => { reads++; return []; }, getStatus: () => { statuses++; return 'ready' as const; } };
  for (const [patch, code] of [
    [{ owner: 'other-owner' }, 'OWNER_MISMATCH'], [{ contractVersion: 1 }, 'INCOMPATIBLE_PROTOCOL'],
    [{ contractVersion: 3 }, 'INCOMPATIBLE_PROTOCOL'], [{ id: 'bad/id' }, 'INVALID_PROVIDER'],
    [{ displayName: '' }, 'INVALID_PROVIDER'], [{ pluginVersion: 'current' }, 'INVALID_PROVIDER'],
    [{ revision: NaN }, 'INVALID_PROVIDER'], [{ capabilities: [] }, 'UNSUPPORTED_CAPABILITY'],
    [{ capabilities: [{ ...readCapability, network: 'allowed' }] }, 'UNSUPPORTED_CAPABILITY'],
    [{ capabilities: [{ ...readCapability, kind: 'write' }] }, 'UNSUPPORTED_CAPABILITY'],
    [{ capabilities: [{ ...readCapability, outputSchema: 'unreviewed' }] }, 'UNSUPPORTED_CAPABILITY'],
    [{ capabilities: [{ ...readCapability, extra: true }] }, 'UNSUPPORTED_CAPABILITY'],
    [{ capabilities: [readCapability, { ...readCapability, id: 'future.read' }] }, 'UNSUPPORTED_CAPABILITY']
  ] as const) {
    assert.throws(() => g.register({ ...valid, ...patch } as unknown as SyntheticBridge.Provider), new RegExp(code));
  }
  g.register(valid); assert.equal(reads, 0); assert.equal(statuses, 0); g.close();
});

test('owner reservation survives unregister, duplicate and obsolete handles cannot replace or remove a source', async () => {
  const g = new Gateway(), remove = g.register(fixture('alpha')); g.grant('client', ['alpha']);
  const page = await g.query('client', 'alpha', 1);
  assert.throws(() => g.register(fixture('alpha')), /PROVIDER_CONFLICT/);
  remove(); remove();
  assert.throws(() => g.register({ ...fixture('alpha'), owner: 'other-owner' }, 'other-owner'), /OWNER_MISMATCH/);
  g.register(fixture('alpha')); remove();
  await assert.rejects(g.query('client', 'alpha', 1, page.nextCursor), /CURSOR_EXPIRED/);
  assert.equal((await g.query('client', 'alpha')).data.length, 5); g.close();
});

test('provider descriptors remain scoped, immutable and cannot grant a newly registered source', async () => {
  const g = new Gateway(); g.register(fixture('alpha')); g.grant('client', ['alpha']);
  g.register(fixture('beta'));
  const descriptor = g.describe('client', 'alpha');
  assert.ok(Object.isFrozen(descriptor)); assert.ok(Object.isFrozen(descriptor.capabilities)); assert.ok(Object.isFrozen(descriptor.capabilities[0]));
  assert.throws(() => g.describe('client', 'beta'), /FORBIDDEN/);
  assert.throws(() => g.describe('client', 'absent'), /FORBIDDEN/);
  await assert.rejects(g.query('client', 'beta'), /FORBIDDEN/); g.close();
});

test('provider registry reserves a bounded number of identities for its lifetime', () => {
  const g = new Gateway();
  for (let i = 0; i < 64; i++) g.register(fixture(`source${i}`))();
  assert.throws(() => g.register(fixture('overflow')), /PROVIDER_LIMIT/);
  g.register(fixture('source0'))(); g.close();
});

test('descriptor changes before or during a read invalidate results without disturbing another source', async () => {
  const g = new Gateway(); const provider = { ...fixture('alpha') }; g.register(provider); g.register(fixture('beta')); g.grant('client', ['alpha','beta']);
  provider.displayName = 'Changed'; await assert.rejects(g.query('client', 'alpha'), /STATE_CHANGED/);
  assert.equal((await g.query('client', 'beta')).data.length, 5); g.close();
  const h = new Gateway(), changing = { ...fixture('alpha'), async read() { changing.capabilities = []; return [{ id: 'a', title: 'must not escape' }]; } };
  h.register(changing); h.grant('client', ['alpha']);
  await assert.rejects(h.query('client', 'alpha'), /STATE_CHANGED/); h.close();
});

test('center-owned context and v2 envelope identify the request and exact page coverage without credentials', async () => {
  const g = new Gateway(); let context!: SyntheticBridge.ReadContext;
  const provider = fixture('alpha');
  g.register({ ...provider, async read(offset, limit, signal, value) { context = value; return provider.read(offset, limit, signal, value); } });
  g.grant('client', ['alpha']);
  const first = await g.query('client', 'alpha', 2), firstContext = context;
  assert.equal(first.requestId, firstContext.requestId); assert.ok(Object.isFrozen(firstContext));
  assert.equal(firstContext.clientId, 'client'); assert.equal(firstContext.providerId, 'alpha'); assert.equal(firstContext.capabilityId, 'synthetic.read');
  assert.equal(firstContext.dataRevision, 1); assert.ok(firstContext.deadlineAt > Date.now() - 1000);
  assert.doesNotMatch(JSON.stringify(firstContext), /token|sessionSecret|authorized/);
  assert.deepEqual(first.coverage, { basis: 'synthetic-fixture', returned: 2, hasMore: true }); assert.deepEqual(first.warnings, []);
  assert.ok(syntheticPageSchema('alpha', 2).safeParse(first).success);
  const second = await g.query('client', 'alpha', 2, first.nextCursor);
  assert.notEqual(first.requestId, second.requestId); assert.equal(context.generation, firstContext.generation);
  const last = await g.query('client', 'alpha', 2, second.nextCursor);
  assert.deepEqual(last.coverage, { basis: 'synthetic-fixture', returned: 1, hasMore: false }); g.close();
});

test('source status gates reads, reports degradation and rejects status changes during a read', async () => {
  const g = new Gateway(); let state: SyntheticBridge.ProviderStatus = 'initializing', reads = 0;
  g.register({ ...fixture('alpha'), getStatus: () => state, async read() { reads++; return []; } });
  g.register(fixture('beta')); g.grant('client', ['alpha','beta']);
  for (const status of ['initializing','unavailable'] as const) { state = status; await assert.rejects(g.query('client', 'alpha'), /PROVIDER_UNAVAILABLE/); }
  assert.equal(reads, 0); assert.equal((await g.query('client', 'beta')).data.length, 5);
  state = 'degraded'; const page = await g.query('client', 'alpha');
  assert.deepEqual(page.warnings, ['PROVIDER_DEGRADED']); assert.deepEqual(page.coverage, { basis: 'synthetic-fixture', returned: 0, hasMore: false }); g.close();
  const h = new Gateway(); state = 'ready';
  h.register({ ...fixture('alpha'), getStatus: () => state, async read() { state = 'degraded'; return []; } }); h.grant('client', ['alpha']);
  await assert.rejects(h.query('client', 'alpha'), /STATE_CHANGED/); h.close();
});

test('invalid status including an accidental rejecting async method remains a controlled failure', async () => {
  for (const getStatus of [() => 'unknown', () => { throw new Error('private'); }, async () => { throw new Error('private'); }]) {
    const g = new Gateway(); g.register({ ...fixture('alpha'), getStatus } as unknown as SyntheticBridge.Provider); g.grant('client', ['alpha']);
    await assert.rejects(g.query('client', 'alpha'), /INVALID_OUTPUT|PROVIDER_FAILED/); g.close();
  }
  await new Promise(resolve => setImmediate(resolve));
});

test('invalid record identities fail and valid output projects only reviewed fields', async () => {
  for (const rows of [[{ id: '', title: 'bad' }], [{ id: 'a'.repeat(129), title: 'bad' }], [{ id: 'a', title: 'one' }, { id: 'a', title: 'two' }]]) {
    const g = new Gateway(); g.register({ ...fixture('alpha'), read: async () => rows }); g.grant('client', ['alpha']);
    await assert.rejects(g.query('client', 'alpha'), /INVALID_OUTPUT/); g.close();
  }
  const g = new Gateway(); g.register({ ...fixture('alpha'), read: async () => [{ id: 'a', title: 'ok', internalPath: 'private' }] }); g.grant('client', ['alpha']);
  assert.deepEqual((await g.query('client', 'alpha')).data, [{ id: 'a', title: 'ok' }]); g.close();
});

test('v2 page validator rejects old shape, inconsistent coverage and invented warnings', async () => {
  const g = new Gateway(); g.register(fixture('alpha')); g.grant('client', ['alpha']); const page = await g.query('client', 'alpha', 2);
  const schema = syntheticPageSchema('alpha', 2);
  for (const patch of [{ requestId: undefined }, { coverage: { ...page.coverage, returned: 1 } },
    { coverage: { ...page.coverage, hasMore: false } }, { warnings: ['arbitrary private detail'] },
    { capabilityId: 'future.read' }, { providerId: 'beta' }, { extra: 'private' }]) {
    assert.equal(schema.safeParse({ ...page, ...patch }).success, false);
  }
  assert.equal(schema.safeParse({ providerId: 'alpha', revision: 1, synthetic: true, data: [] }).success, false); g.close();
});

test('result byte budgets include the v2 envelope even when the dataset is empty', async () => {
  const reference = new Gateway(); reference.register(fixture('alpha', 0)); reference.grant('client', ['alpha']);
  const empty = await reference.query('client', 'alpha'), size = Buffer.byteLength(JSON.stringify(empty)); reference.close();
  const bounded = new Gateway(Date.now, { maxResultBytes: size - 1 }); bounded.register(fixture('alpha', 0)); bounded.grant('client', ['alpha']);
  await assert.rejects(bounded.query('client', 'alpha'), /RESULT_TOO_LARGE/); bounded.close();
});

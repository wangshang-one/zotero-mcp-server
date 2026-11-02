import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { TrackerPairingAuthority, trackerPairingGateway, validateTrackerPairingSnapshot,
  type TrackerPairingSnapshot, type TrackerPairingSource, type TrackerPairingStore } from '../shared/tracker-pairing.sys.mjs';
import { PairingError, validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { trackerGatewayFixture } from './tracker-gateway-fixture.js';
import { pairingFixture, deferred, MemoryCredentials, MemoryProfileStore } from './pairing-fixture.js';
import { PairingClient, PairingClientError, type PairingTransport } from '../src/pairing-client.js';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import { TrackerPairingSocketClient, trackerSocketReader } from '../src/tracker-pairing-socket-client.js';
import { PairingSocketClient } from '../src/pairing-socket-client.js';
import { frame, socketFrameRequest } from '../src/socket-probe-client.js';
import { bridgeIdentity, trackerBridgeIdentity, checkBridgeIdentity, checkTrackerBridgeIdentity,
  wireErrorCode, remoteErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { createSyntheticServer } from '../src/synthetic-mcp.js';
import { validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';
import { BridgeError } from '../src/gateway.js';

const signal = () => new AbortController().signal;
const code = (expected: string) => (error: unknown) => error instanceof PairingError || error instanceof BridgeError ? error.code === expected : false;
class Store implements TrackerPairingStore {
  value: unknown;
  saves = 0;
  fault?: 'before' | 'after';
  beforeSave?: (next: TrackerPairingSnapshot) => Promise<void>;
  async load() { return structuredClone(this.value); }
  async save(next: TrackerPairingSnapshot) {
    this.saves++;
    if (this.fault === 'before') throw new Error('private-before');
    await this.beforeSave?.(next); this.value = structuredClone(next);
    if (this.fault === 'after') throw new Error('private-after');
  }
}
async function setup() {
  const f = await trackerGatewayFixture(), store = new Store(), instanceId = randomUUID(); let time = 1000;
  const runtime = { now: () => time, id: randomUUID, secret: () => randomBytes(32).toString('hex'),
    code: () => '123456', hash: (value: string) => createHash('sha256').update(value).digest('hex'),
    equal: (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')) };
  const hooks = trackerPairingGateway(f.gateway);
  const create = () => new TrackerPairingAuthority(instanceId, runtime, store, hooks.permissionsChanged, hooks.resolveBinding);
  let authority = create(); await authority.initialize();
  const approved = async (sources: TrackerPairingSource[] = ['citation-tracker']) => {
    await authority.openWindow(sources); const session = await authority.request('Generated IDE'); await authority.approve(session.sessionId); return session;
  };
  const pair = async (sources?: TrackerPairingSource[]) => {
    const session = await approved(sources), claim = await authority.claim(session.sessionId, session.sessionSecret);
    await authority.activate(claim.token); return claim;
  };
  return { ...f, store, instanceId, create, approved, pair, get authority() { return authority; },
    setTime(now: number) { time = now; }, async restart() { await authority.close(); authority = create(); await authority.initialize(); },
    async cleanup() { await authority.close(); f.close(); } };
}

test('schema 3 strictly separates Tracker bindings and never migrates or rewrites schema 2 approvals', async () => {
  const f = await setup(), old = await pairingFixture();
  try {
    await f.authority.setPolicy(['citation-tracker']); await f.pair();
    const snapshot = validateTrackerPairingSnapshot(f.store.value, f.instanceId);
    assert.equal(snapshot.schemaVersion, 3); assert.equal(snapshot.clients[0]!.bindings[0]!.contractVersion, 3);
    assert.throws(() => validatePairingSnapshot(snapshot, f.instanceId), code('INVALID_STATE_STORE'));
    for (const change of [(s: any) => s.clients[0].bindings[0].owner = 'foreign',
      (s: any) => s.clients[0].bindings[0].contractVersion = 2,
      (s: any) => s.clients[0].bindings[0].capabilities[0].network = 'allowed',
      (s: any) => s.clients[0].bindings[0].extra = true,
      (s: any) => s.clients[0].bindings = [],
      (s: any) => s.clients[0].sources.push('synthetic.alpha')]) {
      const bad = structuredClone(snapshot); change(bad); assert.throws(() => validateTrackerPairingSnapshot(bad, f.instanceId), code('INVALID_STATE_STORE'));
    }
    const { claim } = await old.claim(); await old.authority.activate(claim.token);
    f.store.value = { ...(structuredClone(old.store.value) as object), instanceId: f.instanceId }; const saves = f.store.saves;
    await assert.rejects(f.create().initialize(), code('INVALID_STATE_STORE')); assert.equal(f.store.saves, saves);
    assert.equal(f.calls.rows, 0);
  } finally { await f.cleanup(); await old.authority.close(); old.gateway.close(); }
});

test('new policy defaults off; enabling Tracker never expands an existing Alpha approval or its restored binding', async () => {
  const f = await setup();
  try {
    assert.deepEqual(f.authority.settings().sources, []);
    await assert.rejects(f.authority.openWindow(['citation-tracker']), code('FORBIDDEN'));
    await f.authority.setPolicy(['synthetic.alpha']); const alpha = await f.pair(['synthetic.alpha']);
    await f.authority.setPolicy(['synthetic.alpha','citation-tracker']);
    await assert.rejects(f.gateway.tracker.query(alpha.clientId, 2), code('FORBIDDEN')); assert.equal(f.calls.rows, 0);
    const tracker = await f.pair(); assert.equal((await f.gateway.tracker.query(tracker.clientId, 2)).data.length, 2);
    await f.restart();
    assert.deepEqual(f.authority.authorize(alpha.token).sources, ['synthetic.alpha']);
    await assert.rejects(f.gateway.tracker.query(alpha.clientId, 2), code('FORBIDDEN'));
    assert.equal((await f.gateway.query(alpha.clientId, 'synthetic.alpha', 2)).data.length, 2);
    await f.authority.setPolicy(['synthetic.alpha']);
    await assert.rejects(f.gateway.tracker.query(tracker.clientId, 2), code('FORBIDDEN'));
    await f.authority.setPolicy(['synthetic.alpha','citation-tracker']);
    assert.equal((await f.gateway.tracker.query(tracker.clientId, 2)).data.length, 2);
  } finally { await f.cleanup(); }
});

test('concurrent requests and repeated claims deliver one token and no pending read authority', async () => {
  const f = await setup();
  try {
    await f.authority.setPolicy(['citation-tracker']); await f.authority.openWindow(['citation-tracker']);
    const requests = await Promise.allSettled([f.authority.request('one'), f.authority.request('two')]);
    assert.equal(requests.filter(r => r.status === 'fulfilled').length, 1);
    assert.ok(requests.some(r => r.status === 'rejected' && code('PAIRING_BUSY')(r.reason)));
    const session = (requests.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof f.authority.request>>>).value;
    await f.authority.approve(session.sessionId);
    const claims = await Promise.allSettled(Array.from({ length: 3 }, () => f.authority.claim(session.sessionId, session.sessionSecret)));
    assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(claims.filter(r => r.status === 'rejected' && code('ALREADY_CLAIMED')(r.reason)).length, 2);
    const claim = (claims.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof f.authority.claim>>>).value;
    assert.throws(() => f.authority.authorize(claim.token), code('NOT_ACTIVE'));
    await assert.rejects(f.gateway.tracker.query(claim.clientId, 2), code('FORBIDDEN'));
    await f.restart(); assert.equal(f.authority.ownStatus(claim.token).state, 'invalid'); assert.equal(f.calls.rows, 0);
  } finally { await f.cleanup(); }
});

test('claim persistence faults before and after commit fail closed and restart never activates an orphan token', async () => {
  for (const fault of ['before','after'] as const) {
    const f = await setup();
    try {
      await f.authority.setPolicy(['citation-tracker']); const session = await f.approved(); f.store.fault = fault;
      await assert.rejects(f.authority.claim(session.sessionId, session.sessionSecret), code('STATE_STORE_UNAVAILABLE'));
      assert.equal(f.authority.settings().running, false); assert.equal(f.authority.settings().faulted, true);
      await assert.rejects(f.gateway.tracker.query(session.clientId, 2), code('FORBIDDEN'));
      f.store.fault = undefined; await f.restart();
      assert.ok(f.authority.clients().every(client => client.state === 'invalid')); assert.equal(f.calls.rows, 0);
    } finally { await f.cleanup(); }
  }
});

test('lost claim reply and local credential failure invalidate pending Tracker approval; lost activation reply recovers status', async () => {
  for (const fault of ['claim-reply','credentials','activate-reply'] as const) {
    const f = await setup(); const credentials = new MemoryCredentials(), profiles = new MemoryProfileStore();
    try {
      await f.authority.setPolicy(['citation-tracker']); const session = await f.approved();
      const transport: PairingTransport = {
        claim: async (...args) => { const claim = await f.authority.claim(...args); if (fault === 'claim-reply') throw new Error('lost'); return claim; },
        activate: async token => { const status = await f.authority.activate(token); if (fault === 'activate-reply') throw new Error('lost'); return status; },
        ownStatus: token => f.authority.ownStatus(token), cancel: (...args) => f.authority.cancel(...args)
      };
      if (fault === 'credentials') credentials.put = async () => { throw new Error('unavailable'); };
      const client = new PairingClient(f.instanceId, transport, credentials, profiles);
      if (fault === 'activate-reply') {
        await assert.rejects(client.complete(session), error => error instanceof PairingClientError && error.code === 'ACTIVATION_UNCERTAIN');
        assert.equal((profiles.value as { state: string }).state, 'pending');
        const profile = await client.recover(); assert.equal(profile.state, 'active'); assert.equal(credentials.values.size, 1);
        assert.equal((await f.gateway.tracker.query(session.clientId, 2)).data.length, 2);
      } else {
        await assert.rejects(client.complete(session));
        assert.equal(credentials.values.size, 0); assert.equal(f.authority.clients()[0]!.state, 'invalid');
        await assert.rejects(f.gateway.tracker.query(session.clientId, 2), code('FORBIDDEN')); assert.equal(f.calls.rows, 0);
      }
    } finally { await f.cleanup(); }
  }
});

test('policy change during activation persistence cannot publish Tracker authority or a usable late success', async () => {
  const f = await setup(), entered = deferred(), release = deferred();
  try {
    await f.authority.setPolicy(['citation-tracker']); const session = await f.approved();
    const claim = await f.authority.claim(session.sessionId, session.sessionSecret);
    f.store.beforeSave = async next => { if (next.clients.some(c => c.state === 'active')) { entered.resolve(); await release.promise; } };
    const activated = f.authority.activate(claim.token); const rejected = assert.rejects(activated, code('SERVICE_UNAVAILABLE'));
    await entered.promise; const policy = f.authority.setPolicy([]);
    await assert.rejects(f.gateway.tracker.query(claim.clientId, 2), code('FORBIDDEN'));
    release.resolve(); await rejected; await policy;
    assert.equal(f.authority.ownStatus(claim.token).state, 'invalid'); await f.restart();
    assert.equal(f.authority.ownStatus(claim.token).state, 'invalid'); assert.equal(f.calls.rows, 0);
  } finally { release.resolve(); await f.cleanup(); }
});

test('Tracker protocol is explicit, exact and independent of unknown legacy optional capabilities', () => {
  const id = randomUUID(), legacy = bridgeIdentity(id), tracker = trackerBridgeIdentity(id);
  assert.ok('identity' in checkTrackerBridgeIdentity(tracker, id));
  assert.deepEqual(checkBridgeIdentity(tracker, id), { error: 'INCOMPATIBLE_PROTOCOL' });
  assert.deepEqual(checkTrackerBridgeIdentity({ ...legacy, capabilities: [...tracker.capabilities] }, id), { error: 'INCOMPATIBLE_PROTOCOL' });
  assert.ok('identity' in checkBridgeIdentity({ ...legacy, capabilities: [...tracker.capabilities] }, id));
  assert.deepEqual(checkTrackerBridgeIdentity({ ...tracker, capabilities: tracker.capabilities.filter(c => c !== 'tracker-binding.v1') }, id), { error: 'UNSUPPORTED_CAPABILITY' });
  for (const error of ['SOURCE_CORRUPT','SOURCE_RECOVERY_REQUIRED']) {
    assert.equal(wireErrorCode(error), 'INTERNAL_ERROR'); assert.equal(remoteErrorCode({ error }), 'REMOTE_ERROR');
    assert.equal(wireErrorCode(error, true), error); assert.equal(remoteErrorCode({ error }, true), error);
  }
});

test('pairing shutdown remains idempotent after its Gateway closes', async () => {
  const f = await setup();
  try {
    await f.authority.setPolicy(['citation-tracker']); await f.pair();
    await f.authority.close(); f.gateway.close(); await f.authority.close();
  } finally { await f.cleanup(); }
});

test('source loss while claim or activation commits invalidates the saved record before any later restoration', async () => {
  for (const phase of ['claim','activate'] as const) {
    const f = await setup();
    try {
      await f.authority.setPolicy(['citation-tracker']); const session = await f.approved();
      const claim = phase === 'activate' ? await f.authority.claim(session.sessionId, session.sessionSecret) : undefined;
      f.store.beforeSave = async next => { if (next.clients.some(c => c.state === (phase === 'claim' ? 'pending' : 'active'))) f.lease.dispose(); };
      await assert.rejects(phase === 'claim' ? f.authority.claim(session.sessionId, session.sessionSecret) : f.authority.activate(claim!.token), code('PAIRING_INVALID'));
      assert.equal(f.authority.clients()[0]!.state, 'invalid');
      assert.equal((f.store.value as TrackerPairingSnapshot).clients[0]!.state, 'invalid');
      f.store.beforeSave = undefined; await f.restart();
      assert.equal(f.authority.clients()[0]!.state, 'invalid'); await assert.rejects(f.gateway.tracker.query(session.clientId, 2), code('FORBIDDEN'));
      assert.equal(f.calls.rows, 0);
    } finally { await f.cleanup(); }
  }
});

async function listen(router: PairingRouter) {
  const peers = new Set<Socket>();
  const server = createServer(socket => {
    peers.add(socket); socket.once('close', () => peers.delete(socket)); socket.on('error', () => {});
    const controller = new AbortController(); socket.once('close', () => controller.abort());
    socket.setTimeout(2000, () => socket.destroy()); let bytes = Buffer.alloc(0), handling = false;
    socket.on('data', chunk => {
      if (handling) return; bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > 4104 || (bytes.length >= 8 && (bytes.subarray(0, 4).toString() !== 'ZMP1' || bytes.readUInt32BE(4) > 4096))) { socket.destroy(); return; }
      if (bytes.length < 8 || bytes.length < bytes.readUInt32BE(4) + 8) return;
      if (bytes.length !== bytes.readUInt32BE(4) + 8) { socket.destroy(); return; }
      handling = true;
      void (async () => { try { socket.end(frame(await router.handle(JSON.parse(bytes.subarray(8).toString()), controller.signal))); } catch { socket.destroy(); } })();
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  return { port: address.port, async close() { for (const peer of peers) peer.destroy(); server.close(); await once(server, 'close'); } };
}

test('actual TCP pairing, strict Tracker Socket pages and real SDK MCP share an independent trusted approval', async () => {
  const f = await setup();
  const listener = await listen(new PairingRouter(f.authority, f.gateway, undefined,
    (client, signal, limit, cursor) => f.gateway.tracker.query(client, limit, cursor, signal)));
  const socket = new TrackerPairingSocketClient(listener.port, { instanceId: f.instanceId, bridgeVersion: 2 });
  const mcp = new Client({ name: 'tracker-socket-generated', version: '0.0.0' });
  let server: ReturnType<typeof createSyntheticServer> | undefined;
  try {
    await f.authority.setPolicy(['synthetic.alpha','citation-tracker']);
    await assert.rejects(new PairingSocketClient(listener.port, { instanceId: f.instanceId, bridgeVersion: 1 }).verify(f.instanceId), code('INCOMPATIBLE_PROTOCOL'));
    await socket.verify(f.instanceId);
    assert.deepEqual(await socketFrameRequest(listener.port, { operation: 'pair.request', name: 'unbound' }), { error: 'INCOMPATIBLE_PROTOCOL' });
    const alpha = await f.pair(['synthetic.alpha']);
    await assert.rejects(socket.readRecords(alpha.token, signal(), 2), code('FORBIDDEN')); assert.equal(f.calls.rows, 0);
    await f.authority.openWindow(['citation-tracker']); const session = await socket.request('Socket IDE');
    await f.authority.approve(session.sessionId); const claim = await socket.claim(session.sessionId, session.sessionSecret);
    await assert.rejects(socket.readRecords(claim.token, signal(), 2), code('NOT_ACTIVE'));
    await socket.activate(claim.token); await assert.rejects(socket.claim(session.sessionId, session.sessionSecret), code('PAIRING_INVALID'));
    server = createSyntheticServer({ read: (source, signal, limit, cursor) => socket.read(alpha.token, source, signal, limit, cursor) }, trackerSocketReader(socket, claim.token));
    const [host, remote] = InMemoryTransport.createLinkedPair(); await server.connect(host); await mcp.connect(remote);
    assert.equal((await mcp.listTools()).tools.length, 2);
    const records = []; let cursor: string | undefined;
    do {
      const result = await mcp.callTool({ name: 'tracker_records', arguments: { limit: 2, ...(cursor ? { cursor } : {}) } });
      assert.notEqual(result.isError, true); const page = validateTrackerPage(result.structuredContent, 2); records.push(...page.data); cursor = page.nextCursor;
    } while (cursor);
    assert.equal(records.length, 7); assert.equal(new Set(records.map(row => row.id)).size, 7);
    const first = await socket.readRecords(claim.token, signal(), 2);
    const before = f.calls.rows;
    assert.deepEqual(await socketFrameRequest(listener.port, { operation: 'bridge.call', instanceId: f.instanceId, bridgeVersion: 2,
      request: { operation: 'tracker.records', token: claim.token, clientId: alpha.clientId } }), { error: 'INVALID_INPUT' });
    assert.equal(f.calls.rows, before);
    f.revision.stateRevision++;
    await assert.rejects(socket.readRecords(claim.token, signal(), 2, first.nextCursor), code('CURSOR_EXPIRED'));
    await f.authority.revoke(claim.clientId);
    const denied = await mcp.callTool({ name: 'tracker_records', arguments: { limit: 2 } });
    assert.equal(denied.isError, true); assert.equal(denied.structuredContent, undefined);
    assert.notEqual((await mcp.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha', limit: 2 } })).isError, true);
  } finally { await mcp.close(); await server?.close(); await listener.close(); await f.cleanup(); }
});

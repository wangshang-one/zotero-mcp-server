import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { frame } from '../src/socket-probe-client.js';
import { pairingFixture } from './pairing-fixture.js';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import { openProfileSession } from '../src/profile-session.js';
import { validateConnection } from '../src/profile-workspace.js';
import { PairingSocketClient } from '../src/pairing-socket-client.js';

async function serverFor(handle: (value: unknown) => Promise<unknown>) {
  const requests: unknown[] = [];
  const server = createServer(socket => {
    let bytes = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', async chunk => {
      bytes = Buffer.concat([bytes, chunk]); if (bytes.length < 8 || bytes.length < bytes.readUInt32BE(4) + 8) return;
      const value: unknown = JSON.parse(bytes.subarray(8).toString()); requests.push(value);
      socket.end(frame(await handle(value)));
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  return { port, requests, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
test('profile startup checks hello before touching credentials and binds all subsequent requests', async () => {
  const f = await pairingFixture(), session = await f.approved(), profile = await f.client.complete(session);
  const router = new PairingRouter(f.authority, f.gateway), signal = new AbortController().signal;
  let swapped = false;
  const host = await serverFor(async value => swapped && (value as { operation: string }).operation === 'bridge.hello' ?
    { ...f.authority.identity(), instanceId: randomUUID() } : router.handle(value, signal));
  let reads = 0; const get = f.credentials.get.bind(f.credentials);
  f.credentials.get = async reference => { reads++; assert.equal((host.requests[0] as { operation: string }).operation, 'bridge.hello'); return get(reference); };
  try {
    const config = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: f.instanceId, host: '127.0.0.1', port: host.port, bridgeVersion: 1 });
    const reader = await openProfileSession(config, profile, f.credentials);
    assert.equal(reads, 1); assert.equal((await reader.read('synthetic.alpha', signal)).data.length, 5);
    await assert.rejects(reader.read('synthetic.beta', signal), /FORBIDDEN/);
    const bound = host.requests.filter(value => (value as { operation: string }).operation !== 'bridge.hello');
    assert.ok(bound.length > 0); assert.ok(bound.every(value => (value as { operation: string; instanceId: string }).operation === 'bridge.call' && (value as { instanceId: string }).instanceId === f.instanceId));
    const beforeSwap = host.requests.length; swapped = true;
    await assert.rejects(reader.read('synthetic.alpha', signal), /INSTANCE_MISMATCH/);
    assert.equal(host.requests.length, beforeSwap + 1); assert.equal((host.requests.at(-1) as { operation: string }).operation, 'bridge.hello'); swapped = false;
    await f.authority.revoke(profile.clientId); await assert.rejects(reader.read('synthetic.alpha', signal), /NOT_ACTIVE/);
  } finally { await host.close(); }
});
test('local pending/foreign profiles do not access credentials, and serve never activates a pending server key', async () => {
  const f = await pairingFixture(), session = await f.approved(), profile = await f.client.complete(session);
  const host = await serverFor(async value => (value as { operation: string }).operation === 'bridge.hello' ? f.authority.identity() :
    { instanceId: f.instanceId, clientId: profile.clientId, state: 'pending' });
  let reads = 0; const get = f.credentials.get.bind(f.credentials); f.credentials.get = async reference => { reads++; return get(reference); };
  try {
    const config = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: f.instanceId, host: '127.0.0.1', port: host.port, bridgeVersion: 1 });
    await assert.rejects(openProfileSession(config, { ...profile, state: 'pending' }, f.credentials), /NOT_ACTIVE/);
    await assert.rejects(openProfileSession(config, { ...profile, instanceId: randomUUID() }, f.credentials), /INSTANCE_MISMATCH/);
    assert.equal(reads, 0); assert.equal(host.requests.length, 0);
    await assert.rejects(openProfileSession(config, profile, f.credentials), /NOT_ACTIVE/); assert.equal(reads, 1);
    assert.deepEqual(host.requests.map(value => (value as { operation: string }).operation), ['bridge.hello','bridge.call']);
    assert.equal((host.requests[1] as { request: { operation: string } }).request.operation, 'client.status');
    assert.equal(f.credentials.values.size, 1);
  } finally { await host.close(); }
});
test('wrong identity, future version and missing capabilities never load or transmit a stored credential', async () => {
  for (const fault of ['instance','version','providerVersion','capabilities']) {
    const f = await pairingFixture(), session = await f.approved(), profile = await f.client.complete(session);
    const host = await serverFor(async () => ({ synthetic: true, instanceId: fault === 'instance' ? randomUUID() : f.instanceId,
      bridgeVersion: fault === 'version' ? 99 : 1, providerContractVersion: fault === 'providerVersion' ? 1 : 2, capabilities: fault === 'capabilities' ? ['pairing.v1','synthetic.read'] : ['pairing.v1','synthetic.read','source-binding.v1'] }));
    let reads = 0; f.credentials.get = async () => { reads++; throw new Error('Must not read'); };
    try {
      const config = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: f.instanceId, host: '127.0.0.1', port: host.port, bridgeVersion: 1 });
      await assert.rejects(openProfileSession(config, profile, f.credentials), new RegExp(fault === 'instance' ? 'INSTANCE_MISMATCH' : fault === 'capabilities' ? 'UNSUPPORTED_CAPABILITY' : 'INCOMPATIBLE_PROTOCOL')); assert.equal(reads, 0);
      assert.equal(host.requests.length, 1); assert.equal(JSON.stringify(host.requests).includes('token'), false);
    } finally { await host.close(); }
  }
});
test('invalid connection formats, endpoints and future schemas are rejected', () => {
  const good = { schemaVersion: 1, syntheticOnly: true, instanceId: randomUUID(), host: '127.0.0.1', port: 24119, bridgeVersion: 1 };
  for (const patch of [{ host: 'localhost' }, { host: '0.0.0.0' }, { schemaVersion: 99 }, { bridgeVersion: 99 }, { token: 'never stored' }, { port: 80 }, { syntheticOnly: false }]) assert.throws(() => validateConnection({ ...good, ...patch }));
});

test('reordered and extra capabilities allow only the existing synthetic read and grants', async () => {
  const f = await pairingFixture(), session = await f.approved(), profile = await f.client.complete(session);
  const router = new PairingRouter(f.authority, f.gateway), signal = new AbortController().signal;
  const host = await serverFor(async value => (value as { operation: string }).operation === 'bridge.hello' ?
    { ...f.authority.identity(), capabilities: ['future.read','synthetic.read','pairing.v1','source-binding.v1'] } : router.handle(value, signal));
  try {
    const config = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: f.instanceId, host: '127.0.0.1', port: host.port, bridgeVersion: 1 });
    const reader = await openProfileSession(config, profile, f.credentials);
    assert.equal((await reader.read('synthetic.alpha', signal)).data.length, 5);
    await assert.rejects(reader.read('synthetic.beta', signal), /FORBIDDEN/);
    assert.deepEqual(f.authority.clients()[0]?.sources, ['synthetic.alpha']);
  } finally { await host.close(); }
});

test('unknown peer errors and malformed hello never load or disclose stored credentials', async () => {
  for (const response of [{ error: 'FUTURE_FAILURE' }, { error: 'private/token' }, { error: 'FORBIDDEN', detail: 'private' }, { synthetic: true }]) {
    const f = await pairingFixture(), session = await f.approved(), profile = await f.client.complete(session);
    let reads = 0; f.credentials.get = async () => { reads++; throw new Error('Must not load'); };
    const host = await serverFor(async () => response);
    try {
      const config = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: f.instanceId, host: '127.0.0.1', port: host.port, bridgeVersion: 1 });
      await assert.rejects(openProfileSession(config, profile, f.credentials), new RegExp(response.error === 'FUTURE_FAILURE' ? 'REMOTE_ERROR' : 'INVALID_RESPONSE'));
      assert.equal(reads, 0); assert.equal(host.requests.length, 1);
      assert.equal(JSON.stringify(host.requests).includes('token'), false);
    } finally { await host.close(); }
  }
});

test('cancelling setup aborts an outstanding bound request and releases its socket', async () => {
  const server = createServer(socket => { socket.on('error', () => {}); socket.once('data', () => entered()); socket.once('close', () => closed()); });
  let entered!: () => void, closed!: () => void;
  const received = new Promise<void>(resolve => { entered = resolve; }), disconnected = new Promise<void>(resolve => { closed = resolve; });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const controller = new AbortController(), transport = new PairingSocketClient((server.address() as { port: number }).port,
    { instanceId: randomUUID(), bridgeVersion: 1 }, controller.signal);
  const pending = transport.claim(randomUUID(), '1'.repeat(64));
  try { await received; controller.abort(); await assert.rejects(pending, /CANCELLED/); await disconnected; }
  finally { controller.abort(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

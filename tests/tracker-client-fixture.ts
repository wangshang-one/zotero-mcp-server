import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { trackerGatewayFixture } from './tracker-gateway-fixture.js';
import { TrackerPairingAuthority, trackerPairingGateway } from '../shared/tracker-pairing.sys.mjs';
import { PairingRouter } from '../shared/pairing-router.sys.mjs';
import { syntheticPairing } from '../src/pairing.js';
import { prepareTrackerAuthorityUpgrade } from '../shared/tracker-authority-upgrade.sys.mjs';
import { frame } from '../src/socket-probe-client.js';
import type { PairingSnapshot } from '../shared/pairing-core.sys.mjs';
import type { TrackerPairingSnapshot } from '../shared/tracker-pairing.sys.mjs';

export async function trackerClientHost(legacy = false) {
  const f = await trackerGatewayFixture(), instanceId = randomUUID(); let saved: unknown;
  const hooks = trackerPairingGateway(f.gateway), runtime = { now: Date.now, id: randomUUID, secret: () => randomBytes(32).toString('hex'),
    code: () => '123456', hash: (v: string) => createHash('sha256').update(v).digest('hex'),
    equal: (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')) };
  const makeTracker = () => new TrackerPairingAuthority(instanceId, runtime,
    { load: async () => structuredClone(saved), save: async (v: TrackerPairingSnapshot) => { saved = structuredClone(v); } }, hooks.permissionsChanged, hooks.resolveBinding);
  let authority = legacy ? syntheticPairing(instanceId, { load: async () => saved, save: async (v: PairingSnapshot) => { saved = structuredClone(v); } }, Date.now,
    (client, scope, bindings) => f.gateway.grant(client, scope, bindings), source => f.gateway.getBinding(source)) : makeTracker();
  await authority.initialize();
  const routerFor = () => new PairingRouter(authority, f.gateway, undefined, authority instanceof TrackerPairingAuthority ?
    (client, signal, limit, cursor) => f.gateway.tracker.query(client, limit, cursor, signal) : undefined);
  let router = routerFor();
  const peers = new Set<Socket>(); const requests: unknown[] = [];
  const server = createServer(socket => {
    peers.add(socket); socket.once('close', () => peers.delete(socket)); socket.on('error', () => {});
    const cancel = new AbortController(); socket.once('close', () => cancel.abort()); socket.setTimeout(2000, () => socket.destroy());
    let bytes = Buffer.alloc(0), handling = false;
    socket.on('data', chunk => {
      if (handling) return; bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > 4104 || (bytes.length >= 8 && (bytes.subarray(0, 4).toString() !== 'ZMP1' || bytes.readUInt32BE(4) > 4096))) { socket.destroy(); return; }
      if (bytes.length < 8 || bytes.length < bytes.readUInt32BE(4) + 8) return;
      handling = true;
      void (async () => { try { const request: unknown = JSON.parse(bytes.subarray(8).toString()); requests.push(request); socket.end(frame(await router.handle(request, cancel.signal))); } catch { socket.destroy(); } })();
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const port = (server.address() as { port: number }).port;
  return { ...f, instanceId, port, requests,
    async enable() { if (authority instanceof TrackerPairingAuthority) await authority.setPolicy(['synthetic.alpha','citation-tracker']); },
    async open(source: 'synthetic.alpha' | 'citation-tracker') {
      if (authority instanceof TrackerPairingAuthority) await authority.openWindow([source]);
      else { if (source !== 'synthetic.alpha') throw new Error('Wrong mode'); await authority.openWindow([source]); }
    },
    pending: () => authority.pendingConfirmation(),
    async approve() { const pending = authority.pendingConfirmation(); if (!pending) throw new Error('No waiting session'); await authority.approve(pending.sessionId); },
    async revoke() { for (const c of authority.clients()) await authority.revoke(c.clientId); },
    async upgrade() { await authority.close(); saved = prepareTrackerAuthorityUpgrade(saved, instanceId).next; authority = makeTracker(); await authority.initialize(); router = routerFor(); },
    async cleanup() { await authority.close(); for (const peer of peers) peer.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); f.close(); }
  };
}

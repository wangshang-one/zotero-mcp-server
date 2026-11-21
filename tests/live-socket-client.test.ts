import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { LiveSocketClient } from '../src/live-socket-client.js';
import { runLive } from '../src/live-cli.js';
import type { liveWorkspace } from '../src/live-workspace.js';
import { libraryBridgeIdentity } from '../shared/bridge-protocol.sys.mjs';

type Request = Record<string, unknown>;
const token = 'b'.repeat(64);
const frame = (value: unknown) => {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(8);
  header.write('ZMP1');
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
};

/** Fake add-on peer on a loopback port. `reply` answers each decoded request; `raw` may write bytes itself. */
async function peer(
  reply: (request: Request) => unknown,
  raw?: (request: Request, socket: Socket) => boolean,
) {
  const requests: Request[] = [],
    sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 8 || buffer.length < 8 + buffer.readUInt32BE(4)) return;
      const request = JSON.parse(buffer.subarray(8, 8 + buffer.readUInt32BE(4)).toString('utf8')) as Request;
      requests.push(request);
      if (!raw?.(request, socket)) socket.end(frame(reply(request)));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    port: address.port,
    requests,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
const sentToken = (request: Request) => JSON.stringify(request).includes(token);

test('the live client verifies bridge 4 identity before any token leaves, and wraps every later request in bridge.call', async () => {
  const instanceId = randomUUID(),
    clientId = randomUUID();
  const identity = {
    ...libraryBridgeIdentity(instanceId),
    capabilities: [...libraryBridgeIdentity(instanceId).capabilities, 'library.notes.mutate.v1'],
  };
  const p = await peer((request) =>
    request.operation === 'bridge.hello' ? identity : { instanceId, clientId, state: 'active' },
  );
  try {
    const client = new LiveSocketClient(p.port, { instanceId, bridgeVersion: 4 });
    assert.deepEqual(await client.verify(instanceId), identity);
    assert.deepEqual(p.requests[0], { operation: 'bridge.hello', instanceId, bridgeVersion: 4 });
    assert.equal((await client.ownStatus(token)).state, 'active');
    assert.deepEqual(p.requests[1], {
      operation: 'bridge.call',
      instanceId,
      bridgeVersion: 4,
      request: { operation: 'client.status', token },
    });
    assert.equal(sentToken(p.requests[0]!), false);
  } finally {
    await p.close();
  }
});

test('note operations stop before sending a token when the host lacks the note capability or the identity', async () => {
  const instanceId = randomUUID();
  for (const hello of [
    libraryBridgeIdentity(instanceId),
    { ...libraryBridgeIdentity(randomUUID()) },
    { ...libraryBridgeIdentity(instanceId), bridgeVersion: 3 },
  ]) {
    const p = await peer((request) =>
      request.operation === 'bridge.hello' ? hello : { error: 'INTERNAL_ERROR' },
    );
    try {
      const client = new LiveSocketClient(p.port, { instanceId, bridgeVersion: 4 });
      await assert.rejects(
        client.note(token, 'note.status', { operationId: randomUUID() }, new AbortController().signal),
        /UNSUPPORTED_CAPABILITY|INSTANCE_MISMATCH|INCOMPATIBLE_PROTOCOL/,
      );
      assert.equal(p.requests.length, 1);
      assert.equal(sentToken(p.requests[0]!), false);
    } finally {
      await p.close();
    }
  }
});

test('the live client accepts responses up to 256 KiB and refuses a larger declared response', async () => {
  const instanceId = randomUUID();
  for (const [length, expected] of [
    [256 * 1024 + 1, /INVALID_RESPONSE/],
    [256 * 1024, /CONNECTION_CLOSED/],
    [5000, /CONNECTION_CLOSED/],
  ] as const) {
    // Declare the body length only, then close: an accepted declaration waits for the body.
    const p = await peer(
      () => undefined,
      (_request, socket) => {
        const header = Buffer.alloc(8);
        header.write('ZMP1');
        header.writeUInt32BE(length, 4);
        socket.end(header);
        return true;
      },
    );
    try {
      await assert.rejects(
        new LiveSocketClient(p.port, { instanceId, bridgeVersion: 4 }).verify(instanceId),
        expected,
        String(length),
      );
    } finally {
      await p.close();
    }
  }
});

/** In-memory workspace with credential spies, in place of the Windows-backed state root. */
function workspace(port: number, instanceId: string, clientId: string, events: string[]) {
  const profile = {
    schemaVersion: 3,
    protocol: 'library-read-v5',
    instanceId,
    clientId,
    credentialRef: 'c-' + clientId.replaceAll('-', ''),
    state: 'active',
  };
  const value = {
    directory: 'generated',
    connections: {
      async load() {
        return { schemaVersion: 1, protocol: 'library-read-v5', instanceId, host: '127.0.0.1', port };
      },
      async save() {
        events.push('connection.save');
      },
    },
    profiles: {
      async load() {
        return structuredClone(profile);
      },
      async save() {
        events.push('profile.save');
      },
      async resetInvalid() {
        events.push('profile.reset');
      },
    },
    credentials: {
      async get() {
        events.push('credential.get');
        return token;
      },
      async put() {
        events.push('credential.put');
      },
      async remove() {
        events.push('credential.remove');
        return true;
      },
    },
    async close() {},
  };
  return (async () => value) as unknown as typeof liveWorkspace;
}
test('CLI startup reads the stored credential only after the host identity is verified', async () => {
  // The host reports the client as pending, so startup stops after the status call and
  // the order stays observable without writing to the test runner's stdout.
  for (const command of ['doctor', 'serve']) {
    const instanceId = randomUUID(),
      clientId = randomUUID(),
      events: string[] = [];
    const p = await peer((request) => {
      events.push(
        request.operation === 'bridge.call'
          ? 'call:' + (request.request as Request).operation
          : String(request.operation),
      );
      return request.operation === 'bridge.hello'
        ? libraryBridgeIdentity(instanceId)
        : { instanceId, clientId, state: 'pending' };
    });
    try {
      await assert.rejects(
        runLive(
          [command, '--profile', 'a'.repeat(32), '--state-root', 'D:\\generated'],
          workspace(p.port, instanceId, clientId, events),
        ),
        /NOT_ACTIVE/,
      );
      assert.deepEqual(events, ['bridge.hello', 'credential.get', 'call:client.status'], command);
      assert.equal(sentToken(p.requests[0]!), false);
      assert.deepEqual(p.requests[1], {
        operation: 'bridge.call',
        instanceId,
        bridgeVersion: 4,
        request: { operation: 'client.status', token },
      });
    } finally {
      await p.close();
    }
  }
});

test('a foreign or incompatible host stops CLI startup before any credential is read', async () => {
  const instanceId = randomUUID(),
    clientId = randomUUID();
  for (const hello of [
    libraryBridgeIdentity(randomUUID()),
    { ...libraryBridgeIdentity(instanceId), providerContractVersion: 4 },
    { error: 'SERVICE_UNAVAILABLE' },
  ]) {
    const events: string[] = [];
    const p = await peer((request) => {
      events.push(String(request.operation));
      return request.operation === 'bridge.hello' ? hello : { instanceId, clientId, state: 'active' };
    });
    try {
      await assert.rejects(
        runLive(
          ['serve', '--profile', 'a'.repeat(32), '--state-root', 'D:\\generated'],
          workspace(p.port, instanceId, clientId, events),
        ),
        /INSTANCE_MISMATCH|INCOMPATIBLE_PROTOCOL|SERVICE_UNAVAILABLE/,
      );
      assert.deepEqual(events, ['bridge.hello']);
      assert.equal(p.requests.some(sentToken), false);
    } finally {
      await p.close();
    }
  }
});

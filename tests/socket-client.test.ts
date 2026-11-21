import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { socketFrameRequest, frame } from '../src/socket-transport.js';
import { requireAvailableNativePort } from '../shared/native-port-probe.sys.mjs';

async function serve(handler: (socket: Socket) => void, action: (port: number) => Promise<void>) {
  const peers = new Set<Socket>();
  const server = createServer((socket) => {
    peers.add(socket);
    socket.on('close', () => peers.delete(socket));
    socket.on('error', () => {});
    handler(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await action(address.port);
  } finally {
    for (const socket of peers) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
test('socket client reassembles fragmented response', async () => {
  await serve(
    (socket) =>
      socket.once('data', () => {
        const bytes = frame({ generated: true });
        socket.write(bytes.subarray(0, 3));
        setTimeout(() => socket.end(bytes.subarray(3)), 10);
      }),
    async (port) => {
      assert.deepEqual(await socketFrameRequest(port, { operation: 'generated' }), { generated: true });
    },
  );
});
test('socket client rejects oversized declaration and truncated frame', async () => {
  await serve(
    (socket) =>
      socket.once('data', () => {
        const bytes = Buffer.from('ZMP1\0\0\0\0');
        bytes.writeUInt32BE(4097, 4);
        socket.end(bytes);
      }),
    async (port) => {
      await assert.rejects(socketFrameRequest(port, { operation: 'generated' }), /INVALID_RESPONSE/);
    },
  );
  await serve(
    (socket) => socket.once('data', () => socket.end(Buffer.from('ZMP1'))),
    async (port) => {
      await assert.rejects(socketFrameRequest(port, { operation: 'generated' }), /CONNECTION_CLOSED/);
    },
  );
});
test('socket client cancellation closes an outstanding request', async () => {
  const abort = new AbortController();
  await serve(
    (socket) => socket.once('data', () => abort.abort()),
    async (port) => {
      await assert.rejects(socketFrameRequest(port, { operation: 'generated' }, abort.signal), /CANCELLED/);
    },
  );
});

test('common transport accepts a complete response at the configured 256KiB boundary', async () => {
  const maxResponseBytes = 256 * 1024;
  const text = 'x'.repeat(maxResponseBytes - Buffer.byteLength(JSON.stringify({ text: '' })));
  const body = Buffer.from(JSON.stringify({ text }));
  assert.equal(body.length, maxResponseBytes);
  const header = Buffer.alloc(8);
  header.write('ZMP1');
  header.writeUInt32BE(body.length, 4);
  await serve(
    (socket) => socket.once('data', () => socket.end(Buffer.concat([header, body]))),
    async (port) => {
      const result = await socketFrameRequest(port, { operation: 'generated' }, undefined, {
        maxResponseBytes,
        timeoutMs: 3000,
      });
      assert.deepEqual(result, { text });
    },
  );
});

test('common transport rejects a declaration above the configured response limit before its body arrives', async () => {
  const maxResponseBytes = 256 * 1024;
  const header = Buffer.alloc(8);
  header.write('ZMP1');
  header.writeUInt32BE(maxResponseBytes + 1, 4);
  await serve(
    (socket) => socket.once('data', () => socket.write(header)),
    async (port) => {
      await assert.rejects(
        socketFrameRequest(port, { operation: 'generated' }, undefined, {
          maxResponseBytes,
          timeoutMs: 3000,
        }),
        /INVALID_RESPONSE/,
      );
    },
  );
});

test('port preflight sends no bytes, rejects existing listeners and treats only refusal as available', async () => {
  for (const mode of ['connected', 'refused', 'other', 'timeout']) {
    let closed = 0,
      opened = 0;
    const ports = {
      connectedStatus: 1,
      refusedStatus: 2,
      thread: {},
      asyncOutput: {},
      schedule(fn: () => void) {
        const timer = setTimeout(fn, 10);
        return () => clearTimeout(timer);
      },
      connect() {
        return {
          setEventSink(sink: { onTransportStatus(a: unknown, b: number): void }) {
            if (mode === 'connected') queueMicrotask(() => sink.onTransportStatus(null, 1));
          },
          openOutputStream() {
            opened++;
            return {
              QueryInterface() {
                return this;
              },
              asyncWait(callback: { onOutputStreamReady(): void }) {
                if (mode === 'refused' || mode === 'other')
                  queueMicrotask(() => callback.onOutputStreamReady());
              },
              write(text: string, bytes: number) {
                assert.equal(text, '');
                assert.equal(bytes, 0);
                throw { result: mode === 'refused' ? 2 : 3 };
              },
              close() {
                closed++;
              },
            };
          },
          close() {
            closed++;
          },
        };
      },
    };
    if (mode === 'refused') await requireAvailableNativePort(ports, 23129);
    else
      await assert.rejects(
        requireAvailableNativePort(ports, 23129),
        new RegExp(
          mode === 'connected'
            ? 'BUSY'
            : mode === 'timeout'
              ? 'PORT_CHECK_TIMEOUT'
              : 'PORT_CHECK_STATUS_FAILED',
        ),
      );
    assert.equal(opened, 1);
    assert.equal(closed, 2);
  }
});

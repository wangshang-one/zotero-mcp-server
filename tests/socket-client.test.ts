import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { socketFrameRequest, frame } from '../src/socket-transport.js';
import { requireAvailableNativePort } from '../shared/native-port-probe.sys.mjs';
import { createNativeReadSocket } from '../shared/native-read-socket.sys.mjs';
import { SOCKET_REQUEST_BYTES } from '../shared/bridge-protocol.sys.mjs';
import { IDENTIFIER_SOCKET_MS } from '../shared/item-identifier.sys.mjs';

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

test('the bridge and native framing accept exactly 1 MiB and reject an oversized request', async () => {
  const text = 'x'.repeat(SOCKET_REQUEST_BYTES - Buffer.byteLength(JSON.stringify({ text: '' })));
  const outgoing = frame({ text });
  assert.equal(outgoing.readUInt32BE(4), 1024 * 1024);
  assert.throws(() => frame({ text: text + 'x' }), /REQUEST_TOO_LARGE/);
  const oversized = Buffer.from(outgoing.subarray(0, 8));
  oversized.writeUInt32BE(SOCKET_REQUEST_BYTES + 1, 4);

  let accept!: (server: unknown, transport: object) => void;
  let input!: { read(size: number): Uint8Array };
  const requests: unknown[] = [];
  const deadlines = new Set<number>();
  const socket = createNativeReadSocket({
    component(contract) {
      if (contract.includes('server-socket'))
        return {
          init(this: { port: number }, port: number) {
            this.port = port;
          },
          asyncListen(listener: { onSocketAccepted: typeof accept }) {
            accept = listener.onSocketAccepted;
          },
          close() {},
        };
      if (contract.includes('binaryinputstream'))
        return {
          setInputStream(stream: typeof input) {
            input = stream;
          },
          readArrayBuffer(size: number, buffer: ArrayBuffer) {
            assert.equal(buffer.byteLength, size);
            new Uint8Array(buffer).set(input.read(size));
          },
        };
      return { setByteStringData() {} };
    },
    thread: {},
    asyncInput: {},
    schedule: (_callback, ms) => {
      deadlines.add(ms);
      return () => {
        deadlines.delete(ms);
      };
    },
    copy: (_input, _output, done) => done(0),
    async handle(request, _signal, startIdentifierPrepare) {
      requests.push(request);
      assert.deepEqual([...deadlines], [11000]);
      if ((request as { identifierPrepare?: boolean }).identifierPrepare) {
        startIdentifierPrepare();
        assert.deepEqual([...deadlines], [IDENTIFIER_SOCKET_MS]);
      }
      return {};
    },
  });
  socket.start(23129);
  async function send(chunks: Uint8Array[]) {
    let next!: { onInputStreamReady(): Promise<void> };
    let chunk: Uint8Array;
    let closed = false;
    accept(null, {
      openInputStream: () => ({
        QueryInterface() {
          return this;
        },
        available: () => chunk.length,
        read(size: number) {
          const prefix = chunk.subarray(0, size);
          chunk = chunk.subarray(size);
          return prefix;
        },
        asyncWait(callback: typeof next) {
          next = callback;
        },
        close() {
          closed = true;
        },
      }),
      openOutputStream: () => ({}),
      close() {
        closed = true;
      },
    });
    for (const bytes of chunks) {
      chunk = bytes;
      assert.deepEqual([...deadlines], [11000]);
      await next.onInputStreamReady();
    }
    assert.ok(closed);
    assert.equal(socket.connections, 0);
    assert.equal(deadlines.size, 0);
  }
  try {
    await send([outgoing.subarray(0, 3), outgoing.subarray(3, 17), outgoing.subarray(17)]);
    await send([oversized]);
    await send([Buffer.concat([outgoing, Buffer.from('x')])]);
    await send([frame({ identifierPrepare: true })]);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], { text });
  } finally {
    socket.stop();
  }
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

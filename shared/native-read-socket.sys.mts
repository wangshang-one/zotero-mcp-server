/** Bounded Zotero loopback transport. */
import { createController } from './gateway-core.sys.mjs';
import { SOCKET_REQUEST_BYTES, SOCKET_RESPONSE_BYTES } from './bridge-protocol.sys.mjs';
import { IDENTIFIER_SOCKET_MS } from './item-identifier.sys.mjs';
export function createNativeReadSocket(ports: {
  component(contract: string, type: string): any;
  thread: unknown;
  asyncInput: unknown;
  handle(input: unknown, signal: AbortSignal, startIdentifierPrepare: () => void): Promise<object>;
  schedule(callback: () => void, ms: number): () => void;
  copy(input: any, output: any, done: (status: number) => void): void;
  onStopped?(): void;
}) {
  let listener: any;
  const connections = new Set<() => void>();
  function stop() {
    listener?.close();
    listener = undefined;
    for (const close of [...connections]) close();
  }
  function accept(transport: any) {
    if (connections.size >= 8) {
      transport.close(0);
      return;
    }
    const cancellation = createController();
    let closed = false,
      detach = () => {};
    const close = (force = true) => {
      if (closed) return;
      closed = true;
      detach();
      connections.delete(close);
      cancellation.abort();
      if (force) transport.close(0);
    };
    connections.add(close);
    detach = ports.schedule(() => close(), 11000);
    let extended = false;
    const startIdentifierPrepare = () => {
      if (closed || extended) return;
      extended = true;
      detach();
      detach = ports.schedule(() => close(), IDENTIFIER_SOCKET_MS);
    };
    try {
      const input = transport.openInputStream(0, 1024, 4).QueryInterface(ports.asyncInput);
      const output = transport.openOutputStream(0, 1024, 4),
        binary = ports.component('@mozilla.org/binaryinputstream;1', 'nsIBinaryInputStream');
      binary.setInputStream(input);
      const header = new Uint8Array(8);
      let headerBytes = 0,
        body: Uint8Array | undefined,
        bodyBytes = 0;
      function readInto(target: Uint8Array, offset: number, length: number) {
        if (offset === 0 && length === target.length) {
          binary.readArrayBuffer(length, target.buffer);
          return;
        }
        const chunk = new Uint8Array(length);
        binary.readArrayBuffer(length, chunk.buffer);
        target.set(chunk, offset);
      }
      const callback = {
        async onInputStreamReady() {
          if (closed) return;
          try {
            let available = input.available();
            if (
              !available ||
              available > (body ? body.length - bodyBytes : SOCKET_REQUEST_BYTES + 8 - headerBytes)
            ) {
              close();
              return;
            }
            if (!body) {
              const take = Math.min(available, 8 - headerBytes);
              readInto(header, headerBytes, take);
              headerBytes += take;
              available -= take;
              if (headerBytes < 8) {
                input.asyncWait(callback, 0, 0, ports.thread);
                return;
              }
              const length = new DataView(header.buffer).getUint32(4);
              if (
                [90, 77, 80, 49].some((byte, i) => header[i] !== byte) ||
                length < 2 ||
                length > SOCKET_REQUEST_BYTES ||
                available > length
              ) {
                close();
                return;
              }
              body = new Uint8Array(length);
            }
            if (available) {
              readInto(body, bodyBytes, available);
              bodyBytes += available;
            }
            if (bodyBytes < body.length) {
              input.asyncWait(callback, 0, 0, ports.thread);
              return;
            }
            const request = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
            if (!request || typeof request !== 'object' || Array.isArray(request)) {
              close();
              return;
            }
            input.asyncWait(
              {
                onInputStreamReady() {
                  close();
                },
              },
              0,
              0,
              ports.thread,
            );
            const result = await ports.handle(request, cancellation.signal, startIdentifierPrepare);
            if (closed) return;
            let response = new TextEncoder().encode(JSON.stringify(result));
            if (response.length > SOCKET_RESPONSE_BYTES)
              response = new TextEncoder().encode('{"error":"RESULT_TOO_LARGE"}');
            const frame = new Uint8Array(response.length + 8);
            frame.set([90, 77, 80, 49]);
            new DataView(frame.buffer).setUint32(4, response.length);
            frame.set(response, 8);
            const stream = ports.component('@mozilla.org/io/string-input-stream;1', 'nsIStringInputStream');
            // Avoid spread/apply argument limits for large but bounded responses.
            let encoded = '';
            for (let i = 0; i < frame.length; i += 4096)
              encoded += String.fromCharCode(...frame.subarray(i, i + 4096));
            stream.setByteStringData(encoded);
            ports.copy(stream, output, (status) => {
              if (status === 0 && !closed) {
                input.close();
                close(false);
              } else close();
            });
          } catch {
            close();
          }
        },
      };
      input.asyncWait(callback, 0, 0, ports.thread);
    } catch {
      close();
    }
  }
  return {
    stop,
    get listening() {
      return !!listener;
    },
    get connections() {
      return connections.size;
    },
    start(port: number) {
      if (listener) return;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('INVALID_INPUT');
      const socket = ports.component('@mozilla.org/network/server-socket;1', 'nsIServerSocket');
      try {
        socket.init(port, true, 8);
        if (socket.port !== port) throw new Error('PORT_MISMATCH');
        socket.asyncListen({
          onSocketAccepted(_server: unknown, transport: any) {
            if (listener === socket) accept(transport);
            else transport.close(0);
          },
          onStopListening() {
            if (listener !== socket) return;
            listener = undefined;
            for (const close of [...connections]) close();
            ports.onStopped?.();
          },
        });
        listener = socket;
      } catch (error) {
        socket.close();
        throw error;
      }
    },
  };
}

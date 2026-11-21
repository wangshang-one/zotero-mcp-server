/** Explicit read-bridge transport, separate from the frozen 4KiB synthetic
 * probe. ZMP1 framing, 4KiB input, 256KiB output, 8 connections, absolute 11s
 * deadline; loopback only. Native ports contain no business data or logger. */
import { createController } from './gateway-core.sys.mjs';
export function createNativeReadSocket(ports: {
  component(contract: string, type: string): any;
  thread: unknown;
  asyncInput: unknown;
  handle(input: unknown, signal: AbortSignal): Promise<object>;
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
    try {
      const input = transport.openInputStream(0, 1024, 4).QueryInterface(ports.asyncInput);
      const output = transport.openOutputStream(0, 1024, 4),
        binary = ports.component('@mozilla.org/binaryinputstream;1', 'nsIBinaryInputStream');
      binary.setInputStream(input);
      const bytes: number[] = [];
      let length = -1;
      const callback = {
        async onInputStreamReady() {
          if (closed) return;
          try {
            const available = input.available();
            if (!available || available > 4104 - bytes.length) {
              close();
              return;
            }
            bytes.push(...binary.readByteArray(available));
            if (bytes.length >= 4 && [90, 77, 80, 49].some((byte, i) => bytes[i] !== byte)) {
              close();
              return;
            }
            if (bytes.length >= 8 && length < 0) {
              length = new DataView(new Uint8Array(bytes.slice(4, 8)).buffer).getUint32(0);
              if (length < 2 || length > 4096) {
                close();
                return;
              }
            }
            if (length >= 0 && bytes.length > length + 8) {
              close();
              return;
            }
            if (length < 0 || bytes.length < length + 8) {
              input.asyncWait(callback, 0, 0, ports.thread);
              return;
            }
            const request = JSON.parse(
              new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes.slice(8))),
            );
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
            const result = await ports.handle(request, cancellation.signal);
            if (closed) return;
            let body = new TextEncoder().encode(JSON.stringify(result));
            if (body.length > 256 * 1024) body = new TextEncoder().encode('{"error":"RESULT_TOO_LARGE"}');
            const frame = new Uint8Array(body.length + 8);
            frame.set([90, 77, 80, 49]);
            new DataView(frame.buffer).setUint32(4, body.length);
            frame.set(body, 8);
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

/** No application bytes, token, discovery scan or fallback port. Gecko enables
 * SO_REUSEADDR on Windows: preflight rejects an already-listening owner. This
 * is not an atomic OS lease against simultaneous/noncooperating binders. */
import { BridgeError } from './gateway-error.sys.mjs';
export function requireAvailableNativePort(
  ports: {
    connect(port: number): any;
    thread: unknown;
    asyncOutput: unknown;
    connectedStatus: number;
    refusedStatus: number;
    schedule(callback: () => void, ms: number): () => void;
  },
  port: number,
): Promise<void> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    return Promise.reject(new BridgeError('INVALID_INPUT'));
  return new Promise((resolve, reject) => {
    let transport: any,
      input: any,
      done = false,
      cancel = () => {},
      stage = 'CONNECT';
    const finish = (code?: string) => {
      if (done) return;
      done = true;
      cancel();
      try {
        input?.close();
        transport?.close(0);
      } catch {}
      if (code) reject(new BridgeError(code));
      else resolve();
    };
    cancel = ports.schedule(() => finish('PORT_CHECK_TIMEOUT'), 5000);
    try {
      transport = ports.connect(port);
      stage = 'SUBSCRIBE';
      transport.setEventSink(
        {
          onTransportStatus(_transport: unknown, status: number) {
            if (status === ports.connectedStatus) finish('BUSY');
          },
        },
        ports.thread,
      );
      // The unbuffered output stream starts connection establishment even with
      // no reads/writes pending. A zero-byte write checks its final status and
      // sends no application bytes; input closure-only waits can stay dormant.
      stage = 'OUTPUT';
      input = transport.openOutputStream(2, 0, 0).QueryInterface(ports.asyncOutput);
      stage = 'WAIT';
      input.asyncWait(
        {
          onOutputStreamReady() {
            try {
              input.write('', 0);
              finish('BUSY');
            } catch (error) {
              finish(
                (error as { result?: number })?.result === ports.refusedStatus
                  ? undefined
                  : 'PORT_CHECK_STATUS_FAILED',
              );
            }
          },
        },
        0,
        0,
        ports.thread,
      );
    } catch (error) {
      finish(
        (error as { result?: number })?.result === ports.refusedStatus
          ? undefined
          : 'PORT_CHECK_' + stage + '_FAILED',
      );
    }
  });
}

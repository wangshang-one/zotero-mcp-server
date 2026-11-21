import { BridgeError } from './gateway-error.sys.mjs';
import { TrackerReadGateway } from './tracker-read-gateway.sys.mjs';
import { LibraryReadGateway } from './library-read-gateway.sys.mjs';
export { BridgeError } from './gateway-error.sys.mjs';

export type GatewayRuntime = {
  now(): number;
  createId(): string;
  sha256(text: string): string;
  schedule(callback: () => void, milliseconds: number): () => void;
};
export type GatewayLimits = {
  timeoutMs?: number;
  maxActive?: number;
  maxClient?: number;
  maxProvider?: number;
  maxResultBytes?: number;
};
/** Shared budgets and cursor pool handed to each source gateway. */
export interface SourceGatewayHost {
  runtime: GatewayRuntime;
  limits: Required<GatewayLimits>;
  run<T>(
    client: string,
    source: string,
    token: object,
    signal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
    mapError: (error: unknown) => Error,
  ): Promise<T>;
  abort(client: string | undefined, token: object | undefined, code: string): void;
  reserve(client: string, id: string, expires: number, discard: () => void): void;
  release(id: string): void;
  expire(): void;
}

export function createController(): AbortController {
  return new AbortController();
}

type ActiveRead = { client: string; source: string; registration: object; controller: AbortController };

/** Shared local read scheduler. Grants come from trusted host controls, never
 * model arguments; each source keeps its own reviewed contract. */
export class Gateway {
  readonly trackerRead: TrackerReadGateway;
  readonly libraryRead: LibraryReadGateway;
  private activeReads = new Set<ActiveRead>();
  private cursorOwners = new Map<string, { client: string; expires: number; discard(): void }>();
  private closed = false;
  private limits: Required<GatewayLimits>;
  constructor(
    private readonly runtime: GatewayRuntime,
    limits: GatewayLimits = {},
    instanceId: () => string = () => {
      throw new BridgeError('PROVIDER_UNAVAILABLE');
    },
  ) {
    this.limits = {
      timeoutMs: 1000,
      maxActive: 8,
      maxClient: 4,
      maxProvider: 4,
      maxResultBytes: 2 * 1024 * 1024,
      ...limits,
    };
    if (Object.values(this.limits).some((value) => !Number.isSafeInteger(value) || value < 1))
      throw new BridgeError('INVALID_LIMITS');
    const trackerHost = {
      runtime,
      limits: this.limits,
      run: (client, source, token, signal, operation, mapError) =>
        this.read(client, source, token, signal, operation, mapError),
      abort: (client, token, code) => {
        for (const read of this.activeReads)
          if (
            read.source === 'citation-tracker' &&
            (client === undefined || read.client === client) &&
            (token === undefined || read.registration === token)
          )
            read.controller.abort(new BridgeError(code));
      },
      reserve: (client, id, expires, discard) => this.reserveCursor(client, id, expires, discard),
      release: (id) => this.releaseCursor(id),
      expire: () => this.expireCursors(),
    } satisfies SourceGatewayHost;
    this.trackerRead = new TrackerReadGateway(trackerHost);
    this.libraryRead = new LibraryReadGateway(
      {
        ...trackerHost,
        abort: (client, token, code) => {
          for (const read of this.activeReads)
            if (
              read.source === 'zotero-library' &&
              (client === undefined || read.client === client) &&
              (token === undefined || read.registration === token)
            )
              read.controller.abort(new BridgeError(code));
        },
      },
      instanceId,
    );
  }

  close(): void {
    this.closed = true;
    this.trackerRead.close();
    this.libraryRead.close();
    for (const id of this.cursorOwners.keys()) this.releaseCursor(id);
    for (const read of this.activeReads) read.controller.abort(new BridgeError('PROVIDER_UNAVAILABLE'));
  }

  /** Withdraw every source grant of one client and cancel its active reads.
   * The pairing authority then re-grants exactly its current bindings. */
  revokeClient(client: string): void {
    if (this.closed) throw new BridgeError('PROVIDER_UNAVAILABLE');
    // Abort the client's Tracker reads while their grant still exists, then delete
    // the grants: the order the retired records gateway imposed (parity until Z1).
    for (const read of this.activeReads) {
      if (read.source === 'citation-tracker' && read.client === client)
        read.controller.abort(new BridgeError('FORBIDDEN'));
    }
    this.trackerRead.revoke(client);
    this.libraryRead.revoke(client);
    for (const read of this.activeReads) {
      if (read.client === client) read.controller.abort(new BridgeError('FORBIDDEN'));
    }
  }

  private async read<T>(
    client: string,
    source: string,
    registration: object,
    signal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
    mapError?: (error: unknown) => Error,
  ): Promise<T> {
    if (signal.aborted) throw new BridgeError('CANCELLED');
    if (
      this.activeReads.size >= this.limits.maxActive ||
      [...this.activeReads].filter((read) => read.client === client).length >= this.limits.maxClient ||
      [...this.activeReads].filter((read) => read.source === source).length >= this.limits.maxProvider
    )
      throw new BridgeError('BUSY');
    const controller = new AbortController();
    const active = { client, source, registration, controller };
    const cancel = () => controller.abort(new BridgeError('CANCELLED'));
    signal.addEventListener('abort', cancel, { once: true });
    this.activeReads.add(active);
    const cancelDeadline = this.runtime.schedule(
      () => controller.abort(new BridgeError('TIMEOUT')),
      this.limits.timeoutMs,
    );
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const task = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw controller.signal.reason;
      return operation(controller.signal);
    });
    // An uncooperative provider may outlive the caller. Observe late failures and
    // retain its active entry until actual settlement; cancellation cannot kill JS.
    void task.then(
      () => this.activeReads.delete(active),
      () => this.activeReads.delete(active),
    );
    try {
      return await Promise.race([task, cancelled]);
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (mapError) throw mapError(error);
      throw new BridgeError('PROVIDER_FAILED');
    } finally {
      cancelDeadline();
      signal.removeEventListener('abort', cancel);
      controller.signal.removeEventListener('abort', onAbort);
    }
  }

  private releaseCursor(id: string): void {
    const owner = this.cursorOwners.get(id);
    this.cursorOwners.delete(id);
    owner?.discard();
  }
  private expireCursors(): void {
    for (const [id, owner] of this.cursorOwners)
      if (owner.expires <= this.runtime.now()) this.releaseCursor(id);
  }
  private reserveCursor(client: string, id: string, expires: number, discard: () => void): void {
    this.expireCursors();
    if (
      this.cursorOwners.has(id) ||
      this.cursorOwners.size >= 128 ||
      [...this.cursorOwners.values()].filter((owner) => owner.client === client).length >= 32
    )
      throw new BridgeError('CURSOR_LIMIT');
    this.cursorOwners.set(id, { client, expires, discard });
  }
}

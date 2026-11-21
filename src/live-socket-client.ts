import { LibraryReadSocketClient } from './library-read-socket-client.js';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { operationBatchSchema, operationListSchema } from './note-mcp.js';
import { OPERATIONS_CAPABILITY, type OperationRoute } from '../shared/operation-log.sys.mjs';
import { PairingError } from '../shared/pairing-error.sys.mjs';
import { IDENTIFIER_SOCKET_MS, identifierAddCount } from '../shared/item-identifier.sys.mjs';
export class LiveSocketClient extends LibraryReadSocketClient {
  async operation(token: string, operation: OperationRoute, fields: object, signal: AbortSignal) {
    try {
      const identity = await this.verifyLive(signal);
      if (!identity.capabilities.includes(OPERATIONS_CAPABILITY))
        throw new BridgeError('UNSUPPORTED_CAPABILITY');
      const identifierPrepare =
        operation === 'operation.prepare' && identifierAddCount((fields as { items?: unknown }).items) > 0;
      return operation === 'operation.list'
        ? await this.call(operation, { ...fields, token }, operationListSchema, signal)
        : await this.call(
            operation,
            {
              ...fields,
              token,
              ...(identifierPrepare ? { deadline: Date.now() + IDENTIFIER_SOCKET_MS } : {}),
            },
            operationBatchSchema,
            signal,
            identifierPrepare ? IDENTIFIER_SOCKET_MS : undefined,
          );
    } catch (error) {
      if (error instanceof PairingError) throw new BridgeError(error.code);
      throw error;
    }
  }
  constructor(
    port: number,
    private readonly liveBinding: { instanceId: string; bridgeVersion: 1 },
    signal?: AbortSignal,
  ) {
    super(port, liveBinding, signal);
  }
  private verifyLive(signal: AbortSignal) {
    return this.verify(this.liveBinding.instanceId, signal);
  }
}

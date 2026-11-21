import { LibraryReadSocketClient } from './library-read-socket-client.js';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { noteOperationSchema } from './note-mcp.js';
import { PairingError } from '../shared/pairing-error.sys.mjs';
export class LiveSocketClient extends LibraryReadSocketClient {
  async note(
    token: string,
    operation: 'note.prepare' | 'note.execute' | 'note.status',
    fields: object,
    signal: AbortSignal,
  ) {
    try {
      const identity = await this.verifyLive(signal);
      if (!identity.capabilities.includes('library.notes.mutate.v1'))
        throw new BridgeError('UNSUPPORTED_CAPABILITY');
      return await this.call(operation, { ...fields, token }, noteOperationSchema, signal);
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

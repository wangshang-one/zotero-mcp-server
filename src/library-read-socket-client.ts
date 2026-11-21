import { PairingSocketClient } from './pairing-socket-client.js';
import { PairingError } from '../shared/pairing-error.sys.mjs';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { validateLibraryQuery, type LibraryQuery } from '../shared/library-read-contract.sys.mjs';
import { validateTrackerReadQuery, type TrackerReadQuery } from '../shared/tracker-read-contract.sys.mjs';
import { decodeLibraryResult, libraryOutputSchema, type LibraryMCPReader } from './library-read-mcp.js';
import {
  decodeTrackerReadResult,
  trackerReadOutputSchema,
  type TrackerReadMCPReader,
} from './tracker-read-mcp.js';
export class LibraryReadSocketClient extends PairingSocketClient {
  constructor(
    port: number,
    private readonly readBinding: { instanceId: string; bridgeVersion: 4 },
    signal?: AbortSignal,
  ) {
    super(port, readBinding, signal);
  }
  async readLibrary(token: string, input: LibraryQuery, signal: AbortSignal) {
    const query = validateLibraryQuery(input);
    await this.verify(this.readBinding.instanceId, signal);
    return decodeLibraryResult(
      await this.call('library.read', { token, query }, libraryOutputSchema, signal),
      query,
      this.readBinding.instanceId,
    );
  }
  async readTracker(token: string, input: TrackerReadQuery, signal: AbortSignal) {
    const query = validateTrackerReadQuery(input);
    await this.verify(this.readBinding.instanceId, signal);
    return decodeTrackerReadResult(
      await this.call('tracker.read', { token, query }, trackerReadOutputSchema, signal),
      query,
    );
  }
}
function map(error: unknown): never {
  if (error instanceof PairingError) throw new BridgeError(error.code);
  throw error;
}
export function librarySocketReader(client: LibraryReadSocketClient, token: string): LibraryMCPReader {
  return {
    async read(query, signal) {
      try {
        return await client.readLibrary(token, query, signal);
      } catch (error) {
        return map(error);
      }
    },
  };
}
export function trackerLibrarySocketReader(
  client: LibraryReadSocketClient,
  token: string,
): TrackerReadMCPReader {
  return {
    async read(query, signal) {
      try {
        return await client.readTracker(token, query, signal);
      } catch (error) {
        return map(error);
      }
    },
  };
}

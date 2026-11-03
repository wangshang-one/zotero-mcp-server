import { z } from 'zod';
import { PairingSocketClient } from './pairing-socket-client.js';
import { PairingError } from '../shared/pairing-error.sys.mjs';
import { BridgeError } from '../shared/gateway-error.sys.mjs';
import { checkTrackerReadBridgeIdentity, remoteErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { validateTrackerReadQuery, type TrackerReadQuery } from '../shared/tracker-read-contract.sys.mjs';
import { decodeTrackerReadResult, trackerReadOutputSchema, type TrackerReadMCPReader } from './tracker-read-mcp.js';
export class TrackerReadSocketClient extends PairingSocketClient {
  constructor(port: number, private readonly readBinding: { instanceId: string; bridgeVersion: 3 }, signal?: AbortSignal) { super(port, readBinding, signal); }
  protected override peerError(value: unknown) { return remoteErrorCode(value, true); }
  override async verify(instanceId: string, signal?: AbortSignal) {
    const result = checkTrackerReadBridgeIdentity(await this.call('bridge.hello', { instanceId, bridgeVersion: 3 }, z.unknown(), signal), instanceId);
    if ('error' in result) throw new PairingError(result.error); return result.identity;
  }
  async readTracker(token: string, input: TrackerReadQuery, signal: AbortSignal) {
    const query = validateTrackerReadQuery(input);
    await this.verify(this.readBinding.instanceId, signal);
    return decodeTrackerReadResult(await this.call('tracker.read', { token, query }, trackerReadOutputSchema, signal), query);
  }
}
export function trackerReadSocketReader(client: TrackerReadSocketClient, token: string): TrackerReadMCPReader {
  return { async read(query, signal) { try { return await client.readTracker(token, query, signal); }
    catch (error) { if (error instanceof PairingError) throw new BridgeError(error.code); throw error; } } };
}

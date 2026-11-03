import { z } from 'zod';
import { PairingSocketClient } from './pairing-socket-client.js';
import { PairingError } from '../shared/pairing-error.sys.mjs';
import { checkTrackerBridgeIdentity, remoteErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';
import { trackerMCPOutputSchema } from './tracker-mcp.js';
import type { TrackerMCPReader } from './tracker-mcp.js';
import { BridgeError } from '../shared/gateway-error.sys.mjs';

/** Explicit generated-data protocol 2/3 client, absent from the default CLI. */
export class TrackerPairingSocketClient extends PairingSocketClient {
  constructor(port: number, private readonly trackerBinding: { instanceId: string; bridgeVersion: 2 }, signal?: AbortSignal) {
    super(port, trackerBinding, signal);
  }
  protected override peerError(response: unknown) { return remoteErrorCode(response, true); }
  override async verify(instanceId: string, signal?: AbortSignal) {
    const checked = checkTrackerBridgeIdentity(await this.call('bridge.hello', { instanceId, bridgeVersion: 2 }, z.unknown(), signal), instanceId);
    if ('error' in checked) throw new PairingError(checked.error);
    return checked.identity;
  }
  async readRecords(token: string, signal: AbortSignal, limit = 50, cursor?: string) {
    // Negotiate before putting a token in the business request, on every read.
    await this.verify(this.trackerBinding.instanceId, signal);
    const page = await this.call('tracker.records', { token, limit, ...(cursor === undefined ? {} : { cursor }) }, trackerMCPOutputSchema, signal);
    try { return validateTrackerPage(page, limit); } catch { throw new PairingError('INVALID_RESPONSE'); }
  }
}
export function trackerSocketReader(client: TrackerPairingSocketClient, token: string): TrackerMCPReader {
  return { async read(signal, limit, cursor) {
    try { return await client.readRecords(token, signal, limit, cursor); }
    catch (error) { if (error instanceof PairingError) throw new BridgeError(error.code); throw error; }
  } };
}

import type { ClientCredentials, ClientProfile } from './pairing-client.js';
import { PairingClientError, validateClientProfile, assertProfileProtocol } from './pairing-client.js';
import type { ConnectionConfig } from './profile-workspace.js';
import { PairingSocketClient } from './pairing-socket-client.js';
import { TrackerPairingSocketClient, trackerSocketReader } from './tracker-pairing-socket-client.js';

export function boundTransport(config: ConnectionConfig, signal?: AbortSignal) {
  return config.schemaVersion === 2 ? new TrackerPairingSocketClient(config.port, { instanceId: config.instanceId, bridgeVersion: 2 }, signal) :
    new PairingSocketClient(config.port, { instanceId: config.instanceId, bridgeVersion: 1 }, signal);
}
/** Checks compatibility before accessing the OS store. Never activates a pending key. */
export async function openProfileSession(config: ConnectionConfig, value: unknown, credentials: ClientCredentials) {
  if (value === undefined) throw new PairingClientError('PROFILE_MISSING');
  const profile = validateClientProfile(value);
  if (profile.instanceId !== config.instanceId) throw new PairingClientError('INSTANCE_MISMATCH');
  assertProfileProtocol(profile, config.schemaVersion === 2 ? 'tracker-generated-v3' : 'legacy-v2');
  if (profile.state !== 'active') throw new PairingClientError('NOT_ACTIVE');
  const transport = boundTransport(config); await transport.verify(config.instanceId);
  const token = await credentials.get(profile.credentialRef);
  if (!token) throw new PairingClientError('CREDENTIAL_MISSING');
  const status = await transport.ownStatus(token); verifyStatus(status, profile, config);
  if (status.state !== 'active') throw new PairingClientError('NOT_ACTIVE');
  return {
    ...(transport instanceof TrackerPairingSocketClient ? { tracker: trackerSocketReader(transport, token) } : {}),
    async read(source: 'synthetic.alpha' | 'synthetic.beta', signal: AbortSignal, limit = 50, cursor?: string) {
      await transport.verify(config.instanceId, signal);
      return transport.read(token, source, signal, limit, cursor);
    }
  };
}
function verifyStatus(status: { instanceId: string; clientId: string }, profile: ClientProfile, config: ConnectionConfig) {
  if (status.instanceId !== config.instanceId || status.clientId !== profile.clientId) throw new PairingClientError('INSTANCE_MISMATCH');
}

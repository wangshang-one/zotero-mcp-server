import { createHash } from 'node:crypto';
import { PairingClientError, validateClientProfile, type ClientCredentials, type ClientProfileStore } from './pairing-client.js';
import { validateConnection, type ConnectionConfig } from './profile-workspace.js';
import type { RepairTransport } from './client-repair.js';
import { checkTrackerBridgeIdentity } from '../shared/bridge-protocol.sys.mjs';
export interface UpgradeConnectionStore {
  load(): Promise<unknown>;
  connectionRevision(): Promise<string>;
  upgradeConnection(expected: ConnectionConfig, next: ConnectionConfig, expectedHash: string): Promise<void>;
}
/** Trusted local preview/apply. Old tokens are never sent to the new endpoint. */
export async function upgradeClientConnection(targetValue: unknown, namespace: string, transport: Pick<RepairTransport, 'verify'>,
  credentials: ClientCredentials, profiles: ClientProfileStore, connections: UpgradeConnectionStore, expectedPlanId?: string) {
  if (!/^zotero-mcp-synthetic-f4e9ddf1-[a-f0-9]{32}$/.test(namespace) ||
      (expectedPlanId !== undefined && !/^[a-f0-9]{64}$/.test(expectedPlanId))) throw new PairingClientError('INVALID_CONNECTION_UPGRADE');
  const target = validateConnection(targetValue), source = validateConnection(await connections.load());
  if (target.schemaVersion !== 2) throw new PairingClientError('INVALID_CONNECTION_UPGRADE');
  if (source.schemaVersion === 2) throw new PairingClientError('CONNECTION_UPGRADE_NOT_NEEDED');
  if (source.instanceId !== target.instanceId) throw new PairingClientError('INSTANCE_MISMATCH');
  const profile = validateClientProfile(await profiles.load());
  if (profile.instanceId !== source.instanceId || profile.schemaVersion !== 1) throw new PairingClientError('INVALID_PROFILE');
  const revision = await connections.connectionRevision();
  const verify = async () => {
    const checked = checkTrackerBridgeIdentity(await transport.verify(target.instanceId), target.instanceId);
    if ('error' in checked) throw new PairingClientError(checked.error);
  };
  await verify();
  const token = await credentials.get(profile.credentialRef);
  if (token !== undefined && !/^[a-f0-9]{64}$/.test(token)) throw new PairingClientError('CLIENT_STORAGE_UNAVAILABLE');
  const summary = { action: 'upgrade-generated-client' as const, synthetic: true as const, instanceId: source.instanceId, clientId: profile.clientId,
    sourceConnectionSchema: 1, targetConnectionSchema: 2, bridgeVersion: 2, providerContractVersion: 3,
    credentialTarget: `${namespace}:${profile.credentialRef}`, previousState: profile.state, nextState: 'invalid' as const,
    requiresFreshApproval: true as const, remoteAuthorizationChanged: false as const };
  const planId = createHash('sha256').update(JSON.stringify({ version: 1, source, target, revision, profile, namespace, token: token ?? null })).digest('hex');
  if (expectedPlanId === undefined) return { ...summary, planId, applied: false };
  if (expectedPlanId !== planId) throw new PairingClientError('CONNECTION_UPGRADE_STALE');
  await verify();
  if (JSON.stringify(validateClientProfile(await profiles.load())) !== JSON.stringify(profile) || await connections.connectionRevision() !== revision ||
      JSON.stringify(validateConnection(await connections.load())) !== JSON.stringify(source) || await credentials.get(profile.credentialRef) !== token)
    throw new PairingClientError('CONNECTION_UPGRADE_STALE');
  try { await profiles.save({ ...profile, state: 'invalid' }); }
  catch { throw new PairingClientError('UPGRADE_COMMIT_UNCERTAIN'); }
  try {
    if (await credentials.get(profile.credentialRef) !== token) throw new Error();
    if (token !== undefined) await credentials.remove(profile.credentialRef);
    if (await credentials.get(profile.credentialRef) !== undefined) throw new Error();
  } catch { throw new PairingClientError('CLIENT_CLEANUP_REQUIRED'); }
  try { await connections.upgradeConnection(source, target, revision); }
  catch { throw new PairingClientError('CONNECTION_UPGRADE_UNCERTAIN'); }
  return { ...summary, planId, applied: true };
}

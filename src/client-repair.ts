import { createHash } from 'node:crypto';
import { PairingError } from '../shared/pairing-core.sys.mjs';
import { PairingClientError, validateClientProfile, assertProfileProtocol, type ClientCredentials, type ClientProfileStore } from './pairing-client.js';
import { validateConnection, type ConnectionConfig } from './profile-workspace.js';

export interface RepairTransport {
  verify(instanceId: string): Promise<unknown>;
  ownStatus(token: string): Promise<unknown>;
}
/** Trusted local setup only. The caller holds both profile and connection leases. */
export async function repairRejectedClient(configValue: ConnectionConfig, namespace: string, transport: RepairTransport,
  credentials: ClientCredentials, profiles: ClientProfileStore, expectedPlanId?: string) {
  if (!/^zotero-mcp-synthetic-f4e9ddf1-[a-f0-9]{32}$/.test(namespace) ||
      (expectedPlanId !== undefined && !/^[a-f0-9]{64}$/.test(expectedPlanId))) throw new PairingClientError('INVALID_REPAIR');
  const config = validateConnection(configValue);
  const loaded = await profiles.load();
  if (loaded === undefined) throw new PairingClientError('PROFILE_MISSING');
  const profile = validateClientProfile(loaded);
  if (profile.instanceId !== config.instanceId) throw new PairingClientError('INSTANCE_MISMATCH');
  if (profile.state === 'invalid') throw new PairingClientError('REPAIR_NOT_NEEDED');
  assertProfileProtocol(profile, config.schemaVersion === 2 ? 'tracker-generated-v3' : 'legacy-v2');
  // Verify compatibility before reading a credential, including during preview.
  await transport.verify(config.instanceId);
  const token = await credentials.get(profile.credentialRef);
  if (token === undefined) throw new PairingClientError('REPAIR_NOT_NEEDED');
  if (!/^[a-f0-9]{64}$/.test(token)) throw new PairingClientError('CLIENT_STORAGE_UNAVAILABLE');
  try { await transport.ownStatus(token); }
  catch (error) {
    if (!(error instanceof PairingError && error.code === 'UNAUTHENTICATED')) throw new PairingClientError('REPAIR_UNCERTAIN');
    // A rejected token is not proof of maintenance or remote revocation. Only
    // an explicit apply permits discarding this local connection credential.
    await transport.verify(config.instanceId);
    const current = validateClientProfile(await profiles.load());
    if (JSON.stringify(current) !== JSON.stringify(profile) || await credentials.get(profile.credentialRef) !== token) throw new PairingClientError('REPAIR_STALE');
    const summary = { action: 'discard-rejected-client' as const, synthetic: true as const,
      instanceId: profile.instanceId, clientId: profile.clientId, credentialTarget: `${namespace}:${profile.credentialRef}`,
      previousState: profile.state, nextState: 'invalid' as const, requiresFreshApproval: true as const, remoteAuthorizationChanged: false as const };
    // Bind the confirmation to the exact credential without exposing it or its
    // digest. The plan is not a reusable authentication or remote capability.
    const planId = createHash('sha256').update(JSON.stringify({ version: 1, config, profile, namespace, token })).digest('hex');
    if (expectedPlanId === undefined) return { ...summary, planId, applied: false };
    if (expectedPlanId !== planId) throw new PairingClientError('REPAIR_STALE');
    // Durable local invalidation precedes deletion. A lost save reply never
    // triggers deletion here; recover can retry only if invalid was committed.
    try { await profiles.save({ ...profile, state: 'invalid' }); }
    catch { throw new PairingClientError('REPAIR_COMMIT_UNCERTAIN'); }
    try {
      await credentials.remove(profile.credentialRef);
      if (await credentials.get(profile.credentialRef) !== undefined) throw new Error();
    } catch { throw new PairingClientError('CLIENT_CLEANUP_REQUIRED'); }
    return { ...summary, planId, applied: true };
  }
  throw new PairingClientError('REPAIR_NOT_ALLOWED');
}

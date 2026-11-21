import { z } from 'zod';
import type { Claim, OwnStatus } from '../shared/pairing-core.sys.mjs';

const uuid = z.string().uuid();
const profileFields = {
  instanceId: uuid,
  clientId: uuid,
  credentialRef: z.string().regex(/^c-[a-f0-9]{32}$/),
  state: z.enum(['pending', 'active', 'invalid']),
};
const profileSchema = z.discriminatedUnion('schemaVersion', [
  z.object({ schemaVersion: z.literal(1), ...profileFields }).strict(),
  z
    .object({ schemaVersion: z.literal(2), ...profileFields, protocol: z.literal('tracker-generated-v3') })
    .strict(),
  z
    .object({ schemaVersion: z.literal(3), ...profileFields, protocol: z.literal('library-read-v5') })
    .strict(),
]);
export type ClientProfile = z.infer<typeof profileSchema>;
export type ClientProtocol = 'legacy-v2' | 'tracker-generated-v3' | 'library-read-v5';
export function assertProfileProtocol(profile: ClientProfile, protocol: ClientProtocol): void {
  if (
    profile.schemaVersion !==
    (protocol === 'library-read-v5' ? 3 : protocol === 'tracker-generated-v3' ? 2 : 1)
  )
    throw new PairingClientError('PROFILE_PROTOCOL_MISMATCH');
}
export function validateClientProfile(value: unknown): ClientProfile {
  const profile = profileSchema.parse(value);
  if (profile.credentialRef !== `c-${profile.clientId.replace(/-/g, '')}`)
    throw new PairingClientError('INVALID_PROFILE');
  return profile;
}
export interface ClientProfileStore {
  load(): Promise<unknown>;
  save(profile: ClientProfile): Promise<void>;
  resetInvalid(expected: ClientProfile): Promise<void>;
}
export interface ClientCredentials {
  put(reference: string, value: string): Promise<void>;
  get(reference: string): Promise<string | undefined>;
  remove(reference: string): Promise<boolean>;
}
export interface PairingTransport {
  claim(sessionId: string, sessionSecret: string): Promise<Claim>;
  activate(token: string): Promise<OwnStatus>;
  ownStatus(token: string): OwnStatus | Promise<OwnStatus>;
  cancel(sessionId: string, sessionSecret: string): Promise<void>;
}
export class PairingClientError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
const statusSchema = z
  .object({ instanceId: uuid, clientId: uuid, state: z.enum(['pending', 'active', 'invalid', 'revoked']) })
  .strict();

/** Setup coordinator for explicitly bound protocols. It cannot approve its own pairing request. */
export class PairingClient {
  private busy = false;
  constructor(
    private readonly instanceId: string,
    private readonly transport: PairingTransport,
    private readonly credentials: ClientCredentials,
    private readonly profiles: ClientProfileStore,
    private readonly protocol: ClientProtocol = 'legacy-v2',
  ) {}
  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy) throw new PairingClientError('CLIENT_BUSY');
    this.busy = true;
    try {
      return await action();
    } finally {
      this.busy = false;
    }
  }
  private status(value: unknown, profile: ClientProfile) {
    const status = statusSchema.parse(value);
    if (status.instanceId !== this.instanceId || status.clientId !== profile.clientId)
      throw new PairingClientError('INVALID_PROFILE');
    return status;
  }
  private async cleanup(profile: ClientProfile, removeCredential: boolean) {
    let failed = false;
    if (removeCredential)
      try {
        await this.credentials.remove(profile.credentialRef);
        if ((await this.credentials.get(profile.credentialRef)) !== undefined) failed = true;
      } catch {
        failed = true;
      }
    try {
      await this.profiles.save({ ...profile, state: 'invalid' });
    } catch {
      failed = true;
    }
    if (failed) throw new PairingClientError('CLIENT_CLEANUP_REQUIRED');
  }
  complete(session: { sessionId: string; sessionSecret: string; clientId: string }): Promise<ClientProfile> {
    return this.exclusive(async () => {
      // The request response also has a visual code and expiry. Only this
      // proof/binding projection is consumed; the code is never authentication.
      try {
        z.object({ sessionId: uuid, sessionSecret: z.string().regex(/^[a-f0-9]{64}$/), clientId: uuid })
          .strict()
          .parse({
            sessionId: session.sessionId,
            sessionSecret: session.sessionSecret,
            clientId: session.clientId,
          });
      } catch {
        throw new PairingClientError('INVALID_INPUT');
      }
      try {
        if ((await this.profiles.load()) !== undefined) throw new PairingClientError('PROFILE_EXISTS');
      } catch (error) {
        if (error instanceof PairingClientError) throw error;
        throw new PairingClientError('CLIENT_STORAGE_UNAVAILABLE');
      }
      let claim: Claim;
      try {
        claim = z
          .object({
            instanceId: z.literal(this.instanceId),
            clientId: z.literal(session.clientId),
            token: z.string().regex(/^[a-f0-9]{64}$/),
            expiresAt: z.number().int().nonnegative(),
          })
          .strict()
          .parse(await this.transport.claim(session.sessionId, session.sessionSecret));
      } catch {
        // Delivery loss cannot be repaired by asking for the raw token again.
        try {
          await this.transport.cancel(session.sessionId, session.sessionSecret);
        } catch {
          /* Pending expires server-side. */
        }
        throw new PairingClientError('PAIRING_RESTART_REQUIRED');
      }
      const profile = validateClientProfile({
        ...(this.protocol !== 'legacy-v2'
          ? { schemaVersion: this.protocol === 'library-read-v5' ? 3 : 2, protocol: this.protocol }
          : { schemaVersion: 1 }),
        instanceId: this.instanceId,
        clientId: claim.clientId,
        credentialRef: `c-${claim.clientId.replace(/-/g, '')}`,
        state: 'pending',
      });
      let owned = false;
      try {
        if ((await this.credentials.get(profile.credentialRef)) !== undefined)
          throw new Error('Credential reference already exists');
        owned = true;
        await this.credentials.put(profile.credentialRef, claim.token);
        if ((await this.credentials.get(profile.credentialRef)) !== claim.token)
          throw new Error('Readback mismatch');
        await this.profiles.save(profile);
      } catch {
        try {
          await this.transport.cancel(session.sessionId, session.sessionSecret);
        } catch {
          /* No activation was attempted. */
        }
        if (owned) await this.cleanup(profile, true);
        throw new PairingClientError('CLIENT_SETUP_FAILED');
      }
      try {
        if (this.status(await this.transport.activate(claim.token), profile).state !== 'active')
          throw new Error('Not active');
        const active = { ...profile, state: 'active' as const };
        await this.profiles.save(active);
        return active;
      } catch {
        // Activation may already be committed. Keep the credential and pending
        // profile; status recovery decides whether it is safe to remove them.
        throw new PairingClientError('ACTIVATION_UNCERTAIN');
      }
    });
  }
  recover(): Promise<ClientProfile> {
    return this.exclusive(async () => {
      let profile: ClientProfile;
      try {
        const loaded = await this.profiles.load();
        if (loaded === undefined) throw new PairingClientError('PROFILE_MISSING');
        profile = validateClientProfile(loaded);
        if (profile.instanceId !== this.instanceId) throw new PairingClientError('INVALID_PROFILE');
      } catch (error) {
        if (error instanceof PairingClientError) throw error;
        throw new PairingClientError('INVALID_PROFILE');
      }
      if (profile.state === 'invalid') {
        await this.cleanup(profile, true);
        throw new PairingClientError('PAIRING_RESTART_REQUIRED');
      }
      assertProfileProtocol(profile, this.protocol);
      let token: string | undefined;
      try {
        token = await this.credentials.get(profile.credentialRef);
      } catch {
        throw new PairingClientError('CLIENT_STORAGE_UNAVAILABLE');
      }
      if (token === undefined) {
        await this.cleanup(profile, false);
        throw new PairingClientError('PAIRING_RESTART_REQUIRED');
      }
      let status: OwnStatus;
      try {
        status = this.status(await this.transport.ownStatus(token), profile);
      } catch {
        throw new PairingClientError('ACTIVATION_UNCERTAIN');
      }
      if (status.state === 'invalid' || status.state === 'revoked') {
        await this.cleanup(profile, true);
        throw new PairingClientError('PAIRING_RESTART_REQUIRED');
      }
      try {
        if (
          status.state === 'pending' &&
          this.status(await this.transport.activate(token), profile).state !== 'active'
        )
          throw new Error('Not active');
        const active = { ...profile, state: 'active' as const };
        await this.profiles.save(active);
        return active;
      } catch {
        throw new PairingClientError('ACTIVATION_UNCERTAIN');
      }
    });
  }
  /** Explicit trusted setup action after invalid/revoked recovery, not an MCP tool. */
  resetInvalid(): Promise<void> {
    return this.exclusive(async () => {
      let profile: ClientProfile;
      try {
        profile = validateClientProfile(await this.profiles.load());
        if (profile.instanceId !== this.instanceId || profile.state !== 'invalid')
          throw new PairingClientError('INVALID_PROFILE');
      } catch {
        throw new PairingClientError('INVALID_PROFILE');
      }
      try {
        if ((await this.credentials.get(profile.credentialRef)) !== undefined)
          throw new PairingClientError('CLIENT_CLEANUP_REQUIRED');
        await this.profiles.resetInvalid(profile);
      } catch (error) {
        if (error instanceof PairingClientError) throw error;
        throw new PairingClientError('CLIENT_STORAGE_UNAVAILABLE');
      }
    });
  }
}

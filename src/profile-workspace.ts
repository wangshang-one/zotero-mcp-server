import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { readFile, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PairingFileStore } from './pairing-file-store.js';
import { PairingClientError, validateClientProfile } from './pairing-client.js';
import { WindowsCredentialProbeStore } from './credential-store.js';
import { assertSyntheticStateRoot, syntheticCredentialNamespace, type SyntheticStateRoot } from './synthetic-state.js';

const legacyConnectionSchema = z.object({ schemaVersion: z.literal(1), syntheticOnly: z.literal(true), instanceId: z.string().uuid(),
  host: z.literal('127.0.0.1'), port: z.number().int().min(1024).max(65535), bridgeVersion: z.literal(1) }).strict();
const trackerConnectionSchema = z.object({ schemaVersion: z.literal(2), syntheticOnly: z.literal(true), instanceId: z.string().uuid(),
  host: z.literal('127.0.0.1'), port: z.number().int().min(1024).max(65535), bridgeVersion: z.literal(2),
  providerContractVersion: z.literal(3), protocol: z.literal('tracker-generated-v3') }).strict();
const connectionSchema = z.discriminatedUnion('schemaVersion', [legacyConnectionSchema, trackerConnectionSchema]);
export type ConnectionConfig = z.infer<typeof connectionSchema>;
export type TrackerConnectionConfig = z.infer<typeof trackerConnectionSchema>;
export function validateConnection(value: unknown): ConnectionConfig { return connectionSchema.parse(value); }
export function profileWorkspace(id: string, state?: SyntheticStateRoot) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new PairingClientError('INVALID_PROFILE_ID');
  if (state) assertSyntheticStateRoot(state);
  const directory = state ? join(state.root, 'pairing-' + id) : fileURLToPath(new URL(`../../.artifacts/pairing-${id}/`, import.meta.url));
  const profiles = new PairingFileStore(directory, 'profile', validateClientProfile, state);
  const connections = new PairingFileStore(directory, 'connection', validateConnection, state);
  const namespace = syntheticCredentialNamespace(id, state);
  return { directory, namespace, profiles, connections, credentials: new WindowsCredentialProbeStore(namespace),
    async close() { await profiles.close(); await connections.close(); } };
}
/** Called while the profile lease is held, before any possible raw-key write. */
export async function recordOwnedTarget(directory: string, instanceId: string, reference: string) {
  const schema = z.object({ instanceId: z.literal(instanceId), references: z.array(z.string().regex(/^c-[a-f0-9]{32}$/)).max(64) }).strict();
  let references: string[] = [];
  const path = join(directory, 'owned-targets.json');
  try {
    const text = await readFile(path, 'utf8'); if (Buffer.byteLength(text) > 8192) throw new Error('Invalid ownership');
    references = schema.parse(JSON.parse(text)).references;
  } catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw new PairingClientError('CLIENT_STORAGE_UNAVAILABLE'); }
  const data = JSON.stringify(schema.parse({ instanceId, references: [...new Set([...references, reference])] }));
  const temporary = path + '.tmp-' + randomUUID(), file = await open(temporary, 'wx', 0o600);
  try { await file.writeFile(data); await file.sync(); await file.close(); await rename(temporary, path); }
  finally { await file.close().catch(() => {}); await unlink(temporary).catch(() => {}); }
}

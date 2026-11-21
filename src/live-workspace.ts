/** Explicit user-selected local state. */
import { mkdir, lstat, open, rename, rmdir, unlink } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { join, resolve, parse, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { FileCredentialStore } from './credential-store.js';
import { validateClientProfile, PairingClientError, type ClientProfile } from './pairing-client.js';
export const liveConnectionSchema = z
  .object({
    schemaVersion: z.literal(1),
    protocol: z.literal('zotero-mcp-v1'),
    instanceId: z.string().uuid(),
    host: z.literal('127.0.0.1'),
    port: z.number().int().min(1024).max(65535),
  })
  .strict();
export type LiveConnection = z.infer<typeof liveConnectionSchema>;
export async function liveWorkspace(root: string, id: string) {
  if (!/^[a-f0-9]{32}$/.test(id) || !root || resolve(root) !== root || root === parse(root).root)
    throw new PairingClientError('INVALID_CONFIGURATION');
  const installation = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, '');
  if (
    root.toLowerCase() === installation.toLowerCase() ||
    root.toLowerCase().startsWith(installation.toLowerCase() + sep)
  )
    throw new PairingClientError('INVALID_CONFIGURATION');
  // Refuse symlinks/junctions in the chosen path, including existing ancestors.
  let current = parse(root).root;
  for (const segment of root.slice(current.length).split(/[\\/]/).filter(Boolean)) {
    current = join(current, segment);
    await mkdir(current, { recursive: true });
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new PairingClientError('INVALID_CONFIGURATION');
  }
  const directory = join(root, 'client-' + id);
  const pipe =
    '\\\\.\\pipe\\zotero-mcp-server-wangshang-one-' +
    createHash('sha256').update(directory.toLowerCase()).digest('hex');
  const lease: Server = createServer((socket) => socket.destroy());
  await new Promise<void>((done, fail) => {
    lease.once('error', () => fail(new PairingClientError('STATE_STORE_BUSY')));
    lease.listen({ path: pipe, exclusive: true }, done);
  });
  lease.unref();
  let closed = false,
    faulted = false;
  lease.on('error', () => {
    faulted = true;
  });
  const guard = () => {
    if (closed || faulted) throw new PairingClientError('STATE_STORE_UNAVAILABLE');
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise<void>((done) => lease.close(() => done()));
  };
  const credentials = new FileCredentialStore(directory);
  let created = false;
  try {
    created = await mkdir(directory).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
        return false;
      },
    );
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new PairingClientError('INVALID_CONFIGURATION');
    await credentials.prepareDirectory(created);
  } catch (error) {
    if (created) await rmdir(directory).catch(() => {});
    await close();
    throw error;
  }
  function store<T>(name: string, validate: (value: unknown) => T) {
    const path = join(directory, name + '.json');
    const load = async (): Promise<T | undefined> => {
      guard();
      let file;
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 8192) throw new Error();
        file = await open(path, 'r');
        const buffer = Buffer.alloc(8193);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead > 8192) throw new Error();
        return validate(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        if (error instanceof PairingClientError) throw error;
        throw new PairingClientError('INVALID_STATE_STORE');
      } finally {
        await file?.close();
      }
    };
    return {
      load,
      async save(value: T) {
        guard();
        await load();
        const bytes = Buffer.from(JSON.stringify(validate(value)));
        if (bytes.length > 8192) throw new PairingClientError('INVALID_STATE_STORE');
        const temporary = path + '.tmp-' + randomUUID(),
          file = await open(temporary, 'wx', 0o600);
        try {
          await file.writeFile(bytes);
          await file.sync();
          await file.close();
          await rename(temporary, path);
          if (JSON.stringify(await load()) !== JSON.stringify(value)) throw new Error();
        } catch {
          faulted = true;
          throw new PairingClientError('STATE_STORE_UNAVAILABLE');
        } finally {
          await file.close();
          await unlink(temporary).catch(() => {});
        }
      },
      async resetInvalid(expected: ClientProfile) {
        const value = await load();
        if (
          name !== 'profile' ||
          expected.state !== 'invalid' ||
          JSON.stringify(value) !== JSON.stringify(expected)
        )
          throw new PairingClientError('INVALID_PROFILE');
        await rename(path, path + '.invalid-' + randomUUID());
      },
    };
  }
  return {
    directory,
    profiles: store('profile', validateClientProfile),
    connections: store('connection', (value) => {
      if (
        value &&
        typeof value === 'object' &&
        'schemaVersion' in value &&
        (value.schemaVersion !== 1 || !('protocol' in value) || value.protocol !== 'zotero-mcp-v1')
      )
        throw new PairingClientError('RE_PAIR_REQUIRED');
      return liveConnectionSchema.parse(value);
    }),
    credentials,
    close,
  };
}

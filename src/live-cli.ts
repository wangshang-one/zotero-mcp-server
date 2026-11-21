import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { liveWorkspace, liveConnectionSchema } from './live-workspace.js';
import { PairingClient, PairingClientError } from './pairing-client.js';
import { CredentialStoreError } from './credential-store.js';
import {
  LibraryReadSocketClient,
  librarySocketReader,
  trackerLibrarySocketReader,
} from './library-read-socket-client.js';
import { createLibraryReadServer } from './library-read-mcp.js';
import { supportedNodeVersion } from './runtime.js';
import { publicErrorCode } from '../shared/bridge-protocol.sys.mjs';
import { LiveSocketClient } from './live-socket-client.js';
import { registerOperationTools } from './note-mcp.js';
const output = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
export function liveArguments(args: string[]) {
  const [command, ...rest] = args;
  if (!['pair', 'serve', 'doctor', 'config', 'recover', 'forget'].includes(command ?? '') || rest.length % 2)
    throw new PairingClientError('CLI_USAGE');
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]!,
      value = rest[i + 1]!;
    if (
      ![
        '--profile',
        '--state-root',
        ...(command === 'pair' ? ['--instance', '--port', '--name'] : []),
      ].includes(key) ||
      key in flags ||
      !value ||
      value.startsWith('--')
    )
      throw new PairingClientError('CLI_USAGE');
    flags[key] = value;
  }
  if (!/^[a-f0-9]{32}$/.test(flags['--profile'] ?? '') || !flags['--state-root'])
    throw new PairingClientError('CLI_USAGE');
  const name = flags['--name'] ?? 'Local MCP client';
  if (!name.trim() || name.length > 64) throw new PairingClientError('CLI_USAGE');
  return {
    command,
    id: flags['--profile']!,
    root: flags['--state-root']!,
    name,
    initial:
      command === 'pair'
        ? liveConnectionSchema.parse({
            schemaVersion: 1,
            protocol: 'zotero-mcp-v1',
            instanceId: flags['--instance'],
            host: '127.0.0.1',
            port: Number(flags['--port']),
          })
        : undefined,
  };
}
export function createLiveServer(transport: LiveSocketClient, token: string, noteWrite: boolean) {
  const server = createLibraryReadServer(
    librarySocketReader(transport, token),
    trackerLibrarySocketReader(transport, token),
  );
  if (noteWrite)
    registerOperationTools(server, (operation, fields, signal) =>
      transport.operation(token, operation, fields, signal),
    );
  return server;
}
/** `openWorkspace` is a test seam; the product always uses liveWorkspace. */
export async function runLive(args: string[], openWorkspace = liveWorkspace) {
  const options = liveArguments(args),
    workspace = await openWorkspace(options.root, options.id);
  try {
    let connection = await workspace.connections.load();
    const profile = await workspace.profiles.load();
    if (!connection) {
      if (!options.initial || profile) throw new PairingClientError('CONNECTION_MISSING');
      const probe = new LibraryReadSocketClient(options.initial.port, {
        instanceId: options.initial.instanceId,
        bridgeVersion: 1,
      });
      await probe.verify(options.initial.instanceId);
      await workspace.connections.save(options.initial);
      connection = options.initial;
    }
    if (options.initial && JSON.stringify(options.initial) !== JSON.stringify(connection))
      throw new PairingClientError('CONNECTION_EXISTS');
    const transport = new LiveSocketClient(connection.port, {
        instanceId: connection.instanceId,
        bridgeVersion: 1,
      }),
      client = new PairingClient(connection.instanceId, transport, workspace.credentials, workspace.profiles);
    if (profile) {
      if (profile.instanceId !== connection.instanceId) throw new PairingClientError('INSTANCE_MISMATCH');
    }
    if (options.command === 'forget') {
      if (!profile) throw new PairingClientError('PROFILE_MISSING');
      // Local cleanup is usable with Zotero offline; it does not claim revocation.
      await workspace.profiles.save({ ...profile, state: 'invalid' });
      await workspace.credentials.remove(profile.credentialRef);
      if ((await workspace.credentials.get(profile.credentialRef)) !== undefined)
        throw new PairingClientError('CLIENT_CLEANUP_REQUIRED');
      await workspace.profiles.resetInvalid({ ...profile, state: 'invalid' });
      output({ state: 'forgotten', hostRevocationRequired: true });
      return;
    }
    if (options.command === 'config') {
      if (profile?.state !== 'active') throw new PairingClientError('NOT_ACTIVE');
      output({
        servers: {
          ['zotero-mcp-' + options.id.slice(0, 8)]: {
            type: 'stdio',
            command: process.execPath,
            args: [
              fileURLToPath(import.meta.url),
              'serve',
              '--profile',
              options.id,
              '--state-root',
              options.root,
            ],
          },
        },
      });
      return;
    }
    await transport.verify(connection.instanceId);
    if (options.command === 'pair') {
      if (profile) throw new PairingClientError('PROFILE_EXISTS');
      const session = await transport.request(options.name);
      let completing = false;
      const abort = new AbortController(),
        stop = () => abort.abort();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      try {
        process.stderr.write(
          JSON.stringify({
            state: 'waiting',
            verificationCode: session.verificationCode,
            expiresAt: session.expiresAt,
          }) + '\n',
        );
        while (true) {
          await delay(1100, undefined, { signal: abort.signal });
          if (Date.now() > session.expiresAt + 120000) throw new PairingClientError('PAIRING_INVALID');
          if ((await transport.sessionStatus(session.sessionId, session.sessionSecret)).state !== 'approved')
            continue;
          if (abort.signal.aborted) throw new PairingClientError('CANCELLED');
          completing = true;
          const setup = new PairingClient(
            connection.instanceId,
            new LiveSocketClient(
              connection.port,
              { instanceId: connection.instanceId, bridgeVersion: 1 },
              abort.signal,
            ),
            workspace.credentials,
            workspace.profiles,
          );
          const active = await setup.complete(session);
          output({ state: active.state, clientId: active.clientId });
          return;
        }
      } finally {
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        if (!completing) await transport.cancel(session.sessionId, session.sessionSecret).catch(() => {});
      }
    }
    if (options.command === 'recover') {
      const recovered = await client.recover();
      output({ state: recovered.state });
      return;
    }
    if (profile?.state !== 'active') throw new PairingClientError('NOT_ACTIVE');
    const token = await workspace.credentials.get(profile.credentialRef);
    if (!token) throw new PairingClientError('CREDENTIAL_MISSING');
    const status = await transport.ownStatus(token);
    if (status.instanceId !== connection.instanceId || status.clientId !== profile.clientId)
      throw new PairingClientError('INSTANCE_MISMATCH');
    if (status.state !== 'active') throw new PairingClientError('NOT_ACTIVE');
    if (options.command === 'doctor') {
      output({
        state: 'ready',
        instanceId: connection.instanceId,
        protocol: 'zotero-mcp-v1',
        contentRead: false,
      });
      return;
    }
    await workspace.close();
    const handle = serveStdio(() => createLiveServer(transport, token, status.noteWrite), {
      onerror: () => process.stderr.write('MCP_PROTOCOL_ERROR\n'),
    });
    process.once('SIGTERM', () => void handle.close());
    process.once('SIGINT', () => void handle.close());
  } finally {
    await workspace.close();
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!supportedNodeVersion(process.versions.node) || process.platform !== 'win32')
      throw new PairingClientError('UNSUPPORTED_RUNTIME');
    await runLive(process.argv.slice(2));
  } catch (error) {
    const code =
      error instanceof PairingClientError || error instanceof CredentialStoreError
        ? error.code
        : error instanceof Error && error.name === 'ZodError'
          ? 'INVALID_CONFIGURATION'
          : error instanceof Error && error.name === 'AbortError'
            ? 'CANCELLED'
            : publicErrorCode((error as { code?: string })?.code);
    process.stderr.write(JSON.stringify({ error: code }) + '\n');
    process.exitCode = 2;
  }
}

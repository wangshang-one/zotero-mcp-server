import { fileURLToPath } from 'node:url';
import { lstat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { supportedNodeVersion, runtimeRequirement } from './runtime.js';
import { profileWorkspace, recordOwnedTarget, validateConnection } from './profile-workspace.js';
import { PairingClient, PairingClientError, validateClientProfile, assertProfileProtocol } from './pairing-client.js';
import { PairingError } from './pairing.js';
import { CredentialStoreError } from './credential-store.js';
import { BridgeError } from './gateway.js';
import { boundTransport, openProfileSession } from './profile-session.js';
import { createSyntheticServer } from './synthetic-mcp.js';
import { repairRejectedClient } from './client-repair.js';
import { upgradeClientConnection } from './client-connection-upgrade.js';
import { resolveCliStateRoot } from './synthetic-state.js';

type Command = 'pair' | 'serve' | 'doctor' | 'recover' | 'reset' | 'config' | 'repair-preview' | 'repair-apply' | 'upgrade-preview' | 'upgrade-apply';
function argumentsFor(args: string[]) {
  const [command, ...rest] = args;
  if (!['pair','serve','doctor','recover','reset','config','repair-preview','repair-apply','upgrade-preview','upgrade-apply'].includes(command ?? '') || rest.length % 2) throw new PairingClientError('CLI_USAGE');
  const upgrade = command === 'upgrade-preview' || command === 'upgrade-apply';
  const flags: Record<string, string> = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]!, value = rest[index + 1]!;
    if (!['--synthetic-profile','--synthetic-state-root', ...(command === 'pair' || upgrade ? ['--instance','--port','--protocol'] : []),
      ...(command === 'pair' ? ['--name'] : []), ...(command === 'repair-apply' || command === 'upgrade-apply' ? ['--expect'] : [])].includes(key) || key in flags || !value || value.startsWith('--')) throw new PairingClientError('CLI_USAGE');
    flags[key] = value;
  }
  if (!/^[a-f0-9]{32}$/.test(flags['--synthetic-profile'] ?? '')) throw new PairingClientError('INVALID_PROFILE_ID');
  if ((command === 'repair-apply' || command === 'upgrade-apply') && !/^[a-f0-9]{64}$/.test(flags['--expect'] ?? '')) throw new PairingClientError('CLI_USAGE');
  if (Boolean(flags['--instance']) !== Boolean(flags['--port'])) throw new PairingClientError('CLI_USAGE');
  if (flags['--port'] && !/^\d{4,5}$/.test(flags['--port'])) throw new PairingClientError('CLI_USAGE');
  if (flags['--protocol'] !== undefined && flags['--protocol'] !== 'tracker-generated-v3') throw new PairingClientError('CLI_USAGE');
  if ((flags['--protocol'] && !flags['--instance']) || (upgrade && (!flags['--instance'] || flags['--protocol'] !== 'tracker-generated-v3'))) throw new PairingClientError('CLI_USAGE');
  const name = flags['--name'] ?? 'VS Code / GitHub Copilot';
  if (name.length < 1 || name.length > 64) throw new PairingClientError('CLI_USAGE');
  return { command: command as Command, id: flags['--synthetic-profile']!, stateRoot: flags['--synthetic-state-root'], name, expectedPlanId: flags['--expect'],
    initial: flags['--instance'] ? validateConnection({ ...(flags['--protocol'] === 'tracker-generated-v3' ?
      { schemaVersion: 2, bridgeVersion: 2, providerContractVersion: 3, protocol: 'tracker-generated-v3' } : { schemaVersion: 1, bridgeVersion: 1 }),
      syntheticOnly: true, instanceId: flags['--instance'], host: '127.0.0.1', port: Number(flags['--port']) }) : undefined };
}
const output = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
async function run() {
  const options = argumentsFor(process.argv.slice(2)), state = await resolveCliStateRoot(options.stateRoot), workspace = profileWorkspace(options.id, state);
  try {
    if (options.command === 'repair-preview' || options.command === 'repair-apply' || options.command === 'upgrade-preview' || options.command === 'upgrade-apply') {
      try { const info = await lstat(workspace.directory); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(); }
      catch { throw new PairingClientError('PROFILE_MISSING'); }
    }
    const loaded = await workspace.profiles.load();
    let config = await workspace.connections.load();
    if (options.command === 'upgrade-preview' || options.command === 'upgrade-apply') {
      if (!config) throw new PairingClientError('CONNECTION_MISSING');
      if (loaded === undefined) throw new PairingClientError('PROFILE_MISSING');
      output(await upgradeClientConnection(options.initial, workspace.namespace, boundTransport(options.initial!), workspace.credentials,
        workspace.profiles, workspace.connections, options.expectedPlanId)); return;
    }
    if (!config) {
      if (options.command !== 'pair' || !options.initial) throw new PairingClientError('CONNECTION_MISSING');
      if (loaded !== undefined) throw new PairingClientError('INVALID_PROFILE');
      await boundTransport(options.initial).verify(options.initial.instanceId);
      config = options.initial; await workspace.connections.save(config);
    } else if (options.initial && JSON.stringify(options.initial) !== JSON.stringify(config)) throw new PairingClientError('CONNECTION_EXISTS');
    if (loaded !== undefined && validateClientProfile(loaded).instanceId !== config.instanceId) throw new PairingClientError('INSTANCE_MISMATCH');
    const protocol = config.schemaVersion === 2 ? 'tracker-generated-v3' : 'legacy-v2';
    const transport = boundTransport(config), client = new PairingClient(config.instanceId, transport, workspace.credentials, workspace.profiles, protocol);
    if (options.command === 'config') {
      const profile = validateClientProfile(loaded); if (profile.state !== 'active') throw new PairingClientError('NOT_ACTIVE');
      assertProfileProtocol(profile, protocol);
      output({ servers: { [`zotero-mcp-synthetic-${options.id.slice(0, 8)}`]: { type: 'stdio', command: process.execPath,
        args: [fileURLToPath(import.meta.url), 'serve','--synthetic-profile', options.id, ...(state ? ['--synthetic-state-root', state.root] : [])] } } }); return;
    }
    if (options.command === 'reset') { await client.resetInvalid(); output({ synthetic: true, state: 'reset' }); return; }
    if (options.command === 'repair-preview' || options.command === 'repair-apply') {
      output(await repairRejectedClient(config, workspace.namespace, transport, workspace.credentials, workspace.profiles, options.expectedPlanId)); return;
    }
    await transport.verify(config.instanceId);
    if (options.command === 'pair') {
      if (loaded !== undefined) throw new PairingClientError('PROFILE_EXISTS');
      const session = await transport.request(options.name), cancel = new AbortController();
      const interrupted = () => cancel.abort(); process.once('SIGINT', interrupted);
      let activationAttempted = false;
      try {
        // Only the human verification code is displayed; the proof stays here.
        process.stderr.write(JSON.stringify({ synthetic: true, state: 'waiting', verificationCode: session.verificationCode, expiresAt: session.expiresAt }) + '\n');
        while (true) {
          await delay(1100, undefined, { signal: cancel.signal });
          // Approval near the window deadline has its own two-minute lifetime.
          if (Date.now() >= session.expiresAt + 120_000) throw new PairingClientError('PAIRING_INVALID');
          const status = await transport.sessionStatus(session.sessionId, session.sessionSecret);
          if (status.state !== 'approved') continue;
          const ref = `c-${session.clientId.replace(/-/g, '')}`;
          if (await workspace.credentials.get(ref) !== undefined) throw new PairingClientError('CLIENT_CLEANUP_REQUIRED');
          await recordOwnedTarget(workspace.directory, config.instanceId, ref);
          if (cancel.signal.aborted) throw new PairingClientError('CANCELLED');
          // complete owns all save/claim/activation recovery decisions from here.
          activationAttempted = true;
          const cancellable = boundTransport(config, cancel.signal);
          const setup = new PairingClient(config.instanceId, cancellable, workspace.credentials, workspace.profiles, protocol);
          const profile = await setup.complete({ sessionId: session.sessionId, clientId: session.clientId, sessionSecret: session.sessionSecret });
          output({ synthetic: true, state: profile.state, clientId: profile.clientId }); return;
        }
      } finally {
        process.removeListener('SIGINT', interrupted);
        if (!activationAttempted || cancel.signal.aborted) try { await transport.cancel(session.sessionId, session.sessionSecret); } catch { /* Active may already be committed; keep recovery evidence. */ }
      }
    }
    if (options.command === 'recover') { const profile = await client.recover(); output({ synthetic: true, state: profile.state, clientId: profile.clientId }); return; }
    const reader = await openProfileSession(config, loaded, workspace.credentials);
    if (options.command === 'doctor') { output({ synthetic: true, state: 'ready', instanceId: config.instanceId, bridgeVersion: config.bridgeVersion,
      ...(config.schemaVersion === 2 ? { providerContractVersion: 3, protocol: config.protocol } : {}) }); return; }
    await workspace.close();
    // No IPC bootstrap or secret arguments; only MCP protocol uses stdout.
    serveStdio(() => createSyntheticServer(reader, reader.tracker), { onerror: () => process.stderr.write('MCP_PROTOCOL_ERROR\n') });
  } finally { await workspace.close(); }
}
if (!supportedNodeVersion(process.versions.node)) { process.stderr.write(runtimeRequirement); process.exitCode = 2; }
else try { await run(); }
catch (error) {
  const code = error instanceof PairingClientError || error instanceof PairingError || error instanceof CredentialStoreError || error instanceof BridgeError ? error.code :
    error instanceof z.ZodError ? 'INVALID_CONFIGURATION' : error instanceof Error && error.name === 'AbortError' ? 'CANCELLED' : 'CLIENT_STORAGE_UNAVAILABLE';
  process.stderr.write(JSON.stringify({ error: code }) + '\n'); process.exitCode = 2;
}

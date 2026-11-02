import { z } from 'zod';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFile, writeFile, rename, unlink, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { PairingClient, validateClientProfile, type PairingTransport } from '../src/pairing-client.js';
import { PairingSocketClient } from '../src/pairing-socket-client.js';
import { SocketProbeClient, socketFrameRequest, socketRequest } from '../src/socket-probe-client.js';
import { syntheticPageSchema } from '../src/page-schema.js';
import { validateConnection } from '../src/profile-workspace.js';
import { VSCodeClient } from './vscode-client.js';
import { readCandidateContext, recheckCandidateContext } from './candidate-context.js';
import { syntheticCredentialNamespace } from '../src/synthetic-state.js';

let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const config = z.object({ port: z.number().int(), token: z.string().regex(/^[a-f0-9]{64}$/), output: z.string(), controlDir: z.string(),
  instanceId: z.string().uuid(), pairingRunId: z.string().regex(/^[a-f0-9]{32}$/), restart: z.boolean(), leaveRunning: z.boolean(), preferencesUI: z.boolean().default(false), vscodeExe: z.string().optional(),
  vscodeHostRestart: z.boolean().default(false), serviceControl: z.boolean().default(false),
  candidate: z.object({ id: z.string().regex(/^[a-f0-9]{32}$/), manifestSha256: z.string().regex(/^[a-f0-9]{64}$/), stateRoot: z.string() }).strict().optional() }).strict().parse(JSON.parse(input));
if (config.vscodeHostRestart && (!config.vscodeExe || !config.preferencesUI || config.restart || config.leaveRunning)) throw new Error('Invalid synthetic restart mode');
if (config.candidate && (!config.vscodeExe || !config.preferencesUI)) throw new Error('Invalid candidate mode');
if (config.serviceControl && (!config.preferencesUI || config.vscodeExe || config.candidate)) throw new Error('Invalid service control mode');
const candidate = config.candidate ? await readCandidateContext(fileURLToPath(new URL(`../../.artifacts/package-${config.candidate.id}/payload`, import.meta.url)), config.candidate.manifestSha256, config.candidate.stateRoot) : undefined;
const stateRoot = candidate?.state;
const directory = stateRoot ? join(stateRoot.root, 'pairing-' + config.pairingRunId) : fileURLToPath(new URL(`../../.artifacts/pairing-${config.pairingRunId}/`, import.meta.url));
let profiles = new PairingFileStore(directory, 'profile', validateClientProfile, stateRoot);
const credentials = new WindowsCredentialProbeStore(syntheticCredentialNamespace(config.pairingRunId, stateRoot));
const transport = new PairingSocketClient(config.port);
let client = new PairingClient(config.instanceId, transport, credentials, profiles);
const metadataPath = join(directory, 'host-probe.json');
const reference = (id: string) => `c-${id.replace(/-/g, '')}`;
const metadataSchema = z.object({ instanceId: z.literal(config.instanceId), clientId: z.string().uuid(), pendingClientId: z.string().uuid() }).strict();
const results: { name: string; passed: boolean; code?: string; control?: string }[] = [];
const secrets: string[] = [config.token], owned = new Set<string>();
const ownershipPath = join(directory, 'owned-targets.json');
const ownershipSchema = z.object({ instanceId: z.literal(config.instanceId), references: z.array(z.string().regex(/^c-[a-f0-9]{32}$/)).max(64) }).strict();
let retained = false;
let editor: VSCodeClient | undefined;
let lastUI: Record<string, unknown> | undefined;
let lastControl: string | undefined;
async function own(ref: string) {
  assert.equal((await credentials.inspect(ref)).found, false); owned.add(ref);
  // Non-secret intent is durable before the first possible credential write,
  // so the outer runner can clean up if this process or the next round fails.
  await writeFile(ownershipPath + '.tmp', JSON.stringify({ instanceId: config.instanceId, references: [...owned] }));
  await rename(ownershipPath + '.tmp', ownershipPath);
}
async function check(name: string, action: () => Promise<void>) {
  lastControl = undefined;
  try { await action(); results.push({ name, passed: true }); }
  catch (error) {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z_]{1,64}$/.test(error.code) ? error.code : 'CHECK_FAILED';
    results.push({ name, passed: false, code, ...(lastControl ? { control: lastControl } : {}) }); throw new Error('Synthetic host pairing check failed');
  }
}
async function control(operation: string, clientId?: string) {
  lastControl = operation;
  const resultPath = join(config.controlDir, 'lifecycle-result.json'), requestPath = join(config.controlDir, 'lifecycle-request.json');
  await unlink(resultPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(requestPath + '.tmp', JSON.stringify({ operation, ...(clientId ? { clientId } : {}) })); await rename(requestPath + '.tmp', requestPath);
  // The native driver itself waits at most six seconds for a control. Leave
  // enough time for that bounded failure to reach us, rather than hiding it.
  const deadline = Date.now() + (operation === 'ui-capture' ? 25000 : 8000);
  while (Date.now() < deadline) {
    try {
      const result = JSON.parse(await readFile(resultPath, 'utf8'));
      assert.equal(result.operation, operation); assert.equal(result.passed, true);
      lastUI = result.ui;
      return result.stats as { started: number; aborted: number; betaStarted: number } | undefined;
    } catch (error) {
      if (!(error instanceof SyntaxError) && !(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
      await delay(20);
    }
  }
  throw new Error('Trusted control timeout');
}
async function ui(operation: string, clientId?: string) { await control(operation, clientId); assert.ok(lastUI); return lastUI; }
async function approve() { if (config.preferencesUI) { const view = await ui('ui-review'); assert.equal(view.defaultCancel, true); assert.equal(view.codeValid, true); assert.equal(view.plainName, true); await ui('ui-accept'); } else await control('pair-approve'); }
async function openPairing() { if (config.preferencesUI) await ui('ui-start'); else await control('pair-open'); }
async function reopen() { profiles = new PairingFileStore(directory, 'profile', validateClientProfile, stateRoot); await profiles.load(); client = new PairingClient(config.instanceId, transport, credentials, profiles); }
const cliPath = candidate?.cliPath ?? fileURLToPath(new URL('../src/cli.js', import.meta.url));
const stateArgs = stateRoot ? ['--synthetic-state-root', stateRoot.root] : [];
async function command(operation: string, extra: string[] = [], approved?: () => Promise<void>) {
  await profiles.close();
  const child = spawn(process.execPath, [cliPath, operation, '--synthetic-profile', config.pairingRunId, ...stateArgs, ...extra], { stdio: ['ignore','pipe','pipe'], windowsHide: true });
  const exited = once(child, 'exit'); let stdout = '', stderr = '', lineBuffer = '', approval: Promise<void> | undefined, badOutput = false;
  child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 65536) { badOutput = true; child.kill(); } });
  child.stderr.on('data', chunk => {
    stderr += String(chunk); lineBuffer += String(chunk); if (stderr.length > 65536) { badOutput = true; child.kill(); }
    let index: number;
    while ((index = lineBuffer.indexOf('\n')) >= 0) {
      const line = lineBuffer.slice(0, index); lineBuffer = lineBuffer.slice(index + 1);
      if (!approved || approval) continue;
      try {
        const waiting = z.object({ synthetic: z.literal(true), state: z.literal('waiting'), verificationCode: z.string().regex(/^\d{6}$/), expiresAt: z.number() }).strict().parse(JSON.parse(line));
        assert.ok(waiting.expiresAt > Date.now()); approval = approved(); approval.catch(() => child.kill());
      } catch { badOutput = true; child.kill(); }
    }
  });
  const timer = setTimeout(() => child.kill(), 20000);
  try {
    const [code, signal] = await exited; await approval;
    assert.equal(signal, null); assert.equal(badOutput, false); assert.ok(secrets.every(secret => !stdout.includes(secret) && !stderr.includes(secret)));
    return { code, stdout, stderr };
  } finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); await reopen(); }
}
async function mcp(action: (connection: Client) => Promise<void>) {
  await profiles.close();
  const child = spawn(process.execPath, [cliPath, 'serve','--synthetic-profile', config.pairingRunId, ...stateArgs], { stdio: ['pipe','pipe','pipe'], windowsHide: true });
  const exited = once(child, 'exit'); let noisy = false;
  child.stderr!.on('data', () => { noisy = true; });
  const connection = new Client({ name: 'host-pairing-test', version: '0.0.0' });
  try {
    await connection.connect(new StdioServerTransport(child.stdout!, child.stdin!)); await action(connection);
  } finally {
    await connection.close(); child.stdin!.end(); const timer = setTimeout(() => child.kill(), 3000);
    try { const [code, signal] = await exited; assert.equal(code, 0); assert.equal(signal, null); assert.equal(noisy, false); }
    finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); await reopen(); }
  }
}
try {
  await profiles.load();
  const connections = new PairingFileStore(directory, 'connection', validateConnection, stateRoot);
  try {
    const expected = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: config.instanceId, host: '127.0.0.1', port: config.port, bridgeVersion: 1 });
    const existing = await connections.load(); if (!existing) await connections.save(expected); else assert.deepEqual(existing, expected);
  } finally { await connections.close(); }
  await check('host-hello-enforces-instance-and-protocol-before-profile-use', async () => {
    assert.equal((await transport.verify(config.instanceId)).bridgeVersion, 1);
    assert.equal((await transport.verify(config.instanceId)).providerContractVersion, 2);
    await assert.rejects(transport.verify('00000000-0000-4000-8000-000000000000'), /INSTANCE_MISMATCH/);
    assert.deepEqual(await socketFrameRequest(config.port, { operation: 'bridge.hello', instanceId: config.instanceId, bridgeVersion: 99 }), { error: 'INCOMPATIBLE_PROTOCOL' });
  });
  if (config.preferencesUI) await check('native-preferences-hierarchy-and-readonly-modes', async () => {
    const view = await ui('ui-open'); assert.equal(view.groups, 3); assert.equal(view.headings, 1); assert.equal(view.readOnly, true);
    if (!config.restart) { assert.equal(view.tracker, 'read'); assert.equal(view.library, 'off'); }
  });
  let clientId: string;
  if (!config.restart) {
    await check('pair-request-needs-trusted-window', () => assert.rejects(transport.request('Synthetic IDE'), /PAIRING_CLOSED/));
    await check('bootstrap-token-cannot-read-or-approve', async () => {
      assert.deepEqual(await socketRequest(config.port, config.token, 'query', undefined, { provider: 'synthetic.alpha' }), { error: 'UNAUTHENTICATED' });
      for (const operation of ['pair.approve','pair.open','client.revoke','clients']) assert.deepEqual(await socketFrameRequest(config.port, { operation, token: config.token }), { error: 'INVALID_OPERATION' });
    });
    if (config.preferencesUI) await check('native-dialog-cancel-rejects-only-the-reviewed-session', async () => {
      await openPairing(); const cancelled = await transport.request('<b>Untrusted & client</b>'); secrets.push(cancelled.sessionSecret);
      const dialog = await ui('ui-review'); assert.equal(dialog.plainName, true); assert.equal(dialog.defaultCancel, true); assert.equal(dialog.sources, 1);
      await ui('ui-cancel'); await assert.rejects(transport.claim(cancelled.sessionId, cancelled.sessionSecret), /PAIRING_INVALID/); await ui('ui-close');
    });
    await openPairing(); const session = await transport.request('Synthetic IDE'); secrets.push(session.sessionSecret); clientId = session.clientId;
    await check('network-claim-requires-approval-and-full-proof', async () => {
      await assert.rejects(transport.claim(session.sessionId, session.verificationCode), /UNAUTHENTICATED/);
      await assert.rejects(transport.claim(session.sessionId, session.sessionSecret), /NOT_APPROVED/);
      const status = await transport.sessionStatus(session.sessionId, session.sessionSecret); assert.equal(status.state, 'waiting');
      await assert.rejects(transport.sessionStatus(session.sessionId, session.sessionSecret), /RATE_LIMIT/);
      if (config.preferencesUI) { const view = await ui('ui-review'); assert.equal(view.defaultCancel, true); assert.equal(view.codeValid, true); await ui('ui-confirm-capture'); await ui('ui-accept'); }
      else await control('pair-approve');
    });
    const ref = reference(clientId); await own(ref);
    const lostReply: PairingTransport = {
      claim: async (...args) => { const claim = await transport.claim(...args); secrets.push(claim.token); return claim; },
      cancel: (...args) => transport.cancel(...args), ownStatus: token => transport.ownStatus(token),
      activate: async token => {
        const profile = validateClientProfile(await profiles.load()); assert.equal(profile.state, 'pending');
        assert.equal(await credentials.get(profile.credentialRef), token);
        await assert.rejects(new SocketProbeClient(config.port, token).read('synthetic.alpha', new AbortController().signal), /NOT_ACTIVE/);
        await transport.activate(token); throw new Error('Injected lost reply after host commit');
      }
    };
    await check('host-pending-denied-native-save-before-activation-lost-reply-recovers', async () => {
      await assert.rejects(new PairingClient(config.instanceId, lostReply, credentials, profiles).complete(session), /ACTIVATION_UNCERTAIN/);
      assert.equal(validateClientProfile(await profiles.load()).state, 'pending');
      const recovered = await command('recover'); assert.equal(recovered.code, 0); assert.equal(JSON.parse(recovered.stdout).state, 'active');
    });
  } else {
    const metadata = metadataSchema.parse(JSON.parse(await readFile(metadataPath, 'utf8'))); clientId = metadata.clientId;
    const ownership = ownershipSchema.parse(JSON.parse(await readFile(ownershipPath, 'utf8')));
    for (const ref of ownership.references) owned.add(ref);
    assert.ok(owned.has(reference(clientId))); assert.ok(owned.has(reference(metadata.pendingClientId)));
    await check('hard-restarted-host-restores-active-client', async () => { assert.equal((await client.recover()).clientId, clientId); });
    await check('hard-restarted-host-invalidates-persisted-pending', async () => {
      const token = (await credentials.get(reference(metadata.pendingClientId)))!; secrets.push(token);
      assert.equal((await transport.ownStatus(token)).state, 'invalid'); await assert.rejects(transport.activate(token), /PAIRING_INVALID/);
      await assert.rejects(new SocketProbeClient(config.port, token).read('synthetic.alpha', new AbortController().signal), /NOT_ACTIVE/);
    });
  }
  const profile = validateClientProfile(await profiles.load()), token = (await credentials.get(profile.credentialRef))!; secrets.push(token);
  const bridge = new SocketProbeClient(config.port, token), signal = new AbortController().signal;
  await check('cli-doctor-and-config-are-nonsecret-and-do-not-edit-profile', async () => {
    const before = await readFile(profiles.path, 'utf8');
    const doctor = await command('doctor'); assert.equal(doctor.code, 0); assert.equal(JSON.parse(doctor.stdout).state, 'ready');
    const generated = await command('config'); assert.equal(generated.code, 0);
    const server = Object.values(JSON.parse(generated.stdout).servers)[0] as { type: string; command: string; args: string[] };
    assert.equal(server.type, 'stdio'); assert.equal(server.command, process.execPath); assert.deepEqual(server.args, [cliPath,'serve','--synthetic-profile',config.pairingRunId,...stateArgs]);
    assert.equal(await readFile(profiles.path, 'utf8'), before);
  });
  await check('profile-started-mcp-has-read-tool-only-and-pages-scoped-records', () => mcp(async connection => {
    assert.deepEqual((await connection.listTools()).tools.map(tool => tool.name), ['synthetic_zotero_read']);
    let cursor: string | undefined; const ids: string[] = [], requestIds = new Set<string>();
    do {
      const result = await connection.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha', limit: 2, ...(cursor ? { cursor } : {}) } });
      assert.notEqual(result.isError, true);
      const page = syntheticPageSchema('synthetic.alpha', 2).parse(result.structuredContent);
      assert.equal(requestIds.has(page.requestId), false); requestIds.add(page.requestId); assert.deepEqual(page.warnings, []);
      ids.push(...page.data.map(row => row.id)); cursor = page.nextCursor; assert.ok(ids.length <= 7);
    } while (cursor);
    assert.equal(ids.length, 7); assert.equal(new Set(ids).size, 7);
    const before = (await control('stats'))!;
    const denied = await connection.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.beta' } });
    assert.equal(denied.isError, true); assert.match(JSON.stringify(denied.content), /FORBIDDEN/);
    assert.equal((await control('stats'))!.betaStarted, before.betaStarted);
  }));
  await check('host-provider-status-gates-read-and-reports-v2-degradation', async () => {
    const before = (await control('stats'))!;
    try {
      await control('initializing-alpha');
      await assert.rejects(bridge.read('synthetic.alpha', signal, 1), /PROVIDER_UNAVAILABLE/);
      assert.equal((await control('stats'))!.started, before.started);
      await control('degraded-alpha');
      const page = await bridge.read('synthetic.alpha', signal, 1);
      assert.deepEqual(page.warnings, ['PROVIDER_DEGRADED']);
      assert.deepEqual(page.coverage, { basis: 'synthetic-fixture', returned: 1, hasMore: true });
    } finally { await control('normal-alpha'); }
  });
  if (config.vscodeExe) {
    await check('vscode-loads-generated-configuration-and-discovers-real-mcp-tool', async () => {
      const generated = await command('config'); assert.equal(generated.code, 0);
      await profiles.close();
      editor = new VSCodeClient(join(config.controlDir, '..', config.restart ? 'vscode-restart' : 'vscode-first'), config.vscodeExe!);
      try { const environment = await editor.start(JSON.parse(generated.stdout), candidate); assert.equal(typeof environment.vscodeVersion, 'string'); }
      finally { await reopen(); }
    });
    await check('vscode-real-client-pages-synthetic-records-and-denies-ungranted-source', async () => {
      await editor!.run('pages'); await editor!.run('beta-denied');
    });
    await check('vscode-v2-provider-status-denies-before-read-and-preserves-degradation-envelope', async () => {
      const before = (await control('stats'))!;
      try {
        await control('initializing-alpha'); await editor!.run('provider-unavailable');
        assert.equal((await control('stats'))!.started, before.started);
        await control('degraded-alpha'); await editor!.run('degraded');
      } finally { await control('normal-alpha'); }
      await editor!.run('pages');
    });
    await check('vscode-native-server-restart-loads-saved-profile', async () => {
      await profiles.close(); try { await editor!.run('restart'); } finally { await reopen(); }
    });
    await check('vscode-cancellation-reaches-the-host-provider', async () => {
      await control('delay-alpha'); const before = (await control('stats'))!;
      try {
        const cancellationStarted = Date.now();
        await editor!.run('cancel');
        // Less than the host's 1000ms read deadline: timeout must not masquerade
        // as propagation of the editor's cancellation notification.
        const deadline = cancellationStarted + 900; let aborted = false;
        while (Date.now() < deadline) { const after = (await control('stats'))!; if (after.started > before.started && after.aborted > before.aborted) { aborted = true; break; } }
        assert.equal(aborted, true);
      } finally { await control('normal-alpha'); }
    });
    if (config.vscodeHostRestart) await check('same-vscode-and-mcp-survive-host-kill-and-new-reads-preserve-grant', async () => {
      const identity = editor!.identity(), authorityPath = join(config.controlDir, 'synthetic-pairing.json');
      const beforeFile = await readFile(authorityPath, 'utf8');
      const beforeProfile = await readFile(profiles.path, 'utf8'), beforeConnection = await readFile(join(directory, 'connection.json'), 'utf8');
      const request = join(config.controlDir, '..', 'host-restart-request.json');
      const requestRestart = async (operation: 'prepare' | 'restart') => {
        await writeFile(request + '.tmp', JSON.stringify({ instanceId: config.instanceId, operation, ...identity })); await rename(request + '.tmp', request);
      };
      await requestRestart('prepare');
      const prepareDeadline = Date.now() + 10000; let prepared = false;
      while (Date.now() < prepareDeadline) {
        try {
          const response = JSON.parse(await readFile(join(config.controlDir, '..', 'host-restart-prepared.json'), 'utf8'));
          assert.deepEqual(response, { instanceId: config.instanceId, prepared: true }); prepared = true; break;
        } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error; }
        await delay(50);
      }
      assert.equal(prepared, true);
      await control('delay-alpha'); const before = (await control('stats'))!;
      const interrupted = editor!.run('host-interrupted');
      // Observe rejection immediately even if the restart orchestration fails.
      void interrupted.catch(() => {});
      try {
        const deadline = Date.now() + 900; let started = false;
        while (Date.now() < deadline) { if ((await control('stats'))!.started > before.started) { started = true; break; } }
        assert.equal(started, true);
        await requestRestart('restart');
        const result = await interrupted; assert.ok(['CONNECTION_CLOSED','BRIDGE_UNAVAILABLE'].includes((result.result as { code: string }).code));
        const restartDeadline = Date.now() + 45000; let restarted = false;
        while (Date.now() < restartDeadline) {
          try {
            const response = JSON.parse(await readFile(join(config.controlDir, '..', 'host-restart-response.json'), 'utf8'));
            assert.deepEqual(response, { instanceId: config.instanceId, passed: true }); restarted = true; break;
          } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error; }
          await delay(50);
        }
        assert.equal(restarted, true); assert.deepEqual(editor!.identity(), identity);
        assert.equal(await readFile(authorityPath, 'utf8'), beforeFile);
        assert.equal(await readFile(profiles.path, 'utf8'), beforeProfile);
        assert.equal(await readFile(join(directory, 'connection.json'), 'utf8'), beforeConnection);
        if (candidate) await recheckCandidateContext(candidate);
        await editor!.run('pages'); await editor!.run('beta-denied');
        assert.deepEqual(editor!.identity(), identity); await ui('ui-open');
      } finally { await interrupted; }
    });
  }
  await check('host-policy-expansion-never-expands-frozen-client-grant', async () => {
    if (config.preferencesUI && !config.restart) {
      // A host restart closes the transient pairing window. Other first-round
      // scenarios still have it open and must close it before starting anew.
      if (!config.vscodeHostRestart) await ui('ui-close');
      await openPairing(); const stale = await transport.request('Stale approval'); secrets.push(stale.sessionSecret);
      await ui('ui-review'); await ui('ui-library-read'); const refused = await ui('ui-stale'); assert.equal(refused.stayedOpen, true); assert.equal(refused.errorVisible, true);
      await assert.rejects(transport.claim(stale.sessionId, stale.sessionSecret), /PAIRING_INVALID/); await ui('ui-cancel');
    } else if (config.preferencesUI) await ui('ui-library-read'); else await control('pair-policy-both');
    await assert.rejects(bridge.read('synthetic.beta', signal), /FORBIDDEN/);
    if (editor) await editor.run('beta-denied');
  });
  if (config.preferencesUI) await check('native-pause-preserves-authorizations-and-capture-layout', async () => {
    await ui('ui-pause'); await assert.rejects(bridge.read('synthetic.alpha', signal), /SERVICE_UNAVAILABLE/);
    if (editor) await editor.run('paused');
    await ui('ui-resume'); assert.equal((await bridge.read('synthetic.alpha', signal)).data.length, 7);
    const snapshot = await ui('ui-capture'); assert.equal(snapshot.screenshot, true); assert.equal(snapshot.horizontalOverflow, false);
  });
  if (config.serviceControl) await check('persistent-disable-reload-stays-off-and-native-enable-restores-same-grant', async () => {
    const path = join(config.controlDir, 'synthetic-pairing.json'), before = await readFile(path, 'utf8');
    const sockets = [connect(config.port, '127.0.0.1'), connect(config.port, '127.0.0.1')];
    try {
      for (const socket of sockets) socket.on('error', () => {});
      const closed = Promise.all(sockets.map(socket => new Promise<void>(resolve => socket.once('close', () => resolve()))));
      await Promise.all(sockets.map(socket => once(socket, 'connect')));
      sockets[1]!.write('ZMP1');
      await ui('ui-service-off');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([closed, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Connections still open')), 800); })]); }
      finally { clearTimeout(timer); }
    } finally { sockets.forEach(socket => socket.destroy()); }
    await assert.rejects(bridge.read('synthetic.alpha', signal), /BRIDGE_UNAVAILABLE|CONNECTION_CLOSED/);
    assert.equal(await readFile(path, 'utf8'), before);
    await control('disable'); await control('enable'); await ui('ui-open');
    const off = await ui('ui-service-state'); assert.equal(off.enabled, false); assert.equal(off.readingDisabled, true); assert.equal(off.interfaceState, 'zmp-not-listening');
    await assert.rejects(transport.verify(config.instanceId), /BRIDGE_UNAVAILABLE|CONNECTION_CLOSED/);
    assert.equal(await readFile(path, 'utf8'), before);
    await ui('ui-service-on');
    assert.equal((await bridge.read('synthetic.alpha', signal)).data.length, 7);
    await assert.rejects(bridge.read('synthetic.beta', signal), /FORBIDDEN/);
    assert.equal(await readFile(path, 'utf8'), before);
  });
  if (editor) await check('vscode-source-disable-denies-and-reenable-restores-original-grant', async () => {
    await ui('ui-tracker-off');
    try { await editor!.run('source-off'); }
    finally { await ui('ui-tracker-read'); }
    await editor!.run('pages');
  });
  if (config.leaveRunning) {
    await openPairing(); const pending = await transport.request('Synthetic pending restart'); secrets.push(pending.sessionSecret);
    await approve(); const claim = await transport.claim(pending.sessionId, pending.sessionSecret); secrets.push(claim.token);
    const ref = reference(pending.clientId); await own(ref); await credentials.put(ref, claim.token);
    await writeFile(metadataPath, JSON.stringify({ instanceId: config.instanceId, clientId, pendingClientId: pending.clientId }));
    await check('pending-and-active-retained-for-owned-host-termination', async () => { assert.equal((await transport.ownStatus(claim.token)).state, 'pending'); assert.equal((await transport.ownStatus(token)).state, 'active'); });
    if (config.serviceControl) await check('persistent-off-invalidates-pending-and-is-retained-for-host-restart', async () => {
      await ui('ui-service-off');
      const snapshot = JSON.parse(await readFile(join(config.controlDir, 'synthetic-pairing.json'), 'utf8'));
      assert.equal(snapshot.clients.find((entry: { id: string }) => entry.id === pending.clientId).state, 'invalid');
      assert.equal(snapshot.clients.find((entry: { id: string }) => entry.id === clientId).state, 'active');
      assert.equal(JSON.parse(await readFile(join(config.controlDir, 'synthetic-service.json'), 'utf8')).enabled, false);
    });
    retained = true;
  } else {
    await check('host-revocation-cancels-in-flight-provider-and-cached-mcp-tool', () => mcp(async connection => {
      await control('delay-alpha'); const before = (await control('stats'))!;
      if (config.preferencesUI) await ui('ui-revoke');
      const pending = connection.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } });
      try {
        const deadline = Date.now() + 900; let started = false;
        while (Date.now() < deadline) { if ((await control('stats'))!.started > before.started) { started = true; break; } }
        assert.equal(started, true); if (config.preferencesUI) await ui('ui-accept'); else await control('pair-revoke-active');
        const result = await pending; assert.equal(result.isError, true); assert.match(JSON.stringify(result.content), /FORBIDDEN|NOT_ACTIVE/);
        assert.ok((await control('stats'))!.aborted > before.aborted);
        const cached = await connection.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } });
        assert.equal(cached.isError, true); assert.match(JSON.stringify(cached.content), /NOT_ACTIVE/);
        if (editor) await editor.run('revoked');
      } finally { await control('normal-alpha'); await pending; }
    }));
    if (config.preferencesUI) {
      await check('native-history-requires-pause-and-cancel-preserves-original-file', async () => {
        assert.equal((await ui('ui-history-state', profile.clientId)).disabled, true);
        await ui('ui-pause'); const path = join(config.controlDir, 'synthetic-pairing.json'), original = await readFile(path, 'utf8');
        const dialog = await ui('ui-history', profile.clientId); assert.equal(dialog.defaultCancel, true); assert.equal(dialog.plainName, true);
        await ui('ui-history-capture'); await ui('ui-cancel'); assert.equal(await readFile(path, 'utf8'), original);
      });
      await check('native-history-archives-exact-bytes-and-repair-cleans-only-rejected-client', async () => {
        const path = join(config.controlDir, 'synthetic-pairing.json'), original = await readFile(path, 'utf8');
        const before = JSON.parse(original); await ui('ui-history', profile.clientId); await ui('ui-accept');
        const after = JSON.parse(await readFile(path, 'utf8'));
        assert.deepEqual(after, { ...before, clients: before.clients.filter((record: { id: string }) => record.id !== profile.clientId) });
        const archives = (await readdir(config.controlDir)).filter(name => /^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/.test(name));
        assert.equal(archives.length, 1); assert.equal(await readFile(join(config.controlDir, archives[0]!), 'utf8'), original);
        await assert.rejects(transport.verify(config.instanceId), /SERVICE_UNAVAILABLE/);
        await ui('ui-resume'); await assert.rejects(transport.ownStatus(token), /UNAUTHENTICATED/);
        const uncertain = await command('recover'); assert.equal(uncertain.code, 2); assert.equal(JSON.parse(uncertain.stderr).error, 'ACTIVATION_UNCERTAIN');
        assert.equal((await credentials.inspect(profile.credentialRef)).found, true);
        const preview = await command('repair-preview'); assert.equal(preview.code, 0);
        const repaired = await command('repair-apply', ['--expect', JSON.parse(preview.stdout).planId]); assert.equal(repaired.code, 0);
        assert.equal((await credentials.inspect(profile.credentialRef)).found, false);
      });
    } else await check('revoked-profile-cli-recovery-cleans-own-credential', async () => {
      const recovered = await command('recover'); assert.equal(recovered.code, 2); assert.deepEqual(JSON.parse(recovered.stderr), { error: 'PAIRING_RESTART_REQUIRED' });
      assert.equal((await credentials.inspect(profile.credentialRef)).found, false);
    });
    await check('explicit-reset-archives-invalid-profile-and-repairs-with-new-trusted-approval', async () => {
      const reset = await command('reset'); assert.equal(reset.code, 0); assert.equal(await profiles.load(), undefined);
      // Exercise first-time connection setup too, without touching daily config.
      await unlink(join(directory, 'connection.json'));
      await openPairing();
      const wrong = await command('pair', ['--instance','00000000-0000-4000-8000-000000000000','--port',String(config.port)]);
      assert.equal(wrong.code, 2); assert.deepEqual(JSON.parse(wrong.stderr), { error: 'INSTANCE_MISMATCH' });
      await assert.rejects(readFile(join(directory, 'connection.json')), { code: 'ENOENT' });
      const paired = await command('pair', ['--instance',config.instanceId,'--port',String(config.port),'--name','Synthetic CLI paired IDE'], approve);
      assert.equal(paired.code, 0); const repaired = validateClientProfile(await profiles.load()); assert.notEqual(repaired.clientId, clientId);
      const ref = reference(repaired.clientId); owned.add(ref);
      const fresh = (await credentials.get(ref))!; secrets.push(fresh);
      assert.equal((await new SocketProbeClient(config.port, fresh).read('synthetic.alpha', signal)).data.length, 7);
      await assert.rejects(bridge.read('synthetic.alpha', signal), config.preferencesUI ? /UNAUTHENTICATED/ : /NOT_ACTIVE/);
      if (config.preferencesUI) { await ui('ui-revoke'); await ui('ui-accept'); } else await control('pair-revoke-active');
      await assert.rejects(client.recover(), /PAIRING_RESTART_REQUIRED/);
    });
    await check('authenticated-probe-stop', async () => { assert.deepEqual(await socketRequest(config.port, config.token, 'stop'), { stopped: true }); });
    if (editor) await check('vscode-cached-tool-denies-after-host-stops', async () => { await editor!.run('host-unavailable'); });
  }
  await check('host-and-profile-metadata-contain-no-raw-secret', async () => {
    const content = await readFile(join(config.controlDir, 'synthetic-pairing.json'), 'utf8') + await readFile(profiles.path, 'utf8');
    for (const secret of secrets) assert.equal(content.includes(secret), false);
  });
} catch { retained = false; results.push({ name: 'host-pairing-chain-completed', passed: false }); }
finally {
  if (editor) {
    try { await editor.close(); results.push({ name: 'isolated-vscode-exits-and-stops-its-mcp-child', passed: true }); }
    catch { results.push({ name: 'isolated-vscode-exits-and-stops-its-mcp-child', passed: false }); }
    try { await editor.assertNoSecrets(secrets); results.push({ name: 'vscode-config-and-text-reports-contain-no-raw-secret', passed: true }); }
    catch { results.push({ name: 'vscode-config-and-text-reports-contain-no-raw-secret', passed: false }); }
  }
  if (!retained) for (const ref of owned) {
    try { await credentials.remove(ref); results.push({ name: 'owned-credential-cleanup-confirmed', passed: (await credentials.inspect(ref)).found === false }); }
    catch { results.push({ name: 'owned-credential-cleanup-confirmed', passed: false }); }
  }
  try { await profiles.close(); results.push({ name: 'profile-lock-released', passed: true }); } catch { results.push({ name: 'profile-lock-released', passed: false }); }
  // Host has finished writing diagnostics before the final round's log check.
  if (!config.leaveRunning) await delay(200);
  try {
    for (const name of ['stdout.log','stderr.log','stdout-restart.log','stderr-restart.log','stdout-hostrestart.log','stderr-hostrestart.log','restart-chain-stdout.log','restart-chain-stderr.log']) {
      let content: string; try { content = await readFile(join(config.controlDir, '..', name), 'utf8'); } catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue; throw error; }
      assert.ok(secrets.every(secret => !content.includes(secret)));
    }
    assert.ok(secrets.every(secret => !JSON.stringify(results).includes(secret)));
    results.push({ name: 'captured-logs-and-report-no-raw-secret', passed: true });
  } catch { results.push({ name: 'captured-logs-and-report-no-raw-secret', passed: false }); }
  await writeFile(config.output, JSON.stringify(results, null, 2)); secrets.length = 0;
}
process.exitCode = results.some(result => !result.passed) || (!retained && config.leaveRunning) ? 1 : 0;

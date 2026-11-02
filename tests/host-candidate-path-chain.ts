/** One stage of an isolated A -> B -> A path test; never a cross-version upgrade claim. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { readCandidateContext, recheckCandidateContext } from './candidate-context.js';
import { VSCodeClient } from './vscode-client.js';
import { readSyntheticStateRoot } from '../src/synthetic-state.js';
import { profileWorkspace } from '../src/profile-workspace.js';
import { validateClientProfile } from '../src/pairing-client.js';
import { socketRequest } from '../src/socket-probe-client.js';

let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const id = z.string().regex(/^[a-f0-9]{32}$/), sha = z.string().regex(/^[a-f0-9]{64}$/);
const config = z.object({ port: z.number().int(), token: sha, output: z.string(), controlDir: z.string(), instanceId: z.string().uuid(), pairingRunId: id,
  vscodeExe: z.string(), phase: z.enum(['initial','forward','rollback']), candidate: z.object({ id, manifestSha256: sha, stateRoot: z.string() }).strict() }).strict().parse(JSON.parse(input));
const candidate = await readCandidateContext(fileURLToPath(new URL(`../../.artifacts/package-${config.candidate.id}/payload`, import.meta.url)), config.candidate.manifestSha256, config.candidate.stateRoot);
const state = await readSyntheticStateRoot(config.candidate.stateRoot), workspace = profileWorkspace(config.pairingRunId, state);
const baselinePath = join(workspace.directory, 'path-switch-baseline.json');
const baselineSchema = z.object({ instanceId: z.literal(config.instanceId), clientId: z.string().uuid(), credentialRef: z.string().regex(/^c-[a-f0-9]{32}$/), namespace: z.literal(workspace.namespace),
  authority: sha, profile: sha, connection: sha, ownership: sha }).strict();
const results: {name: string; passed: boolean}[] = [], secrets = [config.token], outputs: string[] = [];
let editor: VSCodeClient | undefined;
async function check(name: string, action: () => Promise<void>) {
  try { await action(); results.push({ name, passed: true }); }
  catch { results.push({ name, passed: false }); throw new Error('Synthetic candidate path check failed'); }
}
async function control(operation: string) {
  const resultPath = join(config.controlDir, 'lifecycle-result.json'), requestPath = join(config.controlDir, 'lifecycle-request.json');
  await unlink(resultPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(requestPath + '.tmp', JSON.stringify({ operation })); await rename(requestPath + '.tmp', requestPath);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try { const result = JSON.parse(await readFile(resultPath, 'utf8')); assert.equal(result.operation, operation); assert.equal(result.passed, true); return result; }
    catch (error) { if (!(error instanceof SyntaxError) && (error as {code?: string}).code !== 'ENOENT') throw error; }
    await delay(25);
  }
  throw new Error('Trusted path control timeout');
}
async function command(operation: string, extra: string[] = [], approve = false) {
  const child = spawn(process.execPath, [candidate.cliPath, operation, '--synthetic-profile', config.pairingRunId, '--synthetic-state-root', state.root, ...extra],
    { stdio: ['ignore','pipe','pipe'], windowsHide: true });
  const exited = once(child, 'exit'); let stdout = '', stderr = '', line = '', approval: Promise<void> | undefined, badOutput = false;
  child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 16384) { badOutput = true; child.kill(); } });
  child.stderr.on('data', chunk => {
    stderr += String(chunk); line += String(chunk); if (stderr.length > 16384) { badOutput = true; child.kill(); }
    if (approve && !approval && line.includes('\n')) {
      try {
        const waiting = JSON.parse(line.slice(0, line.indexOf('\n'))); assert.equal(waiting.state, 'waiting'); assert.match(waiting.verificationCode, /^\d{6}$/);
        approval = (async () => { const view = (await control('ui-review')).ui; assert.equal(view.defaultCancel, true); assert.equal(view.codeValid, true); await control('ui-accept'); })();
        void approval.catch(() => child.kill());
      } catch { badOutput = true; child.kill(); }
    }
  });
  const timer = setTimeout(() => child.kill(), 20000);
  try { const [code, signal] = await exited; await approval; outputs.push(stdout, stderr); assert.equal(badOutput, false); assert.equal(signal, null); assert.equal(code, 0); return JSON.parse(stdout); }
  finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); }
}
async function snapshot() {
  const profileText = await readFile(join(workspace.directory, 'profile.json'), 'utf8'), profile = validateClientProfile(JSON.parse(profileText));
  assert.equal(profile.instanceId, config.instanceId); assert.equal(profile.state, 'active');
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  return baselineSchema.parse({ instanceId: config.instanceId, clientId: profile.clientId, credentialRef: profile.credentialRef, namespace: workspace.namespace,
    authority: hash(await readFile(join(config.controlDir, 'synthetic-pairing.json'), 'utf8')), profile: hash(profileText),
    connection: hash(await readFile(join(workspace.directory, 'connection.json'), 'utf8')), ownership: hash(await readFile(join(workspace.directory, 'owned-targets.json'), 'utf8')) });
}
try {
  await check('native-addon-manager-resolves-selected-candidate-bootstrap', async () => {
    const result = await control('addon-location'); assert.equal(fileURLToPath(result.location).toLowerCase(), join(candidate.addonPath, 'bootstrap.js').toLowerCase());
  });
  if (config.phase === 'initial') await check('only-initial-path-pairs-through-native-confirmation', async () => {
    await control('ui-open'); await control('ui-start');
    const paired = await command('pair', ['--instance',config.instanceId,'--port',String(config.port),'--name','Synthetic candidate path client'], true);
    assert.equal(paired.state, 'active'); await control('ui-close');
  });
  let baseline: z.infer<typeof baselineSchema>;
  if (config.phase === 'initial') {
    baseline = await snapshot(); await writeFile(baselinePath, JSON.stringify(baseline), { flag: 'wx' });
  } else {
    baseline = baselineSchema.parse(JSON.parse(await readFile(baselinePath, 'utf8')));
    await check('path-change-preserves-authority-profile-connection-and-owned-targets', async () => { assert.deepEqual(await snapshot(), baseline); });
  }
  await check('same-exact-credential-target-authenticates-without-repair-or-new-approval', async () => {
    assert.deepEqual(await workspace.credentials.inspect(baseline.credentialRef), {found:true,type:1,persistence:2});
    const token = await workspace.credentials.get(baseline.credentialRef); assert.ok(token); secrets.push(token);
    assert.equal((await command('doctor')).state, 'ready');
  });
  await check('real-vscode-loads-selected-package-and-pages-with-original-grant', async () => {
    const generated = await command('config');
    editor = new VSCodeClient(join(config.controlDir, '..', 'vscode-path-' + config.phase), config.vscodeExe);
    await editor.start(generated, candidate); await editor.run('pages'); await editor.run('beta-denied');
  });
  await check('path-read-does-not-migrate-state-or-expand-authorization', async () => { assert.deepEqual(await snapshot(), baseline); await recheckCandidateContext(candidate); });
  await check('selected-path-editor-and-mcp-exit-before-next-package', async () => { await editor!.close(); });
  await check('authenticated-path-stage-stop', async () => { assert.deepEqual(await socketRequest(config.port, config.token, 'stop'), { stopped:true }); });
} catch { process.exitCode = 1; }
finally {
  if (editor) {
    try { await editor.close(); await editor.assertNoSecrets(secrets); results.push({name:'path-editor-cleanup-and-no-raw-secret',passed:true}); }
    catch { results.push({name:'path-editor-cleanup-and-no-raw-secret',passed:false}); }
  }
  try { assert.ok(outputs.every(text => secrets.every(secret => !text.includes(secret)))); results.push({name:'path-cli-output-no-raw-secret',passed:true}); }
  catch { results.push({name:'path-cli-output-no-raw-secret',passed:false}); }
  try {
    for (const name of ['stdout.log','stderr.log','stdout-restart.log','stderr-restart.log','stdout-recovered.log','stderr-recovered.log']) {
      let text: string;
      try { text = await readFile(join(config.controlDir, '..', name), 'utf8'); }
      catch (error) { if ((error as {code?: string}).code === 'ENOENT') continue; throw error; }
      assert.ok(secrets.every(secret => !text.includes(secret)));
    }
    for (const path of [join(config.controlDir, 'synthetic-pairing.json'), join(workspace.directory, 'profile.json'), baselinePath]) {
      let text: string;
      try { text = await readFile(path, 'utf8'); } catch (error) { if ((error as {code?: string}).code === 'ENOENT') continue; throw error; }
      assert.ok(secrets.every(secret => !text.includes(secret)));
    }
    results.push({name:'path-host-logs-and-state-no-raw-secret',passed:true});
  } catch { results.push({name:'path-host-logs-and-state-no-raw-secret',passed:false}); }
  await workspace.close(); await writeFile(config.output, JSON.stringify(results, null, 2)); secrets.length = 0;
}
if (results.some(result => !result.passed)) process.exitCode = 1;

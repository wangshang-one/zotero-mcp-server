import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpath, mkdtemp, mkdir, writeFile, readFile, rm, symlink, unlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readSyntheticStateRoot, syntheticCredentialNamespace, type SyntheticStateRoot } from '../src/synthetic-state.js';
import { profileWorkspace, validateConnection } from '../src/profile-workspace.js';
import { prepareEditorWorkspace } from './vscode-workspace.js';

async function fixture(action: (directory: string, root: SyntheticStateRoot) => Promise<void>) {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'zmp-state-')), stateId = randomUUID().replace(/-/g, ''), root = join(directory, 'state-' + stateId);
  await mkdir(root); await writeFile(join(root, 'synthetic-state.json'), JSON.stringify({ schemaVersion: 1, syntheticOnly: true, stateId }));
  try { await action(directory, await readSyntheticStateRoot(root)); }
  finally {
    assert.equal(dirname(resolve(directory)), parent); assert.match(basename(directory), /^zmp-state-/);
    await rm(directory, { recursive: true, force: true });
  }
}
test('synthetic state requires an existing absolute marked directory and rejects foreign identity, unknown format and junctions', async () => fixture(async (directory, state) => {
  await assert.rejects(readSyntheticStateRoot('relative/state-' + state.stateId), /INVALID_SYNTHETIC_STATE_ROOT/);
  const unmarked = join(directory, 'state-' + 'b'.repeat(32)); await mkdir(unmarked);
  await assert.rejects(readSyntheticStateRoot(unmarked), /INVALID_SYNTHETIC_STATE_ROOT/); assert.deepEqual(await readdir(unmarked), []);
  const marker = join(state.root, 'synthetic-state.json'), original = await readFile(marker);
  for (const value of [{ schemaVersion: 99, syntheticOnly: true, stateId: state.stateId }, { schemaVersion: 1, syntheticOnly: true, stateId: 'c'.repeat(32) },
    { schemaVersion: 1, syntheticOnly: true, stateId: state.stateId, extra: true }]) {
    await writeFile(marker, JSON.stringify(value)); await assert.rejects(readSyntheticStateRoot(state.root), /INVALID_SYNTHETIC_STATE_ROOT/);
  }
  await writeFile(marker, original); const link = join(directory, 'state-' + 'd'.repeat(32));
  await symlink(state.root, link, 'junction');
  try { await assert.rejects(readSyntheticStateRoot(link), /INVALID_SYNTHETIC_STATE_ROOT/); } finally { await unlink(link); }
  const ancestorLink = join(directory, 'alias'); await symlink(directory, ancestorLink, 'junction');
  try { await assert.rejects(readSyntheticStateRoot(join(ancestorLink, basename(state.root))), /INVALID_SYNTHETIC_STATE_ROOT/); }
  finally { await unlink(ancestorLink); }
  assert.throws(() => profileWorkspace('a'.repeat(32), { ...state }), /INVALID_SYNTHETIC_STATE_ROOT/);
}));
test('marked state isolates profile files and credential namespaces, and marker changes fail closed while leased', async () => fixture(async (directory, state) => {
  const id = 'a'.repeat(32), first = profileWorkspace(id, state);
  const secondId = randomUUID().replace(/-/g, ''), secondPath = join(directory, 'state-' + secondId); await mkdir(secondPath);
  await writeFile(join(secondPath, 'synthetic-state.json'), JSON.stringify({ schemaVersion: 1, syntheticOnly: true, stateId: secondId }));
  const secondState = await readSyntheticStateRoot(secondPath), second = profileWorkspace(id, secondState);
  assert.notEqual(first.namespace, second.namespace); assert.notEqual(first.namespace, syntheticCredentialNamespace(id));
  assert.equal(first.namespace, syntheticCredentialNamespace(id, await readSyntheticStateRoot(state.root)));
  const value = validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: randomUUID(), host: '127.0.0.1', port: 24119, bridgeVersion: 1 });
  try {
    await first.connections.save(value); assert.deepEqual(await first.connections.load(), value); assert.equal(await second.connections.load(), undefined);
    assert.equal(dirname(first.connections.path), join(state.root, 'pairing-' + id));
    await writeFile(join(state.root, 'synthetic-state.json'), '{}');
    await assert.rejects(first.connections.load(), /INVALID_SYNTHETIC_STATE_ROOT/);
    await assert.rejects(first.connections.save(value), /INVALID_SYNTHETIC_STATE_ROOT/);
    assert.deepEqual(JSON.parse(await readFile(first.connections.path, 'utf8')), value);
  } finally { await first.close(); await second.close(); }
}));
test('CLI config carries the exact explicit state root and editor validation preserves it without credentials', async () => fixture(async (directory, state) => {
  const id = 'a'.repeat(32), instanceId = randomUUID(), clientId = randomUUID(), workspace = profileWorkspace(id, state);
  try {
    await workspace.profiles.save({ schemaVersion: 1, instanceId, clientId, credentialRef: 'c-' + clientId.replace(/-/g, ''), state: 'active' });
    await workspace.connections.save({ schemaVersion: 1, syntheticOnly: true, instanceId, host: '127.0.0.1', port: 24119, bridgeVersion: 1 });
  } finally { await workspace.close(); }
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const result = await new Promise<{ code: number | null; text: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'config','--synthetic-profile',id,'--synthetic-state-root',state.root], { windowsHide: true, stdio: ['ignore','pipe','ignore'] });
    let text = ''; child.stdout.on('data', chunk => { text += String(chunk); });
    child.once('error', reject); child.once('close', code => resolve({ code, text }));
  });
  assert.equal(result.code, 0); const config = JSON.parse(result.text), server = Object.values(config.servers)[0] as { args: string[] };
  assert.deepEqual(server.args, [cli,'serve','--synthetic-profile',id,'--synthetic-state-root',state.root]);
  const editor = join(directory, 'editor'); await prepareEditorWorkspace(editor, config);
  assert.deepEqual(JSON.parse(await readFile(join(editor, 'workspace/.vscode/mcp.json'), 'utf8')), config);
}));

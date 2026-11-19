import test from 'node:test';
import assert from 'node:assert/strict';
import { realpath, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { editorEnvironment, prepareEditorWorkspace } from './vscode-workspace.js';

const profile = 'a'.repeat(32);
const config = () => ({ servers: { [`zotero-mcp-synthetic-${profile.slice(0,8)}`]: { type: 'stdio', command: process.execPath,
  args: [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'serve', '--synthetic-profile', profile] } } });
test('isolated editor cannot inherit editor IPC or caller-provided GitHub tokens', () => {
  const source = { VSCODE_IPC_HOOK: 'daily', ELECTRON_RUN_AS_NODE: '1', GITHUB_TOKEN: 'test-secret', GH_TOKEN: 'test-secret', PATH: 'kept', COPILOT_HOME: 'daily' };
  const env = editorEnvironment('owned', source);
  assert.equal(env.VSCODE_IPC_HOOK, undefined); assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined); assert.equal(env.GH_TOKEN, undefined); assert.equal(env.PATH, 'kept');
  assert.equal(env.COPILOT_HOME, join('owned','copilot-home')); assert.equal(source.COPILOT_HOME, 'daily');
});
test('manual editor configuration has only the intended synthetic CLI and preserves trust prompts', async () => {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'zmp-editor-'));
  try {
    const launch = await prepareEditorWorkspace(directory, config());
    assert.deepEqual(JSON.parse(await readFile(join(directory,'workspace/.vscode/mcp.json'),'utf8')), config());
    assert.ok(!launch.args.some(arg => /extensionTest|extensionDevelopment|disable-workspace-trust/.test(arg)));
    assert.deepEqual(launch.environment, { COPILOT_HOME: join(directory,'copilot-home') });
  } finally {
    assert.equal(dirname(resolve(directory)), parent); assert.match(basename(directory), /^zmp-editor-/);
    await rm(directory, { recursive: true, force: true });
  }
});
test('editor setup refuses additional secret fields and commands before writing files', async () => {
  for (const override of [{ env: { TOKEN: 'test-secret' } }, { command: 'other.exe' }, { args: ['other.js','serve','--synthetic-profile',profile] }]) {
    const changed = config(); Object.assign(Object.values(changed.servers)[0]!, override);
    await assert.rejects(prepareEditorWorkspace('unused', changed));
  }
});

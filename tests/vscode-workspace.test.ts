import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { editorArguments, editorEnvironment } from './vscode-workspace.js';

test('isolated editor cannot inherit editor IPC or caller-provided GitHub tokens', () => {
  const source = {
    VSCODE_IPC_HOOK: 'daily',
    ELECTRON_RUN_AS_NODE: '1',
    GITHUB_TOKEN: 'test-secret',
    GH_TOKEN: 'test-secret',
    PATH: 'kept',
    COPILOT_HOME: 'daily',
  };
  const env = editorEnvironment('owned', source);
  assert.equal(env.VSCODE_IPC_HOOK, undefined);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.PATH, 'kept');
  assert.equal(env.COPILOT_HOME, join('owned', 'copilot-home'));
  assert.equal(source.COPILOT_HOME, 'daily');
});
test('isolated editor launch uses only owned user-data and extension directories', () => {
  const args = editorArguments('owned');
  assert.deepEqual(args, [
    join('owned', 'workspace'),
    '--new-window',
    '--user-data-dir',
    join('owned', 'user-data'),
    '--extensions-dir',
    join('owned', 'extensions'),
    '--skip-welcome',
    '--skip-release-notes',
  ]);
});

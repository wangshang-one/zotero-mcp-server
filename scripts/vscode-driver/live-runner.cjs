// Test-only driver: invokes VS Code's real MCP client, no provider/tool mocks.
const vscode = require('vscode'),
  fs = require('node:fs/promises'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const root = path.dirname(__dirname),
  sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function wait(fn) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  }
  throw new Error('DEADLINE');
}
async function lens(action) {
  const uri = vscode.Uri.file(path.join(root, 'workspace/.vscode/mcp.json'));
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  const selected = await wait(async () =>
    (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri))?.find(
      (row) => row.command?.command === 'workbench.mcp.' + action + 'Server',
    ),
  );
  await vscode.commands.executeCommand(selected.command.command, ...(selected.command.arguments || []));
}
exports.run = async () => {
  const checks = [];
  let stage = 'start';
  const check = (name, value) => {
    checks.push({ name, passed: !!value });
    assert.ok(value, name);
  };
  try {
    const context = JSON.parse(await fs.readFile(path.join(root, 'probe-context.json'), 'utf8'));
    await lens('start');
    stage = 'discover';
    const tools = await wait(
      () =>
        vscode.lm.tools.filter((tool) => /library_|tracker_/.test(tool.name)).length >= 12 &&
        vscode.lm.tools.filter((tool) => /library_|tracker_/.test(tool.name)),
    );
    check('real-editor-twelve-local-tools', tools.length === 12);
    const invoke = async (suffix, input) => {
      const tool = tools.find((tool) => tool.name.endsWith(suffix));
      assert.ok(tool);
      const result = await vscode.lm.invokeTool(
        tool.name,
        { input, toolInvocationToken: undefined },
        new vscode.CancellationTokenSource().token,
      );
      return result.content
        .filter((part) => part instanceof vscode.LanguageModelTextPart)
        .map((part) => part.value)
        .join('\n');
    };
    stage = 'read';
    const one = JSON.parse(await invoke('library_items', { libraryID: context.libraryID, limit: 2 }));
    check('real-editor-library-page', one.data.rows.length === 2 && one.data.total === 1200);
    const two = JSON.parse(
      await invoke('library_items', { libraryID: context.libraryID, limit: 2, cursor: one.nextCursor }),
    );
    check(
      'real-editor-bound-cursor',
      two.data.rows.length === 2 && two.data.rows[0].item.key !== one.data.rows[0].item.key,
    );
    check(
      'real-editor-tracker-production-source',
      JSON.parse(await invoke('tracker_records', { limit: 2 })).schema === 'tracker.read.result.v1',
    );
    stage = 'restart';
    await lens('restart');
    await sleep(700);
    check(
      'real-editor-stdio-server-restart',
      JSON.parse(await invoke('library_items', { libraryID: context.libraryID, limit: 2 })).data.rows
        .length === 2,
    );
    await lens('stop');
    await fs.writeFile(
      path.join(root, 'result.json'),
      JSON.stringify(
        {
          passed: true,
          vscodeVersion: vscode.version,
          modelRequestSent: false,
          trustPromptTested: false,
          checks,
        },
        null,
        2,
      ),
    );
  } catch {
    await fs.writeFile(
      path.join(root, 'result.json'),
      JSON.stringify({ passed: false, stage, checks }, null, 2),
    );
    throw new Error('LOCAL_EDITOR_ACCEPTANCE_FAILED');
  }
};

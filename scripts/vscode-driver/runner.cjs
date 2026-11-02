// Loaded by VS Code's extension test runner only in an owned synthetic workspace.
// Calls the editor's real MCP client through its public language-model tool API.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = path.dirname(__dirname);
let stage = 'environment', tool;
const codes = ['FORBIDDEN','NOT_ACTIVE','SERVICE_UNAVAILABLE','PROVIDER_UNAVAILABLE','BRIDGE_UNAVAILABLE','CONNECTION_CLOSED','INTERNAL_ERROR','CANCELLED','TIMEOUT'];
const operations = [];
function codeFor(error) {
  if (codes.includes(error?.code)) return error.code;
  const message = error instanceof Error ? error.message : String(error);
  return codes.find(code => message.includes(code)) || (/cancel/i.test(message) ? 'CANCELLED' : 'CHECK_FAILED');
}
async function save(name, value) {
  await fs.writeFile(path.join(root, name + '.tmp'), JSON.stringify(value));
  await fs.rename(path.join(root, name + '.tmp'), path.join(root, name));
}
async function respond(value) { value = { ...value, driverPid: process.pid }; operations.push(value); await save('operations.json', operations); await save('response.json', value); }
async function waitFor(read, milliseconds = 15000) {
  const end = Date.now() + milliseconds;
  while (Date.now() < end) { const result = await read(); if (result) return result; await delay(100); }
  throw new Error('Bounded test wait expired');
}
async function codeLens(action) {
  const uri = vscode.Uri.file(path.join(root, 'workspace', '.vscode', 'mcp.json'));
  const doc = await vscode.workspace.openTextDocument(uri); await vscode.window.showTextDocument(doc);
  // Execute the native action supplied by the editor for this exact file.
  // Its command ID is a version-specific test detail, not a product API.
  const lens = await waitFor(async () => (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri))
    ?.find(item => item.command?.command === 'workbench.mcp.' + action + 'Server'));
  await vscode.commands.executeCommand(lens.command.command, ...(lens.command.arguments || []));
}
async function invoke(input, cancelAfter) {
  const cancel = new vscode.CancellationTokenSource();
  const timer = setTimeout(() => cancel.cancel(), cancelAfter ?? 6000);
  try {
    const result = await vscode.lm.invokeTool(tool.name, { input, toolInvocationToken: undefined }, cancel.token);
    const text = result.content.filter(part => part instanceof vscode.LanguageModelTextPart).map(part => part.value).join('\n');
    if (codes.includes(text)) throw new Error(text);
    return text;
  } finally { clearTimeout(timer); cancel.dispose(); }
}
async function pages(degraded = false) {
  const ids = [], pageSizes = [], requestIds = new Set(); let cursor, revision;
  do {
    const result = JSON.parse(await invoke({ provider: 'synthetic.alpha', limit: 2, ...(cursor ? { cursor } : {}) }));
    assert.deepEqual(Object.keys(result).sort(), ['requestId','providerId','capabilityId','revision','synthetic','data','coverage','warnings',
      ...(Object.hasOwn(result, 'nextCursor') ? ['nextCursor'] : [])].sort());
    assert.match(result.requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
    assert.equal(requestIds.has(result.requestId), false); requestIds.add(result.requestId);
    assert.equal(result.capabilityId, 'synthetic.read'); assert.ok(Number.isSafeInteger(result.revision) && result.revision >= 0);
    revision ??= result.revision; assert.equal(result.revision, revision);
    assert.equal(result.synthetic, true); assert.equal(result.providerId, 'synthetic.alpha'); assert.ok(Array.isArray(result.data));
    assert.ok(result.data.length > 0 && result.data.length <= 2);
    result.data.forEach(row => {
      assert.deepEqual(Object.keys(row).sort(), ['id','title']); assert.equal(typeof row.id, 'string'); assert.ok(row.id.length > 0 && row.id.length <= 128);
      assert.equal(row.title, 'Synthetic record ' + ids.length); ids.push(row.id);
    });
    cursor = result.nextCursor; assert.ok(cursor === undefined || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 100));
    assert.deepEqual(result.coverage, { basis: 'synthetic-fixture', returned: result.data.length, hasMore: cursor !== undefined });
    assert.deepEqual(result.warnings, degraded ? ['PROVIDER_DEGRADED'] : []);
    pageSizes.push(result.data.length); assert.ok(ids.length <= 7);
  } while (cursor);
  assert.deepEqual(pageSizes, [2,2,2,1]); assert.equal(new Set(ids).size, 7);
  return { records: ids.length, synthetic: true, pageSizes, providerContractVersion: 2, capabilityId: 'synthetic.read',
    uniqueRequestIds: requestIds.size, revision, warnings: degraded ? ['PROVIDER_DEGRADED'] : [], coverageChecked: true };
}
async function denied(provider, expected) {
  try { await invoke({ provider }); } catch (error) {
    const code = codeFor(error); if (!expected.includes(code)) throw Object.assign(new Error('Unexpected synthetic error code'), { code }); return { code };
  }
  throw new Error('Expected denied tool call returned successfully');
}
exports.run = async () => {
  let failed = false;
  try {
    assert.equal(vscode.workspace.workspaceFolders?.length, 1);
    assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath.toLowerCase(), path.join(root, 'workspace').toLowerCase());
    assert.equal(process.env.COPILOT_HOME?.toLowerCase(), path.join(root, 'copilot-home').toLowerCase());
    const config = JSON.parse(await fs.readFile(path.join(root, 'workspace', '.vscode', 'mcp.json'), 'utf8'));
    assert.deepEqual(Object.keys(config), ['servers']); assert.equal(Object.keys(config.servers).length, 1);
    const server = Object.values(config.servers)[0]; assert.equal(server.type, 'stdio'); assert.equal(server.args[1], 'serve');
    assert.equal(server.args[2], '--synthetic-profile'); assert.match(server.args[3], /^[a-f0-9]{32}$/);
    assert.ok(server.args.length === 4 || (server.args.length === 6 && server.args[4] === '--synthetic-state-root' && path.isAbsolute(server.args[5])));
    assert.deepEqual(Object.keys(server).sort(), ['args','command','type']);
    const copilot = vscode.extensions.getExtension('GitHub.copilot-chat') || vscode.extensions.all.find(extension => /copilot/i.test(extension.id));
    let githubAccounts = null;
    try { githubAccounts = (await Promise.race([vscode.authentication.getAccounts('github'), delay(3000).then(() => { throw new Error(); })])).length; } catch { /* Unknown is distinct from signed out. */ }
    await save('environment.json', { vscodeVersion: vscode.version, copilotVisibleToExtensionHost: Boolean(copilot), copilotVersion: copilot?.packageJSON.version,
      githubAccounts, driverMode: 'extension-tests', modelRequestSent: false, trustPromptTested: false });
    stage = 'start-code-lens'; await codeLens('start');
    stage = 'discover-tools';
    tool = await waitFor(() => { const matches = vscode.lm.tools.filter(item => item.name.endsWith('synthetic_zotero_read')); assert.ok(matches.length <= 1); return matches[0]; });
    assert.ok(tool.inputSchema); await save('ready.json', { passed: true, tool: tool.name, driverPid: process.pid });
    const deadline = Date.now() + 300000;
    while (Date.now() < deadline) {
      const requestPath = path.join(root, 'request.json'); let request;
      try { request = JSON.parse(await fs.readFile(requestPath, 'utf8')); await fs.unlink(requestPath); }
      catch (error) { if (error.code === 'ENOENT') { await delay(50); continue; } throw error; }
      assert.deepEqual(Object.keys(request), ['operation']);
      assert.ok(['pages','degraded','provider-unavailable','beta-denied','source-off','paused','revoked','host-unavailable','host-interrupted','cancel','restart','stop'].includes(request.operation));
      stage = request.operation; let result;
      try {
        if (stage === 'pages') result = await pages();
        else if (stage === 'degraded') result = await pages(true);
        else if (stage === 'provider-unavailable') result = await denied('synthetic.alpha', ['PROVIDER_UNAVAILABLE']);
        else if (stage === 'beta-denied') result = await denied('synthetic.beta', ['FORBIDDEN']);
        else if (stage === 'source-off') result = await denied('synthetic.alpha', ['FORBIDDEN']);
        else if (stage === 'paused') result = await denied('synthetic.alpha', ['SERVICE_UNAVAILABLE']);
        else if (stage === 'revoked') result = await denied('synthetic.alpha', ['NOT_ACTIVE','FORBIDDEN']);
        else if (stage === 'host-unavailable') result = await denied('synthetic.alpha', ['BRIDGE_UNAVAILABLE','CONNECTION_CLOSED','SERVICE_UNAVAILABLE']);
        else if (stage === 'host-interrupted') result = await denied('synthetic.alpha', ['BRIDGE_UNAVAILABLE','CONNECTION_CLOSED']);
        else if (stage === 'cancel') {
          await assert.rejects(invoke({ provider: 'synthetic.alpha' }, 400), error => codeFor(error) === 'CANCELLED'); result = { cancelled: true };
        } else if (stage === 'restart') { await codeLens('restart'); result = await pages(); }
        else if (stage === 'stop') { await codeLens('stop'); await respond({ operation: stage, passed: true }); return; }
        else throw new Error('Unknown fixed operation');
        await respond({ operation: stage, passed: true, result });
      } catch (error) { failed = true; await respond({ operation: stage, passed: false, code: codeFor(error) }); }
    }
    throw new Error('Test driver lifetime expired');
  } catch (error) {
    await save('failure.json', { stage, code: codeFor(error) });
    await save('ready.json', { passed: false, stage }); throw new Error('Isolated VS Code synthetic check failed');
  } finally { if (failed) throw new Error('One or more isolated tool checks failed'); }
};

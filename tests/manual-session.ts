import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { profileWorkspace, recordOwnedTarget, validateConnection } from '../src/profile-workspace.js';
import { PairingClient } from '../src/pairing-client.js';
import { PairingSocketClient } from '../src/pairing-socket-client.js';
import { openProfileSession } from '../src/profile-session.js';
import { prepareEditorWorkspace } from './vscode-workspace.js';

let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const config = z.object({ sessionId: z.string().regex(/^[a-f0-9]{32}$/), instanceId: z.string().uuid(),
  pairingRunId: z.string().regex(/^[a-f0-9]{32}$/), port: z.number().int() }).strict().parse(JSON.parse(input));
assert.deepEqual(process.argv.slice(2), ['--manual-session', config.sessionId]);
const run = fileURLToPath(new URL(`../../.artifacts/listener-${config.sessionId}/`, import.meta.url));
const controlDir = join(run, 'profile'), workspace = profileWorkspace(config.pairingRunId), transport = new PairingSocketClient(config.port);
const results: { name: string; passed: boolean }[] = [];
async function control(operation: string) {
  const response = join(controlDir,'lifecycle-result.json'), request = join(controlDir,'lifecycle-request.json');
  await unlink(response).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(request + '.tmp', JSON.stringify({ operation })); await rename(request + '.tmp', request);
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    try { const value = JSON.parse(await readFile(response,'utf8')); assert.equal(value.operation, operation); assert.equal(value.passed, true); return value.ui; }
    catch (error) { if (!(error instanceof SyntaxError) && (error as { code?: string }).code !== 'ENOENT') throw error; }
    await delay(30);
  }
  throw new Error('Trusted UI deadline');
}
try {
  assert.equal(await workspace.profiles.load(), undefined); assert.equal(await workspace.connections.load(), undefined);
  await transport.verify(config.instanceId);
  await workspace.connections.save(validateConnection({ schemaVersion: 1, syntheticOnly: true, instanceId: config.instanceId, host: '127.0.0.1', port: config.port, bridgeVersion: 1 }));
  await control('ui-open'); await control('ui-start');
  const session = await transport.request('VS Code manual synthetic acceptance');
  const confirmation = await control('ui-review'); assert.equal(confirmation.defaultCancel, true); assert.equal(confirmation.sources, 1);
  await control('ui-accept');
  const reference = `c-${session.clientId.replace(/-/g,'')}`;
  assert.equal(await workspace.credentials.get(reference), undefined);
  await recordOwnedTarget(workspace.directory, config.instanceId, reference);
  const profile = await new PairingClient(config.instanceId, transport, workspace.credentials, workspace.profiles).complete(session);
  const connection = (await workspace.connections.load())!;
  const reader = await openProfileSession(connection, profile, workspace.credentials);
  const page = await reader.read('synthetic.alpha', new AbortController().signal) as { data: unknown[] };
  assert.equal(page.data.length, 7); await assert.rejects(reader.read('synthetic.beta', new AbortController().signal), /FORBIDDEN/);
  results.push({ name: 'manual-fixture-authorizes-alpha-only-and-denies-beta', passed: true });
  await workspace.close();
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const configuration = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [cli,'config','--synthetic-profile',config.pairingRunId], { windowsHide: true, stdio: ['ignore','pipe','ignore'] });
    let output = ''; const timer = setTimeout(() => child.kill(), 5000);
    child.stdout.on('data', chunk => { output += String(chunk); if (output.length > 8192) child.kill(); });
    child.once('error', reject); child.once('exit', code => { clearTimeout(timer); if (code === 0) resolve(output); else reject(new Error('Configuration failed')); });
  });
  assert.ok(!configuration.includes(session.sessionSecret));
  const editor = join(run, 'manual-editor'), launch = await prepareEditorWorkspace(editor, JSON.parse(configuration));
  await writeFile(join(run,'manual-launch.json'), JSON.stringify(launch));
  const psQuote = (text: string) => `'${text.replace(/'/g,"''")}'`;
  const command = `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${psQuote(join(dirname(dirname(cli)), '..', 'scripts/manual-acceptance.ps1'))}`;
  await writeFile(join(editor,'workspace','MANUAL_ACCEPTANCE.md'), `# 独立 Copilot 合成验收\n\n会话：${config.sessionId}\n\n此窗口只有生成的 Alpha/Beta 数据，未连接真实 Zotero Library 或 Citation Tracker。Alpha 已由测试夹具预配对，Beta 默认拒绝；这不是生产授权。\n\n1. 核对 .vscode/mcp.json 后自行决定信任此测试工作区。\n2. 在本窗口手动登录 GitHub，记录 Copilot 的会话类型和模型；脚本不登录、不发模型请求。\n3. 在 Chat 的工具列表中查找 synthetic_zotero_read。若未启动，使用 MCP: List Servers 启动。\n4. 发送下方测试提问，检查实际工具调用和结果，而不只看文字回答。\n5. 重启测试宿主后再次读取；在测试 Zotero 的 MCP 设置中关闭来源、暂停或撤销，确认后续调用拒绝。\n6. 完成后运行停止命令。关闭测试编辑器或会话到期也会结束并清理桥接测试凭据。\n\n测试提问：请调用 synthetic_zotero_read，分页读取 synthetic.alpha 的全部记录，报告条数与标题，并明确说明分析仅基于合成测试数据；再尝试 synthetic.beta，报告实际拒绝，不要编造数据。\n\n重启宿主（保持本窗口打开）：\n\n\`\`\`powershell\n${command} -Action RestartHost -Session ${config.sessionId}\n\`\`\`\n\n停止并清理桥接凭据：\n\n\`\`\`powershell\n${command} -Action Stop -Session ${config.sessionId}\n\`\`\`\n\n若所有者被系统强杀，可用同一停止命令，在确认系统会话锁已释放后恢复清理。已有 GitHub 登录由客户端管理，脚本不读取或删除账号凭据。\n`);
  results.push({ name: 'manual-workspace-uses-cli-configuration-without-test-or-trust-bypass-flags', passed: true });
} catch { results.push({ name: 'manual-session-preparation', passed: false }); process.exitCode = 1; }
finally { await workspace.close(); await writeFile(join(run,'manual-setup-result.json'), JSON.stringify(results, null, 2)); }

import { mkdir, writeFile, readFile, copyFile, open } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { editorEnvironment, editorArguments } from '../dist/tests/vscode-workspace.js';
import assert from 'node:assert/strict';
export async function probeLiveVSCode(run, configuration, libraryID) {
  const directory = join(run, 'editor'),
    scripts = dirname(fileURLToPath(import.meta.url)),
    code = join(scripts, '../.artifacts/runtimes/vscode-win32-x64-1.143.1/Code.exe');
  for (const folder of ['workspace/.vscode', 'user-data/User', 'extensions', 'copilot-home', 'driver'])
    await mkdir(join(directory, folder), { recursive: true });
  await writeFile(join(directory, 'workspace/.vscode/mcp.json'), JSON.stringify(configuration));
  await writeFile(join(directory, 'probe-context.json'), JSON.stringify({ libraryID }));
  await writeFile(
    join(directory, 'user-data/User/settings.json'),
    JSON.stringify({
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      'extensions.autoUpdate': false,
      'extensions.autoCheckUpdates': false,
      'extensions.ignoreRecommendations': true,
      'git.enabled': false,
      'workbench.startupEditor': 'none',
      'workbench.enableExperiments': false,
      'chat.mcp.discovery.enabled': {
        'claude-desktop': false,
        copilot: false,
        windsurf: false,
        'cursor-global': false,
        'cursor-workspace': false,
      },
      'chat.mcp.autostart': 'never',
    }),
  );
  for (const [source, target] of [
    ['package.json', 'package.json'],
    ['extension.cjs', 'extension.cjs'],
    ['live-runner.cjs', 'runner.cjs'],
  ])
    await copyFile(join(scripts, 'vscode-driver', source), join(directory, 'driver', target));
  const stdout = await open(join(directory, 'stdout.log'), 'w'),
    stderr = await open(join(directory, 'stderr.log'), 'w');
  let child;
  try {
    child = spawn(
      code,
      [
        ...editorArguments(directory),
        '--extensionDevelopmentPath',
        join(directory, 'driver'),
        '--extensionTestsPath',
        join(directory, 'driver/runner.cjs'),
        '--disable-workspace-trust',
      ],
      { env: editorEnvironment(directory), windowsHide: true, stdio: ['ignore', stdout.fd, stderr.fd] },
    );
    await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error('EDITOR_DEADLINE')), 90000);
      child.once('error', (error) => {
        clearTimeout(timer);
        fail(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        code === 0 ? done() : fail(new Error('EDITOR_FAILED'));
      });
    });
    const result = JSON.parse(await readFile(join(directory, 'result.json'), 'utf8'));
    assert.equal(result.passed, true);
    return result;
  } finally {
    await stdout.close();
    await stderr.close();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise((done) => {
        const cleanup = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        cleanup.once('exit', done);
        cleanup.once('error', done);
      });
    }
  }
}

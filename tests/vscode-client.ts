import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, readFile, writeFile, rename, unlink, open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareEditorWorkspace, editorEnvironment } from './vscode-workspace.js';
import type { CandidateContext } from './candidate-context.js';

/** Test harness for the real editor, not an SDK MCP client or a model mock. */
export class VSCodeClient {
  private child: ChildProcess | undefined;
  private exited: Promise<unknown> | undefined;
  private launchFailed = false;
  private driverPid: number | undefined;
  constructor(private readonly directory: string, private readonly executable: string) {}
  private async waitFile(name: string, milliseconds: number) {
    const deadline = Date.now() + milliseconds;
    while (Date.now() < deadline) {
      try { return JSON.parse(await readFile(join(this.directory, name), 'utf8')) as Record<string, unknown>; }
      catch (error) { if (!(error instanceof SyntaxError) && (error as { code?: string }).code !== 'ENOENT') throw error; }
      if (this.launchFailed || this.child?.exitCode !== null || this.child?.signalCode !== null) throw Object.assign(new Error('Isolated editor exited before report'), { code: 'VSCODE_EXITED' });
      await delay(100);
    }
    throw new Error('Isolated editor report deadline exceeded');
  }
  async start(configuration: object, candidate?: CandidateContext) {
    const launch = await prepareEditorWorkspace(this.directory, configuration, candidate);
    await cp(fileURLToPath(new URL('../../scripts/vscode-driver/', import.meta.url)), join(this.directory, 'driver'), { recursive: true });
    const env = editorEnvironment(this.directory);
    const stdout = await open(join(this.directory, 'stdout.log'), 'w'), stderr = await open(join(this.directory, 'stderr.log'), 'w');
    try {
      this.child = spawn(this.executable, [...launch.args, '--extensionDevelopmentPath', join(this.directory, 'driver'),
        '--extensionTestsPath', join(this.directory, 'driver/runner.cjs'), '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'],
      { env, windowsHide: true, stdio: ['ignore',stdout.fd,stderr.fd] });
      this.exited = new Promise(resolve => {
        this.child!.once('error', () => { this.launchFailed = true; resolve(undefined); });
        this.child!.once('exit', (code, signal) => {
          void writeFile(join(this.directory, 'process.json'), JSON.stringify({ code, signal })).then(() => resolve(undefined), () => resolve(undefined));
        });
      });
    } finally { await stdout.close(); await stderr.close(); }
    const ready = await this.waitFile('ready.json', 60000); assert.equal(ready.passed, true);
    assert.ok(Number.isSafeInteger(ready.driverPid)); this.driverPid = ready.driverPid as number;
    return this.waitFile('environment.json', 1000);
  }
  identity() {
    assert.ok(this.child?.pid && this.driverPid && !this.launchFailed); assert.equal(this.child.exitCode, null); assert.equal(this.child.signalCode, null);
    return { editorPid: this.child.pid, driverPid: this.driverPid };
  }
  async run(operation: 'pages' | 'degraded' | 'provider-unavailable' | 'beta-denied' | 'source-off' | 'paused' | 'revoked' | 'host-unavailable' | 'host-interrupted' | 'cancel' | 'restart' | 'stop') {
    const target = join(this.directory, 'response.json');
    await unlink(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await writeFile(join(this.directory, 'request.tmp'), JSON.stringify({ operation }));
    await rename(join(this.directory, 'request.tmp'), join(this.directory, 'request.json'));
    const result = await this.waitFile('response.json', 25000);
    assert.equal(result.operation, operation); assert.equal(result.driverPid, this.driverPid); assert.equal(result.passed, true); return result;
  }
  async close() {
    if (!this.child) return;
    try {
      if (!this.launchFailed && this.child.exitCode === null && this.child.signalCode === null) {
        await this.run('stop');
        const ended = await Promise.race([this.exited!.then(() => true), delay(10000).then(() => false)]);
        assert.equal(ended, true); assert.equal(this.child.exitCode, 0);
      }
      assert.equal(this.child.exitCode, 0);
    } finally {
      if (this.child.exitCode === null && this.child.signalCode === null && this.child.pid) {
        // Kill only the still-running process tree that this harness spawned.
        const killer = spawn('taskkill.exe', ['/PID', String(this.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); await once(killer, 'exit');
      }
    }
  }
  async assertNoSecrets(secrets: string[]) {
    const inspect = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await inspect(path);
        else if (entry.isFile() && /\.(json|log|cjs)$/.test(entry.name)) {
          assert.ok((await stat(path)).size <= 8 * 1024 * 1024);
          const text = await readFile(path, 'utf8'); assert.ok(secrets.every(secret => !text.includes(secret)));
        }
      }
    };
    await inspect(this.directory);
  }
}

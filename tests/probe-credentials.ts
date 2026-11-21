import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { supportedNodeVersion } from '../src/runtime.js';

if (
  process.argv[2] !== '--synthetic-credentials' ||
  process.platform !== 'win32' ||
  !supportedNodeVersion(process.versions.node)
) {
  process.stderr.write('Explicit Windows synthetic credential probe requires Node 24.19+ within 24.x.\n');
  process.exitCode = 2;
} else {
  const runId = randomUUID().replace(/-/g, '');
  const namespace = `zotero-mcp-synthetic-f4e9ddf1-${runId}`;
  const output = fileURLToPath(new URL(`../../.artifacts/credentials-${runId}/`, import.meta.url));
  await mkdir(output, { recursive: true });
  const results: { name: string; passed: boolean }[] = [];
  const store = new WindowsCredentialProbeStore(namespace);
  let owned = false;
  let first = randomBytes(32).toString('hex'),
    second = randomBytes(32).toString('hex');
  async function check(name: string, action: () => Promise<void>) {
    try {
      await action();
      results.push({ name, passed: true });
    } catch {
      results.push({ name, passed: false });
      throw new Error('Synthetic credential check failed');
    }
  }
  async function child(operation: 'put' | 'verify', value: string) {
    const processChild = fork(fileURLToPath(new URL('./credential-child.js', import.meta.url)), [], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      execArgv: [],
    });
    const exited = once(processChild, 'exit');
    let received = false,
      leaked = false,
      noisy = false;
    const observe = (chunk: Buffer) => {
      noisy = true;
      leaked ||= String(chunk).includes(first) || String(chunk).includes(second);
    };
    processChild.stdout!.on('data', observe);
    processChild.stderr!.on('data', observe);
    processChild.on('message', (message) => {
      received = Boolean(
        message && typeof message === 'object' && 'passed' in message && message.passed === true,
      );
    });
    const timer = setTimeout(() => processChild.kill(), 30000);
    try {
      processChild.send({ namespace, operation, value });
      const [code, signal] = await exited;
      assert.equal(code, 0);
      assert.equal(signal, null);
      assert.equal(received, true);
      assert.equal(noisy, false);
      assert.equal(leaked, false);
    } finally {
      clearTimeout(timer);
      if (processChild.exitCode === null) processChild.kill();
    }
  }
  try {
    await check('fresh-test-target-absent', async () => {
      assert.equal((await store.inspect('primary')).found, false);
      owned = true; // Track uncertainty before the first possible native write.
    });
    await check('native-write-and-verified-read-in-child', () => child('put', first));
    await check('separate-process-reads-persisted-value', () => child('verify', first));
    await check('generic-credential-local-machine-scope', async () => {
      assert.deepEqual(await store.inspect('primary'), { found: true, persistence: 2, type: 1 });
    });
    await check('same-target-concurrent-writes-serialized', async () => {
      const another = new WindowsCredentialProbeStore(namespace);
      await Promise.all([store.put('primary', first), another.put('primary', second)]);
      assert.equal(await store.get('primary'), second);
    });
    await check('new-process-reads-latest-value', () => child('verify', second));
    await check('native-delete-and-missing-read', async () => {
      assert.equal(await store.remove('primary'), true);
      assert.equal(await store.get('primary'), undefined);
    });
    await check('delete-is-idempotent', async () => {
      assert.equal(await store.remove('primary'), false);
    });
  } catch {
    /* Findings are booleans; cleanup still runs. */
  } finally {
    if (owned) {
      try {
        await store.remove('primary');
        results.push({
          name: 'cleanup-own-target-confirmed-absent',
          passed: (await store.inspect('primary')).found === false,
        });
      } catch {
        results.push({ name: 'cleanup-own-target-confirmed-absent', passed: false });
      }
    }
    const report = JSON.stringify({ node: process.version, namespace, entry: 'primary', results }, null, 2);
    results.push({
      name: 'report-contains-no-token',
      passed: !report.includes(first) && !report.includes(second),
    });
    await writeFile(
      join(output, 'result.json'),
      JSON.stringify({ node: process.version, namespace, entry: 'primary', results }, null, 2),
    );
    first = '';
    second = '';
  }
  const failed = results.filter((result) => !result.passed);
  process.stdout.write(
    JSON.stringify({
      checks: results.length,
      failed: failed.length,
      evidence: output,
      failedChecks: failed.map((result) => result.name),
    }) + '\n',
  );
  process.exitCode = failed.length ? 1 : 0;
}

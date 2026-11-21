import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  credentialExecutable,
  encodeCredentialRequest,
  verifyCredentialExecutable,
} from '../src/credential-helper.js';
import { supportedNodeVersion } from '../src/runtime.js';

// Malformed requests only: every case must be rejected before any Win32 credential call.
if (
  process.argv[2] !== '--synthetic-helper-protocol' ||
  process.platform !== 'win32' ||
  !supportedNodeVersion(process.versions.node)
) {
  process.stderr.write(
    'Explicit Windows synthetic helper protocol probe requires Node 24.19+ within 24.x.\n',
  );
  process.exitCode = 2;
} else {
  const directory = fileURLToPath(
    new URL(`../../.artifacts/credential-helper-${randomUUID().replace(/-/g, '')}/`, import.meta.url),
  );
  const namespace = 'zotero-mcp-synthetic-f4e9ddf1-' + randomUUID().replace(/-/g, '');
  const base = encodeCredentialRequest({ namespace, entry: 'one', operation: 'inspect' });
  const mutate = (offset: number, value: number) => {
    const buffer = Buffer.from(base);
    buffer[offset] = value;
    return buffer;
  };
  const put = encodeCredentialRequest({ namespace, entry: 'one', operation: 'put', value: 'a'.repeat(64) });
  const invalidSecret = Buffer.from(put);
  invalidSecret[invalidSecret.length - 1] = 255;
  const cases: [string, Buffer, string[]][] = [
    ['empty', Buffer.alloc(0), []],
    ['truncated', base.subarray(0, base.length - 1), []],
    ['wrong-version', mutate(3, 50), []],
    ['unknown-operation', mutate(4, 5), []],
    ['empty-entry', mutate(5, 0), []],
    ['large-entry', mutate(5, 41), []],
    ['invalid-namespace', mutate(6, 71), []],
    ['invalid-entry', mutate(38, 47), []],
    ['non-ascii', mutate(38, 255), []],
    ['trailing-data', Buffer.concat([base, Buffer.from([0])]), []],
    ['oversized', Buffer.alloc(143, 97), []],
    ['put-missing-secret', mutate(4, 1), []],
    ['put-invalid-secret', invalidSecret, []],
    ['unexpected-arguments', base, ['unexpected']],
  ];
  const checks: { name: string; passed: boolean }[] = [];
  await mkdir(directory, { recursive: true });
  try {
    await verifyCredentialExecutable();
    checks.push({ name: 'package-hash-and-protocol', passed: true });
    for (const [name, input, args] of cases) {
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolve, reject) => {
          const child = spawn(credentialExecutable, args, {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          let stdout = '',
            stderr = '';
          const timer = setTimeout(() => {
            child.kill();
            reject(new Error('Probe deadline'));
          }, 10000);
          child.stdout.on('data', (chunk) => {
            stdout += String(chunk);
            if (stdout.length > 8192) child.kill();
          });
          child.stderr.on('data', (chunk) => {
            stderr += String(chunk);
            if (stderr.length > 4096) child.kill();
          });
          child.on('error', (error) => {
            clearTimeout(timer);
            reject(error);
          });
          child.stdin.on('error', () => {});
          child.once('close', (code) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
          });
          child.stdin.end(input);
        },
      );
      assert.equal(result.code, 1);
      assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout), { version: 1, error: 'CREDENTIAL_STORE_FAILED' });
      checks.push({ name, passed: true });
    }
  } catch {
    checks.push({ name: 'native-helper-protocol', passed: false });
    process.exitCode = 1;
  } finally {
    put.fill(0);
    invalidSecret.fill(0);
  }
  await writeFile(
    directory + '/result.json',
    JSON.stringify({ checks, syntheticOnly: true, validCredentialRequestsSent: 0 }, null, 2),
  );
  process.stdout.write(
    JSON.stringify({
      checks: checks.length,
      failed: checks.filter((check) => !check.passed).length,
      evidence: directory,
    }) + '\n',
  );
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test(
  'build PowerShell resolves required modules with an empty inherited module path',
  { skip: process.platform !== 'win32' },
  () => {
    const original = process.env.PSModulePath;
    const powershell = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    );
    const script = fileURLToPath(new URL('../../scripts/build-environment.ps1', import.meta.url));
    const result = spawnSync(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { env: { ...process.env, PSModulePath: '' }, encoding: 'utf8', windowsHide: true, timeout: 15000 },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(process.env.PSModulePath, original);
  },
);

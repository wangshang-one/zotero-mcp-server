import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';

test(
  'local packaging prunes only matching old outputs after success',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const fixture = await mkdtemp(join(await realpath(tmpdir()), 'zotero-mcp-output-test-'));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const workspace = join(fixture, 'workspace');
    const root = join(workspace, 'repo');
    const scripts = join(root, 'scripts');
    const scaffold = join(root, '.scaffold');
    const build = join(scaffold, 'build');
    const artifacts = join(root, '.artifacts');
    const oldDelivery = join(artifacts, 'local-delivery-old');
    const outside = join(fixture, 'outside');
    const xpiName = 'zotero-mcp-server_11210000.xpi';
    const previousXpi = join(build, xpiName);
    const oldZipNames = ['0', '1'].map((digit) => `zotero-mcp-local-${digit.repeat(32)}.zip`);
    const customZip = 'zotero-mcp-local-backup.zip';
    const keepInBuild = [
      'addon',
      'other.xpi',
      'zotero-mcp-server_old.xpi',
      'zotero-mcp-server_old.xpi.bak',
      'zotero-mcp-server_11200001.xpi',
    ];
    const keepInArtifacts = [
      'pairing-test',
      'runtimes',
      'test-temp',
      'export.log',
      'local-delivery-file',
      'local-delivery-link',
    ];
    for (const directory of [
      scripts,
      join(build, 'addon'),
      join(build, 'zotero-mcp-server_11200001.xpi'),
      join(artifacts, 'pairing-test'),
      join(artifacts, 'runtimes'),
      join(artifacts, 'test-temp'),
      oldDelivery,
      outside,
    ]) {
      await mkdir(directory, { recursive: true });
    }
    for (const path of [
      join(build, 'other.xpi'),
      join(build, 'zotero-mcp-server_old.xpi.bak'),
      join(build, 'zotero-mcp-server_old.xpi'),
      join(build, 'zotero-mcp-server_11200000.xpi'),
      previousXpi,
      join(scaffold, customZip),
      ...oldZipNames.map((name) => join(scaffold, name)),
      join(artifacts, 'export.log'),
      join(artifacts, 'local-delivery-file'),
      join(oldDelivery, 'old.txt'),
      join(outside, 'sentinel'),
    ]) {
      await writeFile(path, 'keep or remove by path');
    }
    await symlink(outside, join(oldDelivery, 'nested-link'), 'junction');
    await symlink(outside, join(artifacts, 'local-delivery-link'), 'junction');
    await copyFile(
      new URL('../../scripts/package-local.ps1', import.meta.url),
      join(scripts, 'package-local.ps1'),
    );
    const verifier = join(scripts, 'verify-local.mjs');
    await copyFile(new URL('../../scripts/verify-local.mjs', import.meta.url), verifier);
    await writeFile(
      join(scripts, 'package-local.mjs'),
      `import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
if (dirname(process.argv[2]) !== fileURLToPath(new URL('../.scaffold', import.meta.url))) {
  throw new Error('INVALID_PACKAGE_STAGING_DIRECTORY');
}
const destination = join(process.argv[2], 'delivery');
const bytes = 'test contents';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const paths = ['addon/manifest.json', 'bridge/client.js', 'audit/source.txt'];
for (const path of paths) {
  const target = join(destination, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}
const manifest = JSON.stringify({
  schemaVersion: 1, localOnly: true, unsigned: true, publicReleaseReady: false,
  files: paths.map((path) => ({ path, bytes: bytes.length, sha256: sha256(bytes) })),
  totalBytes: paths.length * bytes.length,
});
await writeFile(join(destination, 'local-manifest.json'), manifest);
const manifestSha256 = process.env.ZOTERO_MCP_TEST_BAD_MANIFEST ? '0'.repeat(64) : sha256(manifest);
console.log(JSON.stringify({ destination, manifestSha256 }));
`,
    );
    const entryName = 'test-export.ps1';
    const entry = join(scripts, entryName);
    await writeFile(
      entry,
      `param([string]$NodeExe, [switch]$IncludeZip, [switch]$LockXpi)
function Get-Date { '11210000' }
try {
  if ($LockXpi) {
    $xpi = Join-Path (Split-Path -Parent $PSScriptRoot) '.scaffold/build/${xpiName}'
    $lease = [IO.File]::Open($xpi, 'Open', 'Read', 'Read')
  }
  & (Join-Path $PSScriptRoot 'package-local.ps1') -NodeExe $NodeExe -IncludeZip:$IncludeZip
} finally {
  if ($lease) { $lease.Dispose() }
}
`,
    );
    function run(badManifest = false, args: string[] = [], checkout = root) {
      return spawnSync(
        join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(checkout, 'scripts', entryName),
          '-NodeExe',
          process.execPath,
          ...args,
        ],
        {
          cwd: checkout,
          encoding: 'utf8',
          env: { ...process.env, ZOTERO_MCP_TEST_BAD_MANIFEST: badManifest ? '1' : '' },
        },
      );
    }

    const buildNames = await readdir(build);
    const artifactNames = await readdir(artifacts);
    const scaffoldNames = await readdir(scaffold);
    const failed = run(true);
    assert.ifError(failed.error);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /LOCAL_DELIVERY_VERIFICATION_FAILED/);
    assert.deepEqual(await readdir(build), buildNames);
    assert.deepEqual(await readdir(artifacts), artifactNames);
    assert.equal(await readFile(previousXpi, 'utf8'), 'keep or remove by path');
    assert.equal(await readFile(join(oldDelivery, 'old.txt'), 'utf8'), 'keep or remove by path');
    assert.deepEqual(await readdir(scaffold), scaffoldNames);

    const locked = run(false, ['-IncludeZip', '-LockXpi']);
    assert.ifError(locked.error);
    assert.equal(locked.status, 1, locked.stderr);
    assert.match(locked.stderr, /Replace/);
    assert.deepEqual(await readdir(build), buildNames);
    assert.deepEqual(await readdir(artifacts), artifactNames);
    assert.deepEqual(await readdir(scaffold), scaffoldNames);
    assert.equal(await readFile(previousXpi, 'utf8'), 'keep or remove by path');

    const succeeded = run();
    assert.ifError(succeeded.error);
    assert.equal(succeeded.status, 0, succeeded.stderr);
    assert.equal(succeeded.stderr, '');
    const { destination, xpiPath, xpiSha256, zipPath, manifestSha256 } = JSON.parse(succeeded.stdout);
    assert.equal(destination, build);
    assert.equal(xpiPath, previousXpi);
    assert.equal(zipPath, null);
    assert.equal(manifestSha256, null);
    const verified = spawnSync(process.execPath, [verifier, xpiPath, xpiSha256], { encoding: 'utf8' });
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(JSON.parse(verified.stdout).verified, true);
    const mismatched = spawnSync(process.execPath, [verifier, xpiPath, '0'.repeat(64)], { encoding: 'utf8' });
    assert.equal(mismatched.status, 1, mismatched.stderr);
    assert.deepEqual(await readdir(scaffold), scaffoldNames);
    assert.deepEqual((await readdir(build)).sort(), [...keepInBuild, xpiName].sort());
    assert.deepEqual((await readdir(artifacts)).sort(), keepInArtifacts.sort());
    assert.equal(await readFile(join(artifacts, 'export.log'), 'utf8'), 'keep or remove by path');
    assert.equal(await readFile(join(outside, 'sentinel'), 'utf8'), 'keep or remove by path');

    await t.test(
      'a checkout beneath a junction exports and keeps only the latest generated ZIP',
      async () => {
        const alias = join(fixture, 'workspace-link');
        await symlink(workspace, alias, 'junction');
        const zipped = run(false, ['-IncludeZip'], join(alias, 'repo'));
        assert.ifError(zipped.error);
        assert.equal(zipped.status, 0, zipped.stderr);
        assert.equal(zipped.stderr, '');
        const report = JSON.parse(zipped.stdout);
        assert.equal(report.destination, build);
        assert.equal(dirname(report.zipPath), scaffold);
        const zipName = basename(report.zipPath);
        assert.match(zipName, /^zotero-mcp-local-[0-9a-f]{32}\.zip$/);
        assert.equal(
          createHash('sha256')
            .update(await readFile(report.zipPath))
            .digest('hex'),
          report.zipSha256,
        );
        assert.match(report.manifestSha256, /^[0-9a-f]{64}$/);
        assert.deepEqual((await readdir(scaffold)).sort(), ['build', customZip, zipName].sort());
        assert.equal(await readFile(join(scaffold, customZip), 'utf8'), 'keep or remove by path');
      },
    );

    await t.test('a junction at the build directory is refused', async () => {
      const linkedCheckout = join(fixture, 'linked-output-repo');
      const linkedScaffold = join(linkedCheckout, '.scaffold');
      const linkedScripts = join(linkedCheckout, 'scripts');
      await mkdir(linkedScaffold, { recursive: true });
      await mkdir(linkedScripts);
      await copyFile(entry, join(linkedScripts, entryName));
      await copyFile(join(scripts, 'package-local.ps1'), join(linkedScripts, 'package-local.ps1'));
      await symlink(outside, join(linkedScaffold, 'build'), 'junction');
      const refused = run(false, ['-IncludeZip'], linkedCheckout);
      assert.ifError(refused.error);
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /Unsafe output directory/);
      assert.deepEqual(await readdir(linkedScaffold), ['build']);
      assert.deepEqual(await readdir(outside), ['sentinel']);
      assert.equal(await readFile(join(outside, 'sentinel'), 'utf8'), 'keep or remove by path');
    });
  },
);

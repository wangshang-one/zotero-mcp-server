import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpath, mkdtemp, mkdir, writeFile, readFile, rm, unlink } from 'node:fs/promises';
import { join, dirname, basename, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { buildCandidate, verifyCandidate } from './candidate-package.js';
import { readCandidateContext } from './candidate-context.js';
import { prepareEditorWorkspace } from './vscode-workspace.js';

const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
async function fixture(action: (root: string, output: string) => Promise<void>) {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'zmp-package-')), root = join(directory, 'source');
  const put = async (name: string, value: string | Buffer) => { await mkdir(dirname(join(root, name)), { recursive: true }); await writeFile(join(root, name), value); };
  try {
    const dependencies = { '@modelcontextprotocol/server': '2.4.0', zod: '4.2.0' };
    await put('package.json', JSON.stringify({ private: true, version: '0.0.0', type: 'module', dependencies }));
    const packages: Record<string, unknown> = { '': { dependencies } };
    for (const [name, version] of Object.entries({ ...dependencies, '@modelcontextprotocol/core': '2.4.0' })) {
      packages['node_modules/' + name] = { version, license: 'fixture-license', integrity: 'sha512-AA==' };
      await put('node_modules/' + name + '/package.json', JSON.stringify({ name, version, license: 'fixture-license' }));
      await put('node_modules/' + name + '/LICENSE', 'Complete fixture transition notice\nMIT and Apache text retained\n');
    }
    await put('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages }));
    await put('dist/src/cli.js', "import './runtime.js'; import 'zod';\n");
    await put('dist/src/runtime.js', "export const fixture = true;\n");
    await put('dist/src/main.js', "import '@modelcontextprotocol/server';\n");
    await put('dist/src/authority-maintenance-cli.js', "import '../shared/pairing-core.sys.mjs';\n");
    for (const module of ['gateway-core','gateway-error','provider-contract','tracker-records-gateway','tracker-records-contract','tracker-registration-probe','tracker-read-probe','tracker-read-gateway','tracker-read-contract','bridge-protocol','pairing-core','authority-maintenance','host-maintenance','archive-recovery','legacy-recovery','pairing-router','settings-ui','service-control']) await put('dist/shared/' + module + '.sys.mjs', 'export {};\n');
    const binary = Buffer.from('Test fixture, never executed'), source = Buffer.from('fixture C# source');
    await put('dist/native/credential-helper-v1.exe', binary); await put('native/windows-credential-helper.cs', source);
    await put('dist/native/credential-helper-v1.json', JSON.stringify({ version: 1, protocol: 'ZMC1', executable: 'credential-helper-v1.exe',
      sha256: hash(binary), sourceSha256: hash(source), runtime: 'net-framework-4', platform: 'anycpu' }));
    await put('plugin/manifest.json', JSON.stringify({ version: '0.0.0', applications: { zotero: { id: '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}' } } }));
    await put('dist/socket-plugin/bootstrap.js', '// synthetic-probe.json\nif (config.syntheticOnly !== true) return;\n');
    await put('plugin/ui/preferences.xhtml', '<fixture/>'); await put('plugin/locale/en-US/preferences.ftl', 'fixture = Test');
    await put('.env', 'must never enter candidate'); await put('.artifacts/profile.json', 'must never enter candidate');
    await put('dist/tests/private.js', 'must never enter candidate'); await put('dist/src/unreachable.js', 'must never enter candidate');
    await action(root, directory);
  } finally {
    assert.equal(dirname(resolve(directory)), parent); assert.match(basename(directory), /^zmp-package-/);
    await rm(directory, { recursive: true, force: true });
  }
}
test('candidate packages only compiled closure, exact runtime dependencies, original notices and matching native source', async () => fixture(async (root, output) => {
  const first = await buildCandidate(root, join(output, 'first')), second = await buildCandidate(root, join(output, 'second'));
  assert.equal(first.manifestSha256, second.manifestSha256);
  const manifest = await verifyCandidate(join(output, 'first'), first.manifestSha256);
  assert.equal(manifest.releaseReady, false); assert.ok(manifest.blockers.includes('project-license-review-incomplete'));
  assert.ok(!manifest.files.some(file => /(?:\.env|profile\.json|unreachable|dist\/tests|@modelcontextprotocol\/client)/.test(file.path)));
  assert.equal(await readFile(join(output, 'first/bridge/node_modules/zod/LICENSE'), 'utf8'), 'Complete fixture transition notice\nMIT and Apache text retained\n');
}));
test('candidate verification rejects changed bytes, added local state and a rewritten inventory without the expected digest', async () => fixture(async (root, output) => {
  const target = join(output, 'payload'), built = await buildCandidate(root, target);
  const file = join(target, 'addon/bootstrap.js'), original = await readFile(file);
  await writeFile(file, 'tampered'); await assert.rejects(verifyCandidate(target, built.manifestSha256)); await writeFile(file, original);
  await writeFile(join(target, '.env'), 'private fixture'); await assert.rejects(verifyCandidate(target, built.manifestSha256)); await unlink(join(target, '.env'));
  await writeFile(join(target, 'candidate-manifest.json'), '{}'); await assert.rejects(verifyCandidate(target, built.manifestSha256));
}));

test('editor candidate capability binds verified executable and external state, rejects forgeries and rechecks changed bytes before writing', async () => fixture(async (root, output) => {
  const target = join(output, 'payload'), built = await buildCandidate(root, target);
  const stateId = 'b'.repeat(32), stateRoot = join(output, 'state-' + stateId);
  await mkdir(stateRoot); await writeFile(join(stateRoot, 'synthetic-state.json'), JSON.stringify({ schemaVersion: 1, syntheticOnly: true, stateId }));
  const candidate = await readCandidateContext(target, built.manifestSha256, stateRoot), profile = 'a'.repeat(32);
  const config = { servers: { ['zotero-mcp-synthetic-' + profile.slice(0,8)]: { type: 'stdio', command: process.execPath,
    args: [candidate.cliPath, 'serve', '--synthetic-profile', profile, '--synthetic-state-root', stateRoot] } } };
  const unused = join(output, 'refused');
  await assert.rejects(prepareEditorWorkspace(unused, config));
  await assert.rejects(prepareEditorWorkspace(unused, config, { ...candidate }));
  const wrongCli = structuredClone(config); Object.values(wrongCli.servers)[0]!.args[0] = join(root, 'dist/src/cli.js');
  await assert.rejects(prepareEditorWorkspace(unused, wrongCli, candidate));
  const wrongRoot = structuredClone(config); Object.values(wrongRoot.servers)[0]!.args[5] = join(output, 'state-' + 'c'.repeat(32));
  await assert.rejects(prepareEditorWorkspace(unused, wrongRoot, candidate));
  const editor = join(output, 'editor'); await prepareEditorWorkspace(editor, config, candidate);
  assert.deepEqual(JSON.parse(await readFile(join(editor, 'workspace/.vscode/mcp.json'), 'utf8')), config);
  await writeFile(join(target, 'addon/bootstrap.js'), 'tampered after context issued');
  await assert.rejects(prepareEditorWorkspace(unused, config, candidate));
  await assert.rejects(readFile(join(unused, 'workspace/.vscode/mcp.json')), { code: 'ENOENT' });
}));
test('candidate build refuses missing license, drifted native source, unexpected runtime package and escaping module import', async () => fixture(async (root, output) => {
  const licensePath = join(root, 'node_modules/zod/LICENSE'), license = await readFile(licensePath);
  await unlink(licensePath); await assert.rejects(buildCandidate(root, join(output, 'bad-license'))); await writeFile(licensePath, license);
  const sourcePath = join(root, 'native/windows-credential-helper.cs'), source = await readFile(sourcePath);
  await writeFile(sourcePath, 'drift'); await assert.rejects(buildCandidate(root, join(output, 'bad-native'))); await writeFile(sourcePath, source);
  const lockPath = join(root, 'package-lock.json'), lock = await readFile(lockPath), value = JSON.parse(lock.toString('utf8'));
  value.packages['node_modules/unreviewed'] = { version: '1.0.0' }; await writeFile(lockPath, JSON.stringify(value));
  await assert.rejects(buildCandidate(root, join(output, 'bad-package'))); await writeFile(lockPath, lock);
  const installedPath = join(root, 'node_modules/zod/package.json'), installed = await readFile(installedPath);
  await writeFile(installedPath, JSON.stringify({ ...JSON.parse(installed.toString('utf8')), dependencies: { constructor: '*' } }));
  await assert.rejects(buildCandidate(root, join(output, 'bad-installed-dependencies'))); await writeFile(installedPath, installed);
  await writeFile(join(root, 'dist/src/cli.js'), "import '../../.artifacts/profile.json';\n"); await assert.rejects(buildCandidate(root, join(output, 'bad-import')));
}));

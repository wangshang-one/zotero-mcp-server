/** Local synthetic packaging tool. Never installs, downloads, signs or publishes. */
import { lstat, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, join, posix } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isBuiltin } from 'node:module';
import ts from 'typescript';
import { z } from 'zod';
import { validateCredentialPackage } from '../src/credential-helper.js';

const reviewed = { '@modelcontextprotocol/server': '2.4.0', '@modelcontextprotocol/core': '2.4.0', zod: '4.2.0' };
const maxFiles = 5000, maxFile = 16 * 1024 * 1024, maxTotal = 64 * 1024 * 1024;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const sameRecord = (first: Record<string, unknown>, second: Record<string, unknown>) =>
  JSON.stringify(Object.entries(first).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) ===
  JSON.stringify(Object.entries(second).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
const fail = (): never => { throw new Error('INVALID_SYNTHETIC_CANDIDATE'); };
function safePath(value: string): string {
  if (!value || value.length > 240 || /[\\:\x00-\x1f]/.test(value) || value.startsWith('/') ||
      value.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part)) ||
      value.split('/').some(part => /^(?:\.env.*|\.git|\.artifacts|synthetic-probe\.json|synthetic-service\.json|synthetic-pairing.*\.json|profile\.json|connection\.json|owned-targets\.json)$/i.test(part))) return fail();
  return value;
}
async function plainFile(root: string, name: string): Promise<Buffer> {
  safePath(name); let path = root;
  for (const segment of name.split('/')) {
    path = join(path, segment); const info = await lstat(path);
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) return fail();
  }
  const info = await lstat(path); if (!info.isFile() || info.size > maxFile) return fail();
  const bytes = await readFile(path); if (bytes.length > maxFile) return fail(); return bytes;
}
async function tree(root: string, prefix = ''): Promise<string[]> {
  const info = await lstat(root); if (!info.isDirectory() || info.isSymbolicLink()) return fail();
  const files: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const name = safePath(prefix + entry.name);
    if (entry.isSymbolicLink()) return fail();
    if (entry.isDirectory()) files.push(...await tree(join(root, entry.name), name + '/'));
    else if (entry.isFile()) files.push(name); else return fail();
    if (files.length > maxFiles) return fail();
  }
  return files.sort();
}
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const manifestSchema = z.object({ schemaVersion: z.literal(1), syntheticOnly: z.literal(true), releaseReady: z.literal(false),
  node: z.literal('>=24.19 <25'), sourceLockSha256: sha, blockers: z.array(z.string()).min(1).max(16),
  files: z.array(z.object({ path: z.string(), bytes: z.number().int().min(0).max(maxFile), sha256: sha }).strict()).max(maxFiles) }).strict();
export type CandidateManifest = z.infer<typeof manifestSchema>;
export async function buildCandidate(source: string, destination: string): Promise<{ manifestSha256: string; files: number; bytes: number }> {
  const files = new Map<string, Buffer>(); let total = 0;
  const add = (path: string, bytes: Buffer) => {
    safePath(path); if (files.has(path) || files.size >= maxFiles || bytes.length > maxFile || total + bytes.length > maxTotal) return fail();
    if ([...files.keys()].some(existing => existing.toLowerCase() === path.toLowerCase())) return fail();
    files.set(path, bytes); total += bytes.length;
  };
  const copy = async (from: string, to = from) => add(to, await plainFile(source, from));
  const copyTree = async (from: string, to: string) => {
    for (const file of await tree(join(source, from))) await copy(from + '/' + file, to + '/' + file);
  };
  const pkg = JSON.parse((await plainFile(source, 'package.json')).toString('utf8'));
  const lockBytes = await plainFile(source, 'package-lock.json'), lock = JSON.parse(lockBytes.toString('utf8'));
  if (pkg.private !== true || pkg.version !== '0.0.0' || pkg.type !== 'module' || lock.lockfileVersion !== 3 ||
      !sameRecord(pkg.dependencies ?? {}, lock.packages?.['']?.dependencies ?? {}) ||
      !sameRecord(pkg.dependencies ?? {}, { '@modelcontextprotocol/server': '2.4.0', zod: '4.2.0' })) return fail();
  const runtimePaths = Object.keys(lock.packages).filter(path => path && !lock.packages[path].dev).sort();
  if (JSON.stringify(runtimePaths) !== JSON.stringify(Object.keys(reviewed).map(name => 'node_modules/' + name).sort())) return fail();
  const dependencies = [];
  for (const name of Object.keys(reviewed).sort()) {
    const path = 'node_modules/' + name, installed = JSON.parse((await plainFile(source, path + '/package.json')).toString('utf8'));
    const locked = lock.packages[path];
    if (installed.name !== name || installed.version !== reviewed[name as keyof typeof reviewed] || installed.version !== locked.version ||
        installed.license !== locked.license || !/^sha512-[A-Za-z0-9+/]+=*$/.test(locked.integrity ?? '') ||
        !sameRecord(installed.dependencies ?? {}, locked.dependencies ?? {}) ||
        Object.keys(installed.dependencies ?? {}).some(dependency => !Object.hasOwn(reviewed, dependency)) ||
        Object.keys(installed.peerDependencies ?? {}).length || Object.keys(installed.optionalDependencies ?? {}).length ||
        ['preinstall','install','postinstall','prepare'].some(script => installed.scripts?.[script])) return fail();
    const names = await tree(join(source, path));
    const licenses = names.filter(file => /(^|\/)(?:license|notice)(?:\.[a-z0-9-]+)?$/i.test(file));
    if (!licenses.some(file => /^license(?:\.[a-z0-9-]+)?$/i.test(file))) return fail();
    const licenseFiles = [];
    for (const file of licenses) licenseFiles.push({ path: path + '/' + file, sha256: digest(await plainFile(source, path + '/' + file)) });
    dependencies.push({ name, version: installed.version, declaredLicense: installed.license, integrity: locked.integrity,
      dependencies: installed.dependencies ?? {}, licenseFiles });
    await copyTree(path, 'bridge/' + path);
  }
  // Parse compiled import/export nodes, rather than grepping import-like strings.
  // Every project dependency must stay inside dist/src or dist/shared.
  const pending = ['dist/src/cli.js','dist/src/main.js','dist/src/authority-maintenance-cli.js'], visited = new Set<string>();
  while (pending.length) {
    const path = pending.pop()!; if (visited.has(path)) continue; visited.add(path);
    if (!/^dist\/(?:src|shared)\/[a-z0-9.-]+\.(?:js|mjs)$/.test(path)) return fail();
    const bytes = await plainFile(source, path); add('bridge/' + path, bytes);
    const parsed = ts.createSourceFile(path, bytes.toString('utf8'), ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
    const inspect = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier) {
          if (!ts.isStringLiteral(node.moduleSpecifier)) return fail();
          const specifier = node.moduleSpecifier.text;
          if (specifier.startsWith('.')) pending.push(posix.normalize(posix.join(posix.dirname(path), specifier)));
          else if (!isBuiltin(specifier) && !Object.keys(reviewed).some(name => specifier === name || specifier.startsWith(name + '/'))) return fail();
        }
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) return fail();
      ts.forEachChild(node, inspect);
    };
    inspect(parsed);
  }
  const binary = await plainFile(source, 'dist/native/credential-helper-v1.exe'), nativeManifest = await plainFile(source, 'dist/native/credential-helper-v1.json');
  validateCredentialPackage(nativeManifest, binary);
  const nativeSource = await plainFile(source, 'native/windows-credential-helper.cs');
  if (JSON.parse(nativeManifest.toString('utf8')).sourceSha256 !== digest(nativeSource)) return fail();
  add('bridge/dist/native/credential-helper-v1.exe', binary); add('bridge/dist/native/credential-helper-v1.json', nativeManifest);
  add('sources/native/windows-credential-helper.cs', nativeSource);
  const addonManifest = JSON.parse((await plainFile(source, 'plugin/manifest.json')).toString('utf8'));
  const bootstrap = await plainFile(source, 'dist/socket-plugin/bootstrap.js');
  if (addonManifest.version !== '0.0.0' || addonManifest.applications?.zotero?.id !== '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}' ||
      !bootstrap.includes('synthetic-probe.json') || !bootstrap.includes('config.syntheticOnly !== true')) return fail();
  add('addon/bootstrap.js', bootstrap); await copy('plugin/manifest.json', 'addon/manifest.json');
  for (const module of ['gateway-core','gateway-error','provider-contract','tracker-records-gateway','tracker-records-contract','tracker-registration-probe','tracker-read-probe','tracker-read-gateway','tracker-read-contract','bridge-protocol','pairing-core','authority-maintenance','host-maintenance','archive-recovery','legacy-recovery','pairing-router','settings-ui','service-control']) {
    await copy(`dist/shared/${module}.sys.mjs`, `addon/${module}.sys.mjs`);
  }
  await copyTree('plugin/ui', 'addon/ui'); await copyTree('plugin/locale', 'addon/locale');
  add('bridge/package.json', Buffer.from(JSON.stringify({ name: pkg.name, version: pkg.version, private: true, type: 'module', syntheticStateRootRequired: true, engines: pkg.engines, dependencies: pkg.dependencies }, null, 2) + '\n'));
  add('audit/dependencies.json', Buffer.from(JSON.stringify({ schemaVersion: 1, packages: dependencies,
    note: 'Declared license is metadata only. Preserve and review full LICENSE/NOTICE texts, including the SDK transition statement. Not a redistribution approval.' }, null, 2) + '\n'));
  add('CANDIDATE.txt', Buffer.from('Internal synthetic candidate only; not an installable release.\nNode 24.19+ within 24.x and Windows .NET Framework 4.x are external prerequisites.\nNo Node, Zotero, VS Code, profiles, credentials, lifecycle drivers or upstream reference code included.\nThe addon requires its synthetic test marker; no daily installation/configuration is provided.\nProfile and maintenance CLIs require --synthetic-state-root pointing to a prepared marked directory outside bridge. No package-local fallback.\nProject license, third-party bundled notices, native signing, clean-machine and upgrade validation remain open.\n'));
  const manifest: CandidateManifest = { schemaVersion: 1, syntheticOnly: true, releaseReady: false, node: '>=24.19 <25', sourceLockSha256: digest(lockBytes),
    blockers: ['project-license-review-incomplete','third-party-bundled-notices-review-incomplete','native-signing-not-verified','clean-machine-not-validated','synthetic-profile-gate-only'],
    files: [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: digest(bytes) })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifestSchema.parse(manifest), null, 2) + '\n');
  // Create-only destination. Nothing from .artifacts, profiles or source root
  // is copied by a broad repository glob, and old candidates are never deleted.
  await mkdir(destination);
  for (const [path, bytes] of files) { const target = join(destination, path); await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes, { flag: 'wx' }); }
  await writeFile(join(destination, 'candidate-manifest.json'), manifestBytes, { flag: 'wx' });
  return { manifestSha256: digest(manifestBytes), files: files.size, bytes: total };
}
export async function verifyCandidate(directory: string, expectedManifestSha256: string): Promise<CandidateManifest> {
  sha.parse(expectedManifestSha256);
  const manifestBytes = await plainFile(directory, 'candidate-manifest.json');
  if (digest(manifestBytes) !== expectedManifestSha256) return fail();
  const manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString('utf8')));
  const names = manifest.files.map(file => safePath(file.path));
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length || manifest.files.reduce((sum, file) => sum + file.bytes, 0) > maxTotal ||
      JSON.stringify((await tree(directory)).filter(name => name !== 'candidate-manifest.json')) !== JSON.stringify([...names].sort())) return fail();
  for (const file of manifest.files) { const bytes = await plainFile(directory, file.path); if (bytes.length !== file.bytes || digest(bytes) !== file.sha256) return fail(); }
  validateCredentialPackage(await plainFile(directory, 'bridge/dist/native/credential-helper-v1.json'), await plainFile(directory, 'bridge/dist/native/credential-helper-v1.exe'));
  return manifest;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  try {
    if (process.argv[2] === 'build' && process.argv.length === 3) {
      const id = randomUUID().replace(/-/g, ''), run = join(root, '.artifacts', 'package-' + id);
      const artifacts = join(root, '.artifacts'); await mkdir(artifacts, { recursive: true });
      const info = await lstat(artifacts); if (!info.isDirectory() || info.isSymbolicLink()) fail();
      await mkdir(run); const result = await buildCandidate(root, join(run, 'payload'));
      await verifyCandidate(join(run, 'payload'), result.manifestSha256);
      const report = { id, syntheticOnly: true, releaseReady: false, ...result };
      await writeFile(join(run, 'result.json'), JSON.stringify(report, null, 2)); process.stdout.write(JSON.stringify(report) + '\n');
    } else if (process.argv[2] === 'verify' && /^[a-f0-9]{32}$/.test(process.argv[3] ?? '') && process.argv.length === 5) {
      const manifest = await verifyCandidate(join(root, '.artifacts', 'package-' + process.argv[3]!, 'payload'), process.argv[4]!);
      process.stdout.write(JSON.stringify({ verified: true, files: manifest.files.length, releaseReady: false }) + '\n');
    } else throw new Error('CANDIDATE_USAGE');
  } catch { process.stderr.write('SYNTHETIC_CANDIDATE_CHECK_FAILED\n'); process.exitCode = 1; }
}

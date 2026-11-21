/** Create-only, offline local delivery. No install hooks, profile copies,
 * credentials, upstream package identity, publishing, downloads or signing. */
import { readFile, writeFile, mkdir, readdir, lstat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, resolve, dirname, posix } from 'node:path';
import { isBuiltin } from 'node:module';
import ts from 'typescript';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = new Map(),
  digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const add = (name, bytes) => {
  if (
    files.has(name) ||
    name.includes('..') ||
    name.startsWith('/') ||
    name.includes('\\') ||
    bytes.length > 16 * 1024 * 1024 ||
    files.size > 5000
  )
    throw new Error('INVALID_PACKAGE');
  files.set(name, bytes);
};
const plain = async (path) => {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024)
    throw new Error('INVALID_PACKAGE');
  return readFile(path);
};
async function tree(from, to, sourceOnly = false) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('INVALID_PACKAGE');
    const source = join(from, entry.name),
      target = to + '/' + entry.name;
    if (entry.isDirectory()) await tree(source, target, sourceOnly);
    else if (entry.isFile()) {
      if (sourceOnly && !/\.(?:ts|mts|js|mjs|cjs|json|ps1|xhtml|css|ftl|cs|md)$/.test(entry.name))
        throw new Error('UNREVIEWED_SOURCE_FILE');
      add(target, await plain(source));
    } else throw new Error('INVALID_PACKAGE');
  }
}
async function graph(entries, destination) {
  const pending = [...entries],
    visited = new Set();
  while (pending.length) {
    const path = pending.pop();
    if (visited.has(path)) continue;
    visited.add(path);
    if (!/^dist\/(src|shared)\/[a-z0-9.-]+\.(js|mjs)$/.test(path)) throw new Error('INVALID_IMPORT');
    const bytes = await plain(join(root, path));
    add(destination + '/' + path, bytes);
    const parsed = ts.createSourceFile(
      path,
      bytes.toString('utf8'),
      ts.ScriptTarget.ESNext,
      true,
      ts.ScriptKind.JS,
    );
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier;
        if (spec) {
          if (!ts.isStringLiteral(spec)) throw new Error('INVALID_IMPORT');
          const value = spec.text;
          if (value.startsWith('.')) pending.push(posix.normalize(posix.join(posix.dirname(path), value)));
          else if (
            destination !== 'bridge' ||
            (!isBuiltin(value) &&
              !['@modelcontextprotocol/server', '@modelcontextprotocol/core', 'zod'].some(
                (name) => value === name || value.startsWith(name + '/'),
              ))
          )
            throw new Error('INVALID_IMPORT');
        }
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      )
        throw new Error('INVALID_IMPORT');
      ts.forEachChild(node, visit);
    };
    visit(parsed);
  }
}
// Product closure: the Node entry plus these Zotero-side modules; workspace-boundaries.test reads this list.
// prettier-ignore
const nativeEntries=['library-read-native','note-native','note-read-host','native-read-socket','native-port-probe','settings-link','settings-ui'];
await graph(['dist/src/live-cli.js'], 'bridge');
await graph(
  nativeEntries.map((name) => 'dist/shared/' + name + '.sys.mjs'),
  'native',
);
// Flatten only the native graph, where all emitted imports are same-directory.
for (const [name, bytes] of [...files])
  if (name.startsWith('native/')) {
    files.delete(name);
    add('addon/' + name.slice('native/dist/shared/'.length), bytes);
  }
add('addon/bootstrap.js', await plain(join(root, 'plugin/live-bootstrap.js')));
add('addon/live-settings.sys.mjs', await plain(join(root, 'plugin/live-settings.sys.mjs')));
add('addon/manifest.json', await plain(join(root, 'plugin/live-manifest.json')));
// Every required UI asset is read by name, so a missing one fails the export.
for (const entry of [
  'preferences.xhtml',
  'confirmation.xhtml',
  'confirmation.js',
  'settings.css',
  'note-confirmation.xhtml',
  'note-confirmation.js',
])
  add('addon/ui/' + entry, await plain(join(root, 'plugin/ui', entry)));
for (const locale of ['en-US', 'zh-CN'])
  add(
    'addon/locale/' + locale + '/zotero-mcp-local.ftl',
    await plain(join(root, 'plugin/locale', locale, 'zotero-mcp-local.ftl')),
  );
const lockBytes = await plain(join(root, 'package-lock.json')),
  lock = JSON.parse(lockBytes),
  dependencies = [];
const expected = {
  '@modelcontextprotocol/server': '2.4.0',
  '@modelcontextprotocol/core': '2.4.0',
  zod: '4.2.0',
};
const actual = Object.entries(lock.packages)
  .filter(([name, pkg]) => name && !pkg.dev)
  .map(([name]) => name)
  .sort();
if (
  JSON.stringify(actual) !==
  JSON.stringify(
    Object.keys(expected)
      .map((name) => 'node_modules/' + name)
      .sort(),
  )
)
  throw new Error('UNREVIEWED_DEPENDENCY');
for (const [name, version] of Object.entries(expected)) {
  const folder = 'node_modules/' + name,
    pkg = JSON.parse(await plain(join(root, folder, 'package.json'))),
    locked = lock.packages[folder];
  if (
    pkg.name !== name ||
    pkg.version !== version ||
    locked.version !== version ||
    pkg.license !== locked.license ||
    !/^sha512-/.test(locked.integrity) ||
    ['preinstall', 'install', 'postinstall', 'prepare'].some((key) => pkg.scripts?.[key])
  )
    throw new Error('UNREVIEWED_DEPENDENCY');
  await tree(join(root, folder), 'bridge/' + folder);
  const licenses = [...files]
    .filter(
      ([path]) =>
        path.startsWith('bridge/' + folder + '/') && /(^|\/)(LICENSE|NOTICE)(\.[a-z0-9-]+)?$/i.test(path),
    )
    .map(([path, bytes]) => ({ path, sha256: digest(bytes) }));
  if (!licenses.length) throw new Error('MISSING_LICENSE');
  dependencies.push({ name, version, declaredLicense: pkg.license, integrity: locked.integrity, licenses });
}
const { validateCredentialPackage } = await import('../dist/src/credential-helper.js');
const binary = await plain(join(root, 'dist/native/credential-helper-v1.exe')),
  manifest = await plain(join(root, 'dist/native/credential-helper-v1.json')),
  nativeSource = await plain(join(root, 'native/windows-credential-helper.cs'));
validateCredentialPackage(manifest, binary);
if (JSON.parse(manifest).sourceSha256 !== digest(nativeSource)) throw new Error('STALE_NATIVE_BUILD');
add('bridge/dist/native/credential-helper-v1.exe', binary);
add('bridge/dist/native/credential-helper-v1.json', manifest);
add('audit/windows-credential-helper.cs', nativeSource);
add(
  'bridge/package.json',
  Buffer.from(
    JSON.stringify(
      {
        name: 'zotero-mcp-bridge-local',
        version: '0.0.0',
        private: true,
        license: 'AGPL-3.0-or-later',
        type: 'module',
        engines: { node: '>=24.19 <25' },
        dependencies: { '@modelcontextprotocol/server': '2.4.0', zod: '4.2.0' },
      },
      null,
      2,
    ) + '\n',
  ),
);
// Preserve project and upstream terms in the bundle and its standalone parts.
// The matching source snapshot includes build inputs, never local state/output.
for (const prefix of ['', 'bridge/', 'addon/']) {
  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md'])
    add(prefix + name, await plain(join(root, name)));
  await tree(join(root, 'licenses'), prefix + 'licenses');
}
for (const folder of ['src', 'shared', 'plugin', 'scripts', 'native', 'tests', 'docs'])
  await tree(join(root, folder), 'audit/source/' + folder, true);
await tree(join(root, 'licenses'), 'audit/source/licenses');
for (const name of [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  '.node-version',
  'LICENSE',
  'NOTICE',
  ...(await readdir(root)).filter((name) => /^[A-Z][A-Z0-9_]*\.md$/.test(name)),
])
  add('audit/source/' + name, await plain(join(root, name)));
add(
  'audit/dependencies.json',
  Buffer.from(
    JSON.stringify(
      {
        sourceLockSha256: digest(lockBytes),
        dependencies,
        projectLicense: 'AGPL-3.0-or-later',
        source: 'audit/source',
        note: 'Complete project source/build inputs and original third-party terms are included. Host applications are not bundled. This unsigned local development package is not a public release.',
      },
      null,
      2,
    ) + '\n',
  ),
);
add('LOCAL-INSTALL.md', await plain(join(root, 'docs', 'install.md')));
const destination = join(root, '.artifacts', 'local-delivery-' + randomUUID().replaceAll('-', ''));
await mkdir(destination, { recursive: true });
let total = 0;
for (const [name, bytes] of files) {
  total += bytes.length;
  if (total > 64 * 1024 * 1024) throw new Error('PACKAGE_TOO_LARGE');
  const path = join(destination, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: 'wx' });
}
const report = {
  schemaVersion: 1,
  localOnly: true,
  unsigned: true,
  publicReleaseReady: false,
  sourceLockSha256: digest(lockBytes),
  files: [...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: digest(bytes) })),
  totalBytes: total,
};
const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n');
await writeFile(join(destination, 'local-manifest.json'), bytes, { flag: 'wx' });
await writeFile(join(destination, 'manifest.sha256'), digest(bytes) + '\n', { flag: 'wx' });
process.stdout.write(
  JSON.stringify({ destination, files: files.size, totalBytes: total, manifestSha256: digest(bytes) }) + '\n',
);

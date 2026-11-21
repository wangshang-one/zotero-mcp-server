import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { posix } from 'node:path';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const source = (name: string) => readFile(new URL(name, root), 'utf8');

/** The packaged product closure: the Node CLI plus the Zotero-side entries that
 * scripts/package-local.mjs copies into the add-on. */
async function productEntries() {
  const text = await source('scripts/package-local.mjs');
  const list = /const nativeEntries=(\[[^\]]*\]);/.exec(text);
  assert.ok(list, 'package-local.mjs must declare nativeEntries');
  const names = JSON.parse(list[1]!.replaceAll("'", '"')) as string[];
  assert.ok(names.length > 0 && names.every((name) => /^[a-z0-9-]+$/.test(name)));
  return ['src/live-cli.ts', ...names.map((name) => `shared/${name}.sys.mts`)];
}

/** Follow the runtime imports of the emitted JavaScript (type-only imports are erased),
 * the same way scripts/package-local.mjs collects the shipped files. Names map back to sources. */
const emitted = new URL('../', import.meta.url);
async function runtimeGraph(entries: string[]) {
  const toEmitted = (name: string) => name.replace(/\.mts$/, '.mjs').replace(/\.ts$/, '.js');
  const pending = entries.map(toEmitted),
    visited = new Set<string>();
  while (pending.length) {
    const name = pending.pop()!;
    if (visited.has(name)) continue;
    visited.add(name);
    const file = ts.createSourceFile(
      name,
      await readFile(new URL(name, emitted), 'utf8'),
      ts.ScriptTarget.ESNext,
      true,
      ts.ScriptKind.JS,
    );
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      ) {
        assert.fail('Dynamic import requires an explicit product graph review: ' + name);
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text.startsWith('.')
      ) {
        pending.push(posix.normalize(posix.join(posix.dirname(name), node.moduleSpecifier.text)));
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return new Set([...visited].map((name) => name.replace(/\.mjs$/, '.mts').replace(/\.js$/, '.ts')));
}

test('every source module in src and shared is loaded at run time by the packaged product', async () => {
  const reachable = await runtimeGraph(await productEntries());
  const files = [
    ...(await readdir(new URL('src/', root))).map((name) => 'src/' + name),
    ...(await readdir(new URL('shared/', root))).map((name) => 'shared/' + name),
  ];
  assert.deepEqual(
    files.filter((name) => !reachable.has(name)),
    [],
    'Remove or wire up modules outside the product graph',
  );
  for (const name of reachable)
    assert.ok(files.includes(name), 'Product import resolves to a missing module: ' + name);
});

test('the shipped plugin JavaScript only loads packaged add-on modules', async () => {
  const packaged = new Set(
    (await productEntries())
      .filter((name) => name.startsWith('shared/'))
      .map((name) => posix.basename(name).replace(/\.mts$/, '.mjs')),
  );
  packaged.add('live-settings.sys.mjs');
  packaged.add('ui/note-preview.sys.mjs');
  for (const file of [
    'plugin/live-bootstrap.js',
    'plugin/live-settings.sys.mjs',
    'plugin/ui/confirmation.js',
  ]) {
    const loads = [
      ...(await source(file)).matchAll(
        /resource:\/\/zotero-mcp-(?:local|library-read)\/((?:ui\/)?[a-z0-9.-]+)/g,
      ),
    ].map((match) => match[1]!);
    assert.ok(loads.length > 0, file);
    for (const name of loads)
      assert.ok(packaged.has(name), `${file} loads ${name}, which is not a packaged entry`);
  }
});

test('each packaged Fluent resource has unique IDs', async () => {
  const locales = await readdir(new URL('plugin/locale/', root), { withFileTypes: true });
  for (const locale of locales.filter((entry) => entry.isDirectory())) {
    const file = `plugin/locale/${locale.name}/zotero-mcp-local.ftl`;
    const ids = new Set<string>();
    for (const [, id] of (await source(file)).matchAll(/^(-?[a-zA-Z][a-zA-Z0-9_-]*)[ \t]*=/gm)) {
      assert.ok(!ids.has(id!), `${file} defines ${id} more than once`);
      ids.add(id!);
    }
  }
});

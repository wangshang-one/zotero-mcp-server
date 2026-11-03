import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import ts from 'typescript';

/** Follow real emitted runtime imports, excluding erased types. This protects
 * the delivered Node entry from accidentally loading synthetic host adapters. */
test('the live Node entry does not load synthetic host or probe adapters', async () => {
  const pending = ['src/live-cli.js'], visited = new Set<string>();
  while (pending.length) {
    const name = pending.pop()!;
    if (visited.has(name)) continue;
    visited.add(name);
    const source = ts.createSourceFile(name, await readFile(new URL('../' + name, import.meta.url), 'utf8'), ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        assert.fail('Dynamic import requires an explicit product graph review: ' + name);
      }
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text;
        if (specifier.startsWith('.')) pending.push(posix.normalize(posix.join(posix.dirname(name), specifier)));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  for (const name of ['src/gateway.js', 'src/pairing.js', 'src/socket-probe-client.js']) {
    assert.equal(visited.has(name), false, 'Unexpected synthetic adapter in live Node graph: ' + name);
  }
});

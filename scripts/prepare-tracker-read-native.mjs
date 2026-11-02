// Generated native acceptance only. Does not install the Tracker product or
// access its profile/credentials. Uses its exact source API/cache/UI modules.
import { mkdir, readFile, writeFile, readdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.length !== 4 || process.argv[2] !== '--tracker-root') throw new Error('Pass --tracker-root <repository>');
const tracker = await realpath(path.resolve(process.argv[3]));
const { build } = createRequire(path.join(tracker, 'package.json'))('esbuild');
const run = path.join(root, '.artifacts', 'tracker-read-native-' + randomUUID().replaceAll('-', ''));
const ids = { source: 'zotero-citation-tracker@wangshang-one', center: 'zotero-mcp-server@wangshang-one', driver: 'tracker-read-driver@mcp.invalid' };
const folders = Object.fromEntries(Object.keys(ids).map(kind => [kind, path.join(run, kind + '-addon')]));
const inputs = new Set([fileURLToPath(import.meta.url)]);
for (const [kind, folder] of Object.entries(folders)) {
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 2, name: 'Generated Tracker Read ' + kind,
    version: kind === 'source' ? '0.20.1' : '0.0.0', description: 'Generated contract4 fixture only', applications: { zotero: {
      id: ids[kind], strict_min_version: '10.0.6', strict_max_version: '10.0.*', update_url: 'https://example.invalid/fixture/updates.json' } } }, null, 2));
  const input = path.join(root, 'scripts', 'tracker-read-native-' + kind + '.js'); inputs.add(input);
  await writeFile(path.join(folder, 'bootstrap.js'), await readFile(input));
}
for (const name of await readdir(path.join(root, 'dist/shared'))) if (name.endsWith('.sys.mjs')) {
  const input = path.join(root, 'dist/shared', name); inputs.add(input);
  await writeFile(path.join(folders.center, name), await readFile(input));
}
const imports = [ ['trackerReadFacadeFixture', 'test/trackerReadFixture.ts'], ['createTrackerReadAPI,publishTrackerReadAPI', 'src/modules/trackerReadAPI.ts'],
  ['nativeTrackerCacheIO', 'src/modules/trackerReadNativeCache.ts'], ['registerPreferenceMCPController', 'src/modules/preferenceMCPController.ts'] ];
const bundle = await build({ stdin: { contents: imports.map(([names, file]) => 'export { ' + names + ' } from ' + JSON.stringify(path.join(tracker, file)) + ';').join('\n'), resolveDir: root, loader: 'ts' },
  outfile: path.join(folders.source, 'source.sys.mjs'), bundle: true, platform: 'neutral', format: 'esm', target: 'firefox140', metafile: true });
for (const name of Object.keys(bundle.metafile.inputs)) if (!name.startsWith('<')) inputs.add(path.resolve(root, name));
await mkdir(path.join(folders.source, 'ui'));
const reference = path.join(tracker, 'addon/content/preferences.xhtml'); inputs.add(reference);
let markup = (await readFile(reference, 'utf8')).replaceAll('__addonRef__', 'mcp-tracker-read-source').replace(/\s+on[a-z]+="[^"]*"/g, '');
if (/<script\b|\son[a-z]+\s*=/i.test(markup)) throw new Error('UNSAFE_REFERENCE_MARKUP');
markup = markup.replace('class="main-section citationtracker-preferences"', 'class="main-section citationtracker-preferences" onload="Zotero.CitationTracker.fixture.attach(window)"');
await writeFile(path.join(folders.source, 'ui/preferences.xhtml'), markup);
await mkdir(path.join(folders.center, 'ui'));
for (const name of ['preferences.xhtml','recovery.xhtml','confirmation.xhtml','confirmation.js','settings.css']) {
  const input = path.join(root, 'plugin/ui', name); inputs.add(input);
  await writeFile(path.join(folders.center, 'ui', name), (await readFile(input, 'utf8')).replaceAll('zotero-mcp-synthetic-f4e9ddf1', 'zotero-mcp-tracker-read')
    .replaceAll('__mcpSyntheticSettings', '__mcpTrackerSettings').replaceAll('zotero-mcp-synthetic.ftl', 'zotero-mcp-tracker-generated.ftl'));
}
for (const locale of ['en-US','zh-CN']) {
  for (const kind of ['source','center']) await mkdir(path.join(folders[kind], 'locale', locale), { recursive: true });
  const source = path.join(tracker, 'addon/locale', locale, 'preferences.ftl'), center = path.join(root, 'plugin/locale', locale, 'zotero-mcp-synthetic.ftl'); inputs.add(source); inputs.add(center);
  await writeFile(path.join(folders.source, 'locale', locale, 'mcp-tracker-read-source-preferences.ftl'), await readFile(source));
  await writeFile(path.join(folders.center, 'locale', locale, 'zotero-mcp-tracker-generated.ftl'), await readFile(center));
}
const settings = path.join(root, 'scripts/tracker-native-settings.js'); inputs.add(settings);
await writeFile(path.join(folders.center, 'tracker-native-settings.sys.mjs'), await readFile(settings));
const ts = createRequire(path.join(root, 'package.json'))('typescript');
const transport = path.join(root, 'dist/socket-plugin/bootstrap.js'); inputs.add(transport);
const parsed = ts.createSourceFile('bootstrap.js', await readFile(transport, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const functions = ['component','startListening','stopListening','digest','digestBytes','equal','accept'].map(name => {
  const nodes = parsed.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (nodes.length !== 1) throw new Error('Missing native transport function'); return nodes[0].getText(parsed);
});
await writeFile(path.join(folders.center, 'bootstrap.js'), (await readFile(path.join(folders.center, 'bootstrap.js'), 'utf8')) + '\n' + functions.join('\n'));
for (const name of ['scripts/probe-tracker-read-native.ps1','dist/tests/probe-tracker-read-native.js','dist/src/tracker-read-mcp.js','dist/src/tracker-read-socket-client.js']) inputs.add(path.join(root, name));
const hashes = Object.fromEntries(await Promise.all([...inputs].map(async input => [input, createHash('sha256').update(await readFile(input)).digest('hex')])));
const context = { schemaVersion: 1, syntheticOnly: true, readV4: true, preferencesUI: true, run, runID: randomUUID(), instanceId: randomUUID(),
  sourceID: ids.source, centerID: ids.center, driverID: ids.driver, folders, hashes };
await writeFile(path.join(run, 'context.json'), JSON.stringify(context, null, 2));
process.stdout.write(JSON.stringify(context));

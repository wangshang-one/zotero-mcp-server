// Generates three test-only add-ons under a unique .artifacts run. No XPI or
// production Tracker build; only its source-owned pure fixture is bundled.
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = args.slice(2);
if (args.length < 2 || args[0] !== '--tracker-root' || new Set(flags).size !== flags.length ||
    flags.some(flag => !['--socket','--upgrade-v2','--client-cli','--service-restart','--preferences-ui','--recovery-ui','--ui-audit'].includes(flag)) ||
    (flags.some(flag => flag !== '--socket') && !flags.includes('--socket')) ||
    (flags.includes('--service-restart') && (flags.includes('--upgrade-v2') || flags.includes('--client-cli') || flags.includes('--preferences-ui'))) ||
    (flags.includes('--preferences-ui') && (flags.includes('--upgrade-v2') || flags.includes('--client-cli'))) ||
    (flags.includes('--recovery-ui') && flags.some(flag => !['--socket','--recovery-ui'].includes(flag))) ||
    (flags.includes('--ui-audit') && flags.some(flag => !['--socket','--ui-audit'].includes(flag))))
  throw new Error('Pass --tracker-root ../zotero-citation-tracker [--socket [--upgrade-v2] [--client-cli] | --socket --service-restart]');
const recoveryUI = flags.includes('--recovery-ui'), uiAudit = flags.includes('--ui-audit');
const socket = flags.includes('--socket'), upgradeV2 = flags.includes('--upgrade-v2') || recoveryUI, serviceRestart = flags.includes('--service-restart'), preferencesUI = flags.includes('--preferences-ui') || recoveryUI || uiAudit,
  clientCLI = flags.includes('--client-cli') || serviceRestart || preferencesUI;
if (!/^24\./.test(process.versions.node) || +process.versions.node.split('.')[1] < 19) throw new Error('Use Node >=24.19 <25');
const tracker = await realpath(path.resolve(args[1]));
const { build } = createRequire(path.join(tracker, 'package.json'))('esbuild');
const run = path.join(root, '.artifacts', 'tracker-native-host-' + randomUUID().replaceAll('-', ''));
const sourceID = 'zotero-citation-tracker@wangshang-one', centerID = 'tracker-native-center@mcp.invalid', driverID = 'tracker-native-driver@mcp.invalid';
const folders = { source: path.join(run, 'source-addon'), center: path.join(run, 'center-addon'), driver: path.join(run, 'driver-addon') };
for (const folder of Object.values(folders)) await mkdir(folder, { recursive: true });
for (const [kind, folder] of Object.entries(folders)) {
  const manifest = { manifest_version: 2, name: 'Generated Tracker Native ' + kind, version: kind === 'source' ? '0.20.1' : '0.0.0',
    description: 'Generated-data lifecycle fixture only', applications: { zotero: { id: { source: sourceID, center: centerID, driver: driverID }[kind],
      strict_min_version: '10.0.6', strict_max_version: '10.0.*', update_url: 'https://example.invalid/fixture/updates.json' } } };
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await writeFile(path.join(folder, 'bootstrap.js'), await readFile(path.join(root, 'scripts', 'tracker-native-' + (socket && kind === 'driver' ? 'socket-driver' : kind) + '.js')));
}
const shared = ['tracker-native-inventory.sys.mjs', 'tracker-registration-probe.sys.mjs', 'tracker-read-probe.sys.mjs'];
if (socket) shared.push('gateway-core.sys.mjs','gateway-error.sys.mjs','provider-contract.sys.mjs','tracker-records-gateway.sys.mjs','tracker-read-gateway.sys.mjs','tracker-read-contract.sys.mjs',
  'tracker-records-contract.sys.mjs','tracker-records-provider.sys.mjs','pairing-core.sys.mjs','pairing-router.sys.mjs','bridge-protocol.sys.mjs','tracker-pairing.sys.mjs',
  'archive-recovery.sys.mjs','tracker-authority-upgrade.sys.mjs','service-control.sys.mjs','service-config-store.sys.mjs');
if (preferencesUI) shared.push('settings-ui.sys.mjs');
for (const folder of [folders.source, folders.center]) for (const name of shared)
  await writeFile(path.join(folder, name), await readFile(path.join(root, 'dist', 'shared', name)));
if (socket) {
  // Reuse the exact compiled production accept/drain implementation. The
  // generated wrapper supplies only test-owned authority and runtime closures.
  const ts = createRequire(path.join(root, 'package.json'))('typescript');
  const source = await readFile(path.join(root, 'dist/socket-plugin/bootstrap.js'), 'utf8');
  const parsed = ts.createSourceFile('bootstrap.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = ['component','startListening','stopListening','digest','digestBytes','equal','accept'];
  const functions = names.map(name => {
    const found = parsed.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    if (found.length !== 1) throw new Error('Missing reviewed transport function: ' + name); return found[0].getText(parsed);
  }).join('\n');
  await writeFile(path.join(folders.center, 'tracker-native-socket-host.sys.mjs'),
    await readFile(path.join(root, 'scripts/tracker-native-socket-host.js'), 'utf8') + '\n' + functions);
}
const uiInputs = [];
if (preferencesUI) {
  const oldName = 'zotero-mcp-synthetic-f4e9ddf1', newName = 'zotero-mcp-tracker-generated';
  await mkdir(path.join(folders.center, 'ui'));
  for (const name of ['preferences.xhtml','recovery.xhtml','confirmation.xhtml','confirmation.js','settings.css']) {
    const file = path.join(root, 'plugin', 'ui', name); uiInputs.push(file);
    const body = (await readFile(file, 'utf8')).replaceAll(oldName, newName).replaceAll('__mcpSyntheticSettings', '__mcpTrackerSettings').replaceAll('zotero-mcp-synthetic.ftl', 'zotero-mcp-tracker-generated.ftl');
    await writeFile(path.join(folders.center, 'ui', name), body);
  }
  for (const locale of ['en-US','zh-CN']) {
    const folder = path.join(folders.center, 'locale', locale); await mkdir(folder, { recursive: true });
    const file = path.join(root, 'plugin', 'locale', locale, 'zotero-mcp-synthetic.ftl'); uiInputs.push(file);
    await writeFile(path.join(folder, 'zotero-mcp-tracker-generated.ftl'), await readFile(file));
  }
  for (const name of ['tracker-native-settings.js','preferences-driver.js']) uiInputs.push(path.join(root, 'scripts', name));
  await writeFile(path.join(folders.center, 'tracker-native-settings.sys.mjs'), await readFile(path.join(root, 'scripts', 'tracker-native-settings.js')));
  await writeFile(path.join(folders.driver, 'preferences-driver.js'), (await readFile(path.join(root, 'scripts', 'preferences-driver.js'), 'utf8')).replaceAll('zotero-mcp-synthetic-preferences', 'zotero-mcp-tracker-generated-preferences'));
  if (uiAudit) {
    uiInputs.push(path.join(root, 'scripts/preferences-audit.js'));
    await writeFile(path.join(folders.driver, 'preferences-audit.js'), await readFile(path.join(root, 'scripts/preferences-audit.js')));
    const reference = path.join(tracker, 'addon/content/preferences.xhtml'); uiInputs.push(reference);
    const markup = (await readFile(reference, 'utf8')).replaceAll('__addonRef__', 'mcp-tracker-reference')
      .replace(/\s+on[a-z]+="[^"]*"/g, '');
    if (/<script\b|\son[a-z]+\s*=/i.test(markup)) throw new Error('UNSAFE_REFERENCE_MARKUP');
    await writeFile(path.join(folders.center, 'ui/tracker-reference.xhtml'), markup);
    for (const locale of ['en-US','zh-CN']) {
      const file = path.join(tracker, 'addon/locale', locale, 'preferences.ftl'); uiInputs.push(file);
      await writeFile(path.join(folders.center, 'locale', locale, 'mcp-tracker-reference-preferences.ftl'), await readFile(file));
    }
  }
}
const fixture = path.join(tracker, 'test', 'trackerReadFixture.ts');
await build({ stdin: { contents: 'export { trackerReadFacadeFixture } from ' + JSON.stringify(fixture) + '; export const forbiddenIOCount = () => forbiddenCalls;',
  resolveDir: root, loader: 'ts' }, outfile: path.join(folders.source, 'fixture.sys.mjs'), bundle: true, platform: 'neutral', format: 'esm', target: 'firefox140',
  banner: { js: `let forbiddenCalls = 0; const forbidden = () => { forbiddenCalls++; throw new Error('Forbidden generated source I/O'); }; const IOUtils = new Proxy({}, { get: forbidden }); const PathUtils = new Proxy({}, { get: forbidden }); const Zotero = new Proxy({}, { get: forbidden }); const fetch = forbidden;` } });
const inputs = [fileURLToPath(import.meta.url), ...uiInputs, ...Object.keys(folders).map(kind => path.join(root, 'scripts', 'tracker-native-' + kind + '.js')),
  ...shared.map(name => path.join(root, 'dist', 'shared', name)), fixture,
  ...['trackerReadFacade.ts', 'citationResultCacheData.ts', 'itemCitationState.ts', 'openAlexWorkIds.ts'].map(name => path.join(tracker, 'src', 'modules', name))];
if (socket) inputs.push(...['scripts/tracker-native-socket-host.js','scripts/tracker-native-socket-driver.js','scripts/probe-tracker-socket.ps1',
  'dist/socket-plugin/bootstrap.js','dist/tests/probe-tracker-socket.js','dist/src/tracker-pairing-socket-client.js','dist/src/tracker-mcp.js'].map(name => path.join(root, name)));
if (clientCLI) inputs.push(...['dist/tests/probe-tracker-cli.js','dist/native/credential-helper-v1.exe','dist/native/credential-helper-v1.json',
  ...['cli','profile-workspace','profile-session','pairing-client','pairing-file-store','client-connection-upgrade','client-repair','credential-store','credential-helper'].map(name => 'dist/src/' + name + '.js')].map(name => path.join(root, name)));
if (serviceRestart || recoveryUI) inputs.push(path.join(root, 'dist/tests/probe-tracker-service.js'), path.join(root, 'dist/tests/host-pairing-cleanup.js'));
if (preferencesUI) inputs.push(path.join(root, 'dist/tests/probe-tracker-settings.js'), path.join(root, 'dist/tests/host-pairing-cleanup.js'));
if (recoveryUI) inputs.push(path.join(root, 'dist/tests/probe-tracker-recovery-ui.js'));
if (uiAudit) inputs.push(path.join(root, 'dist/tests/probe-tracker-ui-audit.js'));
const hashes = Object.fromEntries(await Promise.all(inputs.map(async file => [file, createHash('sha256').update(await readFile(file)).digest('hex')])));
const config = { schemaVersion: 1, syntheticOnly: true, ...(socket ? { trackerSocket: true, instanceId: randomUUID() } : {}),
  ...(upgradeV2 ? { upgradeV2: true } : {}), ...(clientCLI ? { clientCLI: true } : {}),
  ...(serviceRestart ? { serviceRestart: true } : {}),
  ...(serviceRestart || recoveryUI ? { serviceProfileId: randomUUID().replaceAll('-', '') } : {}),
  ...(recoveryUI ? { recoveryUI: true } : {}),
  ...(uiAudit ? { uiAudit: true } : {}),
  ...(preferencesUI ? { preferencesUI: true, settingsProfileId: randomUUID().replaceAll('-', '') } : {}),
  runID: randomUUID(), sourceID, centerID, driverID, folders, hashes };
if (upgradeV2) {
  const { providerBinding, syntheticDescriptor } = await import(new URL('../dist/shared/provider-contract.sys.mjs', import.meta.url));
  const fixture = { schemaVersion: 2, instanceId: config.instanceId, policyRevision: 4, sources: ['synthetic.alpha'],
    clients: ['active','pending','invalid','revoked'].map(state => ({ id: randomUUID(), name: 'Generated pre-upgrade approval',
      tokenHash: createHash('sha256').update(randomUUID()).digest('hex'), state, sources: ['synthetic.alpha'],
      bindings: [providerBinding(syntheticDescriptor('synthetic.alpha', centerID))], policyRevision: 4, expiresAt: state === 'pending' ? Date.now() + 120000 : null })) };
  const bytes = JSON.stringify(fixture, null, 2) + '\n';
  await writeFile(path.join(run, 'authority-v2-fixture.json'), bytes);
  config.upgradeFixtureHash = createHash('sha256').update(bytes).digest('hex');
}
if (uiAudit) {
  const { providerBinding, syntheticDescriptor } = await import(new URL('../dist/shared/provider-contract.sys.mjs', import.meta.url));
  const fixture = { schemaVersion: 3, instanceId: config.instanceId, policyRevision: 1, sources: ['synthetic.alpha'],
    clients: Array.from({ length: 64 }, (_, index) => ({ id: randomUUID(), name: ('Generated ' + index + ' 文本 <>& ' + 'L'.repeat(64)).slice(0, 64),
      tokenHash: createHash('sha256').update(randomUUID()).digest('hex'), state: index < 32 ? 'active' : 'revoked', sources: ['synthetic.alpha'],
      bindings: [providerBinding(syntheticDescriptor('synthetic.alpha', centerID))], policyRevision: 1, expiresAt: null })) };
  const bytes = JSON.stringify(fixture, null, 2) + '\n';
  await writeFile(path.join(run, 'authority-ui-fixture.json'), bytes);
  config.uiFixtureHash = createHash('sha256').update(bytes).digest('hex');
}
await writeFile(path.join(run, 'context.json'), JSON.stringify(config, null, 2));
process.stdout.write(JSON.stringify({ run, ...config }) + '\n');

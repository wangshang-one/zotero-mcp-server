/** Optional offline composition with Tracker's source-owned generated fixture.
 * Requires its existing esbuild dependency. Never launches Zotero or reads a profile. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--tracker-root') throw new Error('Usage: node scripts/test-tracker-registration.mjs --tracker-root ../zotero-citation-tracker');
if (!/^24\./.test(process.versions.node) || Number(process.versions.node.split('.')[1]) < 19) throw new Error('Use Node >=24.19 <25');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tracker = await realpath(path.resolve(args[1]));
const require = createRequire(path.join(tracker, 'package.json'));
const { build } = require('esbuild');
const fixture = await realpath(path.join(tracker, 'test', 'trackerReadFixture.ts'));
const registration = path.join(root, 'shared', 'tracker-registration-probe.sys.mts');
const run = path.join(root, '.artifacts', 'tracker-registration-cross-' + randomUUID().replaceAll('-', ''));
await mkdir(run, { recursive: true });
const contents = `
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticTrackerAPI, SyntheticTrackerRegistrationProbe, TRACKER_FIXTURE_OWNER } from ${JSON.stringify(registration)};
import { trackerReadFacadeFixture } from ${JSON.stringify(fixture)};
import { Gateway } from ${JSON.stringify(path.join(root, 'src', 'gateway.ts'))};
import { fixture as alphaFixture } from ${JSON.stringify(path.join(root, 'src', 'synthetic.ts'))};
import { trackerRecordsProvider } from ${JSON.stringify(path.join(root, 'shared', 'tracker-records-provider.sys.mts'))};
import { createSyntheticServer } from ${JSON.stringify(path.join(root, 'src', 'synthetic-mcp.ts'))};
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
const runtime = { now: Date.now, schedule(callback, ms) { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); } };
const signal = () => new AbortController().signal;
function setup() {
  const f = trackerReadFacadeFixture(); f.put(f.cacheEntry());
  const facade = f.create(), api = createSyntheticTrackerAPI(facade, 'a'.repeat(32));
  let binding = { plugin: { id: TRACKER_FIXTURE_OWNER, active: true, version: '0.20.1', instance: {} }, api }, listener;
  const inventory = { syntheticOnly: true, async inspect() { return binding?.plugin; }, peek() { return binding; },
    subscribe(callback) { listener = callback; return () => { listener = undefined; }; } };
  const probe = new SyntheticTrackerRegistrationProbe(inventory, runtime);
  return { f, facade, api, probe, replace(next) { binding = next; listener?.({ id: TRACKER_FIXTURE_OWNER, kind: 'changed' }); },
    cleanup() { api.dispose(); probe.stop(); facade.dispose(); } };
}
test('generated Tracker facade pages through fixed-owner registration with independent request authorization', async () => {
  const s = setup(); let allowed = true;
  const authorize = () => { if (!allowed) throw new Error('FORBIDDEN'); };
  try {
    s.probe.start(); await s.probe.whenIdle(); const lease = s.probe.current(); assert.ok(lease);
    assert.equal(s.f.calls.stats.length, 0); const records = []; let continuation;
    do { const page = await lease.read({ limit: 2, ...(continuation ? { continuation } : {}) }, signal(), authorize);
      records.push(...page.records); continuation = page.next; } while (continuation);
    assert.equal(records.length, 7); assert.equal(new Set(records.map(row => row.id)).size, 7);
    assert.equal(records[0].metadata.availability, 'current'); assert.equal(records[6].metadata.availability, 'not-requested');
    const first = await lease.read({ limit: 2 }, signal(), authorize), reads = s.f.calls.reads;
    allowed = false; await assert.rejects(lease.read({ limit: 2 }, signal(), authorize), /FORBIDDEN/); assert.equal(s.f.calls.reads, reads);
    allowed = true; s.f.bumpCache(); await assert.rejects(lease.read({ limit: 2, continuation: first.next }, signal(), authorize), /STATE_CHANGED/);
    assert.equal(s.f.calls.reads, reads);
  } finally { s.cleanup(); }
});
test('source shutdown cancels pending bounded cache read and drops its late successful result', async () => {
  const s = setup(); let entered, release, observed;
  const began = new Promise(resolve => { entered = resolve; }), blocked = new Promise(resolve => { release = resolve; });
  const read = s.f.inputs.cache.read;
  s.f.inputs.cache.read = async (name, options) => { observed = options.signal; entered(); await blocked; return read(name, options); };
  try {
    s.probe.start(); await s.probe.whenIdle(); const old = s.probe.current();
    const pending = old.read({ limit: 1 }, signal(), () => {}), rejected = assert.rejects(pending, /CANCELLED/);
    await began; s.api.dispose(); assert.equal(observed.aborted, true); assert.equal(s.probe.current(), undefined); await rejected;
    release(); await new Promise(resolve => setImmediate(resolve)); await assert.rejects(old.read({ limit: 1 }, signal(), () => {}), /PROVIDER_UNAVAILABLE/);
  } finally { release(); s.cleanup(); }
});
test('replacement and old dispose retain the new lease; local continuation cannot survive registration restart', async () => {
  const s = setup();
  try {
    s.probe.start(); await s.probe.whenIdle(); const old = s.probe.current();
    const page = await old.read({ limit: 2 }, signal(), () => {});
    const next = createSyntheticTrackerAPI(s.facade, 'a'.repeat(32));
    s.replace({ plugin: { id: TRACKER_FIXTURE_OWNER, active: true, version: '0.20.1', instance: {} }, api: next }); await s.probe.whenIdle();
    const current = s.probe.current(); assert.equal(current.generation, 2); old.dispose(); s.api.dispose(); assert.equal(s.probe.current(), current);
    const stats = s.f.calls.stats.length;
    await assert.rejects(current.read({ limit: 2, continuation: page.next }, signal(), () => {}), /STATE_CHANGED/); assert.equal(s.f.calls.stats.length, stats);
    assert.equal((await current.read({ limit: 2 }, signal(), () => {})).records.length, 2); next.dispose();
  } finally { s.cleanup(); }
});
test('Tracker-owned generated facade reaches the real MCP through independent binding and shared Gateway budgets', async () => {
  const s = setup(), g = new Gateway(Date.now, { maxActive: 1 }); let release = () => {};
  g.register(alphaFixture('synthetic.alpha')); g.grant('one', ['synthetic.alpha']);
  const server = createSyntheticServer({ read: (source, signal, limit, cursor) => g.query('one', source, limit, cursor, signal) },
    { read: (signal, limit, cursor) => g.tracker.query('one', limit, cursor, signal) });
  const client = new Client({ name: 'actual-tracker-facade-generated', version: '0.0.0' });
  const [host, remote] = InMemoryTransport.createLinkedPair();
  try {
    s.probe.start(); await s.probe.whenIdle(); g.tracker.register(trackerRecordsProvider(s.probe.current()), TRACKER_FIXTURE_OWNER);
    await server.connect(host); await client.connect(remote);
    const denied = await client.callTool({ name: 'tracker_records', arguments: { limit: 2 } });
    assert.equal(denied.isError, true); assert.deepEqual(denied.content, [{ type: 'text', text: 'FORBIDDEN' }]); assert.equal(s.f.calls.stats.length, 0);
    g.tracker.grant('one', g.tracker.getBinding());
    const records = []; let cursor;
    do { const response = await client.callTool({ name: 'tracker_records', arguments: { limit: 2, ...(cursor ? { cursor } : {}) } });
      assert.notEqual(response.isError, true); const page = response.structuredContent;
      assert.equal(page.schema, 'tracker.records.page.v1'); assert.equal(page.capabilityId, 'tracker.records.read');
      records.push(...page.data); cursor = page.nextCursor;
    } while (cursor);
    assert.equal(records.length, 7); assert.equal(new Set(records.map(row => row.id)).size, 7);
    let entered; const began = new Promise(resolve => { entered = resolve; }), blocked = new Promise(resolve => { release = resolve; });
    const read = s.f.inputs.cache.read; s.f.inputs.cache.read = async (...args) => { entered(); await blocked; return read(...args); };
    const pending = client.callTool({ name: 'tracker_records', arguments: { limit: 1 } }); await began; s.api.dispose();
    const cancelled = await pending; assert.equal(cancelled.isError, true); assert.deepEqual(cancelled.content, [{ type: 'text', text: 'PROVIDER_UNAVAILABLE' }]);
    const busy = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } });
    assert.equal(busy.isError, true); assert.deepEqual(busy.content, [{ type: 'text', text: 'BUSY' }]);
    release(); await new Promise(resolve => setImmediate(resolve));
    assert.notEqual((await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } })).isError, true);
  } finally { release(); await client.close(); await server.close(); g.close(); s.cleanup(); }
});
test('offline composition attempted no host or network I/O', () => { assert.equal(globalThis.__forbiddenTrackerIO, 0); });
`;
const bundle = path.join(run, 'integration.test.mjs');
await build({ stdin: { contents, loader: 'ts', resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', external: ['@modelcontextprotocol/*', 'zod'],
  format: 'esm', target: 'node24', banner: { js: `globalThis.__forbiddenTrackerIO = 0; const forbidden = () => { globalThis.__forbiddenTrackerIO++; throw new Error('Unexpected live host I/O'); }; const IOUtils = new Proxy({}, { get() { return forbidden; } }); const PathUtils = new Proxy({}, { get() { return forbidden; } }); const Zotero = new Proxy({}, { get() { return forbidden; } }); globalThis.fetch = forbidden;` } });
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', bundle], { cwd: root, encoding: 'utf8', timeout: 30000 });
const output = (result.stdout ?? '') + (result.stderr ?? '');
await writeFile(path.join(run, 'regression.log'), output);
const files = [registration, path.join(root, 'shared', 'tracker-read-probe.sys.mts'), fileURLToPath(import.meta.url), fixture,
  ...['gateway-core', 'gateway-error', 'tracker-records-contract', 'tracker-records-gateway', 'tracker-records-provider'].map(name => path.join(root, 'shared', name + '.sys.mts')),
  ...['tracker-mcp', 'synthetic-mcp'].map(name => path.join(root, 'src', name + '.ts')),
  ...['trackerReadFacade.ts', 'citationResultCacheData.ts', 'itemCitationState.ts', 'openAlexWorkIds.ts'].map(name => path.join(tracker, 'src', 'modules', name))];
const hashes = Object.fromEntries(await Promise.all(files.map(async file => [file, createHash('sha256').update(await readFile(file)).digest('hex')])));
const report = { syntheticOnly: true, node: process.versions.node, status: result.status, signal: result.signal,
  tests: Number(/^# tests (\d+)$/m.exec(output)?.[1] ?? 0), failures: Number(/^# fail (\d+)$/m.exec(output)?.[1] ?? -1), hashes };
await writeFile(path.join(run, 'result.json'), JSON.stringify(report, null, 2) + '\n');
process.stdout.write(output + '\nEvidence: ' + pathToFileURL(path.join(run, 'result.json')).href + '\n');
if (result.error) process.stderr.write(String(result.error) + '\n');
process.exitCode = result.status === 0 && report.tests === 5 && report.failures === 0 ? 0 : 1;

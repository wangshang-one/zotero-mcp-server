// Explicit native generated-profile probe. No OS credentials or user config.
import { readFile, writeFile, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { TrackerPairingSocketClient, trackerSocketReader } from '../src/tracker-pairing-socket-client.js';
import { PairingSocketClient } from '../src/pairing-socket-client.js';
import { createSyntheticServer } from '../src/synthetic-mcp.js';
import { validateTrackerPage } from '../shared/tracker-records-contract.sys.mjs';
import { PairingError } from '../src/pairing.js';
import { BridgeError } from '../src/gateway.js';
import { validateTrackerPairingSnapshot } from '../shared/tracker-pairing.sys.mjs';
import { exerciseTrackerCLI } from './probe-tracker-cli.js';
const run = resolve(process.argv[2] ?? '');
if (process.argv.length !== 3 || !run.includes(join('.artifacts', 'tracker-native-host-'))) throw new Error('Explicit generated run required');
const config = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
if (config.syntheticOnly !== true || config.trackerSocket !== true) throw new Error('Generated Socket marker required');
const native = JSON.parse(await readFile(join(run, 'profile', 'tracker-native.json'), 'utf8'));
const checks: { name: string; passed: boolean }[] = [];
const check = async (name: string, action: () => Promise<void>) => {
  try { await action(); checks.push({ name, passed: true }); } catch { checks.push({ name, passed: false }); throw new Error(name); }
};
type NativePlan = { planId: string; sourceSchema: number; targetSchema: number; archiveFile: string; removedClients: number; requiresFreshApproval: boolean };
async function control(action: string, fields: object = {}): Promise<{ cacheReads?: number; plan?: NativePlan; policySources?: string[]; clients?: number }> {
  const id = randomUUID(), file = join(run, 'profile', 'socket-control.json');
  await writeFile(file + '.tmp', JSON.stringify({ runID: config.runID, id, action, ...fields })); await rename(file + '.tmp', file);
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    try {
      const result = JSON.parse(await readFile(join(run, 'profile', 'socket-control-result.json'), 'utf8'));
      if (result.runID === config.runID && result.id === id) { assert.equal(result.passed, true); return result; }
    } catch (error) { if (error instanceof assert.AssertionError) throw error; }
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('Native control deadline');
}
const socket = new TrackerPairingSocketClient(native.port, { instanceId: config.instanceId, bridgeVersion: 2 });
const expected = (code: string) => (error: unknown) => error instanceof PairingError && error.code === code;
const signal = () => new AbortController().signal;
async function pair(scope: 'alpha' | 'tracker') {
  await control('open-' + scope); const session = await socket.request('Native generated IDE');
  await control('approve'); const claim = await socket.claim(session.sessionId, session.sessionSecret);
  await assert.rejects(socket.readRecords(claim.token, signal(), 2), expected('NOT_ACTIVE'));
  await socket.activate(claim.token); return claim;
}
let server: ReturnType<typeof createSyntheticServer> | undefined;
const client = new Client({ name: 'native-tracker-socket', version: '0.0.0' });
try {
  if (config.upgradeV2 === true) {
    const original = await readFile(join(run, 'authority-v2-fixture.json')); let plan: NativePlan;
    const noListener = () => assert.rejects(socket.verify(config.instanceId), error => error instanceof BridgeError && error.code === 'BRIDGE_UNAVAILABLE');
    await check('native-upgrade-preview-cancel-preserves-source-without-listener', async () => {
      await noListener(); plan = (await control('upgrade-preview')).plan!;
      assert.equal(plan.sourceSchema, 2); assert.equal(plan.targetSchema, 3); assert.equal(plan.removedClients, 4); assert.equal(plan.requiresFreshApproval, true);
      await control('upgrade-cancel'); assert.deepEqual(await readFile(join(run, 'profile', 'tracker-socket-pairing.json')), original); await noListener();
    });
    await check('native-upgrade-explicit-apply-preserves-exact-archive-and-awaits-reload', async () => {
      const applied = (await control('upgrade-apply', { expect: plan!.planId })).plan!;
      assert.equal(applied.planId, plan!.planId);
      assert.deepEqual(await readFile(join(run, 'profile', plan!.archiveFile)), original);
      const next = validateTrackerPairingSnapshot(JSON.parse(await readFile(join(run, 'profile', 'tracker-socket-pairing.json'), 'utf8')), config.instanceId);
      assert.deepEqual(next.sources, []); assert.deepEqual(next.clients, []); await noListener();
    });
    await check('native-upgrade-reload-starts-with-no-clients-or-source-permission', async () => {
      await control('upgrade-reload'); const end = Date.now() + 10000;
      while (Date.now() < end) { try { await readFile(join(run, 'profile', 'socket-ready.json')); break; } catch { await new Promise(done => setTimeout(done, 25)); } }
      await noListener(); const stats = await control('stats'); assert.deepEqual(stats.policySources, []); assert.equal(stats.clients, 0);
    });
  }
  await control('service-enable');
  await check('native-explicit-protocol-2-3', async () => {
    const identity = await socket.verify(config.instanceId); assert.equal(identity.providerContractVersion, 3);
    await assert.rejects(new PairingSocketClient(native.port, { instanceId: config.instanceId, bridgeVersion: 1 }).verify(config.instanceId), expected('INCOMPATIBLE_PROTOCOL'));
  });
  await control('policy'); const alpha = await pair('alpha');
  await check('native-old-alpha-approval-has-no-tracker-reads', async () => {
    const before = (await control('stats')).cacheReads;
    await assert.rejects(socket.readRecords(alpha.token, signal(), 2), expected('FORBIDDEN'));
    assert.equal((await control('stats')).cacheReads, before);
  });
  const tracker = await pair('tracker');
  server = createSyntheticServer({ read: (provider, signal, limit, cursor) => socket.read(alpha.token, provider, signal, limit, cursor) }, trackerSocketReader(socket, tracker.token));
  const [host, remote] = InMemoryTransport.createLinkedPair(); await server.connect(host); await client.connect(remote);
  await check('native-socket-real-sdk-mcp-seven-records-four-pages', async () => {
    assert.equal((await client.listTools()).tools.length, 2); const records = []; let cursor: string | undefined, pages = 0;
    do {
      const result = await client.callTool({ name: 'tracker_records', arguments: { limit: 2, ...(cursor ? { cursor } : {}) } });
      assert.notEqual(result.isError, true); const page = validateTrackerPage(result.structuredContent, 2); records.push(...page.data); cursor = page.nextCursor; pages++;
    } while (cursor);
    assert.equal(pages, 4); assert.equal(records.length, 7); assert.equal(new Set(records.map(r => r.id)).size, 7);
    assert.equal(records[0]!.metadata.availability, 'current'); assert.equal(records[6]!.metadata.availability, 'not-requested');
  });
  await check('native-cache-revision-expires-socket-cursor', async () => {
    const page = await socket.readRecords(tracker.token, signal(), 2); await control('bump-cache');
    await assert.rejects(socket.readRecords(tracker.token, signal(), 2, page.nextCursor), expected('CURSOR_EXPIRED'));
  });
  await check('native-pause-fails-mcp-without-success-data', async () => {
    await control('pause'); const result = await client.callTool({ name: 'tracker_records', arguments: { limit: 2 } });
    assert.equal(result.isError, true); assert.equal(result.structuredContent, undefined);
    assert.deepEqual(result.content, [{ type: 'text', text: 'SERVICE_UNAVAILABLE' }]); await control('resume');
  });
  await check('native-source-disable-denies-and-reenable-preserves-only-original-grants', async () => {
    const page = await socket.readRecords(tracker.token, signal(), 2); await control('source-disable');
    await assert.rejects(socket.readRecords(tracker.token, signal(), 2), expected('PROVIDER_UNAVAILABLE'));
    assert.equal((await socket.read(alpha.token, 'synthetic.alpha', signal(), 2)).data.length, 2);
    await control('source-enable'); assert.equal((await socket.readRecords(tracker.token, signal(), 2)).data.length, 2);
    await assert.rejects(socket.readRecords(tracker.token, signal(), 2, page.nextCursor), expected('CURSOR_EXPIRED'));
    await assert.rejects(socket.readRecords(alpha.token, signal(), 2), expected('FORBIDDEN'));
  });
  await check('native-revoke-has-no-mcp-success-or-cache-read', async () => {
    await control('revoke'); const before = (await control('stats')).cacheReads;
    const result = await client.callTool({ name: 'tracker_records', arguments: { limit: 2 } });
    assert.equal(result.isError, true); assert.equal(result.structuredContent, undefined);
    assert.deepEqual(result.content, [{ type: 'text', text: 'NOT_ACTIVE' }]);
    assert.equal((await control('stats')).cacheReads, before);
    assert.equal((await socket.read(alpha.token, 'synthetic.alpha', signal(), 2)).data.length, 2);
  });
    if (config.clientCLI === true) await check('native-host-actual-cli-credential-and-stdio-mcp', async () => {
      const report = await exerciseTrackerCLI(config.instanceId, native.port, {
        open: () => control('open-tracker'), approve: () => control('approve'), revoke: () => control('revoke')
      });
      await writeFile(join(run, 'native-cli-result.json'), JSON.stringify(report, null, 2)); assert.equal(report.passed, true);
    });
} catch { process.exitCode = 1; }
finally {
  await client.close(); await server?.close();
  try { await control('stop'); } catch { checks.push({ name: 'native-stop-control', passed: false }); process.exitCode = 1; }
  await writeFile(join(run, 'socket-result.json'), JSON.stringify({ runID: config.runID, syntheticOnly: true, checks,
    passed: checks.length === (config.upgradeV2 === true ? 10 : 7) + (config.clientCLI === true ? 1 : 0) && checks.every(check => check.passed) }, null, 2));
}
process.stdout.write(JSON.stringify({ checks: checks.length, failed: checks.filter(check => !check.passed).length }) + '\n');

import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { probeLiveVSCode } from './probe-live-vscode.mjs';
const run = process.argv[2],
  session = Number(process.argv[3]),
  config = JSON.parse(await readFile(join(run, 'context.json'), 'utf8')),
  profile = join(run, 'profile');
if (config.run !== run || config.generatedOnly !== true || ![1, 2].includes(session))
  throw new Error('INVALID_GENERATED_CONTEXT');
const ready = JSON.parse(await readFile(join(profile, 'live-ready-' + session + '.json'), 'utf8')),
  cli = join(config.delivery, 'bridge/dist/src/live-cli.js'),
  state = join(run, 'client-state'),
  checks = [],
  clients = [],
  metadataPath = join(run, 'live-clients.json');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  check = (name, value) => {
    checks.push({ name, passed: !!value });
    assert.ok(value, name);
  };
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await sleep(40);
  }
  throw new Error('PROBE_DEADLINE');
}
async function control(action, fields = {}) {
  const id = randomUUID();
  await writeFile(
    join(profile, 'live-control.json'),
    JSON.stringify({ id, action, ...fields, session, runID: config.runID }),
  );
  return until(async () => {
    try {
      const result = JSON.parse(await readFile(join(profile, 'live-control-result-' + id + '.json'), 'utf8'));
      assert.equal(result.passed, true, result.message);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }, 40000);
}
const args = (id) => ['--profile', id, '--state-root', state];
function command(arguments_) {
  const child = spawn(process.execPath, [cli, ...arguments_], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (bytes) => {
    stdout += bytes;
    if (stdout.length > 16384) child.kill();
  });
  child.stderr.on('data', (bytes) => {
    stderr += bytes;
    if (stderr.length > 16384) child.kill();
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done, waiting: () => stderr.includes('"state":"waiting"') };
}
async function invoke(arguments_) {
  return command(arguments_).done;
}
async function pair() {
  await control('open');
  const id = randomUUID().replaceAll('-', ''),
    child = command([
      'pair',
      ...args(id),
      '--instance',
      ready.instanceId,
      '--port',
      String(config.port),
      '--name',
      'Generated live acceptance ' + id.slice(0, 8),
    ]);
  try {
    await until(child.waiting);
    await control('approve');
    const result = await child.done;
    assert.equal(result.code, 0, result.stderr);
    return { id, ...JSON.parse(result.stdout) };
  } finally {
    if (child.child.exitCode === null) child.child.kill();
  }
}
async function connect(id) {
  const client = new Client({ name: 'generated-live-delivery', version: '0.0.0' }),
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, 'serve', ...args(id)],
      stderr: 'pipe',
    });
  let stderr = '';
  transport.stderr?.on('data', (bytes) => {
    stderr += bytes;
    if (stderr.length > 8192) throw new Error('UNBOUNDED_STDERR');
  });
  await client.connect(transport);
  clients.push(client);
  return client;
}
const call = (client, name, arguments_) => client.callTool({ name, arguments: arguments_ });
const prepared = async (client, change) => {
  const result = await call(client, 'library_prepare_note', change);
  assert.equal(result.isError, undefined, JSON.stringify(result));
  return result.structuredContent;
};
const execute = async (client, id) => {
  const result = await call(client, 'library_execute_note', { operationId: id });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  return result.structuredContent;
};
let completed = false,
  metadata = session === 2 ? JSON.parse(await readFile(metadataPath, 'utf8')) : { profiles: [] };
try {
  if (session === 1) {
    const old = await pair();
    metadata.profiles.push(old);
    await writeFile(metadataPath, JSON.stringify(metadata));
    check(
      'packaged-cli-doctor-no-content-read',
      JSON.parse((await invoke(['doctor', ...args(old.id)])).stdout).contentRead === false,
    );
    const generated = JSON.parse((await invoke(['config', ...args(old.id)])).stdout);
    check(
      'configuration-no-token-or-upstream-command',
      Object.values(generated.servers)[0].args[0] === cli && !JSON.stringify(generated).includes('token'),
    );
    const reader = await connect(old.id);
    check('packaged-stdio-twelve-static-tools', (await reader.listTools()).tools.length === 12);
    check(
      'real-vscode-local-delivery-read-and-restart',
      (await probeLiveVSCode(run, generated, ready.parent.libraryID)).passed,
    );
    let cursor,
      count = 0,
      maximumBytes = 0;
    const identities = new Set(),
      times = [],
      start = performance.now(),
      residentBefore = process.memoryUsage().rss;
    do {
      const before = performance.now(),
        result = await call(reader, 'library_items', {
          libraryID: ready.parent.libraryID,
          limit: 50,
          ...(cursor ? { cursor } : {}),
        });
      times.push(performance.now() - before);
      assert.equal(result.isError, undefined);
      const page = result.structuredContent;
      assert.equal(page.data.total, 1200);
      for (const row of page.data.rows) {
        const key = row.item.libraryID + ':' + row.item.key;
        assert.ok(!identities.has(key));
        identities.add(key);
      }
      count += page.data.rows.length;
      cursor = page.nextCursor;
      maximumBytes = Math.max(maximumBytes, Buffer.byteLength(JSON.stringify(page)));
    } while (cursor);
    check('generated-1200-items-24-pages-no-duplicates-count', count === 1200 && times.length === 24);
    await writeFile(
      join(run, 'capacity-result.json'),
      JSON.stringify(
        {
          scope:
            'generated 1200 regular articles, default personal library, 50 rows/page, actual delivered stdio',
          items: count,
          pages: times.length,
          elapsedMs: performance.now() - start,
          maxPageMs: Math.max(...times),
          p95PageMs: [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.95)],
          maxResponseBytes: maximumBytes,
          nodeResidentBefore: residentBefore,
          nodeResidentAfter: process.memoryUsage().rss,
          fixture: ready,
          limitations:
            'RSS samples are not a peak or hard memory bound; Zotero getAllIDs allocates natively before limit check.',
        },
        null,
        2,
      ),
    );
    const tracker = await call(reader, 'tracker_records', { limit: 2 });
    if (tracker.isError) await writeFile(join(run, 'tracker-fixed-error.json'), JSON.stringify(tracker));
    check(
      'actual-tracker-production-empty-snapshot-readable',
      !tracker.isError && !!tracker.structuredContent,
    );
    check(
      'read-client-cannot-prepare-note',
      (
        await call(reader, 'library_prepare_note', {
          kind: 'create',
          parent: ready.parent,
          text: 'Generated denied',
        })
      ).isError === true,
    );
    await control('write');
    check(
      'source-write-setting-does-not-elevate-existing-client',
      (
        await call(reader, 'library_prepare_note', {
          kind: 'create',
          parent: ready.parent,
          text: 'Generated still denied',
        })
      ).isError === true,
    );
    const writerProfile = await pair();
    metadata.profiles.push(writerProfile);
    await writeFile(metadataPath, JSON.stringify(metadata));
    const writer = await connect(writerProfile.id);
    const one = await prepared(writer, {
      kind: 'create',
      parent: ready.parent,
      text: 'Generated <script> & plain\nsecond line',
    });
    check('prepared-does-not-execute', one.state === 'prepared');
    check(
      'remote-execute-before-confirm-denied',
      (await call(writer, 'library_execute_note', { operationId: one.operationId })).isError === true,
    );
    await control('approve-note', { operationId: one.operationId });
    check('native-create-committed', (await execute(writer, one.operationId)).state === 'committed');
    check(
      'repeat-create-same-operation-no-new-attempt',
      (await execute(writer, one.operationId)).state === 'committed',
    );
    await control('verify-note', { item: one.target, includes: '&lt;script&gt;' });
    const edit = await prepared(writer, { kind: 'edit', item: one.target, text: 'Generated edited note' });
    await control('approve-note', { operationId: edit.operationId });
    check('native-edit-committed', (await execute(writer, edit.operationId)).state === 'committed');
    await control('verify-note', { item: one.target, includes: 'Generated edited note' });
    const cancelled = await prepared(writer, {
      kind: 'edit',
      item: one.target,
      text: 'Generated cancelled note',
    });
    await control('cancel-note', { operationId: cancelled.operationId });
    check(
      'native-cancel-does-not-write',
      (await execute(writer, cancelled.operationId)).state === 'cancelled',
    );
    await control('verify-note', { item: one.target, includes: 'Generated edited note' });
    const conflict = await prepared(writer, { kind: 'edit', item: one.target, text: 'Generated stale edit' });
    await control('approve-note', { operationId: conflict.operationId });
    await control('conflict', { item: one.target });
    check(
      'native-version-conflict-never-overwrites',
      (await execute(writer, conflict.operationId)).state === 'unknown',
    );
    await control('verify-note', { item: one.target, includes: 'Generated native user conflict' });
    const waiting = await prepared(writer, {
      kind: 'create',
      parent: ready.parent,
      text: 'Generated expires on restart',
    });
    await control('approve-note', { operationId: waiting.operationId });
    metadata.committed = one.operationId;
    metadata.expires = waiting.operationId;
    metadata.note = one.target;
    await writeFile(metadataPath, JSON.stringify(metadata));
    await control('pause');
    check(
      'pause-masks-business-requests',
      (await call(writer, 'library_details', { item: one.target })).isError === true,
    );
    await control('resume');
    await control('ui');
    await control('revoke', { clientId: old.clientId });
    check('native-revoke-invalidates-old-cli', (await invoke(['doctor', ...args(old.id)])).code === 2);
    for (const client of clients) await client.close();
    clients.length = 0;
    check(
      'stdio-client-restart-retains-grant',
      (await invoke(['doctor', ...args(writerProfile.id)])).code === 0,
    );
  } else {
    const writerProfile = metadata.profiles[1],
      writer = await connect(writerProfile.id);
    check(
      'host-and-client-restart-retains-committed-result',
      (await call(writer, 'library_note_result', { operationId: metadata.committed })).structuredContent
        .state === 'committed',
    );
    check(
      'restart-does-not-reuse-unexecuted-confirmation',
      (await execute(writer, metadata.expires)).state === 'expired',
    );
    await control('disable-tracker');
    check(
      'tracker-unload-errors-explicitly',
      (await call(writer, 'tracker_records', { limit: 2 })).isError === true,
    );
    check(
      'library-survives-optional-tracker-unload',
      !(await call(writer, 'library_details', { item: metadata.note })).isError,
    );
    await control('enable-tracker');
    await sleep(500);
    check(
      'real-tracker-reloads-with-same-read-consent',
      !(await call(writer, 'tracker_records', { limit: 2 })).isError,
    );
    await control('revoke', { clientId: writerProfile.clientId });
    check(
      'writer-revocation-reaches-stdio',
      (
        await call(writer, 'library_prepare_note', {
          kind: 'create',
          parent: ready.parent,
          text: 'Generated revoked',
        })
      ).isError === true,
    );
    for (const client of clients) await client.close();
    clients.length = 0;
    const { WindowsCredentialProbeStore } = await import('../dist/src/credential-store.js');
    const secrets = [];
    for (const row of metadata.profiles) {
      const value = await new WindowsCredentialProbeStore('zotero-mcp-server-wangshang-one-' + row.id).get(
        'c-' + row.clientId.replaceAll('-', ''),
      );
      assert.match(value, /^[a-f0-9]{64}$/);
      secrets.push(value);
    }
    let scanned = 0;
    const inspect = async (directory) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        assert.ok(!entry.isSymbolicLink());
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await inspect(path);
        else if (/\.(json|log|cjs|mjs)$/.test(entry.name)) {
          let prior = '';
          for await (const chunk of createReadStream(path, { encoding: 'utf8', highWaterMark: 65536 })) {
            const text = prior + chunk;
            assert.ok(
              secrets.every((secret) => !text.includes(secret)),
              'Raw credential appeared in an owned diagnostic file',
            );
            prior = text.slice(-63);
          }
          scanned++;
        }
      }
    };
    await inspect(run);
    check('raw-credentials-absent-from-owned-config-and-diagnostics', scanned > 5);
    await writeFile(
      join(run, 'sensitive-diagnostic-review.json'),
      JSON.stringify(
        {
          passed: true,
          filesScanned: scanned,
          credentialSamples: secrets.length,
          scope:
            'Owned run JSON/log/JS files, including isolated editor diagnostics; no secrets persisted in this report.',
        },
        null,
        2,
      ),
    );
    for (const row of metadata.profiles) {
      const result = await invoke(['forget', ...args(row.id)]);
      check(
        'precise-os-credential-cleanup-' + row.id.slice(0, 8),
        result.code === 0 && JSON.parse(result.stdout).hostRevocationRequired === true,
      );
    }
    for (const row of metadata.profiles)
      check(
        'os-credential-verified-absent-' + row.id.slice(0, 8),
        !(
          await new WindowsCredentialProbeStore('zotero-mcp-server-wangshang-one-' + row.id).inspect(
            'c-' + row.clientId.replaceAll('-', ''),
          )
        ).found,
      );
  }
  await control('finish');
  completed = true;
} finally {
  for (const client of clients) await client.close().catch(() => {});
  await writeFile(
    join(run, 'live-client-result-' + session + '.json'),
    JSON.stringify({ passed: completed && checks.every((row) => row.passed), session, checks }, null, 2),
  );
}

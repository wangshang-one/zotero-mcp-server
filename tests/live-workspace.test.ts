import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveArguments, runLive } from '../src/live-cli.js';
import { liveWorkspace } from '../src/live-workspace.js';
import { validateClientProfile } from '../src/pairing-client.js';

test('live CLI refuses synthetic-profile and secret flags', () => {
  assert.throws(() => liveArguments(['serve', '--synthetic-profile', 'a'.repeat(32)]), /CLI_USAGE/);
  assert.throws(
    () =>
      liveArguments([
        'pair',
        '--profile',
        'a'.repeat(32),
        '--state-root',
        'D:\\test',
        '--instance',
        randomUUID(),
        '--port',
        '23129',
        '--token',
        'secret',
      ]),
    /CLI_USAGE/,
  );
});

test('live metadata workspace leases, preserves future files and isolates original read profiles', async () => {
  const parent = await realpath(tmpdir()),
    root = await mkdtemp(join(parent, 'zotero-mcp-live-test-')),
    id = randomUUID().replaceAll('-', '');
  let one: Awaited<ReturnType<typeof liveWorkspace>> | undefined,
    two: Awaited<ReturnType<typeof liveWorkspace>> | undefined;
  try {
    one = await liveWorkspace(root, id);
    await assert.rejects(liveWorkspace(root, id), /STATE_STORE_BUSY/);
    const path = join(one.directory, 'connection.json'),
      future = '{"schemaVersion":999,"original":"preserve"}';
    await writeFile(path, future);
    await assert.rejects(one.connections.load(), /RE_PAIR_REQUIRED/);
    await assert.rejects(
      one.connections.save({
        schemaVersion: 1,
        protocol: 'zotero-mcp-v1',
        instanceId: randomUUID(),
        host: '127.0.0.1',
        port: 23129,
      }),
      /RE_PAIR_REQUIRED/,
    );
    assert.equal(await readFile(path, 'utf8'), future);
    await one.close();
    one = undefined;
    two = await liveWorkspace(root, id);
    await two.close();
    two = undefined;
    execFileSync(join(process.env.SystemRoot!, 'System32', 'icacls.exe'), [
      join(root, 'client-' + id),
      '/grant',
      '*S-1-5-32-545:RX',
    ]);
    await assert.rejects(
      runLive(['pair', '--profile', id, '--state-root', root, '--instance', randomUUID(), '--port', '23129']),
      { message: 'CREDENTIAL_ACL_UNSAFE' },
    );
    const client = randomUUID(),
      profile = validateClientProfile({
        schemaVersion: 1,
        format: 'zotero-mcp-client',
        instanceId: randomUUID(),
        clientId: client,
        credentialRef: 'c-' + client.replaceAll('-', ''),
        state: 'active',
      });
    for (const patch of [
      { schemaVersion: 2 },
      { schemaVersion: 3 },
      { schemaVersion: 999 },
      { format: undefined },
    ])
      assert.throws(() => validateClientProfile({ ...profile, ...patch }), /RE_PAIR_REQUIRED/);
  } finally {
    await one?.close();
    await two?.close();
    if (!resolve(root).startsWith(parent + '\\') || !root.includes('zotero-mcp-live-test-'))
      throw new Error('INVALID_TEST_CLEANUP');
    await rm(root, { recursive: true, force: true });
  }
});

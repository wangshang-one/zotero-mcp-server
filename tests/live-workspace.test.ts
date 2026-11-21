import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpath, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveArguments } from '../src/live-cli.js';
import { liveWorkspace } from '../src/live-workspace.js';
import { assertProfileProtocol, validateClientProfile } from '../src/pairing-client.js';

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
    await assert.rejects(one.connections.load(), /INVALID_STATE_STORE/);
    await assert.rejects(
      one.connections.save({
        schemaVersion: 1,
        protocol: 'library-read-v5',
        instanceId: randomUUID(),
        host: '127.0.0.1',
        port: 23129,
      }),
      /INVALID_STATE_STORE/,
    );
    assert.equal(await readFile(path, 'utf8'), future);
    await one.close();
    one = undefined;
    two = await liveWorkspace(root, id);
    await two.close();
    two = undefined;
    const client = randomUUID(),
      profile = validateClientProfile({
        schemaVersion: 3,
        protocol: 'library-read-v5',
        instanceId: randomUUID(),
        clientId: client,
        credentialRef: 'c-' + client.replaceAll('-', ''),
        state: 'active',
      });
    assert.throws(() => assertProfileProtocol(profile, 'legacy-v2'));
    assert.throws(() => assertProfileProtocol(profile, 'tracker-generated-v3'));
    assertProfileProtocol(profile, 'library-read-v5');
  } finally {
    await one?.close();
    await two?.close();
    if (!resolve(root).startsWith(parent + '\\') || !root.includes('zotero-mcp-live-test-'))
      throw new Error('INVALID_TEST_CLEANUP');
    await rm(root, { recursive: true, force: true });
  }
});

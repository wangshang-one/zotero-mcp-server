import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { LibraryReadSocketClient, librarySocketReader } from '../src/library-read-socket-client.js';
import { createLibraryReadServer } from '../src/library-read-mcp.js';
import { socketFrameRequest } from '../src/socket-transport.js';
const run = path.resolve(process.argv[2]!),
  config = JSON.parse(await readFile(path.join(run, 'context.json'), 'utf8')),
  profile = path.join(run, 'profile');
if (config.run !== run || config.syntheticOnly !== true || config.readV5 !== true)
  throw Error('Invalid generated probe');
const ready = JSON.parse(await readFile(path.join(profile, 'library-ready.json'), 'utf8')),
  checks: { name: string; passed: boolean }[] = [];
const check = (name: string, passed: unknown) => {
  checks.push({ name, passed: !!passed });
  assert.ok(passed, name);
};
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function control(action: string) {
  const id = randomUUID();
  await writeFile(
    path.join(profile, 'library-control.json'),
    JSON.stringify({ id, action, runID: config.runID }),
  );
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try {
      const result = JSON.parse(
        await readFile(path.join(profile, 'library-control-result-' + id + '.json'), 'utf8'),
      );
      assert.equal(result.passed, true, JSON.stringify(result));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await delay(30);
  }
  throw Error('Control timeout: ' + action);
}
const socket = new LibraryReadSocketClient(config.port, { instanceId: config.instanceId, bridgeVersion: 4 });
let server: ReturnType<typeof createLibraryReadServer> | undefined, client: Client | undefined;
try {
  check('strict-read-bridge-4-5', (await socket.verify(config.instanceId)).providerContractVersion === 5);
  check(
    'native-incompatible-version-before-any-credential',
    (
      (await socketFrameRequest(config.port, {
        operation: 'bridge.hello',
        instanceId: config.instanceId,
        bridgeVersion: 3,
      })) as { error?: string }
    ).error === 'INCOMPATIBLE_PROTOCOL',
  );
  await control('open');
  const request = await socket.request('Generated Library SDK client');
  await control('approve');
  const claim = await socket.claim(request.sessionId, request.sessionSecret);
  await socket.activate(claim.token);
  const reader = librarySocketReader(socket, claim.token);
  server = createLibraryReadServer(reader);
  client = new Client({ name: 'generated-native-library', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  check('sdk-six-library-tools-with-no-tracker', (await client.listTools()).tools.length === 6);
  const libraries = await socket.readLibrary(
    claim.token,
    { kind: 'libraries', limit: 10 },
    new AbortController().signal,
  );
  check(
    'only-selected-personal-and-group',
    libraries.data.state === 'page' &&
      libraries.data.total === 2 &&
      libraries.data.rows.every((row) => row.type === 'library' && row.libraryID !== ready.unselectedID),
  );
  let cursor: string | undefined,
    seen = 0;
  do {
    const result = await socket.readLibrary(
      claim.token,
      { kind: 'items', libraryID: ready.libraryID, limit: 2, ...(cursor ? { cursor } : {}) },
      new AbortController().signal,
    );
    assert.equal(result.data.state, 'page');
    if (result.data.state !== 'page') throw Error();
    seen += result.data.rows.length;
    cursor = result.nextCursor;
  } while (cursor);
  check('real-socket-four-page-metadata', seen === 7);
  const note = await client.callTool({
    name: 'library_children',
    arguments: { item: ready.item, content: 'notes', limit: 2 },
  });
  check('sdk-native-note-body', !note.isError && !!note.structuredContent);
  // Fetch each child page: random Zotero keys do not place the long note first.
  let noteCursor: string | undefined,
    big = false;
  do {
    const result = await socket.readLibrary(
      claim.token,
      {
        kind: 'children',
        item: ready.item,
        content: 'notes',
        limit: 2,
        ...(noteCursor ? { cursor: noteCursor } : {}),
      },
      new AbortController().signal,
    );
    big ||= JSON.stringify(result).length > 4096;
    noteCursor = result.nextCursor;
  } while (noteCursor);
  check('native-response-over-old-four-kib-budget', big);
  const pdf = await client.callTool({
    name: 'library_text',
    arguments: { item: ready.attachment, mode: 'pdf-page', pageIndex: 1 },
  });
  check(
    'sdk-native-exact-second-pdf-page',
    !pdf.isError && JSON.stringify(pdf.structuredContent).includes('second physical page'),
  );
  const first = await socket.readLibrary(
    claim.token,
    { kind: 'items', libraryID: ready.libraryID, limit: 2 },
    new AbortController().signal,
  );
  await control('bump');
  let stale = false;
  try {
    await socket.readLibrary(
      claim.token,
      { kind: 'items', libraryID: ready.libraryID, limit: 2, cursor: first.nextCursor },
      new AbortController().signal,
    );
  } catch (error) {
    stale = (error as { code?: string }).code === 'CURSOR_EXPIRED';
  }
  check('native-notifier-invalidates-old-cursor', stale);
  await control('pause');
  let paused = false;
  try {
    await socket.verify(config.instanceId);
  } catch (error) {
    paused = (error as { code?: string }).code === 'SERVICE_UNAVAILABLE';
  }
  check('native-pause-fails-closed', paused);
  await control('resume');
  await control('ui');
  const denied = await client.callTool({
    name: 'library_children',
    arguments: { item: ready.item, content: 'notes', limit: 2 },
  });
  check('native-scope-shrink-restricts-existing-client', denied.isError === true);
  await control('revoke');
  const revoked = await client.callTool({
    name: 'library_items',
    arguments: { libraryID: ready.libraryID, limit: 2 },
  });
  check('native-revoke-reaches-sdk', revoked.isError === true);
  await client.close();
  client = undefined;
  await server.close();
  server = undefined;
  await control('finish');
} finally {
  await client?.close();
  await server?.close();
  await writeFile(
    path.join(run, 'client-result.json'),
    JSON.stringify({ passed: checks.length >= 10 && checks.every((check) => check.passed), checks }, null, 2),
  );
}

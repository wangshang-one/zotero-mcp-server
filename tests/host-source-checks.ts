import assert from 'node:assert/strict';
import { writeFile, readFile, unlink, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SocketProbeClient } from '../src/socket-probe-client.js';
import type { Client } from '@modelcontextprotocol/client';
import { z } from 'zod';

const statsSchema = z.object({ started: z.number(), completed: z.number(), aborted: z.number(), betaStarted: z.number() }).strict();
type Stats = z.infer<typeof statsSchema>;
export async function hostSourceChecks(config: { port: number; token: string; controlDir: string }, client: Client,
  check: (name: string, action: () => Promise<void>) => Promise<void>) {
  const bridge = new SocketProbeClient(config.port, config.token);
  const read = (source: 'synthetic.alpha' | 'synthetic.beta' = 'synthetic.alpha', limit = 50, cursor?: string, signal = new AbortController().signal) => bridge.read(source, signal, limit, cursor);
  async function control(operation: string): Promise<Stats> {
    const resultPath = join(config.controlDir, 'lifecycle-result.json');
    await unlink(resultPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
    const requestPath = join(config.controlDir, 'lifecycle-request.json');
    await writeFile(requestPath + '.tmp', JSON.stringify({ operation }));
    await rename(requestPath + '.tmp', requestPath);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      try {
        const result = z.object({ operation: z.literal(operation), passed: z.literal(true), stats: statsSchema }).strict().parse(JSON.parse(await readFile(resultPath, 'utf8')));
        return result.stats;
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
        await delay(20);
      }
    }
    throw new Error('TEST_CONTROL_TIMEOUT');
  }
  async function waitStarted(before: Stats) {
    const deadline = Date.now() + 600;
    while (Date.now() < deadline) { if ((await control('stats')).started > before.started) return; }
    throw new Error('PROVIDER_NOT_STARTED');
  }
  await check('host-denied-source-never-read', async () => {
    const before = await control('stats');
    await assert.rejects(read('synthetic.beta'), /FORBIDDEN/);
    assert.equal((await control('stats')).betaStarted, before.betaStarted);
  });
  await check('mcp-host-pagination-four-pages', async () => {
    const ids: string[] = []; let cursor: string | undefined;
    do {
      const result = await client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha', limit: 2, ...(cursor ? { cursor } : {}) } });
      assert.notEqual(result.isError, true);
      const page = z.object({ data: z.array(z.object({ id: z.string() })), nextCursor: z.string().optional(), revision: z.literal(1), synthetic: z.literal(true) }).parse(result.structuredContent);
      ids.push(...page.data.map(row => row.id)); cursor = page.nextCursor;
      assert.ok(ids.length <= 7);
    } while (cursor);
    assert.equal(ids.length, 7); assert.equal(new Set(ids).size, 7);
  });
  await check('host-source-unload-invalidates-cursor-and-preserves-beta', async () => {
    await control('grant-beta');
    const page = await read('synthetic.alpha', 2); assert.ok(page.nextCursor);
    try {
      await control('unload-alpha'); await assert.rejects(read(), /PROVIDER_UNAVAILABLE/);
      assert.equal((await read('synthetic.beta')).data.length, 7);
    } finally { await control('register-alpha'); }
    await assert.rejects(read('synthetic.alpha', 2, page.nextCursor), /CURSOR_EXPIRED/);
  });
  await check('host-provider-failure-preserves-other-source', async () => {
    await control('fail-alpha');
    try { await assert.rejects(read(), /PROVIDER_FAILED/); assert.equal((await read('synthetic.beta')).data.length, 7); }
    finally { await control('normal-alpha'); }
  });
  await check('host-revocation-cancels-active-provider', async () => {
    await control('delay-alpha'); const before = await control('stats');
    const pending = read().then(() => 'SUCCESS', error => error.code);
    try {
      await waitStarted(before); await control('revoke-alpha');
      assert.equal(await pending, 'FORBIDDEN');
      assert.ok((await control('stats')).aborted > before.aborted);
      assert.equal((await read('synthetic.beta')).data.length, 7);
    } finally { await control('normal-alpha'); await control('grant-beta'); await pending; }
  });
  await check('host-peer-cancellation-reaches-provider', async () => {
    await control('delay-alpha'); const before = await control('stats'); const controller = new AbortController();
    const pending = read('synthetic.alpha', 50, undefined, controller.signal).then(() => 'SUCCESS', error => error.code);
    try {
      await waitStarted(before); controller.abort(); assert.equal(await pending, 'CANCELLED');
      assert.ok((await control('stats')).aborted > before.aborted);
    } finally { controller.abort(); await control('normal-alpha'); await pending; }
  });
  await check('mcp-cancellation-reaches-host-provider', async () => {
    await control('delay-alpha'); const before = await control('stats'); const controller = new AbortController();
    const pending = client.callTool({ name: 'synthetic_zotero_read', arguments: { provider: 'synthetic.alpha' } },
      { signal: controller.signal }).then(() => 'SUCCESS', () => 'REJECTED');
    try {
      await waitStarted(before); controller.abort(); assert.equal(await pending, 'REJECTED');
      assert.ok((await control('stats')).aborted > before.aborted);
    } finally { controller.abort(); await control('normal-alpha'); await pending; }
  });
  await check('host-unload-cancels-active-provider', async () => {
    await control('delay-alpha'); const before = await control('stats');
    const pending = read().then(() => 'SUCCESS', error => error.code);
    try {
      await waitStarted(before); await control('unload-alpha');
      assert.equal(await pending, 'PROVIDER_UNAVAILABLE');
      assert.ok((await control('stats')).aborted > before.aborted);
      assert.equal((await read('synthetic.beta')).data.length, 7);
    } finally { await control('normal-alpha'); await control('register-alpha'); await pending; }
  });
  await check('host-deadline-and-concurrency-budgets', async () => {
    await control('delay-alpha');
    try {
      const results = await Promise.all(Array.from({ length: 5 }, () => read().then(() => 'SUCCESS', error => error.code)));
      assert.equal(results.filter(code => code === 'BUSY').length, 1);
      assert.equal(results.filter(code => code === 'TIMEOUT').length, 4);
    } finally { await control('normal-alpha'); }
    assert.equal((await read()).data.length, 7);
  });
  await check('host-restores-default-grant', async () => {
    await control('grant-alpha-only'); await assert.rejects(read('synthetic.beta'), /FORBIDDEN/);
    assert.equal((await read()).data.length, 7);
  });
}

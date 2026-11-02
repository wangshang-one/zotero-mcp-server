import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gateway } from '../src/gateway.js';
import { fixture } from '../src/synthetic.js';

test('independent grants, bounded pagination and foreign cursor rejection', async () => {
  const g = new Gateway(); g.register(fixture('a')); g.register(fixture('b'));
  g.grant('one', ['a']); g.grant('two', ['a', 'b']);
  await assert.rejects(g.query('one', 'b'), /FORBIDDEN/);
  const first = await g.query('one', 'a', 2);
  assert.equal(first.data.length, 2); assert.ok(first.nextCursor);
  await assert.rejects(g.query('two', 'a', 2, first.nextCursor), /CURSOR_EXPIRED/);
  const second = await g.query('one', 'a', 2, first.nextCursor);
  assert.equal(second.data[0]?.id, 'a:2');
  assert.equal((await g.query('two', 'b')).data.length, 5);
});

test('revocation during a read prevents late data release', async () => {
  const g = new Gateway(); let release!: () => void; let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  g.register({ ...fixture('a'), async read() { started();
    await waiting; return [{ id: 'secret', title: 'must not escape' }];
  } });
  g.grant('one', ['a']); const result = g.query('one', 'a');
  await entered;
  g.grant('one', []); release(); await assert.rejects(result, /FORBIDDEN/);
});

test('revocation signals the provider and settles without waiting for ignored cancellation', { timeout: 2000 }, async () => {
  const g = new Gateway(); let started!: () => void; let finish!: () => void; let providerSignal!: AbortSignal;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise<void>(resolve => { finish = resolve; });
  g.register({ ...fixture('a'), async read(_offset, _limit, signal) {
    providerSignal = signal; started(); await pending;
    throw new Error('late private failure');
  } });
  g.grant('one', ['a']); g.grant('two', ['a']);
  const result = g.query('one', 'a'); await entered;
  g.grant('one', []);
  assert.equal(providerSignal.aborted, true);
  try { await assert.rejects(result, /FORBIDDEN/); }
  finally { finish(); }
  await new Promise(resolve => setImmediate(resolve));
});

test('unloading cancels active reads and fresh registration serves a new request', { timeout: 2000 }, async () => {
  const g = new Gateway(); let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const dispose = g.register({ ...fixture('a'), read(_offset, _limit, signal) {
    started(); return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
  } });
  g.grant('one', ['a']); const result = g.query('one', 'a'); await entered;
  dispose(); await assert.rejects(result, /PROVIDER_UNAVAILABLE/);
  g.register(fixture('a')); dispose();
  assert.equal((await g.query('one', 'a')).data.length, 5);
});

test('revoking one client leaves another client reading the same source', { timeout: 2000 }, async () => {
  const g = new Gateway(); let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const signals: AbortSignal[] = []; const finish: (() => void)[] = [];
  g.register({ ...fixture('a'), read(_offset, _limit, signal) {
    signals.push(signal);
    return new Promise(resolve => {
      finish.push(() => resolve([{ id: 'a', title: 'synthetic' }]));
      if (signals.length === 2) started();
    });
  } });
  g.grant('one', ['a']); g.grant('two', ['a']);
  const first = g.query('one', 'a'); const second = g.query('two', 'a');
  await entered; g.grant('one', []);
  try {
    await assert.rejects(first, /FORBIDDEN/);
    assert.equal(signals[0]?.aborted, true); assert.equal(signals[1]?.aborted, false);
    finish[1]!(); assert.equal((await second).data.length, 1);
  } finally { finish[0]!(); finish[1]!(); }
});

test('caller cancellation signals only its own active read', { timeout: 2000 }, async () => {
  const g = new Gateway(); let count = 0; let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const signals: AbortSignal[] = []; const finish: (() => void)[] = [];
  g.register({ ...fixture('a'), read(_offset, _limit, signal) {
    signals.push(signal); if (++count === 2) started();
    return new Promise(resolve => { finish.push(() => resolve([{ id: 'a', title: 'synthetic' }])); });
  } });
  g.grant('one', ['a']); const controller = new AbortController();
  const first = g.query('one', 'a', 50, undefined, controller.signal); const second = g.query('one', 'a');
  await entered; controller.abort(new Error('private abort message'));
  try {
    await assert.rejects(first, error => error instanceof Error && error.message === 'CANCELLED');
    assert.equal(signals[0]?.aborted, true); assert.equal(signals[1]?.aborted, false);
    finish[1]!(); assert.equal((await second).data.length, 1);
  } finally { finish[0]!(); finish[1]!(); }
});

test('unload and re-registration cannot reuse the previous cursor', async () => {
  const g = new Gateway(); const dispose = g.register(fixture('a')); g.grant('one', ['a']);
  const first = await g.query('one', 'a', 2);
  assert.throws(() => g.register(fixture('a')), /PROVIDER_CONFLICT/);
  dispose(); g.register(fixture('a')); dispose();
  await assert.rejects(g.query('one', 'a', 2, first.nextCursor), /CURSOR_EXPIRED/);
  assert.equal((await g.query('one', 'a')).data.length, 5);
});

test('expiry, cancellation, invalid input and provider failure do not become empty success', async () => {
  let time = 0; const g = new Gateway(() => time); g.register(fixture('a'));
  g.register({ ...fixture('broken'), async read() { throw new Error('private stack'); } });
  g.grant('one', ['a', 'broken']); const page = await g.query('one', 'a', 2);
  time = 300_001; await assert.rejects(g.query('one', 'a', 2, page.nextCursor), /CURSOR_EXPIRED/);
  await assert.rejects(g.query('one', 'a', 201), /INVALID_INPUT/);
  await assert.rejects(g.query('one', 'a', 2, undefined, AbortSignal.abort()));
  await assert.rejects(g.query('one', 'broken'), /PROVIDER_FAILED/);
  assert.equal((await g.query('one', 'a')).data.length, 5);
});

test('timed-out uncooperative work retains its slot until actual settlement', { timeout: 2000 }, async () => {
  const g = new Gateway(Date.now, { timeoutMs: 20, maxActive: 1 });
  let finish!: () => void; let providerSignal!: AbortSignal; let hold = true;
  g.register({ ...fixture('a'), async read(_offset, _limit, signal) {
    providerSignal = signal;
    if (hold) await new Promise<void>(resolve => { finish = resolve; });
    return [{ id: 'a', title: 'synthetic' }];
  } });
  g.grant('one', ['a']);
  try {
    await assert.rejects(g.query('one', 'a'), /TIMEOUT/);
    assert.equal(providerSignal.aborted, true);
    await assert.rejects(g.query('one', 'a'), /BUSY/);
  } finally { hold = false; finish(); }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await g.query('one', 'a')).data.length, 1);
});

test('client, source and global concurrency caps preserve existing work', { timeout: 2000 }, async () => {
  const g = new Gateway(Date.now, { maxActive: 2, maxClient: 1, maxProvider: 1 });
  const finish: (() => void)[] = [];
  for (const id of ['a', 'b']) g.register({ ...fixture(id), read() {
    return new Promise(resolve => { finish.push(() => resolve([{ id, title: 'synthetic' }])); });
  } });
  for (const client of ['one', 'two', 'three']) g.grant(client, ['a', 'b']);
  const first = g.query('one', 'a');
  await assert.rejects(g.query('one', 'b'), /BUSY/);
  await assert.rejects(g.query('two', 'a'), /BUSY/);
  const second = g.query('two', 'b');
  try { await assert.rejects(g.query('three', 'a'), /BUSY/); }
  finally { for (const release of finish) release(); }
  assert.equal((await first).data.length, 1); assert.equal((await second).data.length, 1);
});

test('closing the gateway cancels reads and rejects reuse', { timeout: 2000 }, async () => {
  const g = new Gateway(); let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  g.register({ ...fixture('a'), read(_offset, _limit, signal) {
    entered(); return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
  } });
  g.grant('one', ['a']); const pending = g.query('one', 'a'); await started;
  g.close(); g.close();
  await assert.rejects(pending, /PROVIDER_UNAVAILABLE/);
  await assert.rejects(g.query('one', 'a'), /PROVIDER_UNAVAILABLE/);
  assert.throws(() => g.register(fixture('b')), /PROVIDER_UNAVAILABLE/);
  assert.throws(() => g.grant('one', ['a']), /PROVIDER_UNAVAILABLE/);
});

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { NativeNotebook } from '../shared/notebook-native.sys.mjs';
import {
  NOTEBOOK_INDEX_LIMIT,
  saveNotebookIndex,
  type IndexEnvironment,
  type IndexRow,
} from '../shared/notebook-index-file.sys.mjs';
import { NOTEBOOK_MARKER } from '../shared/notebook-codec.sys.mjs';
import { libraryFixture, pairingRuntime } from './library-fixture.js';
import { legacyNotebookHTML, notebookHTML } from './notebook-fixture.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

function indexFixture(t: TestContext) {
  const f = libraryFixture();
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE items (itemID INTEGER PRIMARY KEY, libraryID INTEGER, key TEXT,
      clientDateModified TEXT, version INTEGER);
    CREATE TABLE itemNotes (itemID INTEGER PRIMARY KEY, parentItemID INTEGER);
    CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);
  `);
  t.after(() => {
    db.close();
    f.close();
  });
  const reads: number[] = [];
  const html = new Map<number, string>();
  const timers = new Map<() => void, number>();
  const state = {
    now: Date.UTC(2026, 10, 21, 12, 3),
    file: undefined as string | undefined,
    writes: 0,
    searches: 0,
    events: 0,
    yields: 0,
    errors: [] as unknown[],
    writeError: false,
    database: undefined as (() => Promise<void>) | undefined,
    onYield: undefined as (() => Promise<void>) | undefined,
  };
  const environment: IndexEnvironment = { profile: 'test-profile', userID: null, libraries: [[1, null]] };
  const io = {
    profile: environment.profile,
    now: () => state.now,
    async read(max: number) {
      if (state.file && Buffer.byteLength(state.file) > max) throw Error('too large');
      return state.file;
    },
    async write(text: string) {
      state.writes++;
      if (state.writeError) throw Error('index is unwritable');
      state.file = text;
    },
  };
  f.z.DB = {
    async queryAsync(sql: string, params: number[]) {
      await state.database?.();
      return db.prepare(sql).all(...params);
    },
  };
  f.z.logError = (error: unknown) => state.errors.push(error);
  f.z.Items.get = (id: number) => f.items.get(id);
  f.z.Search = class {
    libraryID = 0;
    addCondition() {}
    async search() {
      state.searches++;
      return [...html]
        .filter(
          ([id, text]) => f.items.get(id)?.libraryID === this.libraryID && text.includes(NOTEBOOK_MARKER),
        )
        .map(([id]) => id);
    }
  };
  const stamp = (time: number) => new Date(time).toISOString().slice(0, 19).replace('T', ' ');
  const add = (id: number, parentID?: number, content = notebookHTML()) => {
    const item = f.add(id, parentID ? 'note' : 'journalArticle', 1, parentID);
    db.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?)').run(
      id,
      1,
      item.key,
      stamp(state.now - 60_000),
      item.version,
    );
    if (parentID) {
      db.prepare('INSERT INTO itemNotes VALUES (?, ?)').run(id, parentID);
      html.set(id, content);
      item.getNote = () => {
        reads.push(id);
        return html.get(id);
      };
    }
    return item;
  };
  const modify = (id: number, content?: string, version = 0) => {
    if (content !== undefined) html.set(id, content);
    f.items.get(id).version = version;
    db.prepare('UPDATE items SET clientDateModified = ?, version = ? WHERE itemID = ?').run(
      stamp(state.now),
      version,
      id,
    );
  };
  const erase = (id: number) => {
    f.items.delete(id);
    db.prepare('DELETE FROM items WHERE itemID = ?').run(id);
    db.prepare('DELETE FROM itemNotes WHERE itemID = ?').run(id);
  };
  const trash = (id: number) => {
    f.items.get(id).deleted = true;
    db.prepare('INSERT INTO deletedItems VALUES (?)').run(id);
  };
  const restore = (id: number) => {
    f.items.get(id).deleted = false;
    db.prepare('DELETE FROM deletedItems WHERE itemID = ?').run(id);
    modify(id);
  };
  const move = (id: number, parentID: number) => {
    const note = f.items.get(id);
    note.parentID = parentID;
    note.parentKey = f.items.get(parentID).key;
    db.prepare('UPDATE itemNotes SET parentItemID = ? WHERE itemID = ?').run(parentID, id);
  };
  const tick = async (ms: number) => {
    state.now += ms;
    for (const [callback, due] of timers) {
      if (due > state.now) continue;
      timers.delete(callback);
      callback();
    }
    await new Promise<void>((done) => setImmediate(done));
  };
  const open = () =>
    new NativeNotebook(
      f.z,
      pairingRuntime.hash,
      async () => {
        state.yields++;
        await state.onYield?.();
      },
      (callback, ms) => {
        timers.set(callback, state.now + ms);
        return () => timers.delete(callback);
      },
      () => state.events++,
      { io, environment: () => structuredClone(environment) },
    );
  return {
    state,
    io,
    environment,
    reads,
    open,
    add,
    modify,
    erase,
    trash,
    restore,
    move,
    tick,
    addItem: f.add,
  };
}

const unreviewed = { unreviewed: 1, reviewed: 0, issues: 0 };
const reviewed = { unreviewed: 0, reviewed: 1, issues: 0 };
const reviewedHTML = notebookHTML().replaceAll('unreviewed', 'reviewed');

test('native notebook review refresh works without a window performance global', async (t) => {
  t.mock.getter(globalThis, 'performance', () => {
    throw new ReferenceError('performance is not defined');
  });
  const f = indexFixture(t);
  const parent = f.add(100);
  const note = f.add(200, parent.id);
  f.addItem(300, 'attachment', 1, parent.id);
  parent.reload = note.reload = async () => {};
  note.hasChanged = () => false;
  const index = f.open();
  t.after(() => index.close());
  await index.start([1]);
  const initialReview = index.reviewState(parent);

  const edited = reviewedHTML.replaceAll('th>', 'td>').replaceAll('<td>', '<td colspan="1">');
  f.modify(note.id, `<div data-schema-version="9">${edited}</div>`);
  index.notify('modify', 'item', [note.id]);
  await f.tick(2000);
  assert.deepEqual(index.reviewState(parent), reviewed);
  assert.deepEqual(index.reviewState(note), reviewed);
  assert.deepEqual(await index.refreshReview(parent), {
    parent: { libraryID: 1, key: parent.key },
    note: { libraryID: 1, key: note.key },
  });
  assert.deepEqual(index.reviewState(parent), reviewed);
  assert.deepEqual(index.reviewState(note), reviewed);
  assert.deepEqual(initialReview, unreviewed);
  assert.deepEqual(f.state.errors, []);
});

test('failed notebook refresh preserves the previous review entries and persisted rows', async (t) => {
  const f = indexFixture(t);
  const parent = f.add(100);
  const note = f.add(200, parent.id);
  const other = f.add(101);
  f.add(201, other.id);
  parent.reload = note.reload = async () => {};
  note.hasChanged = () => false;
  const index = f.open();
  t.after(() => index.close());
  await index.start([1]);
  await f.tick(3000);
  const saved = f.state.file;
  assert.ok(saved);
  f.modify(note.id, reviewedHTML);
  f.state.database = async () => {
    throw Error('metadata query failed');
  };
  f.state.onYield = async () => {
    throw Error('rebuild failed');
  };
  await assert.rejects(index.refreshReview(parent));
  assert.deepEqual(index.reviewState(parent), unreviewed);
  assert.deepEqual(index.reviewState(note), unreviewed);
  assert.deepEqual(index.reviewState(other), unreviewed);
  await f.tick(3000);
  assert.equal(f.state.file, saved);
});

test('warm notebook startup displays cached review and reads only changed, added or moved note bodies', async (t) => {
  const f = indexFixture(t);
  const parents = Array.from({ length: 8 }, (_, i) => f.add(100 + i));
  for (let i = 0; i < 6; i++) f.add(200 + i, parents[i].id);
  f.trash(105);
  const cold = f.open();
  await cold.start([1]);
  await cold.close();
  // The change in the same second as the saved watermark must be included.
  f.modify(201, reviewedHTML, 17);
  f.modify(100);
  f.move(202, 106);
  f.erase(203);
  f.trash(204);
  f.restore(105);
  f.add(207, 107);
  f.modify(207);
  await f.tick(1000);
  f.reads.length = 0;
  const entered = deferred(),
    release = deferred();
  f.state.database = async () => {
    entered.resolve();
    await release.promise;
  };
  const warm = f.open();
  const startup = warm.start([1]);
  await entered.promise;
  assert.deepEqual(warm.reviewState(parents[1]), unreviewed);
  assert.deepEqual(f.reads, []);
  release.resolve();
  await startup;
  assert.equal(f.state.searches, 1);
  assert.deepEqual(f.reads.toSorted(), [201, 202, 205, 207]);
  assert.deepEqual(warm.reviewState(parents[0]), unreviewed);
  assert.deepEqual(warm.reviewState(parents[1]), reviewed);
  for (const i of [2, 3, 4]) assert.equal(warm.reviewState(parents[i]), undefined);
  for (const i of [5, 6, 7]) assert.deepEqual(warm.reviewState(parents[i]), unreviewed);
  assert.equal(warm.diagnostics().libraries, 0);
  const page = await warm.read(
    { kind: 'notebook-list', offset: 0, limit: 1 },
    { libraries: [1], notes: true, text: false },
    () => {},
  );
  assert.equal(page.state, 'page');
  assert.equal(page.rows[0]?.type, 'notebook');
  assert.deepEqual(page.rows[0]?.item, { libraryID: 1, key: parents[0].key });
  assert.equal(f.reads.at(-1), 200);
  await warm.close();
});

test('missing, corrupt, format, rules and library identity changes trigger background rebuilds', async (t) => {
  const f = indexFixture(t);
  const parent = f.add(100);
  f.add(200, 100);
  let valid = '';
  for (const change of [
    () => undefined,
    () => '{broken',
    () => JSON.stringify({ ...JSON.parse(valid), rows: [[1, 200, 'I0000200']] }),
    () => JSON.stringify({ ...JSON.parse(valid), format: 99 }),
    () => JSON.stringify({ ...JSON.parse(valid), rules: 99 }),
    () => JSON.stringify({ ...JSON.parse(valid), identity: { ...f.environment, libraries: [[1, 17]] } }),
  ]) {
    f.state.file = change();
    const before = f.state.searches;
    const index = f.open();
    await index.start([1]);
    assert.deepEqual(index.reviewState(parent), unreviewed);
    assert.equal(f.state.searches, before + 1);
    await index.close();
    valid = f.state.file!;
    const { format, rules, identity } = JSON.parse(valid);
    assert.deepEqual({ format, rules, identity }, { format: 2, rules: 4, identity: f.environment });
  }
});

test('format 1 index stays intact until the rebuild publishes notebook-level review states', async (t) => {
  const f = indexFixture(t);
  const pending = f.add(100);
  const complete = f.add(101);
  const first = f.add(200, 100);
  const second = f.add(201, 101);
  f.modify(first.id, legacyNotebookHTML(undefined, '', ['reviewed', 'unreviewed', '✓']));
  f.modify(second.id, legacyNotebookHTML('<p>No source available</p>', '', ['OK', '√', '已审核']));
  const old = JSON.stringify({
    format: 1,
    rules: 2,
    identity: f.environment,
    watermark: Math.floor(f.state.now / 1000),
    rows: [
      [1, first.id, first.key, pending.id, pending.key, 0, 1, 'EVB'],
      [1, second.id, second.key, complete.id, complete.key, 0, 1, 'DA'],
    ],
  });
  f.state.file = old;
  const index = f.open();
  await index.start([1]);
  assert.equal(f.state.searches, 1);
  assert.deepEqual(index.reviewState(pending), unreviewed);
  assert.deepEqual(index.reviewState(complete), reviewed);
  assert.equal(f.state.file, old);
  await index.close();
  const { format, rules, rows } = JSON.parse(f.state.file!);
  assert.deepEqual([format, rules], [2, 4]);
  assert.deepEqual(
    rows.map((row: IndexRow) => row[7]),
    ['unreviewed', 'reviewed'],
  );
});

test('rules-3 index stays intact until the Key Parameters review rebuild is saved', async (t) => {
  const f = indexFixture(t);
  const parent = f.add(100);
  const note = f.add(200, 100);
  f.modify(note.id, notebookHTML(undefined, '<p>Status: reviewed</p>'));
  const old = JSON.stringify({
    format: 2,
    rules: 3,
    identity: f.environment,
    watermark: Math.floor(f.state.now / 1000),
    rows: [[1, note.id, note.key, parent.id, parent.key, 0, 1, 'reviewed']],
  });
  f.state.file = old;
  const index = f.open();
  await index.start([1]);
  assert.equal(f.state.searches, 1);
  assert.deepEqual(index.reviewState(parent), unreviewed);
  assert.equal(f.state.file, old);
  await index.close();
  const { format, rules, rows } = JSON.parse(f.state.file!);
  assert.deepEqual([format, rules, rows[0][7]], [2, 4, 'unreviewed']);
});

test('notebook index rebuilds through Search when a metadata query fails', async (t) => {
  const f = indexFixture(t);
  const changed = f.add(100);
  const removed = f.add(101);
  f.add(200, 100);
  f.add(201, 101);
  const cold = f.open();
  await cold.start([1]);
  await cold.close();
  f.modify(200, reviewedHTML);
  f.erase(201);
  let queries = 0;
  f.state.database = async () => {
    queries++;
    throw Error('no such table: itemNotes');
  };
  const warm = f.open();
  t.after(() => warm.close());
  await warm.start([1]);
  assert.equal(queries, 1);
  assert.equal(f.state.searches, 2);
  assert.equal(f.state.errors.length, 1);
  assert.deepEqual(warm.reviewState(changed), reviewed);
  assert.equal(warm.reviewState(removed), undefined);

  f.modify(200, notebookHTML());
  warm.notify('modify', 'item', [200]);
  await f.tick(2000);
  assert.equal(queries, 1);
  assert.deepEqual(warm.reviewState(changed), unreviewed);
});

test('notebook index backs off failed saves, caps retries and resets after success', async (t) => {
  const f = indexFixture(t);
  f.add(100);
  f.add(200, 100);
  const index = f.open();
  t.after(() => index.close());
  f.state.writeError = true;
  await index.start([1]);
  for (const [i, delay] of [3000, 6000, 12000, 24000, 48000, 96000, 192000, 300000, 300000].entries()) {
    await f.tick(delay - 1);
    assert.equal(f.state.writes, i);
    await f.tick(1);
    assert.equal(f.state.writes, i + 1);
  }
  assert.equal(f.state.errors.length, 1);
  f.state.writeError = false;
  await f.tick(300000);
  assert.equal(f.state.writes, 10);
  assert.ok(f.state.file);
  f.state.writeError = true;
  f.modify(200, reviewedHTML);
  index.notify('modify', 'item', [200]);
  await f.tick(2000);
  await f.tick(2999);
  assert.equal(f.state.writes, 10);
  await f.tick(1);
  assert.equal(f.state.writes, 11);
  assert.equal(f.state.errors.length, 2);
  f.state.writeError = false;
});

test('notebook index coalesces Notifier saves and flushes pending review at shutdown', async (t) => {
  const f = indexFixture(t);
  const parent = f.add(100);
  f.add(200, 100);
  const index = f.open();
  await index.start([1]);
  f.modify(200, reviewedHTML);
  index.notify('modify', 'item', [200]);
  await f.tick(500);
  index.notify('modify', 'item', [200]);
  await f.tick(1500);
  assert.deepEqual(index.reviewState(parent), unreviewed);
  assert.equal(f.state.writes, 0);
  await f.tick(500);
  assert.deepEqual(index.reviewState(parent), reviewed);
  assert.equal(f.state.writes, 0);
  await f.tick(500);
  assert.equal(f.state.writes, 1);
  const [{ 7: savedReview }] = JSON.parse(f.state.file!).rows;
  assert.equal(savedReview, 'reviewed');
  f.modify(200, notebookHTML());
  index.notify('modify', 'item', [200]);
  await index.close();
  assert.equal(f.state.writes, 2);
  const restarted = f.open();
  const entered = deferred();
  f.state.database = async () => {
    entered.resolve();
  };
  const startup = restarted.start([1]);
  await entered.promise;
  assert.deepEqual(restarted.reviewState(parent), unreviewed);
  await startup;
  await restarted.close();
});

test('full rebuild yields between note batches before publishing a complete file', async (t) => {
  const f = indexFixture(t);
  for (let i = 0; i < 70; i++) {
    f.add(100 + i);
    f.add(200 + i, 100 + i);
  }
  const index = f.open();
  const yielded = deferred(),
    resume = deferred();
  f.state.onYield = async () => {
    if (f.reads.length >= 32) {
      yielded.resolve();
      await resume.promise;
    }
  };
  const startup = index.start([1]);
  await yielded.promise;
  assert.equal(f.reads.length, 32);
  assert.equal(f.state.file, undefined);
  resume.resolve();
  await startup;
  assert.equal(f.state.yields, 3);
  await index.close();
  assert.equal(JSON.parse(f.state.file!).rows.length, 70);
});

test('notebook index grows by at most 100 bytes per notebook', async (t) => {
  const f = indexFixture(t);
  const rows: IndexRow[] = Array.from({ length: 1000 }, (_, i) => [
    100,
    1000000 + i,
    'N' + String(i).padStart(7, '0'),
    2000000 + i,
    'P' + String(i).padStart(7, '0'),
    1795276800,
    10000,
    'unreviewed',
  ]);
  const size = async (entries: IndexRow[]) => {
    await saveNotebookIndex(
      f.io,
      { ...f.environment, libraries: [[100, 10]] },
      {
        watermark: 1795276800,
        rows: entries,
      },
    );
    return Buffer.byteLength(f.state.file!);
  };
  const base = await size([]),
    full = await size(rows);
  assert.ok(full - base <= 100 * rows.length);
  assert.ok(full < NOTEBOOK_INDEX_LIMIT);
  t.diagnostic(`${(full - base) / rows.length} bytes per entry for ${rows.length} notebooks`);
});

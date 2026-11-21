import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  metricGrid,
  metricResultsInput,
  parseDefinitions,
  parseMetrics,
  proposedMetricGrid,
  readMetricResults,
  renderMetrics,
  tableMarkers,
  validateProposedMetrics,
} from '../shared/metrics-codec.sys.mjs';
import { libraryFixture, pairingRuntime } from './library-fixture.js';
import { definitionsHTML, definitionsTag, grid, result, topic, topicTag } from './metrics-fixture.js';
import { noteEtag } from '../shared/library-read-contract.sys.mjs';

test('metrics codec round-trips literal text and Zotero table formatting deterministically', () => {
  const draft = grid('<R & "1">');
  draft[3]![1] = '<script>&amp; "' + "\n'\t\r—";
  draft.push(['comment', '']);
  const html = renderMetrics(draft);
  assert.match(html, /&lt;script&gt;&amp;amp; &quot;<br>&#39;&#9;&#13;/);
  const decorated =
    '<div data-schema-version="9"><p>Title preceding the table</p>' +
    html +
    '<p>Title following the table</p></div>';
  const { table, issues } = parseMetrics(decorated);
  assert.deepEqual(issues, []);
  assert.equal(decorated.slice(table!.start, table!.end), html);
  assert.deepEqual(metricGrid(table!), draft);
  assert.equal(renderMetrics(metricGrid(table!)), html);
  const formatted = renderMetrics(grid())
    .replace('Metrics v1', '<strong>Metrics</strong> v1')
    .replace('Generated result', 'A&#x3bc; &micro;m<br>B');
  assert.equal(parseMetrics(formatted).table?.rows[2]?.[1], 'Aμ µm\nB');
  const pretty = formatted
    .replaceAll('<td><p>', '<td>\n  <p>\n    ')
    .replaceAll('</p></td>', '\n  </p> \n</td>')
    .replace('<th><p>', '<th> <p>');
  assert.deepEqual(metricGrid(parseMetrics(pretty).table!), metricGrid(parseMetrics(formatted).table!));
  const values = (quote: string) => [{ id: 'R1', fields: { ...result().fields, quote } }];
  assert.deepEqual(metricResultsInput(values('first\nsecond')), values('first\nsecond'));
  for (const value of [' leading', 'trailing ', '\nleading', 'trailing\n', 'a\tb', 'a\rb']) {
    assert.throws(() => metricResultsInput(values(value)), { code: 'INVALID_INPUT' });
  }
});

test('metrics codec returns issues for invalid tables and required values', () => {
  const html = renderMetrics(grid());
  const duplicated = grid().map((row) => [...row, row[1]!]);
  for (const [input, code] of [
    ['<p>Metrics v1</p>', 'missing-table'],
    [html.replace('Metrics v1', 'Metrics v1 '), 'missing-table'],
    [html + html, 'multiple-tables'],
    [html + '<table></table>', 'multiple-tables'],
    [renderMetrics(duplicated), 'duplicate-result-id'],
    [renderMetrics(grid('')), 'invalid-result-id'],
    [renderMetrics(grid().map((row, i) => (i === 2 ? row.slice(0, 1) : row))), 'table-shape'],
    [html.replace('<td><p>status', '<td colspan="2"><p>status'), 'table-shape'],
    [html.replace('</tr>', ''), 'table-shape'],
    [html + '<!-- unclosed', 'table-shape'],
    [html.replace('Generated result', 'a &notreally b'), 'table-shape'],
    [html.replace('Generated result', '&#10 missing semicolon'), 'table-shape'],
    ['<p>&copy 2026</p>' + html, 'table-shape'],
    [renderMetrics(grid('R1', 'approved')), 'invalid-value'],
    [renderMetrics(grid('R1', '')), 'missing-required'],
    [renderMetrics(grid().filter(([field]) => field !== 'quote')), 'missing-required'],
    [renderMetrics([...grid(), ['power', '1']]), 'duplicate-field'],
  ] as const) {
    const parsed = parseMetrics(input);
    assert.equal(parsed.table, undefined, code);
    assert.ok(
      parsed.issues.some((issue) => issue.code === code),
      JSON.stringify(parsed),
    );
  }
  for (const element of ['xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']) {
    const unsupported = '<' + element + '>hidden</' + element + '>';
    for (const input of [html + unsupported, html.replace('Generated result', unsupported)])
      assert.deepEqual(parseMetrics(input), { issues: [{ code: 'table-shape' }] });
  }
});

test('metrics markers stay visible after malformed browser comment endings', () => {
  const html = renderMetrics(grid());
  for (const comment of ['<!-->', '<!--->', '<!-- comment --!>']) {
    assert.deepEqual(tableMarkers(comment + html), ['Metrics v1']);
    assert.deepEqual(parseMetrics(comment + html), { issues: [{ code: 'table-shape' }] });
  }
  assert.deepEqual(tableMarkers('<!-- ' + html + ' -->'), []);
});

test('definitions parse and validate exact types, units, enum values and required fields', () => {
  const { definitions, issues } = parseDefinitions(definitionsHTML);
  assert.deepEqual(issues, []);
  assert.deepEqual(
    definitions.map(({ name, unit, type, allowed, required }) => ({ name, unit, type, allowed, required })),
    [
      { name: 'power', unit: 'W', type: 'number', allowed: [], required: true },
      { name: 'regime', unit: '', type: 'enum', allowed: ['CW', 'pulsed'], required: false },
      { name: 'comment', unit: '', type: 'text', allowed: [], required: false },
    ],
  );
  for (const html of [
    definitionsHTML.replace('power', 'status'),
    definitionsHTML.replace('power', 'comment'),
    definitionsHTML.replace('number', 'date'),
    definitionsHTML.replace('CW | pulsed', 'CW | CW'),
    definitionsHTML.replace('CW | pulsed', 'CW | '),
    definitionsHTML.replace('<td>yes</td>', '<td>maybe</td>'),
    definitionsHTML.replace('<td>Output power</td>', ''),
    definitionsHTML + definitionsHTML,
  ]) {
    const parsed = parseDefinitions(html);
    assert.ok(parsed.issues.length, html);
    assert.deepEqual(parsed.definitions, []);
  }
  const proposed = result('R1', 'unreviewed', '1.25e1');
  const { grid: proposedGrid } = proposedMetricGrid(
    [{ ...proposed, fields: { ...proposed.fields, regime: 'CW', comment: null } }],
    definitions,
  );
  assert.ok(proposedGrid);
  const typed = readMetricResults(parseMetrics(renderMetrics(proposedGrid)).table!, definitions);
  assert.deepEqual(typed.results[0]?.fields, {
    ...proposed.fields,
    power: 12.5,
    regime: 'CW',
    comment: null,
  });
  assert.deepEqual(typed.issues, []);

  const invalid = result('R1', 'reviewed', '12 W');
  const fields = { ...invalid.fields, invented: 'x', regime: 'cw', comment: 4, quote: '' };
  assert.deepEqual(validateProposedMetrics([{ ...invalid, fields }], definitions), [
    { code: 'invalid-value', field: 'power', result: 'R1' },
    { code: 'unknown-field', field: 'invented', result: 'R1' },
    { code: 'invalid-value', field: 'regime', result: 'R1' },
    { code: 'invalid-value', field: 'comment', result: 'R1' },
    { code: 'missing-required', field: 'quote', result: 'R1' },
    { code: 'invalid-value', field: 'status', result: 'R1' },
  ]);
  const wrongUnit = parseMetrics(renderMetrics(grid()).replace('power (W)', 'power (mW)')).table!;
  assert.deepEqual(readMetricResults(wrongUnit, definitions).issues, [
    { code: 'wrong-unit', field: 'power' },
  ]);
});

test('metrics reads paginate by library, parent and note, and enforce Library scope', async (t) => {
  const f = libraryFixture();
  t.after(() => f.close());
  const item = (id: number) => ({ libraryID: f.items.get(id).libraryID as number, key: f.key(id) });
  for (const id of [1, 2, 8]) f.items.get(id).tags = ['metrics', topicTag, 'metrics/unreviewed'];
  const first = f.items.get(11);
  first.getNote = () => renderMetrics(grid());
  for (const [id, parent, lib] of [
    [21, 1, 1],
    [22, 2, 1],
    [23, 8, 2],
  ] as const)
    f.add(id, 'note', lib, parent).getNote = () => renderMetrics(grid('R' + id));
  const definitions = f.items.get(14);
  definitions.tags = [topicTag, definitionsTag];
  definitions.getNote = () => definitionsHTML;
  const groupDefinitions = f.add(30, 'note', 2);
  groupDefinitions.tags = [topicTag, definitionsTag];
  groupDefinitions.getNote = () => {
    throw new Error('conflicting or out-of-scope content must stay unread');
  };
  const query = (request: Parameters<typeof f.gateway.libraryRead.query>[1]) =>
    f.gateway.libraryRead.query('one', request, new AbortController().signal);
  const list = { kind: 'metrics-list', limit: 1, topic } as const;
  for (let id = 1000; id < 11002; id++) f.add(id, 'journalArticle', 1 + (id % 2));
  f.z.Items.getAllIDs = async () => {
    assert.fail('metrics reads must use the tag index');
  };
  const tagItems = f.z.Tags.getTagItems;
  let metricsLookups = 0;
  f.z.Tags.getTagItems = (libraryID: number, tag: string) => {
    if (tag === 'metrics') metricsLookups++;
    return tagItems(libraryID, tag);
  };
  f.enable();
  await assert.rejects(query(list), { code: 'FORBIDDEN' });
  f.enable({ ...f.scope, notes: true });
  const page = await query(list);
  assert.equal(page.data.state, 'page');
  assert.equal(page.data.total, 3);
  assert.deepEqual(page.data.rows[0], {
    type: 'metrics',
    item: item(1),
    note: item(11),
    topic,
    etag: noteEtag(first, first.getNote(), pairingRuntime.hash),
    results: [result()],
    issues: [],
  });
  const next = await query({ ...list, cursor: page.nextCursor! });
  assert.equal(next.data.state, 'page');
  assert.deepEqual(
    next.data.rows.map((row) => ('note' in row ? row.note : null)),
    [item(21)],
  );
  const final = await query({ ...list, cursor: next.nextCursor! });
  assert.equal(final.data.state, 'page');
  assert.deepEqual(
    final.data.rows.map((row) => ('note' in row ? row.note : null)),
    [item(22)],
  );
  assert.equal(final.nextCursor, undefined);
  assert.equal(metricsLookups, 1);
  await assert.rejects(query({ ...list, topic: 'other', cursor: page.nextCursor! }), {
    code: 'CURSOR_EXPIRED',
  });
  const collection = await query({ ...list, collection: { libraryID: 1, key: 'COLL0001' } });
  assert.equal(collection.data.state, 'page');
  assert.equal(collection.data.total, 2);
  await assert.rejects(query({ ...list, collection: { libraryID: 2, key: 'COLL0010' } }), {
    code: 'FORBIDDEN',
  });
  assert.deepEqual((await query({ kind: 'metrics-validate', item: item(23) })).data, { state: 'not-found' });
  assert.deepEqual((await query({ kind: 'metrics-validate', item: item(11) })).data, {
    state: 'metrics-validation',
    issues: [],
  });
  assert.deepEqual(
    (await query({ kind: 'metrics-validate', results: [result('R1', 'reviewed')], topic })).data,
    {
      state: 'metrics-validation',
      issues: [{ code: 'invalid-value', field: 'status', result: 'R1' }],
    },
  );
  assert.deepEqual((await query({ kind: 'metrics-definitions', topic })).data, {
    state: 'metrics-definitions',
    topic,
    notes: [item(14)],
    definitions: parseDefinitions(definitionsHTML).definitions,
    issues: [],
  });
  assert.deepEqual((await query({ kind: 'metrics-definitions', topic: 'missing' })).data, {
    state: 'metrics-definitions',
    topic: 'missing',
    notes: [],
    definitions: [],
    issues: [{ code: 'missing-definitions' }],
  });
  f.enable({ ...f.scope, libraries: [1, 2], notes: true });
  groupDefinitions.tags = [];
  assert.deepEqual((await query({ kind: 'metrics-validate', item: item(23) })).data, {
    state: 'metrics-validation',
    issues: [{ code: 'missing-definitions' }],
  });
  groupDefinitions.tags = [topicTag, definitionsTag];
  groupDefinitions.getNote = () => definitionsHTML.replace('<td>number</td>', '<td>text</td>');
  const firstGroupPage = await query({ ...list, limit: 50 });
  assert.equal(firstGroupPage.data.state, 'page');
  assert.equal(firstGroupPage.data.total, 4);
  for (const row of firstGroupPage.data.rows) {
    assert.equal(row.type, 'metrics');
    assert.deepEqual(row.issues, []);
    assert.equal(row.results[0]?.fields.power, row.item.libraryID === 2 ? '12.5' : 12.5);
  }
  assert.deepEqual((await query({ kind: 'metrics-validate', item: item(23) })).data, {
    state: 'metrics-validation',
    issues: [],
  });
  assert.deepEqual((await query({ kind: 'metrics-definitions', topic })).data, {
    state: 'metrics-definitions',
    topic,
    notes: [item(14), item(30)],
    definitions: [],
    issues: [{ code: 'conflicting-definitions' }],
  });
  await assert.rejects(query({ ...list, cursor: page.nextCursor! }), { code: 'CURSOR_EXPIRED' });
  f.items.get(1).tags.push('topic/another');
  f.notify();
  const ambiguous = await query(list);
  assert.equal(ambiguous.data.state, 'page');
  const row = ambiguous.data.rows[0];
  assert.equal(row?.type, 'metrics');
  assert.equal(row.topic, null);
  assert.ok(row.issues.some(({ code }) => code === 'invalid-topic'));
});

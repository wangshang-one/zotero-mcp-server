import { BridgeError } from '../shared/gateway-error.sys.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  isNotebookNote,
  markNotebookReviewed,
  metricGrid,
  metricResultsInput,
  notebookBulletsInput,
  NOTEBOOK_BYTES,
  parseDictionary,
  parseNotebook,
  planNotebook,
  planNotebookReview,
  readMetricResults,
  renderNotebook,
  validateProposedNotebook,
} from '../shared/notebook-codec.sys.mjs';
import { libraryFixture, pairingRuntime } from './library-fixture.js';
import {
  dictionaryHTML,
  emptySections,
  grid,
  legacyGrid,
  legacyNotebookHTML,
  notebookHTML,
  result,
} from './notebook-fixture.js';
import { NOTEBOOK_DIRECTORY_MAX_IDS, noteEtag } from '../shared/library-read-contract.sys.mjs';
import { NativeNotebook } from '../shared/notebook-native.sys.mjs';
import { registerNotebookUI } from '../shared/notebook-ui.sys.mjs';

test('notebook codec round-trips ordered English sections, escaped evidence and Zotero formatting', () => {
  const definitions = parseDictionary(dictionaryHTML).definitions;
  const id = '<R & "1">';
  const row = result(id);
  const draft = {
    results: [{ ...row, fields: { ...row.fields, quote: '<script>&amp; "\nsecond line', comment: null } }],
    sections: notebookBulletsInput({
      innovations: ['First <step>\nSecond & "final"'],
      breakthroughs: [
        {
          kind: 'record',
          claim: 'Highest output',
          quote: 'Output > 10 W',
          location: 'Table 3',
          date: '2026-11',
        },
        {
          kind: 'award',
          claim: 'Awarded a prize',
          quote: '"Prize"',
          location: 'Abstract',
          url: 'https://example.org/award?a=1&b=2',
        },
      ],
      limitations: ['One sample'],
    }),
  };
  const plan = planNotebook(draft, definitions);
  assert.deepEqual(plan.issues, []);
  assert.ok(
    plan.html!.startsWith('<p>AI Notebook · v1</p><h2>Key Parameters</h2><p>Status: unreviewed</p><table>'),
  );
  assert.equal(plan.html!.match(/Status:/g)?.length, 1);
  assert.ok(!plan.note?.table?.rows.some(([field]) => field === 'status'));
  assert.match(plan.html!, /&lt;script&gt;&amp;amp; &quot;<br>second line/);
  assert.deepEqual(
    [...plan.html!.matchAll(/<h2>(.*?)<\/h2>/g)].map(([, title]) => title),
    ['Key Parameters', 'Innovations', 'Breakthroughs', 'Limitations', 'My notes'],
  );
  assert.ok(plan.html!.endsWith('<h2>My notes</h2>'));
  assert.deepEqual(readMetricResults(plan.note!.table!, definitions).results, [
    { ...draft.results[0], numberCells: { power: { text: '12.5', baseValue: 12.5 } } },
  ]);
  assert.deepEqual(
    Object.fromEntries(Object.entries(plan.note!.sections).map(([key, section]) => [key, section.bullets])),
    draft.sections,
  );

  const formatted = notebookHTML(
    renderNotebook(grid())
      .replace('Field', '<strong>Field</strong>')
      .replace('Generated result', 'A&#x3bc; &micro;m<br>B'),
  );
  const table = parseNotebook(formatted).note!.table!;
  assert.equal(table.rows.find(([field]) => field === 'quote')?.[1], 'A\u03bc \u00b5m\nB');
  const pretty = formatted
    .replaceAll('<td><p>', '<td>\n  <p>\n    ')
    .replaceAll('</p></td>', '\n  </p> \n</td>')
    .replace('<th><p>', '<th> <p>');
  assert.deepEqual(metricGrid(parseNotebook(pretty).note!.table!), metricGrid(table));
  assert.deepEqual(metricResultsInput(draft.results), draft.results);
  for (const quote of [' leading', 'trailing ', '\nleading', 'trailing\n', 'a\tb', 'a\rb'])
    assert.throws(() => metricResultsInput([{ ...row, fields: { ...row.fields, quote } }]), {
      code: 'INVALID_INPUT',
    });
  for (const invalid of [
    { kind: 'record' },
    { kind: 'record', date: '2026-02-30' },
    { kind: 'award' },
    { kind: 'award', url: 'javascript:alert(1)' },
    { kind: 'award', url: 'https://login@example.org' },
  ]) {
    assert.throws(
      () =>
        notebookBulletsInput({
          breakthroughs: [{ claim: 'Claim', quote: 'Quote', location: 'p. 4', ...invalid }],
        }),
      { code: 'INVALID_INPUT' },
    );
  }
});

test('notebook codec refuses malformed tables and ambiguous headings or identifiers', () => {
  const html = renderNotebook(grid());
  const duplicated = grid().map((row) => [...row, row[1]!]);
  for (const [input, code] of [
    [html.replace('Field', 'Field '), 'table-shape'],
    [html + html, 'multiple-tables'],
    [html + '<table></table>', 'multiple-tables'],
    [renderNotebook(duplicated), 'duplicate-result-id'],
    [renderNotebook(grid('')), 'invalid-result-id'],
    [renderNotebook(grid().map((row, i) => (i === 2 ? row.slice(0, 1) : row))), 'table-shape'],
    [html.replace('<td><p>categories', '<td colspan="2"><p>categories'), 'table-shape'],
    [html.replace('</tr>', ''), 'table-shape'],
    [html.replace('Generated result', 'a &notreally b'), 'table-shape'],
    [html.replace('Generated result', '&#10 missing semicolon'), 'table-shape'],
    [renderNotebook(grid().filter(([field]) => field !== 'Basis')), 'missing-required'],
    [renderNotebook([...grid(), ['power', '1']]), 'duplicate-field'],
  ] as const) {
    const parsed = parseNotebook(notebookHTML(input));
    assert.equal(parsed.note, undefined, code);
    assert.ok(
      parsed.issues.some((issue) => issue.code === code),
      JSON.stringify(parsed),
    );
  }
  for (const [value, code] of [
    ['approved', 'invalid-value'],
    ['', 'missing-required'],
  ] as const) {
    const parsed = parseNotebook(legacyNotebookHTML(renderNotebook(legacyGrid('R1', value))));
    assert.equal(parsed.note, undefined);
    assert.ok(parsed.issues.some((issue) => issue.code === code));
  }
  for (const element of ['xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']) {
    const unsupported = '<' + element + '>hidden</' + element + '>';
    assert.equal(parseNotebook(notebookHTML(html.replace('Generated result', unsupported))).note, undefined);
  }
  for (const invalid of [
    notebookHTML().replace('Limitations', 'limitations'),
    notebookHTML().replace('Innovations', 'Limitations').replace('Breakthroughs', 'Innovations'),
    notebookHTML().replace('<h2>My notes</h2>', '<h2>My notes</h2><h2>My notes</h2>'),
    notebookHTML().replace('<h2>Key Parameters</h2>', '<p>AI Notebook · v1</p><h2>Key Parameters</h2>'),
  ])
    assert.deepEqual(parseNotebook(invalid).issues, [{ code: 'invalid-sections' }]);
});

test('notebook free text round-trips across scripts and preserves My notes on write', () => {
  const text = '输出功率・測定結果・μέτρηση・échelle・µm² × Ø';
  const { definitions, issues } = parseDictionary(
    dictionaryHTML
      .replace('<td>comment</td>', '<td>備考</td>')
      .replace('<td>Context</td>', `<td>${text}</td>`),
  );
  assert.deepEqual(issues, []);
  assert.equal(definitions.find(({ name }) => name === '備考')?.description, text);

  const original = parseNotebook(notebookHTML(undefined, `<p>${text}</p>`)).note!;
  const row = result('測定α');
  const draft = {
    results: metricResultsInput([
      { ...row, fields: { ...row.fields, quote: text, Basis: text, 備考: text } },
    ]),
    sections: notebookBulletsInput({ innovations: [text] }),
  };
  const plan = planNotebook(draft, definitions, original);
  assert.deepEqual(plan.issues, []);
  const { note } = parseNotebook(plan.html!);
  const read = readMetricResults(note!.table!, definitions);
  assert.deepEqual(read.issues, []);
  assert.deepEqual(read.results[0]?.fields, draft.results[0]!.fields);
  assert.deepEqual(note?.sections.innovations.bullets, [text]);
  assert.equal(note?.myNotes, `<h2>My notes</h2><p>${text}</p>`);
});

test('only the first visible line identifies a notebook', () => {
  assert.ok(isNotebookNote('<div data-schema-version="9"><p><b>AI Notebook</b> · v1</p></div>'));
  assert.ok(isNotebookNote('<p>AI Notebook · v1<br>next line</p>'));
  assert.equal(isNotebookNote('<p>First line</p><p>AI Notebook · v1</p>'), false);
  assert.equal(isNotebookNote('<p>AI Notebook · v2</p>'), false);
  assert.equal(isNotebookNote('<p>AI Notebook dictionary · v1</p>'), false);
});

test('legacy notebook review uses every recorded status and migrates only the review markup', () => {
  const definitions = parseDictionary(dictionaryHTML).definitions;
  const userNotes = '<p class="mine">Status: reviewed</p>';
  const prefix = '<div data-schema-version="9"><p><b>AI Notebook</b> · v1</p>';
  const table = renderNotebook(legacyGrid('R1', '✓')).replace('<table>', '<table style="width: 90%">');
  const original =
    legacyNotebookHTML(table, userNotes, ['OK', '已审核', '√'])
      .replace('<p>AI Notebook · v1</p>', prefix)
      .replace(
        '<h2>Breakthroughs</h2>',
        '<p>Keep &amp; preserve</p><p>Status: unreviewed</p>\n<h2>Breakthroughs</h2>',
      ) + '</div>';
  assert.equal(parseNotebook(original).note?.status, 'reviewed');
  assert.equal(parseNotebook(original.replace('Status: √', 'Status: unreviewed')).note?.status, 'unreviewed');
  assert.equal(parseNotebook(original.replace('<p>✓</p>', '<p>corrected</p>')).note?.status, 'unreviewed');
  assert.equal(parseNotebook(legacyNotebookHTML(table, '', [])).note?.status, 'reviewed');
  assert.equal(
    parseNotebook(legacyNotebookHTML('<p>No source available</p>', '', ['已审核'])).note?.status,
    'reviewed',
  );
  assert.equal(
    parseNotebook(legacyNotebookHTML('<p>No source available</p>', '', [])).note?.status,
    'unreviewed',
  );
  const migrated = original
    .replace('<h2>Key Parameters</h2>', '<h2>Key Parameters</h2><p>Status: reviewed</p>')
    .replace('<tr><td><p>status</p></td><td><p>✓</p></td></tr>', '')
    .replace(/<p>Status: (?:OK|已审核|√)<\/p>/g, '');
  assert.equal(markNotebookReviewed(original), migrated);
  const prior = parseNotebook(original).note!;
  const noChange = planNotebook({ results: [], sections: {}, append: true }, definitions, prior);
  assert.equal(noChange.html, migrated);
  const append = planNotebook(
    { results: [], sections: { innovations: ['Status: reviewed'] }, append: true },
    definitions,
    prior,
  );
  assert.equal(
    append.html,
    migrated.replace('<h2>Innovations</h2>', '<h2>Innovations</h2><ul><li><p>Status: reviewed</p></li></ul>'),
  );
  assert.equal(append.note?.status, 'reviewed');
  assert.deepEqual(append.note?.sections.innovations.bullets, ['Status: reviewed']);
});

test('decision 23 review lines migrate without rewriting the surrounding HTML', () => {
  const definitions = parseDictionary(dictionaryHTML).definitions;
  const identifier = '<p>AI Notebook · v1</p>';
  const current = notebookHTML(undefined, '<p class="mine">Status: ok</p>', 'reviewed')
    .replace('<table>', '<table style="width: 90%">')
    .replace('<h2>Limitations</h2>', '<h2>Limitations</h2><p class="user">Status: ok</p>');
  for (const [oldPrefix, preservedPrefix] of [
    [identifier + '<p><strong>Status: √</strong></p><!-- keep -->', identifier + '<!-- keep -->'],
    [
      '<p><b>AI Notebook · v1<br>Status: </b><i>√<br>Keep this</i></p>',
      '<p><b>AI Notebook · v1</b><i><br>Keep this</i></p>',
    ],
    ['<p>AI Notebook · v1<br>Keep this</p><p>Status: √</p>', '<p>AI Notebook · v1<br>Keep this</p>'],
    [identifier + '<p>Status: √<br>Keep this</p>', identifier + '<p>Keep this</p>'],
  ] as const) {
    const old = current.replace(identifier, oldPrefix).replace('<p>Status: reviewed</p>', '');
    const note = parseNotebook(old).note!;
    assert.equal(note.status, 'reviewed');
    const plan = planNotebook({ results: [], sections: {}, append: true }, definitions, note);
    assert.equal(plan.html, current.replace(identifier, preservedPrefix));
    assert.equal(markNotebookReviewed(old), plan.html);
  }
});

test('notebook review migration keeps legacy baseline positions', () => {
  const definitions = parseDictionary(dictionaryHTML).definitions;
  const old = legacyNotebookHTML();
  const power = legacyGrid().findIndex(([field]) => field === 'power (W)') * 2 + 1;
  const prior = parseNotebook(old).note!;
  const baseline = { html: old, outside: [power] };
  const migrated = planNotebook({ results: [], sections: {}, append: true }, definitions, prior, baseline);
  assert.equal(migrated.needsReview, false);
  assert.deepEqual(migrated.outside, [power - 2]);
  const replacement = planNotebook(
    { results: [result('R1', 99)], sections: {} },
    definitions,
    prior,
    baseline,
  );
  assert.equal(replacement.needsReview, true);
});

test('a user status row survives a notebook write with its HTML and original columns', () => {
  const userRow =
    '<tr class="mine"><td><p>status</p></td>\n<td><p><em>Needs a source check</em></p></td>\n</tr>';
  const original = notebookHTML(renderNotebook(grid()).replace('</tbody>', userRow + '</tbody>'));
  const prior = parseNotebook(original).note!;
  assert.equal(prior.status, 'unreviewed');
  assert.equal(prior.table?.legacyStatus, undefined);
  assert.equal(readMetricResults(prior.table!).results[0]?.fields.status, undefined);
  const planned = planNotebook(
    { results: [result('R2')], sections: {} },
    parseDictionary(dictionaryHTML).definitions,
    prior,
    { html: original, outside: [] },
  );
  assert.ok(planned.html?.includes(userRow.replace('\n</tr>', '<td><p></p></td>\n</tr>')));
  assert.deepEqual(planned.note?.table?.ids, ['R1', 'R2']);
  assert.ok(markNotebookReviewed(original).includes(userRow));
});

test('a missing or mangled notebook status leaves user section paragraphs untouched', () => {
  const definitions = parseDictionary(dictionaryHTML).definitions;
  const user = '<p>My observations</p><p>Status: ok</p>';
  for (const top of ['', '<p>Status: done</p>']) {
    const original = notebookHTML()
      .replace('<p>Status: unreviewed</p>', top)
      .replace('<h2>Innovations</h2>', '<h2>Innovations</h2>' + user);
    const prior = parseNotebook(original).note!;
    assert.equal(prior.status, 'unreviewed');
    const plan = planNotebook({ results: [], sections: {}, append: true }, definitions, prior);
    assert.ok(plan.html?.includes(user));
    assert.equal(plan.note?.status, 'unreviewed');
  }
});

test('status-like user paragraphs never supply the Key Parameters status in a current note', () => {
  const user = '<p class="mine">Status: ok</p>';
  const original = notebookHTML(undefined, user)
    .replace('<h2>Innovations</h2>', '<h2>Innovations</h2>' + user)
    .replace('<h2>Breakthroughs</h2>', '<h2>Breakthroughs</h2>' + user)
    .replace('<h2>Limitations</h2>', '<h2>Limitations</h2>' + user);
  const prior = parseNotebook(original).note!;
  assert.equal(prior.status, 'unreviewed');
  const plan = planNotebook(
    { results: [], sections: { limitations: ['One sample'] } },
    parseDictionary(dictionaryHTML).definitions,
    prior,
  );
  assert.equal(plan.note?.status, 'unreviewed');
  assert.equal(plan.html?.match(/<p class="mine">Status: ok<\/p>/g)?.length, 4);
  assert.equal(markNotebookReviewed(original), original.replace('Status: unreviewed', 'Status: reviewed'));
});

test('marking review refuses an unparseable rewrite and keeps ownership of migrated lists', () => {
  const original = legacyNotebookHTML('<p>No source available</p>', '', []);
  const padding = '<p>' + 'x'.repeat(NOTEBOOK_BYTES - Buffer.byteLength(original) - 7) + '</p>';
  assert.ok(parseNotebook(original + padding).note);
  assert.throws(() => markNotebookReviewed(original + padding), { code: 'INVALID_INPUT' });

  const earlyList = '<ul class="mine"><li><p>User bullet</p></li></ul>';
  const old = legacyNotebookHTML().replace('<h2>Innovations</h2>', '<h2>Innovations</h2>' + earlyList);
  const marked = planNotebookReview(old, { html: old, outside: [] });
  assert.ok(marked.html.includes(earlyList));
  assert.ok(marked.baseline?.outside.length);
  const edited = parseNotebook(marked.html.replace('Status: reviewed', 'Status: unreviewed')).note!;
  const replacement = planNotebook(
    { results: [result()], sections: { innovations: ['Replacement'] } },
    parseDictionary(dictionaryHTML).definitions,
    edited,
    marked.baseline!,
  );
  assert.equal(replacement.needsReview, true);
});

test('dictionary parses category and type definitions and validates applicable fields', () => {
  const { definitions, issues } = parseDictionary(dictionaryHTML);
  assert.deepEqual(issues, []);
  assert.deepEqual(
    definitions.map(({ name, category, unit, type, allowed }) => ({ name, category, unit, type, allowed })),
    [
      { name: 'power', category: 'performance', unit: 'W', type: 'number', allowed: [] },
      { name: 'regime', category: 'devices', unit: '', type: 'enum', allowed: ['CW', 'pulsed'] },
      { name: 'comment', category: 'performance', unit: '', type: 'text', allowed: [] },
    ],
  );
  for (const html of [
    dictionaryHTML.replace('power', 'basis'),
    dictionaryHTML.replace('power', 'Field'),
    dictionaryHTML.replace('power', 'fIeLd'),
    dictionaryHTML.replace('power', 'comment'),
    dictionaryHTML.replace('number', 'date'),
    dictionaryHTML.replace('CW | pulsed', 'CW | CW'),
    dictionaryHTML.replace('CW | pulsed', 'CW | '),
    dictionaryHTML.replace('performance', 'performance | devices'),
    dictionaryHTML.replace('<td>Output power</td>', ''),
    dictionaryHTML + dictionaryHTML,
  ]) {
    const parsed = parseDictionary(html);
    assert.ok(parsed.issues.length, html);
    assert.deepEqual(parsed.definitions, []);
  }
  const row = result('R1', '1.25e1');
  const proposed = (fields: Record<string, string | number | null>) => ({
    results: [{ ...row, fields: { ...row.fields, ...fields } }],
    sections: {},
  });
  const plan = planNotebook(
    proposed({ categories: 'devices | performance', regime: 'CW', comment: null, Basis: null }),
    definitions,
  );
  assert.ok(plan.note);
  assert.deepEqual(readMetricResults(plan.note.table!, definitions).results[0]?.fields, {
    ...row.fields,
    categories: 'devices | performance',
    power: 12.5,
    regime: 'CW',
    comment: null,
    Basis: null,
  });
  for (const [fields, code] of [
    [{ categories: 'performance | unknown' }, 'invalid-category'],
    [{ categories: 'performance | performance' }, 'invalid-category'],
    [{ categories: 'devices' }, 'invalid-category'],
    [{ regime: 'CW' }, 'invalid-category'],
    [{ categories: 'devices | performance', regime: 'cw' }, 'invalid-value'],
    [{ power: '12 J' }, 'invalid-value'],
    [{ invented: 'x' }, 'unknown-field'],
    [{ quote: '' }, 'missing-required'],
  ] as [Record<string, string>, string][]) {
    assert.ok(
      validateProposedNotebook(proposed(fields), definitions).issues.some((issue) => issue.code === code),
    );
  }
  const wrongUnit = parseNotebook(notebookHTML(renderNotebook(grid()).replace('power (W)', 'power (mW)')))
    .note!.table!;
  assert.deepEqual(readMetricResults(wrongUnit, definitions).issues, [
    { code: 'wrong-unit', field: 'power' },
  ]);
  const extraRows = Array.from(
    { length: 65 },
    (_, i) => '<tr><td>Field ' + i + '</td><td>other</td><td></td><td>text</td><td></td><td></td></tr>',
  ).join('');
  const larger = parseDictionary(dictionaryHTML.replace('</tbody>', extraRows + '</tbody>'));
  assert.deepEqual(larger.issues, []);
  assert.equal(larger.definitions.length, definitions.length + 65);
});

test('the documented dictionary generates a Zotero note with all 46 definitions', async () => {
  const root = new URL('../../', import.meta.url);
  const { dictionaryNoteHTML }: { dictionaryNoteHTML(markdown: string): string } = await import(
    new URL('scripts/dictionary-html.mjs', root).href
  );
  const markdown = await readFile(new URL('docs/notebook-dictionary.md', root), 'utf8');
  const html = dictionaryNoteHTML(markdown);
  assert.match(html, /^<p>AI Notebook dictionary · v1<\/p>\n<table>/);
  const { definitions, issues } = parseDictionary(html);
  assert.deepEqual(issues, []);
  assert.equal(definitions.length, 46);
  assert.deepEqual(
    [...new Set(definitions.map(({ category }) => category))],
    ['laser output', 'pump', 'solid-state gain medium', 'fiber gain medium', 'nonlinear conversion'],
  );
  assert.deepEqual(definitions[0]?.allowed, ['CW', 'Q-switched', 'mode-locked', 'gain-switched', 'other']);
});

test('number cells round-trip both suffix forms for every prefix and base unit', () => {
  const definition = parseDictionary(dictionaryHTML).definitions[0]!;
  const prefixes = [
    ['f', 5e-15],
    ['p', 5e-12],
    ['n', 5e-9],
    ['µ', 5e-6],
    ['μ', 5e-6],
    ['u', 5e-6],
    ['m', 0.005],
    ['k', 5000],
    ['M', 5000000],
    ['G', 5000000000],
    ['', 5],
  ] as const;
  for (const unit of ['s', 'J', 'W', 'Hz', 'm']) {
    const definitions = [{ ...definition, unit }];
    const cells: [string, number][] = [
      ...prefixes.flatMap(([prefix, baseValue]) =>
        [' ', ''].map((space): [string, number] => ['5' + space + prefix + unit, baseValue]),
      ),
      ['+005.00', 5],
      ['-2.5E+1', -25],
      ['.5e1 n' + unit, 5e-9],
      ['5\u00a0m' + unit, 0.005],
      ['-0e999 ' + unit, 0],
      ['1e309 m' + unit, 1e306],
      ['1e-325 G' + unit, 1e-316],
    ];
    const results = cells.map(([text], i) => result('R' + i, text));
    const plan = planNotebook({ results, sections: {} }, definitions);
    assert.deepEqual(plan.issues, [], unit);
    const table = parseNotebook(plan.html!).note!.table!;
    assert.deepEqual(table.rows.at(-1), ['power (' + unit + ')', ...cells.map(([text]) => text)]);
    const read = readMetricResults(table, definitions);
    assert.deepEqual(read.issues, []);
    assert.deepEqual(
      read.results.map(({ fields, numberCells }) => [fields.power, numberCells?.power]),
      cells.map(([text, baseValue]) => [baseValue, { text, baseValue }]),
    );
  }
});

test('number cells reject wrong quantities, unsupported prefixes and unrepresentable values', () => {
  const definition = parseDictionary(dictionaryHTML).definitions[0]!;
  for (const [unit, bad] of [
    ['s', ['5 W', '5 min', '5 mks', '5 ksS', '5 S', '5 qs', '5  ns', '0x5', '1e309 s', '1e-320 fs']],
    ['Hz', ['5 hz', '5 MHzHz']],
    ['%', ['5 m%']],
    ['at.%', ['5 nat.%']],
    ['dB/m', ['5 kdB/m']],
    ['', ['5 n', '5 nW']],
    ['rpm', ['5 Mrpm', '5 RPM']],
  ] as const) {
    const definitions = [{ ...definition, unit }];
    const label = unit ? 'power (' + unit + ')' : 'power';
    for (const text of bad) {
      const draft = { results: [result('R1', text)], sections: {} };
      const expected = [{ code: 'invalid-value', field: 'power', result: 'R1' }];
      assert.deepEqual(planNotebook(draft, definitions).issues, expected, text);
      const table = { ids: ['R1'], rows: [...grid().slice(1, -1), [label, text]] };
      assert.deepEqual(readMetricResults(table, definitions).issues, expected, text);
      assert.deepEqual(readMetricResults(table, definitions, 'reviewed').issues, expected, text);
    }
    const text = unit ? '5 ' + unit : '5';
    assert.deepEqual(
      planNotebook({ results: [result('R1', text)], sections: {} }, definitions).results?.[0]?.numberCells,
      {
        power: { text, baseValue: 5 },
      },
    );
  }
});

test('notebook markers suppress extraction until cleared or superseded by qualifying evidence', () => {
  const definitions = parseDictionary(dictionaryHTML).definitions;
  const draft = { results: [result()], sections: {} };
  const emptyReviewed = parseNotebook(notebookHTML('<p class="user">Keep this</p>', '', 'reviewed')).note!;
  const filled = planNotebook(draft, definitions, emptyReviewed);
  assert.deepEqual(filled.issues, []);
  assert.equal(filled.note?.status, 'unreviewed');
  assert.match(filled.html!, /<h2>Key Parameters<\/h2><p>Status: unreviewed<\/p><table>/);
  assert.ok(filled.html?.includes('<p class="user">Keep this</p>'));
  for (const marker of ['No applicable parameters', 'No source available'] as const) {
    const plan = planNotebook({ results: [], sections: {}, marker }, definitions);
    assert.ok(isNotebookNote(plan.html!));
    assert.equal(plan.note!.marker, marker);
    assert.equal(plan.note!.table, undefined);
    assert.deepEqual(planNotebook({ ...draft, marker }, definitions).issues, [{ code: 'invalid-marker' }]);
    const abstract = {
      ...draft,
      results: [{ ...result(), fields: { ...result().fields, 'source type': 'abstract' } }],
    };
    assert.ok(planNotebook(abstract, definitions, plan.note).note?.table);
    assert.ok(planNotebook(draft, definitions, plan.note).note?.table);
    const cleared = parseNotebook(plan.html!.replace(marker, '')).note!;
    assert.equal(cleared.marker, null);
    assert.equal(cleared.table, undefined);
  }
  const unavailable = planNotebook({ results: [], sections: {}, marker: 'No source available' }, definitions);
  const inapplicable = planNotebook(
    { results: [], sections: {}, marker: 'No applicable parameters' },
    definitions,
    unavailable.note,
  );
  assert.equal(inapplicable.note?.marker, 'No applicable parameters');
  assert.throws(
    () =>
      planNotebook(
        { results: [], sections: {}, marker: 'No source available' },
        definitions,
        inapplicable.note,
      ),
    { code: 'FORBIDDEN' },
  );
});

test('notebook reads filter recursive collections once per paper and queue only eligible items', async (t) => {
  const f = libraryFixture();
  t.after(() => f.close());
  const item = (id: number) => ({ libraryID: f.items.get(id).libraryID as number, key: f.key(id) });
  const configure = (
    id: number,
    parentID: number | false,
    members: number[],
    children: number[],
    deleted = false,
  ) => {
    f.collections.set(id, {
      id,
      key: 'COLL' + String(id).padStart(4, '0'),
      libraryID: 1,
      parentID,
      deleted,
      loadDataType: async () => {},
      getChildItems: () => members,
      getChildCollections: () => children,
    });
  };
  configure(1, false, [1, 2, 9, 10], [2, 3, 4]);
  configure(2, 1, [1, 3, 5], []);
  configure(3, 1, [6], [6]);
  configure(4, 1, [7], [5], true);
  configure(5, 4, [7], []);
  configure(6, 3, [4], []);
  const collection = { libraryID: 1, key: 'COLL0001' };
  const save = () => assert.fail('a notebook read cannot write');
  for (const id of [1, 2, 3, 4, 5, 6, 8])
    Object.assign(f.items.get(id), { save, addTag: save, removeTag: save });
  const first = f.items.get(11);
  const powerRows = grid();
  powerRows.at(-1)![1] = '12500mW';
  first.getNote = () => notebookHTML(renderNotebook(powerRows), '', 'reviewed');
  const firstResult = { ...result(), numberCells: { power: { text: '12500mW', baseValue: 12.5 } } };
  const abstractRows = grid('R2').map((row) => [...row]);
  abstractRows.find(([label]) => label === 'source type')![1] = 'abstract';
  abstractRows.push(['comment', 'Reported briefly']);
  f.add(22, 'note', 1, 2).getNote = () => notebookHTML(renderNotebook(abstractRows));
  const marker = f.add(23, 'note', 1, 3);
  marker.getNote = () => notebookHTML('<p>No applicable parameters</p>');
  f.add(25, 'note', 1, 5).getNote = () => notebookHTML('<p>No source available</p>');
  f.add(26, 'note', 1, 6).getNote = () => notebookHTML();
  f.add(27, 'note', 1, 6).getNote = () => notebookHTML();
  f.add(28, 'note', 2, 8).getNote = () => notebookHTML();
  const dictionary = f.items.get(14);
  dictionary.getNote = () => dictionaryHTML;
  const groupDictionary = f.add(30, 'note', 2);
  groupDictionary.getNote = () => assert.fail('out-of-scope dictionary');
  const query = (request: Parameters<typeof f.gateway.libraryRead.query>[1]) =>
    f.gateway.libraryRead.query('one', request, new AbortController().signal);
  const list = { kind: 'notebook-list', collection, limit: 1 } as const;
  f.enable();
  await assert.rejects(query(list), { code: 'FORBIDDEN' });
  f.enable({ ...f.scope, notes: true });
  const page = await query(list);
  assert.equal(page.data.state, 'page');
  assert.equal(page.data.total, 5);
  assert.deepEqual(page.data.rows[0], {
    type: 'notebook',
    item: item(1),
    note: item(11),
    etag: noteEtag(first, first.getNote(), pairingRuntime.hash),
    marker: null,
    status: 'reviewed',
    sections: emptySections,
    results: [firstResult],
    issues: [],
  });
  const next = await query({ ...list, cursor: page.nextCursor! });
  assert.equal(next.data.state, 'page');
  assert.equal(next.data.rows[0]?.type, 'notebook');
  assert.equal(next.data.rows[0].item.key, f.key(2));
  assert.equal(next.data.rows[0].results[0]?.fields['source type'], 'abstract only');
  await assert.rejects(query({ ...list, status: 'reviewed', cursor: page.nextCursor! }), {
    code: 'CURSOR_EXPIRED',
  });
  await assert.rejects(query({ ...list, collection: { libraryID: 2, key: 'COLL0010' } }), {
    code: 'FORBIDDEN',
  });
  for (const [filters, id] of [
    [{ status: 'reviewed', category: 'performance', fieldPresent: 'power' }, 1],
    [{ status: 'unreviewed', sourceType: 'abstract', category: 'performance', fieldPresent: 'comment' }, 2],
    [{ marker: 'No applicable parameters' }, 3],
    [{ status: 'unreviewed', marker: 'No applicable parameters' }, 3],
    [{ marker: 'No source available' }, 5],
  ] as const) {
    const envelope = await query({ ...list, ...filters, limit: 50 });
    assert.equal(envelope.data.state, 'page');
    assert.deepEqual(
      envelope.data.rows.map((row) => 'item' in row && row.item),
      [item(id)],
    );
  }
  const all = await query({ ...list, limit: 50 });
  assert.equal(all.data.state, 'page');
  const conflict = all.data.rows.at(-1)!;
  assert.equal(conflict.type, 'notebook');
  assert.equal(conflict.note, null);
  assert.deepEqual(conflict.issues, [{ code: 'conflicting-notes' }]);

  const queue = { kind: 'notebook-queue', collection, limit: 50 } as const;
  const queued = await query(queue);
  assert.equal(queued.data.state, 'page');
  assert.deepEqual(queued.data.rows, [{ type: 'notebook-queue', item: item(4) }]);
  const explicitItems = [item(7), item(4), item(4), item(3), item(5), item(9), item(10), item(11)];
  const explicit = await query({ kind: 'notebook-queue', items: explicitItems, limit: 50 });
  assert.deepEqual(explicit.data, {
    state: 'page',
    rows: [4, 7].map((id) => ({ type: 'notebook-queue', item: item(id) })),
    hasMore: false,
    total: 2,
  });
  const combined = { ...queue, items: [item(7), item(4), item(7)], limit: 1 };
  const firstQueued = await query(combined);
  assert.deepEqual(firstQueued.data, {
    state: 'page',
    rows: [{ type: 'notebook-queue', item: item(4) }],
    hasMore: true,
    total: 2,
  });
  assert.ok(firstQueued.nextCursor);
  const lastQueued = await query({ ...combined, items: [item(7), item(4)], cursor: firstQueued.nextCursor });
  assert.deepEqual(lastQueued.data, {
    state: 'page',
    rows: [{ type: 'notebook-queue', item: item(7) }],
    hasMore: false,
    total: 2,
  });
  await assert.rejects(query({ ...combined, items: [item(7)], cursor: firstQueued.nextCursor }), {
    code: 'CURSOR_EXPIRED',
  });
  await assert.rejects(query({ ...combined, items: [item(7), item(8)] }), { code: 'FORBIDDEN' });
  await assert.rejects(query({ kind: 'notebook-queue', limit: 50 }), { code: 'INVALID_INPUT' });
  await assert.rejects(query({ ...queue, items: Array(NOTEBOOK_DIRECTORY_MAX_IDS + 1).fill(item(4)) }), {
    code: 'INVALID_INPUT',
  });
  marker.getNote = () => notebookHTML('<p><br></p>', '<p>Keep these notes</p>');
  f.notify('modify', 'item', [marker.id]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const cleared = await query({ ...list, limit: 50 });
  assert.equal(cleared.data.state, 'page');
  const third = cleared.data.rows.find((row) => 'item' in row && row.item.key === item(3).key);
  assert.equal(third?.type, 'notebook');
  assert.equal(third.marker, null);
  assert.equal(third.etag, noteEtag(marker, marker.getNote(), pairingRuntime.hash));
  assert.deepEqual((await query(queue)).data, queued.data);
  marker.deleted = true;
  f.notify('trash', 'item', [marker.id]);
  const afterTrash = await query(queue);
  assert.equal(afterTrash.data.state, 'page');
  assert.deepEqual(
    afterTrash.data.rows.map((row) => 'item' in row && row.item),
    [item(3), item(4)],
  );
  f.collections.get(6).getChildItems = () => [];
  f.notify('remove', 'collection-item');
  const afterMembership = await query(queue);
  assert.equal(afterMembership.data.state, 'page');
  assert.deepEqual(afterMembership.data.rows, [{ type: 'notebook-queue', item: item(3) }]);

  assert.deepEqual((await query({ kind: 'notebook-validate', item: item(28) })).data, { state: 'not-found' });
  assert.deepEqual((await query({ kind: 'notebook-validate', item: item(11) })).data, {
    state: 'notebook-validation',
    issues: [],
    results: [firstResult],
  });
  assert.deepEqual(
    (
      await query({
        kind: 'notebook-validate',
        libraryID: 1,
        results: [result('R1', '12500mW')],
        sections: {},
      })
    ).data,
    {
      state: 'notebook-validation',
      issues: [],
      results: [firstResult],
    },
  );

  const dictionaryQuery = { kind: 'notebook-dictionary', libraryID: 1 } as const;
  assert.deepEqual((await query(dictionaryQuery)).data, {
    state: 'notebook-dictionary',
    libraryID: 1,
    notes: [item(14)],
    definitions: parseDictionary(dictionaryHTML).definitions,
    issues: [],
  });
  const duplicate = f.add(31, 'note', 1);
  duplicate.getNote = () => '<p>AI Notebook dictionary · v1</p><p>Invalid duplicate</p>';
  f.notify();
  assert.deepEqual((await query(dictionaryQuery)).data, {
    state: 'notebook-dictionary',
    libraryID: 1,
    notes: [item(14), item(31)],
    definitions: [],
    issues: [{ code: 'conflicting-dictionary' }],
  });
});

test('Notebook index measures startup on a large library and debounces each saved note without writing', async (t) => {
  const f = libraryFixture();
  t.after(() => f.close());
  const timers = new Set<() => void>();
  const index = new NativeNotebook(f.z, pairingRuntime.hash, undefined, (callback, ms) => {
    assert.equal(ms, 2000);
    timers.add(callback);
    return () => timers.delete(callback);
  });
  t.after(() => index.close());
  const total = 5000;
  const indexed = 1000;
  const content = notebookHTML();
  for (let i = 0; i < total; i++) {
    const parent = f.add(1000 + i);
    if (i < indexed) f.add(10_000 + i, 'note', 1, parent.id).getNote = () => content;
  }
  f.z.Items.getAllIDs = () => assert.fail('the rebuild must search for the identifier');
  await index.start([1]);
  const timing = index.diagnostics();
  assert.equal(timing.libraries, 1);
  assert.equal(timing.notes, indexed);
  assert.ok(Number.isFinite(timing.milliseconds) && timing.milliseconds >= 0);
  t.diagnostic(`${timing.milliseconds.toFixed(1)} ms for ${total} papers and ${indexed} matching notes`);

  const parent = f.items.get(1000);
  const note = f.items.get(10_000);
  parent.reload = note.reload = async () => {};
  note.hasChanged = () => false;
  note.save = () => assert.fail('editing must not trigger a programmatic save');
  assert.deepEqual(index.reviewState(parent), { unreviewed: 1, reviewed: 0, issues: 0 });
  assert.equal(index.reviewState(f.items.get(5999)), undefined);
  note.getNote = () => content.replace('Status: unreviewed', 'Status: ✓');
  index.notify('modify', 'item', [note.id]);
  const firstTimer = [...timers][0];
  const aliases = content.replace('Status: unreviewed', 'Status: 已审核');
  note.getNote = () => aliases;
  index.notify('modify', 'item', [note.id]);
  assert.equal(timers.size, 1);
  assert.ok(!timers.has(firstTimer!));
  assert.equal(index.reviewState(note)?.unreviewed, 1);
  const [fire] = timers;
  timers.delete(fire!);
  fire!();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(index.reviewState(parent), { unreviewed: 0, reviewed: 1, issues: 0 });
  assert.equal(note.getNote(), aliases);

  note.getNote = () => content;
  await index.refreshReview(parent);
  assert.equal(index.reviewState(note)?.unreviewed, 1);
  index.notify('delete', 'item', [note.id]);
  assert.equal(index.reviewState(parent), undefined);
});

test('native notebook column sorts by review state and registers the item menu actions', async (t) => {
  const f = libraryFixture();
  t.after(() => f.close());
  const parent = f.items.get(1);
  const note = f.items.get(11);
  parent.isEditable = () => true;
  parent.reload = note.reload = async () => {};
  note.hasChanged = () => false;
  note.getNote = () => notebookHTML();
  const index = new NativeNotebook(f.z, pairingRuntime.hash);
  await index.start([1]);
  const registrations = new Map<string, any>();
  f.z.ftl = {
    addResourceIds() {},
    removeResourceIds() {},
    formatValueSync: (id: string, args?: object) => (args ? JSON.stringify(args) : id),
  };
  f.z.ItemTreeManager = {
    registerColumn: (options: object) => registrations.set('column', options) && 'column',
    unregisterColumn: (id: string) => registrations.delete(id),
  };
  f.z.MenuManager = {
    registerMenu: (options: object) => registrations.set('menu', options) && 'menu',
    unregisterMenu: (id: string) => registrations.delete(id),
  };
  const marked: unknown[] = [];
  const outcomes: string[] = [];
  const logged: unknown[] = [];
  const debug: string[] = [];
  f.z.logError = (error: unknown) => logged.push(error);
  f.z.debug = (message: string) => debug.push(message);
  const context = (item: any) => ({
    items: [item],
    menuElem: { ownerDocument: { defaultView: { alert: (message: string) => outcomes.push(message) } } },
  });
  let failure: string | undefined;
  const ui = registerNotebookUI(f.z, index, async (...ids) => {
    if (failure) throw new BridgeError(failure);
    marked.push(...ids);
    return { state: 'committed', items: [], batchId: '', approval: 'user', expiresAt: 0 };
  });
  t.after(() => {
    ui.close();
    index.close();
  });
  const column = registrations.get('column');
  const menu = registrations.get('menu');
  const element = { style: {}, setAttribute() {} };
  const render = (data: string) =>
    column.renderCell(0, data, {}, false, { createElement: () => ({ ...element, style: {} }) });
  assert.equal(column.dataProvider(f.items.get(2)), '');
  const yellow = column.dataProvider(parent);
  assert.equal(render(yellow).style.color, '#bb8500');
  assert.equal(render(yellow).title, '{"unreviewed":1,"reviewed":0,"issues":0}');
  assert.equal(menu.target, 'main/library/item');
  await menu.menus[1].onCommand(null, context(note));
  assert.equal(outcomes.at(-1), 'zmp-notebook-outcome-marked');
  assert.deepEqual(marked, [
    { libraryID: 1, key: parent.key },
    { libraryID: 1, key: note.key },
  ]);
  note.getNote = () => notebookHTML().replaceAll('unreviewed', 'reviewed');
  await menu.menus[0].onCommand(null, context(parent));
  assert.equal(outcomes.at(-1), 'zmp-notebook-outcome-refreshed');
  const green = column.dataProvider(parent);
  assert.ok(yellow < green);
  assert.equal(render(green).style.color, '#238442');

  const secondParent = f.items.get(2);
  const secondNote = f.add(22, 'note', 1, 2);
  secondParent.reload = secondNote.reload = async () => {};
  secondParent.isEditable = () => true;
  secondNote.hasChanged = () => false;
  secondNote.getNote = () => legacyNotebookHTML();
  await index.refreshReview(secondParent);
  marked.length = 0;
  let enabled = false;
  const multiple = {
    ...context(parent),
    items: [parent, note, secondParent],
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    setVisible() {},
  };
  Object.assign(multiple.menuElem, { setAttribute() {} });
  menu.menus[1].onShowing(null, multiple);
  assert.equal(enabled, true);
  await menu.menus[1].onCommand(null, multiple);
  assert.equal(outcomes.at(-1), '2 × zmp-notebook-outcome-marked');
  assert.deepEqual(
    marked.map((id) => (id as { key: string }).key),
    [parent.key, note.key, secondParent.key, secondNote.key],
  );

  failure = 'BUSY';
  await menu.menus[1].onCommand(null, context(note));
  assert.equal(outcomes.at(-1), 'zmp-notebook-outcome-busy');
  note.hasChanged = () => true;
  await menu.menus[0].onCommand(null, context(parent));
  assert.equal(outcomes.at(-1), 'zmp-notebook-outcome-changed');

  note.hasChanged = () => false;
  failure = 'NATIVE_FAILED';
  await menu.menus[1].onCommand(null, context(note));
  assert.equal(outcomes.at(-1), 'zmp-notebook-outcome-failed\n\nNATIVE_FAILED');
  assert.equal((logged.at(-1) as BridgeError).code, 'NATIVE_FAILED');
  assert.ok(debug.at(-1)?.includes((logged.at(-1) as BridgeError).stack!));

  const reloadError = new Error('Could not reload child items');
  parent.reload = async () => {
    throw reloadError;
  };
  await menu.menus[0].onCommand(null, context(parent));
  assert.equal(outcomes.at(-1), 'zmp-notebook-outcome-failed\n\nCould not reload child items');
  assert.equal(logged.at(-1), reloadError);
  assert.ok(debug.at(-1)?.includes(reloadError.stack!));
  assert.equal(column.dataProvider(parent), green);
  assert.equal(column.dataProvider(note), green);

  parent.reload = note.reload;
  const duplicate = f.add(725, 'note', 1, parent.id);
  duplicate.getNote = note.getNote;
  duplicate.reload = note.reload;
  duplicate.hasChanged = note.hasChanged;
  await menu.menus[0].onCommand(null, context(parent));
  assert.equal(outcomes.at(-1), 'zmp-notebook-outcome-conflict');
  assert.equal(column.dataProvider(parent), green);
  assert.equal(column.dataProvider(note), green);
});

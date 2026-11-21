import { renderNotebook } from '../shared/notebook-codec.sys.mjs';

export const dictionaryHTML =
  '<p>AI Notebook dictionary · v1</p><table><tbody>' +
  '<tr><td>name</td><td>category</td><td>unit</td><td>type</td><td>allowed values</td><td>description</td></tr>' +
  '<tr><td>power</td><td>performance</td><td>W</td><td>number</td><td></td><td>Output power</td></tr>' +
  '<tr><td>regime</td><td>devices</td><td></td><td>enum</td><td>CW | pulsed</td><td>Operating regime</td></tr>' +
  '<tr><td>comment</td><td>performance</td><td></td><td>text</td><td></td><td>Context</td></tr></tbody></table>';
export const result = (id = 'R1', status = 'unreviewed', power: string | number = 12.5) => ({
  id,
  fields: {
    status,
    categories: 'performance',
    'source type': 'pdf',
    source: 'p. 2, Fig. 1',
    quote: 'Generated result',
    'extracted by': 'fixture 2026-11-21',
    Basis: 'absorbed pump power',
    power,
  },
});
export function grid(id = 'R1', status = 'unreviewed') {
  return [
    ['Field', id],
    ...Object.entries(result(id, status).fields).map(([field, value]) => [
      field === 'power' ? 'power (W)' : field,
      String(value),
    ]),
  ];
}

export const emptySections = {
  innovations: { status: 'unreviewed', bullets: [] },
  breakthroughs: { status: 'unreviewed', bullets: [] },
  limitations: { status: 'unreviewed', bullets: [] },
} as const;
export const sectionPreview = [
  'Innovations',
  'Status: unreviewed',
  'Breakthroughs',
  'Status: unreviewed',
  'Limitations',
  'Status: unreviewed',
];
export function notebookHTML(content = renderNotebook(grid()), userNotes = '') {
  return (
    '<p>AI Notebook · v1</p><h2>Key Parameters</h2>' +
    content +
    '<h2>Innovations</h2><p>Status: unreviewed</p>' +
    '<h2>Breakthroughs</h2><p>Status: unreviewed</p>' +
    '<h2>Limitations</h2><p>Status: unreviewed</p>' +
    '<h2>My notes</h2>' +
    userNotes
  );
}

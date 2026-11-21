export const topic = 'generated-lasers';
export const definitionsTag = 'metrics/definitions';
export const topicTag = 'topic/' + topic;
export const definitionsHTML =
  '<p>Generated definitions</p><table><tbody><tr><th colspan="6"><p>Metrics definitions v1</p></th></tr>' +
  '<tr><td>name</td><td>unit</td><td>type</td><td>allowed values</td><td>required</td><td>description</td></tr>' +
  '<tr><td>power</td><td>W</td><td>number</td><td></td><td>yes</td><td>Output power</td></tr>' +
  '<tr><td>regime</td><td></td><td>enum</td><td>CW | pulsed</td><td>no</td><td>Operating regime</td></tr>' +
  '<tr><td>comment</td><td></td><td>text</td><td></td><td>no</td><td>Context</td></tr></tbody></table>';
export const result = (id = 'R1', status = 'unreviewed', power: string | number = 12.5) => ({
  id,
  fields: {
    status,
    source: 'p. 2, Fig. 1',
    quote: 'Generated result',
    'extracted by': 'fixture 2026-11-21',
    power,
  },
});
export function grid(id = 'R1', status = 'unreviewed') {
  return [
    ['Metrics v1', id],
    ['status', status],
    ['source', 'p. 2, Fig. 1'],
    ['quote', 'Generated result'],
    ['extracted by', 'fixture 2026-11-21'],
    ['power (W)', '12.5'],
  ];
}

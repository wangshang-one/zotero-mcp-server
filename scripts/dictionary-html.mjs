import { mkdir, readFile, writeFile } from 'node:fs/promises';

export function dictionaryNoteHTML(markdown) {
  const rows = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .map((line) => {
      const cells = line
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim().replaceAll('\\|', '|'));
      if (!line.endsWith('|') || cells.length !== 6) throw new Error('Expected six dictionary columns');
      return cells;
    });
  const [header, separator, ...fields] = rows;
  if (!separator?.every((cell) => /^:?-{3,}:?$/.test(cell)) || !fields.length)
    throw new Error('Expected a dictionary Markdown table');

  const renderRow = (cells, tag) =>
    '<tr>' +
    cells
      .map(
        (cell) =>
          '<' +
          tag +
          '>' +
          cell.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') +
          '</' +
          tag +
          '>',
      )
      .join('') +
    '</tr>';
  return (
    '<p>AI Notebook dictionary · v1</p>\n<table><thead>' +
    renderRow(header, 'th') +
    '</thead><tbody>\n' +
    fields.map((row) => renderRow(row, 'td')).join('\n') +
    '\n</tbody></table>\n'
  );
}

if (import.meta.main) {
  const markdown = await readFile(new URL('../docs/notebook-dictionary.md', import.meta.url), 'utf8');
  const html = dictionaryNoteHTML(markdown);
  const artifacts = new URL('../.artifacts/', import.meta.url);
  await mkdir(artifacts, { recursive: true });
  // The BOM tells browsers to open the note fragment as UTF-8.
  await writeFile(new URL('ai-notebook-dictionary.html', artifacts), '\uFEFF' + html);
  console.log('Wrote .artifacts/ai-notebook-dictionary.html');
}

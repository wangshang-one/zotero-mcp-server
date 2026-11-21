import { BridgeError } from './gateway-error.sys.mjs';
import { hasDisallowedControls } from './item-metadata.sys.mjs';

export const METRICS_WRITE = 'metrics.write';
export const METRICS_MARKER = 'Metrics v1';
export const DEFINITIONS_MARKER = 'Metrics definitions v1';
export const DEFINITIONS_TAG = 'metrics/definitions';
export const REVIEWED_TAG = 'metrics/reviewed';
export const UNREVIEWED_TAG = 'metrics/unreviewed';
export const METRICS_BYTES = 64 * 1024;
export const METRICS_RESULTS = 50;
export const METRICS_FIELDS = 64;
export const METRICS_CELL = 8192;
export const METRICS_LABEL = 128;
export const requiredFields = ['status', 'source', 'quote', 'extracted by'] as const;
const statuses = ['unreviewed', 'reviewed', 'corrected', 'rejected'];
export const metricTypes = ['number', 'text', 'enum'] as const;
export const metricIssueCodes = [
  'missing-table',
  'multiple-tables',
  'table-shape',
  'too-large',
  'invalid-result-id',
  'duplicate-result-id',
  'invalid-field',
  'duplicate-field',
  'missing-required',
  'invalid-value',
  'unknown-field',
  'wrong-unit',
  'invalid-definition',
  'missing-definitions',
  'conflicting-definitions',
  'invalid-definitions',
  'invalid-topic',
  'invalid-tags',
  'invalid-parent',
] as const;
export type MetricIssue = {
  code: (typeof metricIssueCodes)[number];
  field?: string;
  result?: string;
};
export type MetricValue = string | number | null;
export type MetricResult = { id: string; fields: Record<string, MetricValue> };
export type MetricDefinition = {
  name: string;
  unit: string;
  type: (typeof metricTypes)[number];
  allowed: string[];
  required: boolean;
  description: string;
};
export type MetricTable = {
  ids: string[];
  rows: string[][];
  cellHTML: string[][];
  start: number;
  end: number;
};
export type MetricsPreview = { before: string[][] | null; after: string[][] | null };
export type MetricTagState = [tag: string, type: 0 | 1][];
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).length;
export const metricTopic = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 249 &&
  value === value.trim().normalize() &&
  !hasDisallowedControls(value) &&
  !/\p{Cf}/u.test(value);
const canonicalTag = (tag: string) =>
  tag
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\p{Default_Ignorable_Code_Point}\p{M}\p{Cf}]/gu, '')
    .normalize('NFKC');
export const reservedMetricsTag = (tag: string) => {
  const canonical = canonicalTag(tag);
  return canonical === 'metrics' || canonical.startsWith('metrics/');
};
export const metricsTopicTag = (tag: string) => canonicalTag(tag).startsWith('topic/');
export const metricsTag = (tag: string) =>
  tag === 'metrics' || tag === UNREVIEWED_TAG || tag === REVIEWED_TAG || tag.startsWith('topic/');
export const metricsReviewChanged = (before: MetricTagState, after: MetricTagState) =>
  before.find(([tag]) => tag === REVIEWED_TAG)?.[1] !== after.find(([tag]) => tag === REVIEWED_TAG)?.[1];
const label = (value: string) =>
  !!value && value === value.trim() && value.length <= METRICS_LABEL && !hasDisallowedControls(value);
const fieldName = (value: string) => label(value) && !/[()]/.test(value) && value !== '__proto__';
const cellText = (value: string) =>
  value.length <= METRICS_CELL && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(value);
const fieldLabel = (name: string, unit: string) => (unit ? name + ' (' + unit + ')' : name);
const implicit = (name: string) => requiredFields.some((field) => field === name);

export const metricResultsInput = (value: unknown) => metricResults(value, true);
export const metricResultsOutput = (value: unknown) => metricResults(value, false);

function metricResults(value: unknown, clientInput: boolean): MetricResult[] {
  if (!Array.isArray(value) || value.length > METRICS_RESULTS) throw new BridgeError('INVALID_INPUT');
  const results = value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new BridgeError('INVALID_INPUT');
    const { id, fields } = entry as MetricResult;
    if (
      Object.keys(entry).length !== 2 ||
      !Object.hasOwn(entry, 'id') ||
      !Object.hasOwn(entry, 'fields') ||
      typeof id !== 'string' ||
      !label(id) ||
      !fields ||
      typeof fields !== 'object' ||
      Array.isArray(fields)
    )
      throw new BridgeError('INVALID_INPUT');
    const entries = Object.entries(fields);
    if (
      entries.length > METRICS_FIELDS ||
      entries.some(
        ([name, value]) =>
          !fieldName(name) ||
          !(
            value === null ||
            (typeof value === 'number' && Number.isFinite(value)) ||
            (typeof value === 'string' &&
              cellText(value) &&
              (!clientInput || (value === value.trim() && !/[\t\r]/.test(value))))
          ),
      )
    )
      throw new BridgeError('INVALID_INPUT');
    return { id, fields: Object.fromEntries(entries) };
  });
  if (size(JSON.stringify(results)) > METRICS_BYTES) throw new BridgeError('RESULT_TOO_LARGE');
  return results;
}

const entities = new Map(
  Object.entries({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00a0',
    micro: 'µ',
    deg: '°',
    minus: '−',
    times: '×',
    plusmn: '±',
    ndash: '–',
    mdash: '—',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    hellip: '…',
  }),
);
// HTML's legacy names can decode without a semicolon, including as a prefix of a longer name.
const legacyEntity = new RegExp(
  '^(?:Aacute|aacute|Acirc|acirc|acute|AElig|aelig|Agrave|agrave|AMP|amp|Aring|aring|Atilde|atilde|Auml|auml|' +
    'brvbar|Ccedil|ccedil|cedil|cent|COPY|copy|curren|deg|divide|Eacute|eacute|Ecirc|ecirc|Egrave|egrave|' +
    'ETH|eth|Euml|euml|frac12|frac14|frac34|GT|gt|Iacute|iacute|Icirc|icirc|iexcl|Igrave|igrave|iquest|' +
    'Iuml|iuml|laquo|LT|lt|macr|micro|middot|nbsp|not|Ntilde|ntilde|Oacute|oacute|Ocirc|ocirc|Ograve|' +
    'ograve|ordf|ordm|Oslash|oslash|Otilde|otilde|Ouml|ouml|para|plusmn|pound|QUOT|quot|raquo|REG|reg|' +
    'sect|shy|sup1|sup2|sup3|szlig|THORN|thorn|times|Uacute|uacute|Ucirc|ucirc|Ugrave|ugrave|uml|Uuml|' +
    'uuml|Yacute|yacute|yen|yuml)',
);
function decode(text: string, surrounding = false) {
  return text.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z0-9]*);?/gi, (whole, body: string) => {
    if (!whole.endsWith(';')) {
      if (body.startsWith('#') || legacyEntity.test(body)) throw new Error('unterminated HTML entity');
      return whole;
    }
    if (surrounding) return whole;
    if (!body.startsWith('#')) {
      const named = entities.get(body);
      if (named === undefined) throw new Error('unsupported HTML entity');
      return named;
    }
    const hex = body[1]?.toLowerCase() === 'x';
    const point = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (
      point === 0 ||
      point > 0x10ffff ||
      (point >= 0xd800 && point <= 0xdfff) ||
      (point >= 0x80 && point <= 0x9f)
    )
      throw new Error('invalid HTML entity');
    return String.fromCodePoint(point);
  });
}

type Cell = { text: string; attributes: string; start: number; end: number };
type HTMLTable = { start: number; end: number; rows: Cell[][]; broken: boolean };
const markup =
  /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?)([a-z][\w:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+|</gi;
const tableGroups = new Set(['tbody', 'thead', 'tfoot']);
const inline = new Set(['a', 'b', 'code', 'em', 'i', 's', 'span', 'strike', 'strong', 'sub', 'sup', 'u']);
const inert = new Set(['script', 'style', 'textarea', 'title', 'template']);
const unsupported = new Set(['xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']);
const indentation = /^[ \t]*[\r\n][ \t\r\n]*|[ \t\r\n]*[\r\n][ \t]*$/g;

// Read the explicit Zotero table structure without HTML parser repair, retaining the source range.
function tables(html: string): HTMLTable[] {
  if (!/<table[\s>]/i.test(html)) return [];
  const found: HTMLTable[] = [];
  const stack: {
    table: HTMLTable;
    row?: Cell[];
    cell?: Cell;
    cellTag?: string;
    cellHasBlock?: boolean;
    spans: string[];
    group?: string;
  }[] = [];
  let skipped: string | undefined;
  let broken = false;
  const tokens = html.matchAll(markup);
  for (const token of tokens) {
    const [raw, slash, name, attributes = ''] = token;
    const tag = name?.toLowerCase();
    const current = stack.at(-1);
    if (raw.startsWith('<!--')) {
      if (raw.length < 7 || !raw.endsWith('-->')) broken = true;
      continue;
    }
    if (skipped) {
      if (slash && tag === skipped) skipped = undefined;
      continue;
    }
    if (tag && !slash && (inert.has(tag) || unsupported.has(tag))) {
      if (unsupported.has(tag)) broken = true;
      if (current) current.table.broken = true;
      if (tag === 'plaintext') break;
      skipped = tag;
      continue;
    }
    if (tag === 'table' && !slash) {
      if (current) current.table.broken = true;
      const table = { start: token.index, end: html.length, rows: [], broken: false };
      stack.push({ table, spans: [] });
      found.push(table);
      continue;
    }
    if (!current) {
      if (!tag && raw.includes('&')) {
        try {
          decode(raw, true);
        } catch {
          broken = true;
        }
      }
      continue;
    }
    const { table, row, cell, spans, group } = current;
    if (tag === 'table' && slash) {
      table.end = token.index + raw.length;
      if (cell || row || group) table.broken = true;
      stack.pop();
    } else if (cell) {
      if (slash && tag === spans.at(-1) && spans.length) {
        spans.pop();
      } else if (!spans.length && slash && tag === current.cellTag) {
        if (cell.text === '\n') cell.text = '';
        cell.end = token.index + raw.length;
        current.cell = undefined;
      } else if (!slash && tag === 'br') {
        cell.text += '\n';
      } else if (!slash && tag && (inline.has(tag) || tag === 'p' || tag === 'div')) {
        if (tag === 'p' || tag === 'div') {
          if (cell.text) cell.text += '\n';
          current.cellHasBlock = true;
        }
        spans.push(tag);
      } else if (!tag && raw !== '<') {
        if (
          !spans.length &&
          /^[ \t\r\n]+$/.test(raw) &&
          (current.cellHasBlock ||
            /^<(?:p|div)[\s>]/i.test(html.slice(token.index + raw.length, token.index + raw.length + 5)))
        )
          continue;
        try {
          cell.text += decode(raw.replace(indentation, ''));
        } catch {
          table.broken = true;
        }
      } else table.broken = true;
    } else if ((tag === 'td' || tag === 'th') && !slash && row) {
      current.cell = { text: '', attributes, start: token.index, end: 0 };
      current.cellTag = tag;
      current.cellHasBlock = false;
      row.push(current.cell);
    } else if (tag === 'tr' && !slash && !row) {
      current.row = [];
      table.rows.push(current.row);
    } else if (tag === 'tr' && slash && row) {
      current.row = undefined;
    } else if (tag && tableGroups.has(tag) && !row && (slash ? group === tag : !group)) {
      current.group = slash ? undefined : tag;
    } else if (raw.trim()) table.broken = true;
  }
  for (const { table } of stack) table.broken = true;
  if (broken) for (const table of found) table.broken = true;
  return found;
}

export function tableMarkers(html: string) {
  // This also protects oversized notes from generic mutation when the marker is present.
  return tables(html).map(({ rows }) => rows[0]?.[0]?.text);
}

function tableFor(html: string, marker: string, issues: MetricIssue[]) {
  if (size(html) > METRICS_BYTES) {
    issues.push({ code: 'too-large' });
    return undefined;
  }
  const found = tables(html);
  const marked = found.filter((table) => table.rows[0]?.[0]?.text === marker);
  if (!marked.length) issues.push({ code: 'missing-table' });
  else if (found.length !== 1) issues.push({ code: 'multiple-tables' });
  else if (marked[0]!.broken) issues.push({ code: 'table-shape' });
  else return marked[0];
}

function spans(cell: Cell) {
  const attributes = [...cell.attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)];
  return attributes
    .filter(([, name]) => /^(colspan|rowspan)$/i.test(name!))
    .map(([, name, a, b, c]) => [name!.toLowerCase(), a ?? b ?? c]);
}

export function parseMetrics(html: string): { table?: MetricTable; issues: MetricIssue[] } {
  const issues: MetricIssue[] = [];
  const parsed = tableFor(html, METRICS_MARKER, issues);
  if (!parsed) return { issues };
  const header = parsed.rows[0]!;
  const ids = header.slice(1).map((cell) => cell.text);
  if (
    !ids.length ||
    ids.length > METRICS_RESULTS ||
    parsed.rows.length > METRICS_FIELDS + 1 ||
    parsed.rows.some(
      (row) =>
        row.length !== header.length ||
        row.some((cell) => spans(cell).some(([, value]) => value !== '1') || !cellText(cell.text)),
    )
  )
    return { issues: [{ code: 'table-shape' }] };
  const rows = parsed.rows.slice(1).map((row) => row.map((cell) => cell.text));
  const seenIDs = new Set<string>();
  for (const result of ids) {
    if (!label(result)) issues.push({ code: 'invalid-result-id' });
    else if (seenIDs.has(result)) issues.push({ code: 'duplicate-result-id', result });
    seenIDs.add(result);
  }
  const names = new Map<string, Set<number>>();
  const labels = new Set<string>();
  const statusesByResult = rows.find(([field]) => field === 'status')?.slice(1);
  for (const [field, ...values] of rows as [string, ...string[]][]) {
    const [name, unit] = splitLabel(field);
    const used = names.get(name) ?? new Set<number>();
    if (!fieldName(name) || (unit && (!label(unit) || /[()]/.test(unit))) || (implicit(name) && unit))
      issues.push({ code: 'invalid-field' });
    else if (labels.has(field) || values.some((value, index) => value && used.has(index)))
      issues.push({ code: 'duplicate-field', field: name });
    labels.add(field);
    values.forEach((value, index) => {
      if (value) used.add(index);
    });
    names.set(name, used);
    if (implicit(name))
      values.forEach((value, index) => {
        if (name !== 'status' && statusesByResult?.[index] === 'rejected') return;
        if (!value.trim() || (name === 'status' && !statuses.includes(value))) {
          const result = ids[index]!;
          issues.push({
            code: value.trim() ? 'invalid-value' : 'missing-required',
            field: name,
            ...(label(result) ? { result } : {}),
          });
        }
      });
  }
  for (const field of requiredFields)
    if (
      !names.has(field) &&
      (field === 'status' || !statusesByResult?.every((status) => status === 'rejected'))
    )
      issues.push({ code: 'missing-required', field });
  return {
    ...(issues.length
      ? {}
      : {
          table: {
            ids,
            rows,
            cellHTML: parsed.rows.map((row) => row.map(({ start, end }) => html.slice(start, end))),
            start: parsed.start,
            end: parsed.end,
          },
        }),
    issues,
  };
}

const definitionHeader = ['name', 'unit', 'type', 'allowed values', 'required', 'description'];
export function parseDefinitions(html: string): { definitions: MetricDefinition[]; issues: MetricIssue[] } {
  const issues: MetricIssue[] = [];
  const parsed = tableFor(html, DEFINITIONS_MARKER, issues);
  if (!parsed) return { definitions: [], issues };
  const [marker, ...rows] = parsed.rows;
  const markerSpans = spans(marker![0]!);
  if (
    (marker!.length !== 1 && marker!.length !== 6) ||
    marker!.slice(1).some((cell) => cell.text || spans(cell).length) ||
    markerSpans.some(
      ([name, value]) => value !== '1' && !(marker!.length === 1 && name === 'colspan' && value === '6'),
    ) ||
    rows.length > METRICS_FIELDS - requiredFields.length + 1 ||
    rows.some(
      (row) =>
        row.length !== 6 ||
        row.some((cell) => spans(cell).some(([, value]) => value !== '1') || !cellText(cell.text)),
    )
  )
    return { definitions: [], issues: [{ code: 'table-shape' }] };
  if (rows[0]?.every((cell, i) => cell.text === definitionHeader[i])) rows.shift();
  const seen = new Set<string>();
  const definitions: MetricDefinition[] = [];
  for (const row of rows) {
    const [name, unit, type, values, required, description] = row.map((cell) => cell.text) as [
      string,
      string,
      MetricDefinition['type'],
      string,
      string,
      string,
    ];
    const allowed = type === 'enum' ? values.split('|').map((value) => value.trim()) : [];
    if (
      !fieldName(name) ||
      implicit(name) ||
      seen.has(name) ||
      (unit && (!label(unit) || /[()]/.test(unit))) ||
      !metricTypes.includes(type) ||
      (required !== 'yes' && required !== 'no') ||
      (type === 'enum'
        ? allowed.some((value) => !value) || new Set(allowed).size !== allowed.length
        : values !== '')
    )
      issues.push({ code: 'invalid-definition', ...(fieldName(name) ? { field: name } : {}) });
    else definitions.push({ name, unit, type, allowed, required: required === 'yes', description });
    seen.add(name);
  }
  return { definitions: issues.length ? [] : definitions, issues };
}

function splitLabel(field: string): [string, string] {
  const parts = /^(.+) \(([^()]+)\)$/.exec(field);
  return parts ? [parts[1]!, parts[2]!] : [field, ''];
}

function validateResults(
  results: MetricResult[],
  definitions: MetricDefinition[],
  units?: ReadonlyMap<string, string>[],
) {
  const issues: MetricIssue[] = [];
  const seen = new Set<string>();
  const fields = new Map(definitions.map((field) => [field.name, field]));
  const typed = results.map(({ id, fields: raw }, index) => {
    if (seen.has(id)) issues.push({ code: 'duplicate-result-id', result: id });
    seen.add(id);
    const values: [string, MetricValue][] = [];
    for (const [field, value] of Object.entries(raw)) {
      const definition = fields.get(field);
      const issue = (code: MetricIssue['code']) => issues.push({ code, field, result: id });
      if (!definition && !implicit(field)) {
        issue('unknown-field');
        continue;
      }
      if (units && definition && definition.unit !== units[index]!.get(field)) {
        issues.push({ code: 'wrong-unit', field });
        continue;
      }
      if (value === '' || value === null) {
        values.push([field, null]);
        continue;
      }
      let typed: MetricValue = value;
      if (definition?.type === 'number') {
        if (typeof value === 'string') {
          const decimal = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e[+-]?\d+)?$/i.exec(value.trim());
          if (decimal) {
            const number = Number(value);
            if (number !== 0 || !/[1-9]/.test(decimal[1]!)) typed = number;
          }
        }
        if (typeof typed !== 'number' || !Number.isFinite(typed)) {
          issue('invalid-value');
          continue;
        }
        if (Object.is(typed, -0)) typed = 0;
      } else if (
        typeof value !== 'string' ||
        (definition?.type === 'enum' && !definition.allowed.includes(value)) ||
        (field === 'status' && !statuses.includes(value))
      ) {
        issue('invalid-value');
        continue;
      }
      values.push([field, typed]);
    }
    for (const field of [
      ...requiredFields,
      ...definitions.filter((field) => field.required).map((field) => field.name),
    ]) {
      const value = raw[field];
      if (!Object.hasOwn(raw, field) || value === null || (typeof value === 'string' && !value.trim()))
        issues.push({ code: 'missing-required', field, result: id });
    }
    return { id, fields: Object.fromEntries(values) };
  });
  return { results: typed, issues };
}

export function validateProposedMetrics(results: MetricResult[], definitions: MetricDefinition[]) {
  const { issues } = validateResults(results, definitions);
  for (const { id, fields } of results) {
    if (fields.status !== 'unreviewed' && statuses.includes(fields.status as string))
      issues.push({ code: 'invalid-value', field: 'status', result: id });
  }
  if (!results.length) issues.push({ code: 'table-shape' });
  if (!issues.length) {
    const draft = proposedMetricGrid(results, definitions);
    if (draft.grid && size(renderMetrics(draft.grid)) > METRICS_BYTES) issues.push({ code: 'too-large' });
  }
  return issues;
}

export function readMetricResults(table: MetricTable, definitions?: MetricDefinition[]) {
  const statuses = table.rows.find(([field]) => field === 'status')!;
  const currentUnits = new Map(definitions?.map(({ name, unit }) => [name, unit]));
  const issues: MetricIssue[] = [];
  const results = table.ids.map((id, i) => {
    const check = definitions && statuses[i + 1] === 'unreviewed';
    const fields = new Map<string, MetricValue>();
    const units = new Map<string, string>();
    for (const [label, ...values] of table.rows) {
      const [name, unit] = splitLabel(label!);
      const value = values[i] || null;
      if (
        value === null &&
        (fields.has(name) || (check && !implicit(name) && currentUnits.get(name) !== unit))
      )
        continue;
      fields.set(name, value);
      units.set(name, unit);
    }
    const result = { id, fields: Object.fromEntries(fields) };
    if (!check) return result;
    const validated = validateResults([result], definitions, [units]);
    issues.push(...validated.issues);
    return validated.results[0]!;
  });
  return { results, issues };
}

export function metricGrid(table: MetricTable) {
  return [[METRICS_MARKER, ...table.ids], ...table.rows];
}

const escape = (value: string) =>
  value.replace(
    /[&<>"'\r\n\t]/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
        '\r': '&#13;',
        '\n': '<br>',
        '\t': '&#9;',
      })[character]!,
  );
type PreservedCells = (string | undefined)[][];
const renderCell = (cell: string, tag: string) => '<' + tag + '><p>' + escape(cell) + '</p></' + tag + '>';

function protectedColumns(table?: MetricTable) {
  const status = table?.rows.find(([field]) => field === 'status');
  return new Map(table?.ids.flatMap((id, i) => (status?.[i + 1] !== 'unreviewed' ? [[id, i + 1]] : [])));
}

export function protectedMetricCells(grid: string[][], prior?: MetricTable): PreservedCells | undefined {
  if (!prior) return undefined;
  const columns = protectedColumns(prior);
  if (!columns.size) return undefined;
  const originalRows = new Map(prior.rows.map(([field], i) => [field, prior.cellHTML[i + 1]!]));
  const ids = grid[0]!.slice(1);
  return grid.map(([field], i) => {
    const row = i === 0 ? prior.cellHTML[0] : originalRows.get(field);
    return [
      undefined,
      ...ids.map((id) => {
        const column = columns.get(id);
        return column === undefined ? undefined : row?.[column];
      }),
    ];
  });
}

export function matchesMetricGrid(table: MetricTable, grid: string[][], preserved?: PreservedCells) {
  const actual = metricGrid(table);
  return (
    actual.length === grid.length &&
    grid.every(
      (row, i) =>
        actual[i]!.length === row.length &&
        row.every((value, j) => {
          const html = preserved?.[i]?.[j];
          return html === undefined ? actual[i]![j] === value : table.cellHTML[i]![j] === html;
        }),
    )
  );
}

export function renderMetrics(grid: string[][], preserved?: PreservedCells) {
  return (
    '<table><tbody>' +
    grid
      .map((row, index) => {
        const tag = index === 0 ? 'th' : 'td';
        return (
          '<tr>' +
          row.map((cell, column) => preserved?.[index]?.[column] ?? renderCell(cell, tag)).join('') +
          '</tr>'
        );
      })
      .join('') +
    '</tbody></table>'
  );
}

export function proposedMetricGrid(
  proposed: MetricResult[],
  definitions: MetricDefinition[],
  prior?: MetricTable,
): { grid?: string[][]; issues: MetricIssue[] } {
  const reviewed = protectedColumns(prior);
  const old = prior && readMetricResults(prior);
  const protectedResults = new Map(
    old?.results.filter(({ id }) => reviewed.has(id)).map(({ id, fields }) => [id, fields]),
  );
  const seen = new Set<string>();
  const issues: MetricIssue[] = [];
  for (const { id, fields } of proposed) {
    const original = protectedResults.get(id);
    if (original) {
      if (seen.has(id)) issues.push({ code: 'duplicate-result-id', result: id });
      seen.add(id);
      const keys = new Set([...Object.keys(fields), ...Object.keys(original)]);
      if (
        [...keys].some(
          (name) => String(ownValue(fields, name) ?? '') !== String(ownValue(original, name) ?? ''),
        ) ||
        fields.status !== original.status
      )
        throw new BridgeError('FORBIDDEN');
    } else if (statuses.includes(fields.status as string) && fields.status !== 'unreviewed')
      throw new BridgeError('FORBIDDEN');
  }
  const input = validateResults(
    proposed.filter(({ id }) => !reviewed.has(id)),
    definitions,
  );
  issues.push(...input.issues);
  if (issues.length) return { issues };
  const offered = new Map(input.results.map((result) => [result.id, result.fields]));
  const ids = [
    ...new Set([
      ...(prior?.ids.filter((id) => reviewed.has(id) || offered.has(id)) ?? []),
      ...offered.keys(),
    ]),
  ];
  if (!ids.length) return { issues: [{ code: 'table-shape' }] };
  if (ids.length > METRICS_RESULTS) return { issues: [{ code: 'too-large' }] };
  const oldRows = new Map(prior?.rows.map(([field, ...values]) => [field!, values]));
  const fields = [...requiredFields.map((name) => ({ name, unit: '' })), ...definitions];
  const retained = new Set<string>();
  const rows = fields.flatMap(({ name, unit }) => {
    const label = fieldLabel(name, unit);
    if (
      !implicit(name) &&
      !oldRows.has(label) &&
      !input.results.some(({ fields }) => Object.hasOwn(fields, name))
    )
      return [];
    retained.add(label);
    return [
      [
        label,
        ...ids.map((id) => {
          const index = reviewed.get(id);
          return index === undefined
            ? String(ownValue(offered.get(id)!, name) ?? '')
            : (oldRows.get(label)?.[index - 1] ?? '');
        }),
      ],
    ];
  });
  for (const [i, [label, ...values]] of (prior?.rows ?? []).entries()) {
    if (
      !retained.has(label!) &&
      reviewed.size &&
      (!values.some(Boolean) ||
        [...reviewed.values()].some((column) => prior!.cellHTML[i + 1]![column] !== renderCell('', 'td')))
    )
      rows.push([label!, ...ids.map((id) => values[(reviewed.get(id) ?? 0) - 1] ?? '')]);
  }
  if (rows.length > METRICS_FIELDS) return { issues: [{ code: 'too-large' }] };
  return { grid: [[METRICS_MARKER, ...ids], ...rows], issues };
}

const ownValue = (fields: MetricResult['fields'], field: string) =>
  Object.hasOwn(fields, field) ? (fields[field] ?? null) : null;

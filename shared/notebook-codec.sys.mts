import { BridgeError } from './gateway-error.sys.mjs';
import { hasDisallowedControls } from './item-metadata.sys.mjs';

export const NOTEBOOK_WRITE = 'notebook.write';
export const NOTEBOOK_MY_NOTES = 'notebook.my-notes';
export const NOTEBOOK_MARKER = 'AI Notebook · v1';
export const PARAMETER_HEADER = 'Field';
export const DICTIONARY_MARKER = 'AI Notebook dictionary · v1';
export const NOTEBOOK_BYTES = 64 * 1024;
export const NOTEBOOK_RESULTS = 50;
export const NOTEBOOK_FIELDS = 64;
export const NOTEBOOK_DICTIONARY_FIELDS = 256;
export const NOTEBOOK_CELL = 8192;
export const NOTEBOOK_LABEL = 128;
export const requiredFields = [
  'categories',
  'source type',
  'source',
  'quote',
  'extracted by',
  'Basis',
] as const;
export const notebookStatuses = ['unreviewed', 'reviewed'] as const;
export type NotebookStatus = (typeof notebookStatuses)[number];
export const sourceTypes = ['pdf', 'web-full-text', 'abstract'] as const;
export const notebookMarkers = ['No applicable parameters', 'No source available'] as const;
export const sectionNames = ['Innovations', 'Breakthroughs', 'Limitations'] as const;
export const breakthroughKinds = ['claim', 'record', 'award'] as const;
const legacyStatuses = [...notebookStatuses, 'corrected', 'rejected'] as const;
export type SourceType = (typeof sourceTypes)[number];
export type NotebookMarker = (typeof notebookMarkers)[number];
export type Breakthrough = {
  kind: (typeof breakthroughKinds)[number];
  claim: string;
  quote: string;
  location: string;
  date?: string;
  url?: string;
};
export type NotebookBullets = {
  innovations?: string[];
  breakthroughs?: Breakthrough[];
  limitations?: string[];
};
export type NotebookDraft = {
  results: MetricResult[];
  sections: NotebookBullets;
  marker?: NotebookMarker;
  append?: true;
};
export type NotebookSections = {
  [K in keyof Required<NotebookBullets>]: {
    bullets: Required<NotebookBullets>[K];
  };
};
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
  'missing-dictionary',
  'conflicting-dictionary',
  'invalid-dictionary',
  'invalid-category',
  'invalid-marker',
  'invalid-sections',
  'conflicting-notes',
  'invalid-parent',
] as const;
export type MetricIssue = {
  code: (typeof metricIssueCodes)[number];
  field?: string;
  result?: string;
};
export type MetricValue = string | number | null;
export type MetricResult = { id: string; fields: Record<string, MetricValue> };
export type MetricReadResult = MetricResult & {
  numberCells?: Record<string, { text: string; baseValue: number }>;
};
export type MetricDefinition = {
  name: string;
  category: string;
  unit: string;
  type: (typeof metricTypes)[number];
  allowed: string[];
  description: string;
};
export type MetricTable = {
  ids: string[];
  rows: string[][];
  cellHTML: string[][];
  legacyStatus?: { rowIndex: number; range: Range; values: string[]; aliases: boolean[] };
  userStatus?: { html: string; appendAt: number; columns: number };
  start: number;
  end: number;
};
export type NotebookPreview = {
  before: string[][] | null;
  after: string[][] | null;
  beforeText: string[];
  afterText: string[];
};
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).length;
const reviewStatus = (text: string) => {
  const normalized = text.trim().toLowerCase();
  return ['ok', '✓', '√', '已审核'].includes(normalized) ? 'reviewed' : normalized;
};
export const metricLabel = (value: string) =>
  !!value && value === value.trim() && value.length <= NOTEBOOK_LABEL && !hasDisallowedControls(value);
const label = metricLabel;
const categoryLabel = (value: string) => label(value) && !value.includes('|');
export const metricCategories = (value: unknown) =>
  typeof value === 'string' && value ? value.split('|').map((part) => part.trim()) : [];
const fieldName = (value: string) => label(value) && !/[()]/.test(value) && value !== '__proto__';
const cellText = (value: string) =>
  value.length <= NOTEBOOK_CELL && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(value);
const fieldLabel = (name: string, unit: string) => (unit ? name + ' (' + unit + ')' : name);
const implicit = (name: string) => requiredFields.some((field) => field === name);

export const metricResultsInput = (value: unknown): MetricResult[] => metricResults(value, true);
export const metricResultsOutput = (value: unknown) => metricResults(value, false);

function metricResults(value: unknown, clientInput: boolean): MetricReadResult[] {
  if (!Array.isArray(value) || value.length > NOTEBOOK_RESULTS) throw new BridgeError('INVALID_INPUT');
  const results = value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new BridgeError('INVALID_INPUT');
    const { id, fields, numberCells } = entry as MetricReadResult;
    const hasNumberCells = !clientInput && Object.hasOwn(entry, 'numberCells');
    if (
      Object.keys(entry).length !== (hasNumberCells ? 3 : 2) ||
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
      entries.length > NOTEBOOK_FIELDS ||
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
    const result: MetricReadResult = { id, fields: Object.fromEntries(entries) };
    if (hasNumberCells) {
      if (!numberCells || typeof numberCells !== 'object' || Array.isArray(numberCells))
        throw new BridgeError('INVALID_INPUT');
      const cells = Object.entries(numberCells);
      if (!cells.length || cells.length > entries.length) throw new BridgeError('INVALID_INPUT');
      result.numberCells = Object.fromEntries(
        cells.map(([name, cell]) => {
          if (
            !Object.hasOwn(result.fields, name) ||
            !cell ||
            typeof cell !== 'object' ||
            Array.isArray(cell) ||
            Object.keys(cell).length !== 2 ||
            !Object.hasOwn(cell, 'text') ||
            !Object.hasOwn(cell, 'baseValue') ||
            typeof cell.text !== 'string' ||
            !cell.text.trim() ||
            !cellText(cell.text) ||
            !Number.isFinite(cell.baseValue) ||
            result.fields[name] !== cell.baseValue
          )
            throw new BridgeError('INVALID_INPUT');
          return [name, { text: cell.text, baseValue: cell.baseValue }];
        }),
      );
    }
    return result;
  });
  if (size(JSON.stringify(results)) > NOTEBOOK_BYTES) throw new BridgeError('RESULT_TOO_LARGE');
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
type HTMLTable = { start: number; end: number; rows: (Cell[] & Range)[]; broken: boolean };
const markup =
  /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?)([a-z][\w:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+|</gi;
const tableGroups = new Set(['tbody', 'thead', 'tfoot']);
const inline = new Set(['a', 'b', 'code', 'em', 'i', 's', 'span', 'strike', 'strong', 'sub', 'sup', 'u']);
const inert = new Set(['script', 'style', 'textarea', 'title', 'template']);
const unsupported = new Set(['xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']);
const indentation = /^[ \t]*[\r\n][ \t\r\n]*|[ \t\r\n]*[\r\n][ \t]*$/g;

function* htmlTokens(html: string) {
  const pattern = new RegExp(markup);
  let token;
  while ((token = pattern.exec(html))) {
    yield token;
    const name = token[2]?.toLowerCase();
    if (name && !token[1] && name !== 'template' && (inert.has(name) || unsupported.has(name))) {
      const end = new RegExp('</' + name + '\\s*>', 'gi');
      end.lastIndex = pattern.lastIndex;
      pattern.lastIndex = end.exec(html)?.index ?? html.length;
    }
  }
}

// Read the explicit Zotero table structure without HTML parser repair, retaining the source range.
function tables(html: string): HTMLTable[] {
  if (!/<table[\s>]/i.test(html)) return [];
  const found: HTMLTable[] = [];
  const stack: {
    table: HTMLTable;
    row?: Cell[] & Range;
    cell?: Cell;
    cellTag?: string;
    cellHasBlock?: boolean;
    spans: string[];
    group?: string;
  }[] = [];
  let skipped: string | undefined;
  let broken = false;
  for (const token of htmlTokens(html)) {
    const [raw, slash, name, attributes = ''] = token;
    const tag = name?.toLowerCase();
    const current = stack.at(-1);
    if (skipped) {
      if (slash && tag === skipped) skipped = undefined;
      continue;
    }
    if (raw.startsWith('<!--')) {
      if (raw.length < 7 || !raw.endsWith('-->')) broken = true;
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
      current.row = Object.assign([], { start: token.index, end: 0 });
      table.rows.push(current.row);
    } else if (tag === 'tr' && slash && row) {
      row.end = token.index + raw.length;
      current.row = undefined;
    } else if (tag && tableGroups.has(tag) && !row && (slash ? group === tag : !group)) {
      current.group = slash ? undefined : tag;
    } else if (raw.trim()) table.broken = true;
  }
  for (const { table } of stack) table.broken = true;
  if (broken) for (const table of found) table.broken = true;
  return found;
}

function tableFor(html: string, issues: MetricIssue[]) {
  if (size(html) > NOTEBOOK_BYTES) {
    issues.push({ code: 'too-large' });
    return undefined;
  }
  const found = tables(html);
  if (!found.length) issues.push({ code: 'missing-table' });
  else if (found.length !== 1) issues.push({ code: 'multiple-tables' });
  else if (found[0]!.broken) issues.push({ code: 'table-shape' });
  else return found[0];
}

function spans(cell: Cell) {
  const attributes = [...cell.attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)];
  return attributes
    .filter(([, name]) => /^(colspan|rowspan)$/i.test(name!))
    .map(([, name, a, b, c]) => [name!.toLowerCase(), a ?? b ?? c]);
}

function parseMetricTable(
  html: string,
  allowLegacy: boolean,
): { table?: MetricTable; issues: MetricIssue[] } {
  const issues: MetricIssue[] = [];
  const parsed = tableFor(html, issues);
  if (!parsed) return { issues };
  const header = parsed.rows[0] ?? [];
  const ids = header.slice(1).map((cell) => cell.text);
  if (
    header[0]?.text !== PARAMETER_HEADER ||
    !ids.length ||
    ids.length > NOTEBOOK_RESULTS ||
    parsed.rows.length > NOTEBOOK_FIELDS + 1 ||
    parsed.rows.some(
      (row) =>
        row.length !== header.length ||
        row.some((cell) => spans(cell).some(([, value]) => value !== '1') || !cellText(cell.text)),
    )
  )
    return { issues: [{ code: 'table-shape' }] };
  const rows = parsed.rows.slice(1).map((row) => row.map((cell) => cell.text));
  const statusIndex = rows.findIndex(([field]) => field === 'status') + 1;
  const rowIndex = allowLegacy ? statusIndex : 0;
  const userRow = statusIndex && !allowLegacy ? parsed.rows[statusIndex] : undefined;
  const rawStatuses = rowIndex ? rows[rowIndex - 1]!.slice(1) : [];
  const statuses = rawStatuses.map(reviewStatus);
  const legacyStatus = rowIndex
    ? {
        rowIndex,
        range: { start: parsed.rows[rowIndex]!.start, end: parsed.rows[rowIndex]!.end },
        values: statuses,
        aliases: rawStatuses.map((text, index) => text !== statuses[index]),
      }
    : undefined;
  const seenIDs = new Set<string>();
  for (const result of ids) {
    if (!label(result)) issues.push({ code: 'invalid-result-id' });
    else if (seenIDs.has(result)) issues.push({ code: 'duplicate-result-id', result });
    seenIDs.add(result);
  }
  const names = new Map<string, Set<number>>();
  const labels = new Set<string>();
  for (const [field, ...values] of rows as [string, ...string[]][]) {
    const [name, unit] = splitLabel(field);
    const used = names.get(name) ?? new Set<number>();
    if (
      !fieldName(name) ||
      name.toLowerCase() === PARAMETER_HEADER.toLowerCase() ||
      (unit && (!label(unit) || /[()]/.test(unit))) ||
      (implicit(name) && unit)
    )
      issues.push({ code: 'invalid-field' });
    else if (labels.has(field) || values.some((value, index) => value && used.has(index)))
      issues.push({ code: 'duplicate-field', field: name });
    labels.add(field);
    values.forEach((value, index) => {
      if (value) used.add(index);
    });
    names.set(name, used);
    if (implicit(name) || (legacyStatus && name === 'status'))
      values.forEach((value, index) => {
        // Migrated rejected results can still have the blank cells allowed by the old format.
        const missing =
          !value.trim() &&
          (name === 'status' || (legacyStatus && statuses[index] !== 'rejected' && name !== 'Basis'));
        if (
          missing ||
          (name === 'status' && !legacyStatuses.some((status) => status === statuses[index])) ||
          (name === 'source type' && value !== '' && !sourceTypes.includes(value as SourceType)) ||
          (name === 'categories' && value !== '' && !validCategories(value))
        ) {
          const result = ids[index]!;
          issues.push({
            code: value.trim() ? 'invalid-value' : 'missing-required',
            field: name,
            ...(label(result) ? { result } : {}),
          });
        }
      });
  }
  for (const field of requiredFields) if (!names.has(field)) issues.push({ code: 'missing-required', field });
  return {
    ...(issues.length
      ? {}
      : {
          table: {
            ids,
            rows: rows.filter((_, index) => index + 1 !== rowIndex),
            legacyStatus,
            userStatus: userRow && {
              html: html.slice(userRow.start, userRow.end),
              appendAt: userRow.at(-1)!.end - userRow.start,
              columns: header.length,
            },
            cellHTML: parsed.rows
              .filter((_, index) => !rowIndex || index !== rowIndex)
              .map((row) => row.map(({ start, end }) => html.slice(start, end))),
            start: parsed.start,
            end: parsed.end,
          },
        }),
    issues,
  };
}

const definitionHeader = ['name', 'category', 'unit', 'type', 'allowed values', 'description'];
export function parseDictionary(html: string): { definitions: MetricDefinition[]; issues: MetricIssue[] } {
  const issues: MetricIssue[] = [];
  if (!isDictionaryNote(html)) return { definitions: [], issues: [{ code: 'invalid-dictionary' }] };
  const parsed = tableFor(html, issues);
  if (!parsed) return { definitions: [], issues };
  const rows = [...parsed.rows];
  if (
    rows.some(
      (row) =>
        row.length !== 6 ||
        row.some((cell) => spans(cell).some(([, value]) => value !== '1') || !cellText(cell.text)),
    )
  )
    return { definitions: [], issues: [{ code: 'table-shape' }] };
  if (rows[0]?.every((cell, i) => cell.text === definitionHeader[i])) rows.shift();
  if (rows.length > NOTEBOOK_DICTIONARY_FIELDS) return { definitions: [], issues: [{ code: 'too-large' }] };
  const seen = new Set<string>();
  const definitions: MetricDefinition[] = [];
  for (const row of rows) {
    const [name, category, unit, type, values, description] = row.map((cell) => cell.text) as [
      string,
      string,
      string,
      MetricDefinition['type'],
      string,
      string,
    ];
    const allowed = type === 'enum' ? values.split('|').map((value) => value.trim()) : [];
    if (
      !fieldName(name) ||
      name.toLowerCase() === PARAMETER_HEADER.toLowerCase() ||
      ['status', ...requiredFields].some((field) => field.toLowerCase() === name.toLowerCase()) ||
      !categoryLabel(category) ||
      seen.has(name) ||
      (unit && (!label(unit) || /[()]/.test(unit))) ||
      !metricTypes.includes(type) ||
      (type === 'enum'
        ? allowed.some((value) => !value) || new Set(allowed).size !== allowed.length
        : values !== '')
    )
      issues.push({ code: 'invalid-definition', ...(fieldName(name) ? { field: name } : {}) });
    else definitions.push({ name, category, unit, type, allowed, description });
    seen.add(name);
  }
  return { definitions: issues.length ? [] : definitions, issues };
}

function splitLabel(field: string): [string, string] {
  const parts = /^(.+) \(([^()]+)\)$/.exec(field);
  return parts ? [parts[1]!, parts[2]!] : [field, ''];
}

function validCategories(value: string) {
  const categories = metricCategories(value);
  return (
    categories.length > 0 && categories.every(categoryLabel) && new Set(categories).size === categories.length
  );
}

const decimalNumber = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:[eE]([+-]?\d+))?$/;
const prefixedUnits = new Set(['s', 'J', 'W', 'Hz', 'm']);
const prefixPowers = new Map([
  ['f', -15],
  ['p', -12],
  ['n', -9],
  ['µ', -6],
  ['μ', -6],
  ['u', -6],
  ['m', -3],
  ['k', 3],
  ['M', 6],
  ['G', 9],
]);

function numberCell(value: string | number, unit: string): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value || 0 : undefined;
  const written = value.trim();
  let decimal = decimalNumber.exec(written);
  let power = 0;
  if (!decimal && unit && written.endsWith(unit)) {
    const stem = written.slice(0, -unit.length);
    const prefix = prefixedUnits.has(unit) ? prefixPowers.get(stem.slice(-1)) : undefined;
    power = prefix ?? 0;
    decimal = decimalNumber.exec((prefix === undefined ? stem : stem.slice(0, -1)).replace(/[ \u00a0]$/, ''));
  }
  if (!decimal) return undefined;
  const [, significand, exponent] = decimal;
  if (!/[1-9]/.test(significand!)) return 0;
  // Combine exponents before converting so only the final base-unit value has to fit in a number.
  const base = Number(significand + 'e' + (Number(exponent ?? 0) + power));
  return Number.isFinite(base) && base !== 0 ? base : undefined;
}

function validateResults(
  results: MetricResult[],
  definitions: MetricDefinition[],
  units?: ReadonlyMap<string, string>[],
) {
  const issues: MetricIssue[] = [];
  const seen = new Set<string>();
  const fields = new Map(definitions.map((field) => [field.name, field]));
  const knownCategories = new Set(definitions.map(({ category }) => category));
  const typed = results.map(({ id, fields: raw }, index) => {
    if (seen.has(id)) issues.push({ code: 'duplicate-result-id', result: id });
    seen.add(id);
    const categories = metricCategories(raw.categories);
    if (
      typeof raw.categories === 'string' &&
      (!validCategories(raw.categories) || categories.some((category) => !knownCategories.has(category)))
    )
      issues.push({ code: 'invalid-category', field: 'categories', result: id });
    const values: [string, MetricValue][] = [];
    const numberCells: [string, { text: string; baseValue: number }][] = [];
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
      if (definition && !categories.includes(definition.category)) {
        issue('invalid-category');
        continue;
      }
      let typed: MetricValue = value;
      if (definition?.type === 'number') {
        const baseValue = numberCell(value, definition.unit);
        if (baseValue === undefined) {
          issue('invalid-value');
          continue;
        }
        typed = baseValue;
        numberCells.push([field, { text: String(value), baseValue }]);
      } else if (
        typeof value !== 'string' ||
        (definition?.type === 'enum' && !definition.allowed.includes(value)) ||
        (field === 'source type' && !sourceTypes.includes(value as SourceType))
      ) {
        issue('invalid-value');
        continue;
      }
      values.push([field, typed]);
    }
    for (const field of requiredFields) {
      const value = raw[field];
      if (!Object.hasOwn(raw, field) || (field !== 'Basis' && (value === null || value === '')))
        issues.push({ code: 'missing-required', field, result: id });
    }
    return {
      id,
      fields: Object.fromEntries(values),
      ...(numberCells.length ? { numberCells: Object.fromEntries(numberCells) } : {}),
    };
  });
  return { results: typed, issues };
}

export function readMetricResults(
  table: Pick<MetricTable, 'ids' | 'rows' | 'legacyStatus'>,
  definitions?: MetricDefinition[],
  status: NotebookStatus = 'unreviewed',
) {
  const currentDefinitions = new Map(definitions?.map((definition) => [definition.name, definition]));
  const issues: MetricIssue[] = [];
  const results = table.ids.map((id, i) => {
    const pending = (table.legacyStatus?.values[i] ?? status) === 'unreviewed';
    const fields = new Map<string, MetricValue>();
    const units = new Map<string, string>();
    for (const [label, ...values] of table.rows) {
      if (label === 'status') continue;
      const [name, unit] = splitLabel(label!);
      const value = values[i] || null;
      if (
        value === null &&
        (fields.has(name) ||
          (pending && definitions && !implicit(name) && currentDefinitions.get(name)?.unit !== unit))
      )
        continue;
      fields.set(name, value);
      units.set(name, unit);
    }
    const result: MetricReadResult = { id, fields: Object.fromEntries(fields) };
    if (!definitions) return result;
    const validated = validateResults([result], definitions, [units]);
    const typed = validated.results[0]!;
    if (pending) {
      issues.push(...validated.issues);
      return typed;
    }
    issues.push(
      ...validated.issues.filter(
        ({ code, field }) => code === 'invalid-value' && currentDefinitions.get(field!)?.type === 'number',
      ),
    );
    return { ...typed, fields: { ...result.fields, ...typed.fields } };
  });
  return { results, issues };
}

export function metricGrid(table: MetricTable) {
  return [[PARAMETER_HEADER, ...table.ids], ...table.rows];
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

export type NotebookProtection = { hash(text: string): string; parts: ReadonlySet<string> };

const resultFingerprint = (id: string, hash: NotebookProtection['hash']) =>
  hash(JSON.stringify(['result', id]));

function protectedColumns(note?: NotebookNote, protection?: NotebookProtection) {
  const table = note?.table;
  return new Map(
    table?.ids.flatMap((id, i) =>
      note?.status === 'reviewed' ||
      (table.legacyStatus?.values[i] ?? 'unreviewed') !== 'unreviewed' ||
      protection?.parts.has(resultFingerprint(id, protection.hash))
        ? [[id, i + 1]]
        : [],
    ),
  );
}

function preservedCells(grid: string[][], prior?: MetricTable): PreservedCells | undefined {
  if (!prior) return undefined;
  const originalRows = new Map(metricGrid(prior).map((row, i) => [row[0]!, i]));
  const originalColumns = new Map(prior.ids.map((id, i) => [id, i + 1]));
  const columns = [0, ...grid[0]!.slice(1).map((id) => originalColumns.get(id))];
  const oldGrid = metricGrid(prior);
  return grid.map((row) => {
    const oldRow = originalRows.get(row[0]!);
    return columns.map((column, j) =>
      oldRow !== undefined && column !== undefined && oldGrid[oldRow]![column] === row[j]
        ? prior.cellHTML[oldRow]![column]
        : undefined,
    );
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

export function renderNotebook(
  grid: string[][],
  preserved?: PreservedCells,
  userStatus?: MetricTable['userStatus'],
) {
  return (
    '<table><tbody>' +
    grid
      .map((row, index) => {
        if (row[0] === 'status' && userStatus) {
          const { html, appendAt, columns } = userStatus;
          return (
            html.slice(0, appendAt) +
            row
              .slice(columns)
              .map((cell) => renderCell(cell, 'td'))
              .join('') +
            html.slice(appendAt)
          );
        }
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

function proposedMetricGrid(
  proposed: MetricResult[],
  definitions: MetricDefinition[],
  prior?: MetricTable,
  append = false,
  reviewed = new Map<string, number>(),
): { grid?: string[][]; issues: MetricIssue[] } {
  if (proposed.some(({ id }) => reviewed.has(id))) throw new BridgeError('FORBIDDEN');
  const { issues } = validateResults(proposed, definitions);
  if (issues.length) return { issues };
  const offered = new Map(proposed.map((result) => [result.id, result.fields]));
  const retainedColumns = new Map(reviewed);
  if (append && prior) {
    if (prior.ids.some((id) => offered.has(id))) throw new BridgeError('INVALID_INPUT');
    prior.ids.forEach((id, i) => retainedColumns.set(id, i + 1));
  }
  if (prior?.userStatus)
    prior.ids.forEach((id, i) => {
      if (!offered.has(id)) retainedColumns.set(id, i + 1);
    });
  const ids = [
    ...new Set([
      ...(prior?.ids.filter((id) => retainedColumns.has(id) || offered.has(id)) ?? []),
      ...offered.keys(),
    ]),
  ];
  if (!ids.length) return { issues: [{ code: 'table-shape' }] };
  if (ids.length > NOTEBOOK_RESULTS) return { issues: [{ code: 'too-large' }] };
  const oldRows = new Map(prior?.rows.map(([field, ...values]) => [field!, values]));
  const fields = [...requiredFields.map((name) => ({ name, unit: '' })), ...definitions];
  const retained = new Set<string>();
  const rows = fields.flatMap(({ name, unit }) => {
    const label = fieldLabel(name, unit);
    if (
      !requiredFields.some((field) => field === name) &&
      !oldRows.has(label) &&
      !proposed.some(({ fields }) => Object.hasOwn(fields, name))
    )
      return [];
    retained.add(label);
    return [
      [
        label,
        ...ids.map((id) => {
          const index = retainedColumns.get(id);
          return index === undefined
            ? String(ownValue(offered.get(id)!, name) ?? '')
            : (oldRows.get(label)?.[index - 1] ?? '');
        }),
      ],
    ];
  });
  for (const [label, ...values] of prior?.rows ?? []) {
    if (label === 'status' && prior?.userStatus) {
      rows.push([label, ...values, ...ids.slice(prior.ids.length).map(() => '')]);
      continue;
    }
    if (!retained.has(label!) && retainedColumns.size)
      rows.push([label!, ...ids.map((id) => values[(retainedColumns.get(id) ?? 0) - 1] ?? '')]);
  }
  if (rows.length > NOTEBOOK_FIELDS) return { issues: [{ code: 'too-large' }] };
  return { grid: [[PARAMETER_HEADER, ...ids], ...rows], issues };
}

const ownValue = (fields: MetricResult['fields'], field: string) =>
  Object.hasOwn(fields, field) ? (fields[field] ?? null) : null;

const sectionKeys = ['innovations', 'breakthroughs', 'limitations'] as const;
const headings = ['Key Parameters', ...sectionNames, 'My notes'];
export const NOTEBOOK_BULLETS = 50;
const breakthroughLabels = ["Authors' claim", 'Quote', 'Location', 'Record date', 'External source'];
const draftText = (value: unknown): value is string =>
  typeof value === 'string' && !!value && cellText(value) && value === value.trim() && !/[\t\r]/.test(value);

function breakthrough(value: unknown, validText: (value: unknown) => value is string): Breakthrough {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BridgeError('INVALID_INPUT');
  const { kind, claim, quote, location, date, url } = value as Breakthrough;
  if (
    Object.keys(value).some((key) => !['kind', 'claim', 'quote', 'location', 'date', 'url'].includes(key)) ||
    !breakthroughKinds.includes(kind) ||
    !validText(claim) ||
    !validText(quote) ||
    !validText(location) ||
    (kind === 'record' && date === undefined) ||
    (kind === 'award' && url === undefined)
  )
    throw new BridgeError('INVALID_INPUT');
  if (
    date !== undefined &&
    (typeof date !== 'string' ||
      !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, date.length) !== date)
  )
    throw new BridgeError('INVALID_INPUT');
  if (url !== undefined) {
    if (!draftText(url) || !/^https?:\/\/[^\s]+$/i.test(url)) throw new BridgeError('INVALID_INPUT');
    const parsed = new URL(url);
    if (parsed.username || parsed.password) throw new BridgeError('INVALID_INPUT');
  }
  return {
    kind,
    claim,
    quote,
    location,
    ...(date === undefined ? {} : { date }),
    ...(url === undefined ? {} : { url }),
  };
}

export function notebookBulletsInput(value: unknown, client = true): NotebookBullets {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BridgeError('INVALID_INPUT');
  const validText = client
    ? draftText
    : (value: unknown): value is string => typeof value === 'string' && !!value.trim() && cellText(value);
  const sections: NotebookBullets = {};
  for (const [key, entries] of Object.entries(value)) {
    if (!Array.isArray(entries) || entries.length > NOTEBOOK_BULLETS) throw new BridgeError('INVALID_INPUT');
    if (key === 'breakthroughs') {
      try {
        sections[key] = entries.map((entry) => breakthrough(entry, validText));
      } catch {
        throw new BridgeError('INVALID_INPUT');
      }
    } else if ((key === 'innovations' || key === 'limitations') && entries.every(validText)) {
      sections[key] = entries;
    } else throw new BridgeError('INVALID_INPUT');
  }
  if (size(JSON.stringify(sections)) > NOTEBOOK_BYTES) throw new BridgeError('RESULT_TOO_LARGE');
  return sections;
}

type Range = { start: number; end: number };
type Block = Range & { tag: string; openEnd: number; closeStart: number };
type SectionPart = {
  heading: Block;
  legacyStatus?: Block;
  reviewed: boolean;
  hasEarlierList: boolean;
  list?: Block;
  bullets: { item: Block; owned: Block[]; hasExtra: boolean }[];
  hasUserContent: boolean;
};
type ReviewLine = { text: string; status?: NotebookStatus; end: number; ranges: Range[]; remove: Range[] };
type NotebookNote = {
  table?: MetricTable;
  status: NotebookStatus;
  reviewLine?: ReviewLine;
  topReviewLine?: ReviewLine;
  marker: NotebookMarker | null;
  parameters: string;
  parameterContent?: Range;
  sections: NotebookSections;
  sectionHTML: string[];
  sectionParts: SectionPart[];
  myNotes: string;
  hasUserContent: boolean;
  prefix: string;
  parameterHeading: string;
  suffix: string;
};

function inlineText(html: string) {
  let text = '';
  const open: string[] = [];
  for (const [raw, slash, name] of htmlTokens(html)) {
    const tag = name?.toLowerCase();
    if (!tag && raw !== '<' && !raw.startsWith('<!--')) text += decode(raw);
    else if (tag === 'br' && !slash) text += '\n';
    else if (tag && inline.has(tag)) {
      if (!slash) open.push(tag);
      else if (open.pop() !== tag) throw new Error('invalid inline HTML');
    } else throw new Error('invalid inline HTML');
  }
  if (open.length) throw new Error('invalid inline HTML');
  return text === '\n' ? '' : text;
}

const voidTags = new Set([
  'area',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'wbr',
]);

// Read only direct children. Keep offsets in the original HTML for all edits.
function blocks(html: string, body: Range = { start: 0, end: html.length }): Block[] {
  const children: Block[] = [];
  const open: Block[] = [];
  for (const { 0: raw, 1: slash, 2: name, index } of htmlTokens(html.slice(body.start, body.end))) {
    if (!name) continue;
    const tag = name.toLowerCase();
    const start = body.start + index;
    const end = start + raw.length;
    if (!slash) {
      const block = { tag, start, end, openEnd: end, closeStart: end };
      if (voidTags.has(tag)) {
        if (!open.length) children.push(block);
      } else open.push(block);
    } else {
      const match = open.findLastIndex((block) => block.tag === tag);
      if (match === -1) continue;
      const block = open[match]!;
      open.length = match;
      if (!open.length) children.push({ ...block, end, closeStart: start });
    }
  }
  return children;
}

const contents = ({ openEnd, closeStart }: Block) => ({ start: openEnd, end: closeStart });
const slice = (html: string, { start, end }: Range) => html.slice(start, end);
const noteWrapper =
  /^\s*<div\b(?=(?:[^<>"']|"[^"]*"|'[^']*')*\sdata-schema-version\s*=\s*(?:"\d+"|'\d+'|\d+(?=[\s>])))(?:[^<>"']|"[^"]*"|'[^']*')*>/i;
const lineBlock = /^(?:p|h[1-6])$/;
function blockText(html: string, block: Block) {
  try {
    return inlineText(slice(html, contents(block)));
  } catch {
    return '';
  }
}

function statusText(text: string) {
  return /^Status:[^\S\r\n]*(.*)$/i.exec(text.trim())?.[1];
}

function readReviewLine(html: string, block: Block, line: number): ReviewLine | undefined {
  if (!blockText(html, block)) return;
  const ranges: Range[] = [];
  const breaks: Range[] = [];
  let text = '';
  for (const { 0: raw, 1: slash, 2: name, index } of htmlTokens(slice(html, contents(block)))) {
    const range = { start: block.openEnd + index, end: block.openEnd + index + raw.length };
    if (!slash && name?.toLowerCase() === 'br') breaks.push(range);
    else if (!name && !raw.startsWith('<!--') && breaks.length === line) {
      text += decode(raw);
      ranges.push(range);
    }
  }
  const value = statusText(text);
  if (value === undefined) return;
  const status = reviewStatus(value);
  return {
    text,
    status: status === 'reviewed' || status === 'unreviewed' ? status : undefined,
    end: block.end,
    ranges: breaks.length ? ranges : [contents(block)],
    remove: breaks.length ? [...ranges, breaks[Math.max(0, line - 1)]!] : [block],
  };
}

function followingReviewLine(html: string, start: number, next?: Block) {
  if (
    next &&
    lineBlock.test(next.tag) &&
    !html
      .slice(start, next.start)
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim()
  )
    return readReviewLine(html, next, 0);
}

function firstLine(html: string) {
  const content = html.replace(noteWrapper, '').trimStart();
  const block = /^<(p|h[1-6])(?:\s[^<>]*)?>([\s\S]*?)<\/\1\s*>/i.exec(content);
  try {
    return block ? inlineText(block[2]!).split('\n')[0]?.trim() : undefined;
  } catch {
    return undefined;
  }
}

export const isNotebookNote = (html: string) => firstLine(html) === NOTEBOOK_MARKER;
export const isDictionaryNote = (html: string) => firstLine(html) === DICTIONARY_MARKER;

function spliceRanges(html: string, edits: { range: Range; html: string }[]) {
  let end = 0;
  let result = '';
  for (const edit of edits.sort((a, b) => a.range.start - b.range.start)) {
    result += html.slice(end, edit.range.start) + edit.html;
    end = edit.range.end;
  }
  return result + html.slice(end);
}

const withoutRanges = (html: string, ranges: Range[]) =>
  spliceRanges(
    html,
    ranges.map((range) => ({ range, html: '' })),
  );
const hasContent = (html: string) =>
  !!html.replace(/<p(?:\s[^<>]*)?>\s*(?:<br\s*\/?>)?\s*<\/p>/gi, '').trim();

function parseBullet(html: string, item: Block, key: (typeof sectionKeys)[number]) {
  const paragraphs = blocks(html, contents(item)).filter(({ tag }) => tag === 'p');
  const first = paragraphs[0];
  if (!first) return;
  const text = blockText(html, first);
  if (key !== 'breakthroughs')
    return text.trim() && cellText(text) ? { bullet: text, owned: [first] } : undefined;

  const owned = [first];
  const fields = new Map<string, string>();
  for (const paragraph of paragraphs.slice(1)) {
    const line = blockText(html, paragraph);
    const label = breakthroughLabels.find((label) => line.startsWith(label + ': '));
    if (!label || fields.has(label)) continue;
    fields.set(label, line.slice(label.length + 2));
    owned.push(paragraph);
  }
  try {
    const date = fields.get('Record date');
    const url = fields.get('External source');
    const bullet = breakthrough(
      {
        kind: text,
        claim: fields.get(breakthroughLabels[0]!),
        quote: fields.get('Quote'),
        location: fields.get('Location'),
        ...(date === undefined ? {} : { date }),
        ...(url === undefined ? {} : { url }),
      },
      (value): value is string => typeof value === 'string' && !!value.trim() && cellText(value),
    );
    return { bullet, owned };
  } catch {
    // Free-form list items are user content.
    return;
  }
}

function parseSection(html: string, key: (typeof sectionKeys)[number], legacy: boolean) {
  const [heading, ...children] = blocks(html);
  let legacyStatus: Block | undefined;
  let status: NotebookStatus | undefined;
  let reviewed = false;
  if (legacy) {
    for (const block of children) {
      const value = legacySectionStatus(html, block);
      if (!value) continue;
      legacyStatus ??= block;
      status ??= value;
      reviewed ||= value === 'reviewed';
    }
  }
  const lists = children.filter(({ tag }) => tag === 'ul');
  const managedLists = lists.filter(({ start }) => start >= (legacyStatus?.end ?? 0));
  const bullets: (string | Breakthrough)[] = [];
  const parts: SectionPart = {
    heading: heading!,
    legacyStatus,
    reviewed,
    hasEarlierList: lists.length !== managedLists.length,
    list: managedLists.at(-1),
    bullets: [],
    hasUserContent: hasContent(
      withoutRanges(html, [heading!, ...(legacyStatus ? [legacyStatus] : []), ...managedLists]),
    ),
  };
  for (const list of managedLists) {
    const managed: Range[] = [];
    for (const item of blocks(html, contents(list))) {
      if (item.tag !== 'li' || bullets.length >= NOTEBOOK_BULLETS) continue;
      const parsed = parseBullet(html, item, key);
      if (!parsed) continue;
      const hasExtra =
        parsed.owned.some(({ start }, i) =>
          html.slice(i ? parsed.owned[i - 1]!.end : item.openEnd, start).trim(),
        ) || !!html.slice(parsed.owned.at(-1)!.end, item.closeStart).trim();
      if (hasExtra) parts.hasUserContent = true;
      managed.push(item);
      bullets.push(parsed.bullet);
      parts.bullets.push({ item, owned: parsed.owned, hasExtra });
    }
    parts.hasUserContent ||= !!withoutRanges(html, [
      { start: 0, end: list.openEnd },
      ...managed,
      { start: list.closeStart, end: html.length },
    ]).trim();
  }
  return { section: { bullets }, parts, status };
}

function legacySectionStatus(html: string, block: Block): NotebookStatus | undefined {
  if (block.tag !== 'p') return;
  const value = reviewStatus(statusText(blockText(html, block)) ?? '');
  return value === 'unreviewed' || value === 'reviewed' ? value : undefined;
}

export function parseNotebook(html: string): { note?: NotebookNote; issues: MetricIssue[] } {
  if (size(html) > NOTEBOOK_BYTES) return { issues: [{ code: 'too-large' }] };
  if (!isNotebookNote(html)) return { issues: [{ code: 'invalid-sections' }] };
  const wrapper = noteWrapper.exec(html);
  const suffix = (wrapper && /<\/div>\s*$/i.exec(html)?.[0]) || '';
  const end = html.length - suffix.length;
  const children = blocks(html, { start: wrapper?.[0].length ?? 0, end });
  const ranges = [];
  let markers = 0;
  for (const block of children) {
    if (!lineBlock.test(block.tag)) continue;
    const text = blockText(html, block);
    markers += text.split('\n').filter((line) => line.trim() === NOTEBOOK_MARKER).length;
    if (block.tag === 'h2' && headings.includes(text.trim())) ranges.push({ ...block, title: text.trim() });
  }
  if (
    markers !== 1 ||
    ranges.length !== headings.length ||
    ranges.some(({ title }, index) => title !== headings[index])
  )
    return { issues: [{ code: 'invalid-sections' }] };
  const [notebook, ...rest] = ranges;
  const [identifier, second] = children;
  const myNotes = rest.at(-1)!;
  const prefix = html.slice(0, notebook!.start);
  const parameters = html.slice(notebook!.end, rest[0]!.start);
  const parameterBlocks = blocks(parameters);
  const statusLine = followingReviewLine(parameters, 0, parameterBlocks[0]);
  const topStatusLine =
    !statusLine &&
    (readReviewLine(html, identifier!, 1) ??
      (second && second.start < notebook!.start
        ? followingReviewLine(html, identifier!.end, second)
        : undefined));
  const reviewLine = statusLine?.status ? statusLine : undefined;
  const topReviewLine = topStatusLine && topStatusLine.status ? topStatusLine : undefined;
  const hasStatusLine = !!(statusLine || topStatusLine);
  const sectionHTML = rest
    .slice(0, -1)
    .map((range, index) => html.slice(range.start, rest[index + 1]!.start));
  let table: MetricTable | undefined;
  let marker: NotebookMarker | null = null;
  let parameterContent: Range | undefined;
  if (/<table[\s>]/i.test(parameters)) {
    const parsed = parseMetricTable(parameters, !hasStatusLine);
    if (!parsed.table) return { issues: parsed.issues };
    table = parameterContent = parsed.table;
  } else {
    for (const block of parameterBlocks) {
      if (block.tag !== 'p') continue;
      const text = blockText(parameters, block).trim();
      const match = notebookMarkers.find((value) => value === text);
      if (!match) continue;
      if (marker) return { issues: [{ code: 'invalid-marker' }] };
      marker = match;
      parameterContent = block;
    }
  }
  // A single-status layout leaves matching paragraphs in the other sections as user text.
  const legacyShape =
    !hasStatusLine &&
    (table?.legacyStatus ||
      rest.slice(0, -1).some((heading) => {
        const next = children.find(({ start }) => start >= heading.end);
        return next && !html.slice(heading.end, next.start).trim() && legacySectionStatus(html, next);
      }));
  const parsedSections = sectionKeys.map((key, index) =>
    parseSection(sectionHTML[index]!, key, !!legacyShape),
  );
  const sections = Object.fromEntries(
    sectionKeys.map((key, i) => [key, parsedSections[i]!.section]),
  ) as NotebookSections;
  const legacy = [
    ...(table?.legacyStatus?.values ?? []),
    ...parsedSections.flatMap(({ status }) => (status ? [status] : [])),
  ];
  const singleStatus = reviewLine ?? topReviewLine;
  const reviewed = singleStatus
    ? singleStatus.status === 'reviewed'
    : legacy.length > 0 && legacy.every((status) => status === 'reviewed');
  return {
    note: {
      table,
      status: reviewed ? 'reviewed' : 'unreviewed',
      reviewLine,
      topReviewLine,
      marker,
      parameters,
      parameterContent,
      sections,
      sectionHTML,
      sectionParts: parsedSections.map(({ parts }) => parts),
      myNotes: html.slice(myNotes.start, end),
      hasUserContent:
        !!table?.userStatus ||
        hasContent(html.slice(myNotes.end, end)) ||
        hasContent(
          withoutRanges(parameters, [
            ...(reviewLine?.remove ?? []),
            ...(parameterContent ? [parameterContent] : []),
          ]),
        ) ||
        parsedSections.some(({ parts }) => parts.hasUserContent),
      prefix,
      parameterHeading: slice(html, notebook!),
      suffix,
    },
    issues: [],
  };
}

const breakthroughLines = ({ kind, claim, quote, location, date, url }: Breakthrough) => [
  kind,
  ...[claim, quote, location, date, url].flatMap((value, index) =>
    value === undefined ? [] : [breakthroughLabels[index] + ': ' + value],
  ),
];
const paragraph = (value: string) => '<p>' + escape(value) + '</p>';

export function notebookPreviewText(note?: NotebookNote) {
  if (!note) return [];
  return [
    'Status: ' + note.status,
    ...(note.marker ? [note.marker] : []),
    ...sectionKeys.flatMap((key, index) => {
      const { bullets } = note.sections[key];
      return [
        sectionNames[index]!,
        ...bullets.map(
          (bullet) => '• ' + (typeof bullet === 'string' ? bullet : breakthroughLines(bullet).join('\n')),
        ),
      ];
    }),
  ];
}

export type NotebookBaseline = { html: string; outside: number[] };

export function notebookBaseline(html: string, note: NotebookNote, outside: number[]): NotebookBaseline {
  const end = html.length - note.suffix.length - note.myNotes.length;
  return { html: html.slice(0, end) + '<h2>My notes</h2>' + note.suffix, outside };
}

const semanticTags: Readonly<Record<string, string>> = { b: 'strong', i: 'em', strike: 's' };

const semanticStyles =
  /^(?:background-color|color|font-style|font-weight|text-decoration(?:-line)?|vertical-align)$/;

function semanticAttributes(tag: string, attributes: string) {
  const kept: [string, string][] = [];
  for (const [, name, quoted, single, bare] of attributes.matchAll(
    /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g,
  )) {
    const key = name!.toLowerCase();
    let value = quoted ?? single ?? bare ?? '';
    try {
      value = decode(value);
    } catch {
      // Keep the source spelling for entities outside the note text vocabulary.
    }
    if ((tag === 'a' && key === 'href') || /^data-(annotation|citation|attachment)$/.test(key))
      kept.push([key, value]);
    if (key !== 'style') continue;
    for (const declaration of value.split(';')) {
      const [property, style] = declaration.split(':').map((part) => part.trim());
      if (property && style && semanticStyles.test(property.toLowerCase()))
        kept.push([property.toLowerCase(), style]);
    }
  }
  return kept.sort(([a], [b]) => a.localeCompare(b));
}

function normalizedPart(html: string) {
  let result = '';
  let text = '';
  let blockBreak = false;
  const marks: (string | undefined)[] = [];
  const emit = (value: string) => {
    if (blockBreak && result && !result.endsWith('<br>')) result += '<br>';
    blockBreak = false;
    result += value;
  };
  const flush = () => {
    if (text && (text.trim() || (!blockBreak && result))) emit(escape(text.replace(/\s+/g, ' ')));
    text = '';
  };
  for (const [raw, slash, name, attributes = ''] of htmlTokens(html)) {
    const tag = name?.toLowerCase();
    if (!tag) {
      if (!raw.startsWith('<!--')) text += decode(raw);
    } else if (tag === 'p' || tag === 'div') {
      flush();
      blockBreak = true;
    } else if (tag === 'br') {
      flush();
      blockBreak = false;
      emit('<br>');
    } else if (inline.has(tag)) {
      if (slash) {
        const mark = marks.pop();
        if (!mark) continue;
        flush();
        emit('</' + mark + '>');
      } else {
        const semantic = semanticAttributes(tag, attributes);
        const mark = tag === 'span' && !semantic.length ? undefined : (semanticTags[tag] ?? tag);
        marks.push(mark);
        if (!mark) continue;
        flush();
        emit('<' + mark + (semantic.length ? ' ' + JSON.stringify(semantic) : '') + '>');
      }
    }
  }
  flush();
  return result.replace(/ *<br> */g, '<br>').trim();
}

function notebookParts(note?: NotebookNote) {
  const parts = new Map<string, string>();
  const table = note?.table;
  if (table) {
    metricGrid(table).forEach(([field], i) => {
      [null, ...table.ids].forEach((id, j) => {
        parts.set(JSON.stringify([field, id]), normalizedPart(table.cellHTML[i]![j]!));
      });
    });
  }
  note?.sectionParts.forEach(({ bullets }, i) => {
    const seen = new Map<string, number>();
    for (const { owned } of bullets) {
      const html = normalizedBullet(note, i, owned);
      const count = seen.get(html) ?? 0;
      seen.set(html, count + 1);
      parts.set(JSON.stringify([i, html, count]), html);
    }
  });
  if (note?.marker) parts.set('marker', note.marker);
  return parts;
}

function normalizedBullet(note: NotebookNote, index: number, owned: Block[]) {
  return normalizedPart(owned.map((block) => slice(note.sectionHTML[index]!, block)).join(''));
}

export function notebookFingerprints(
  note: NotebookNote,
  hash: NotebookProtection['hash'],
  reviewedOnly = false,
) {
  const ids = reviewedOnly ? [...protectedColumns(note).keys()] : (note.table?.ids ?? []);
  return new Set(ids.map((id) => resultFingerprint(id, hash)));
}

function keepsNotebookParameters(draft: NotebookDraft) {
  return (
    !draft.results.length &&
    !draft.marker &&
    (draft.append || sectionKeys.some((key) => Object.hasOwn(draft.sections, key)))
  );
}

export function replacesNotebookResults(draft: NotebookDraft, prior: NotebookNote) {
  const { table } = prior;
  if (draft.append || !table || keepsNotebookParameters(draft)) return false;
  const reviewed = protectedColumns(prior);
  return table.ids.some(
    (id) => !reviewed.has(id) && (!table.userStatus || draft.results.some((result) => result.id === id)),
  );
}

function editedParts(prior?: NotebookNote, baseline?: NotebookBaseline) {
  const parsed = baseline && parseNotebook(baseline.html).note;
  const authored = notebookParts(parsed);
  const outside = new Set(baseline?.outside);
  const legacy = parsed?.table?.legacyStatus;
  const first = legacy ? legacy.rowIndex * (parsed!.table!.ids.length + 1) : 0;
  const skipped = legacy ? 1 + legacy.aliases.filter((alias) => !alias).length : 0;
  // Old baselines counted the status cells in their positional outside-edit flags.
  const known = new Map(
    [...authored].filter((_, index) => !outside.has(index + (index >= first ? skipped : 0))),
  );
  return new Map([...notebookParts(prior)].filter(([key, html]) => known.get(key) !== html));
}

function carryMigratedListOwnership(
  edited: Map<string, string>,
  prior: NotebookNote,
  migrated: NotebookNote,
) {
  const original = notebookParts(prior);
  for (const [key, html] of notebookParts(migrated)) if (!original.has(key)) edited.set(key, html);
}

function outsideParts(next: Map<string, string>, edited: Map<string, string>) {
  return [...next].flatMap(([key, html], i) => (edited.get(key) === html ? [i] : []));
}

function withoutTopReviewLine(note: NotebookNote) {
  return note.topReviewLine ? withoutRanges(note.prefix, note.topReviewLine.remove) : note.prefix;
}

function reviewParameters(
  note: NotebookNote | undefined,
  parameters: string,
  status: NotebookStatus,
  normalize = false,
) {
  const text = 'Status: ' + status;
  const reviewLine = note?.reviewLine;
  if (!reviewLine) return paragraph(text) + parameters;
  if ((!normalize && note.status === status) || reviewLine.text === text) return parameters;
  return spliceRanges(
    parameters,
    reviewLine.ranges.map((range, i) => ({ range, html: i === 0 ? text : '' })),
  );
}

function renderSection(
  prior: NotebookNote | undefined,
  key: (typeof sectionKeys)[number],
  index: number,
  draft: NotebookDraft,
) {
  const previous = prior?.sections[key];
  const bullets = draft.sections[key] ?? [];
  const body = (bullet: string | Breakthrough) =>
    typeof bullet === 'string' ? paragraph(bullet) : breakthroughLines(bullet).map(paragraph).join('');
  const items = (values: Array<string | Breakthrough>) =>
    values.map((bullet) => '<li>' + body(bullet) + '</li>').join('');
  if (!previous)
    return '<h2>' + sectionNames[index] + '</h2>' + (bullets.length ? '<ul>' + items(bullets) + '</ul>' : '');

  const raw = prior!.sectionParts[index]!;
  const section = prior!.sectionHTML[index]!;
  const edits: { range: Range; html: string }[] = raw.legacyStatus
    ? [{ range: raw.legacyStatus, html: '' }]
    : [];
  if (!Object.hasOwn(draft.sections, key) || (draft.append && !bullets.length))
    return spliceRanges(section, edits);
  if (!draft.append) {
    raw.bullets.forEach(({ item, owned, hasExtra }, i) => {
      const bullet = bullets[i];
      if (JSON.stringify(bullet) === JSON.stringify(previous.bullets[i])) return;
      if (bullet === undefined && !hasExtra) edits.push({ range: item, html: '' });
      else
        owned.forEach((block, j) => {
          if (bullet === undefined) edits.push({ range: block, html: j === 0 ? paragraph('') : '' });
          else {
            const lines = typeof bullet === 'string' ? [bullet] : breakthroughLines(bullet);
            const remaining = j === owned.length - 1 ? lines.slice(j) : lines.slice(j, j + 1);
            edits.push({ range: block, html: remaining.map(paragraph).join('') });
          }
        });
    });
  }
  const additions = items(bullets.slice(draft.append ? 0 : raw.bullets.length));
  if (additions) {
    const end = raw.list?.closeStart ?? raw.legacyStatus?.end ?? raw.heading.end;
    edits.push({ range: { start: end, end }, html: raw.list ? additions : '<ul>' + additions + '</ul>' });
  }
  return spliceRanges(section, edits);
}

function withoutLegacyStatus(note: NotebookNote) {
  const row = note.table?.legacyStatus?.range;
  return row ? withoutRanges(note.parameters, [row]) : note.parameters;
}

function sectionWithoutLegacyStatus(section: string, { legacyStatus }: SectionPart) {
  return legacyStatus ? withoutRanges(section, [legacyStatus]) : section;
}

function rewriteNotebookStatus(note: NotebookNote, status: NotebookStatus) {
  const sections = note.sectionHTML.map((section, i) =>
    sectionWithoutLegacyStatus(section, note.sectionParts[i]!),
  );
  return (
    withoutTopReviewLine(note) +
    note.parameterHeading +
    reviewParameters(note, withoutLegacyStatus(note), status, true) +
    sections.join('') +
    note.myNotes +
    note.suffix
  );
}

export function planNotebook(
  draft: NotebookDraft,
  definitions: MetricDefinition[],
  prior?: NotebookNote,
  baseline?: NotebookBaseline,
  protection?: NotebookProtection,
) {
  const reviewed = protectedColumns(prior, protection);
  if (draft.marker && (reviewed.size || prior?.table?.userStatus)) throw new BridgeError('FORBIDDEN');
  if (draft.marker && (draft.results.length || draft.append))
    return { issues: [{ code: 'invalid-marker' } as MetricIssue] };
  if (prior?.marker === 'No applicable parameters' && draft.marker === 'No source available')
    throw new BridgeError('FORBIDDEN');
  const keepParameters = prior && keepsNotebookParameters(draft);
  const marker = draft.marker ?? (keepParameters ? prior.marker : undefined);
  const results = draft.results.map(({ id, fields }) => {
    if (!Object.hasOwn(fields, 'status')) return { id, fields };
    const { status, ...values } = fields;
    if (status !== 'unreviewed') throw new BridgeError('FORBIDDEN');
    return { id, fields: values };
  });
  const { grid, issues } = keepParameters
    ? { grid: prior.table && metricGrid(prior.table), issues: [] }
    : marker
      ? { grid: undefined, issues: [] }
      : proposedMetricGrid(results, definitions, prior?.table, draft.append, reviewed);
  if (issues.length) return { issues };
  const preserved = grid && preservedCells(grid, prior?.table);
  const parameterInsert = prior?.reviewLine?.end ?? 0;
  const parameterRange = prior?.parameterContent ?? { start: parameterInsert, end: parameterInsert };
  const sameParameters =
    keepParameters ||
    (grid ? prior?.table && matchesMetricGrid(prior.table, grid) : marker && marker === prior?.marker);
  const migration = prior?.sectionParts.some(({ hasEarlierList }) => hasEarlierList)
    ? parseNotebook(rewriteNotebookStatus(prior, prior.status)).note
    : undefined;
  if (
    draft.append &&
    sectionKeys.some(
      (key) =>
        ((migration ?? prior)?.sections[key].bullets.length ?? 0) + (draft.sections[key]?.length ?? 0) >
        NOTEBOOK_BULLETS,
    )
  )
    return { issues: [{ code: 'too-large' } as MetricIssue] };
  const sections = sectionKeys.map((key, index) => renderSection(prior, key, index, draft));
  const parameters =
    sameParameters && prior
      ? withoutLegacyStatus(prior)
      : spliceRanges(prior?.parameters ?? '', [
          {
            range: parameterRange,
            html: grid
              ? renderNotebook(grid, preserved, prior?.table?.userStatus)
              : marker
                ? paragraph(marker)
                : '',
          },
        ]);
  const status = prior && parameters === withoutLegacyStatus(prior) ? prior.status : 'unreviewed';
  const html =
    (prior ? withoutTopReviewLine(prior) : paragraph(NOTEBOOK_MARKER)) +
    (prior?.parameterHeading ?? '<h2>Key Parameters</h2>') +
    reviewParameters(prior, parameters, status) +
    sections.join('') +
    (prior?.myNotes ?? '<h2>My notes</h2>') +
    (prior?.suffix ?? '');
  const parsed = parseNotebook(html);
  if (!parsed.note) return { issues: parsed.issues };
  const expected = parsed.note;
  const { results: readResults } = expected.table
    ? readMetricResults(expected.table, definitions, expected.status)
    : { results: [] };
  if (size(JSON.stringify(readResults)) > NOTEBOOK_BYTES)
    return { issues: [{ code: 'too-large' } as MetricIssue] };
  const outsideParameters = ({ parameters, parameterContent }: NotebookNote) =>
    parameterContent ? withoutRanges(parameters, [parameterContent]) : parameters;
  const matches = (saved: NotebookNote) =>
    (!grid ? !saved.table : !!saved.table && matchesMetricGrid(saved.table, grid, preserved)) &&
    !!saved.reviewLine &&
    !saved.table?.legacyStatus &&
    saved.table?.userStatus?.html === expected.table?.userStatus?.html &&
    saved.status === expected.status &&
    saved.marker === expected.marker &&
    JSON.stringify(saved.sections) === JSON.stringify(expected.sections) &&
    (prior
      ? saved.myNotes === prior.myNotes &&
        saved.prefix.replace(noteWrapper, '') === expected.prefix.replace(noteWrapper, '') &&
        outsideParameters(saved) === outsideParameters(expected) &&
        saved.sectionHTML.every((section, index) => section === expected.sectionHTML[index])
      : !saved.hasUserContent);
  if (!matches(expected)) return { issues: [{ code: 'invalid-sections' } as MetricIssue] };
  const edited = editedParts(prior, baseline);
  // Lists before a legacy status line become readable after its removal. Carry their user ownership forward.
  if (prior && migration) carryMigratedListOwnership(edited, prior, migration);
  const next = notebookParts(expected);
  const needsReview = (!!prior && !baseline) || [...edited].some(([key, html]) => next.get(key) !== html);
  const outside = outsideParts(next, edited);
  // Legacy results can have protection even when their combined status is unreviewed.
  const retainReviewProtection =
    !!prior && status === 'unreviewed' && (prior.status === 'reviewed' || !!prior.table?.legacyStatus);
  return {
    html,
    note: expected,
    matches,
    outside,
    needsReview,
    retainReviewProtection,
    issues,
    results: readResults,
  };
}

export function planNotebookReview(html: string, baseline?: NotebookBaseline) {
  const before = parseNotebook(html).note;
  if (!before) throw new BridgeError('INVALID_INPUT');
  const reviewed = rewriteNotebookStatus(before, 'reviewed');
  const note = parseNotebook(reviewed).note;
  if (!note || note.reviewLine?.status !== 'reviewed') throw new BridgeError('INVALID_INPUT');
  let migratedBaseline = null;
  if (before.sectionParts.some(({ hasEarlierList }) => hasEarlierList)) {
    const edited = editedParts(before, baseline);
    carryMigratedListOwnership(edited, before, note);
    migratedBaseline = notebookBaseline(reviewed, note, outsideParts(notebookParts(note), edited));
  }
  return { html: reviewed, before, note, baseline: migratedBaseline };
}

export function markNotebookReviewed(html: string) {
  return planNotebookReview(html).html;
}

export function notebookMyNotesHTML(html: string) {
  const { note, issues } = parseNotebook(html);
  if (!note)
    throw new BridgeError(
      issues.some(({ code }) => code === 'too-large') ? 'RESULT_TOO_LARGE' : 'INVALID_INPUT',
    );
  const heading = blocks(note.myNotes)[0]!;
  const start = html.length - note.suffix.length - note.myNotes.length + heading.end;
  const end = html.length - note.suffix.length;
  return { start, end, content: html.slice(start, end) };
}

export function planNotebookMyNotes(before: string, text: string, replace: boolean) {
  const { start, end, content: beforeHTML } = notebookMyNotesHTML(before);
  const afterHTML = (replace ? '' : beforeHTML) + (text ? paragraph(text.replace(/\r\n?/g, '\n')) : '');
  const html = before.slice(0, start) + afterHTML + before.slice(end);
  // Check the whole note so a draft cannot invalidate the reserved identifier or exceed the note budget.
  notebookMyNotesHTML(html);
  return { html, beforeHTML, afterHTML };
}

export function validateProposedNotebook(draft: NotebookDraft, definitions: MetricDefinition[]) {
  try {
    const { issues, results } = planNotebook(draft, definitions);
    return { issues, ...(results?.length ? { results } : {}) };
  } catch (error) {
    if (error instanceof BridgeError && error.code === 'FORBIDDEN')
      return { issues: [{ code: 'invalid-value' } as const] };
    throw error;
  }
}

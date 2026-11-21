import { BridgeError } from './gateway-error.sys.mjs';
import {
  libraryRowKey,
  noteEtag,
  type LibraryItem,
  type LibraryResult,
  type LibraryRow,
  type LibraryScope,
  type LibrarySourceQuery,
} from './library-read-contract.sys.mjs';
import {
  DEFINITIONS_MARKER,
  DEFINITIONS_TAG,
  METRICS_MARKER,
  METRICS_BYTES,
  REVIEWED_TAG,
  UNREVIEWED_TAG,
  metricTopic,
  metricsTag,
  parseDefinitions,
  parseMetrics,
  readMetricResults,
  tableMarkers,
  validateProposedMetrics,
  type MetricIssue,
  type MetricTagState,
} from './metrics-codec.sys.mjs';

type Hash = (text: string) => string;
type Check = () => void;
type MetricsQuery = Extract<LibrarySourceQuery, { kind: `metrics-${string}` }>;
type Definitions = Extract<LibraryResult, { state: 'metrics-definitions' }>;
type MetricsRow = Extract<LibraryRow, { type: 'metrics' }>;
type ListEntry = Pick<MetricsRow, 'type' | 'item' | 'note'> & { parentID: number };
type ParentSummary = { topic: string | null; issues: MetricIssue[] };
export type MetricsDefinitionGuard = {
  item: LibraryItem;
  etag: string;
  definitions: Definitions['definitions'];
};
const MAX_TAGGED = 10000;
const MAX_CHILD_NOTES = 10000;
const identity = ({ libraryID, key }: LibraryItem): LibraryItem => ({ libraryID, key });
export const topicTags = (tags: MetricTagState) =>
  tags.filter(([tag]) => tag.startsWith('topic/')).map(([tag]) => tag.slice('topic/'.length));
const candidate = (html: string) => tableMarkers(html).includes(METRICS_MARKER);
export const unreviewed = (rows: string[][]) =>
  rows
    .find(([label]) => label === 'status')!
    .slice(1)
    .includes('unreviewed');

export function assertOrdinaryNote(html: string) {
  if (tableMarkers(html).some((marker) => marker === DEFINITIONS_MARKER || marker === METRICS_MARKER))
    throw new BridgeError('FORBIDDEN');
}

export class NativeMetrics {
  private listIndex?: { key: string; entries: ListEntry[]; parents: Map<number, ParentSummary> };

  constructor(
    private readonly zotero: any,
    private readonly hash: Hash,
    private readonly yieldRead: () => Promise<void> = async () => {},
  ) {}

  invalidate() {
    this.listIndex = undefined;
  }

  async tagNames(item: any, check: Check, fresh = false): Promise<string[]> {
    await item.loadDataType('tags');
    if (fresh) await item.reload(['tags'], true);
    check();
    return item.getTags().map(({ tag }: { tag: string }) => tag);
  }

  async tags(parent: any, check: Check): Promise<MetricTagState> {
    await parent.loadDataType('tags');
    check();
    const tags: MetricTagState = parent
      .getTags()
      .filter(({ tag }: { tag: string }) => metricsTag(tag))
      .map(({ tag, type }: { tag: string; type?: 0 | 1 }) => [tag, type ?? 0]);
    return tags.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  async childNotes(parent: any, check: Check, fresh = false) {
    await parent.loadDataType('childItems');
    check();
    const ids: number[] = parent.getNotes(false);
    if (ids.length > MAX_CHILD_NOTES) throw new BridgeError('RESULT_TOO_LARGE');
    const notes: { note: any; html: string }[] = [];
    for (const id of ids) {
      const note = await this.zotero.Items.getAsync(id);
      check();
      if (
        !note?.isNote() ||
        note.deleted ||
        note.parentID !== parent.id ||
        note.libraryID !== parent.libraryID
      )
        continue;
      await note.loadDataType('note');
      if (fresh && !note.hasChanged()) await note.reload(['primaryData', 'note'], true);
      check();
      if (note.deleted || note.parentID !== parent.id || note.libraryID !== parent.libraryID) continue;
      const html: string = note.getNote();
      if (candidate(html)) {
        if (fresh && note.hasChanged()) throw new BridgeError('STATE_CHANGED');
        notes.push({ note, html });
      }
    }
    return notes;
  }

  private async *tagged(libraries: readonly number[], tag: string, check: Check, topic?: string) {
    const tagID = this.zotero.Tags.getID(tag);
    const topicID = topic === undefined ? undefined : this.zotero.Tags.getID('topic/' + topic);
    if (!tagID || (topic !== undefined && !topicID)) return;
    let count = 0;
    let topicCount = 0;
    for (const libraryID of libraries) {
      const ids: number[] = await this.zotero.Tags.getTagItems(libraryID, tagID);
      check();
      if (count + ids.length > MAX_TAGGED) throw new BridgeError('RESULT_TOO_LARGE');
      let matching: Set<number> | undefined;
      if (ids.length && topicID) {
        const topicIDs: number[] = await this.zotero.Tags.getTagItems(libraryID, topicID);
        check();
        topicCount += topicIDs.length;
        if (topicCount > MAX_TAGGED) throw new BridgeError('RESULT_TOO_LARGE');
        matching = new Set(topicIDs);
      }
      for (const id of ids) {
        if (count++ % 32 === 0) {
          await this.yieldRead();
          check();
        }
        if (matching && !matching.has(id)) continue;
        const item = await this.zotero.Items.getAsync(id);
        check();
        if (item && !item.deleted && item.libraryID === libraryID) yield item;
      }
    }
  }

  private async definitionDirectory(
    libraries: readonly number[],
    check: Check,
    topics: ReadonlySet<string>,
    fresh = false,
  ) {
    const directory = new Map<string, any[]>();
    const topic = topics.size === 1 ? topics.values().next().value : undefined;
    for await (const note of this.tagged(libraries, DEFINITIONS_TAG, check, topic)) {
      if (!note.isNote()) continue;
      if (fresh) {
        if (note.hasChanged()) throw new BridgeError('STATE_CHANGED');
        await note.reload(['primaryData'], true);
        check();
      }
      if (note.deleted || note.parentID) continue;
      const tags = await this.tagNames(note, check, fresh);
      if (!tags.includes(DEFINITIONS_TAG)) continue;
      for (const tag of tags) {
        if (!tag.startsWith('topic/')) continue;
        const name = tag.slice('topic/'.length);
        if (!topics.has(name)) continue;
        const notes = directory.get(name) ?? [];
        if (notes.length < 2) notes.push(note);
        directory.set(name, notes);
        if (topic !== undefined && notes.length === 2) return directory;
      }
    }
    return directory;
  }

  private async definitionBody(note: any, topic: string, check: Check, fresh: boolean) {
    if (fresh) {
      if (note.hasChanged()) throw new BridgeError('STATE_CHANGED');
      await note.reload(['primaryData'], true);
      check();
    }
    const tags = await this.tagNames(note, check, fresh);
    if (
      !note.isNote() ||
      note.deleted ||
      note.parentID ||
      !tags.includes(DEFINITIONS_TAG) ||
      !tags.includes('topic/' + topic) ||
      tags.filter((tag) => tag.startsWith('topic/')).length !== 1
    )
      return undefined;
    await note.loadDataType('note');
    if (fresh) await note.reload(['note'], true);
    check();
    return note.getNote() as string;
  }

  async verifyDefinition(guard: MetricsDefinitionGuard, topic: string, check: Check) {
    const { libraryID, key } = guard.item;
    const directory = await this.definitionDirectory([libraryID], check, new Set([topic]), true);
    const candidates = directory.get(topic);
    const note = candidates?.[0];
    if (candidates?.length !== 1 || note.libraryID !== libraryID || note.key !== key)
      throw new BridgeError('STATE_CHANGED');
    const html = await this.definitionBody(note, topic, check, true);
    if (html === undefined || noteEtag(note, html, this.hash) !== guard.etag)
      throw new BridgeError('STATE_CHANGED');
  }

  private async resolve(
    topic: string,
    candidates: any[],
    check: Check,
    fresh = false,
  ): Promise<{
    report: Definitions;
    guard?: MetricsDefinitionGuard;
  }> {
    const report: Definitions = {
      state: 'metrics-definitions',
      topic,
      notes: candidates.map(identity),
      definitions: [],
      issues: [],
    };
    if (!candidates.length) report.issues.push({ code: 'missing-definitions' });
    else if (candidates.length !== 1) report.issues.push({ code: 'conflicting-definitions' });
    else {
      const [note] = candidates;
      const html = await this.definitionBody(note, topic, check, fresh);
      if (html === undefined) {
        report.issues.push({ code: 'invalid-definitions' });
      } else {
        Object.assign(report, parseDefinitions(html));
        if (!report.issues.length)
          return {
            report,
            guard: {
              item: identity(note),
              etag: noteEtag(note, html, this.hash),
              definitions: report.definitions,
            },
          };
      }
    }
    return { report };
  }

  async definitions(libraries: readonly number[], topic: string, check: Check, fresh = false) {
    const directory = await this.definitionDirectory(libraries, check, new Set([topic]), fresh);
    return this.resolve(topic, directory.get(topic) ?? [], check, fresh);
  }

  private parsed(parsed: ReturnType<typeof parseMetrics>, definitions: Definitions | undefined) {
    const typed = parsed.table
      ? readMetricResults(parsed.table, definitions?.issues.length ? undefined : definitions?.definitions)
      : { results: [], issues: [] };
    if (new TextEncoder().encode(JSON.stringify(typed.results)).length > METRICS_BYTES) {
      typed.results = [];
      typed.issues.unshift({ code: 'too-large' });
    }
    return {
      results: typed.results,
      issues: [
        ...parsed.issues,
        ...typed.issues,
        ...(definitions?.issues.length
          ? [
              {
                code: ['missing-definitions', 'conflicting-definitions'].includes(definitions.issues[0]!.code)
                  ? definitions.issues[0]!.code
                  : 'invalid-definitions',
              } as const,
            ]
          : []),
      ],
    };
  }

  private topic(tags: MetricTagState) {
    const topics = topicTags(tags);
    return topics.length === 1 && metricTopic(topics[0]) ? topics[0] : null;
  }

  private tagIssues(tags: MetricTagState, parsed: ReturnType<typeof parseMetrics>[]): MetricIssue[] {
    const names = new Set(tags.map(([tag]) => tag));
    const issues: MetricIssue[] = [];
    if (!this.topic(tags)) issues.push({ code: 'invalid-topic' });
    const tables = parsed.map(({ table }) => table);
    const pending = tables.some((table) => table && unreviewed(table.rows));
    if (
      !names.has('metrics') ||
      (pending && names.has(REVIEWED_TAG)) ||
      (tables.length > 0 &&
        tables.every(Boolean) &&
        (pending !== names.has(UNREVIEWED_TAG) || pending === names.has(REVIEWED_TAG)))
    )
      issues.push({ code: 'invalid-tags' });
    return issues;
  }

  async read(query: MetricsQuery, scope: LibraryScope, check: Check): Promise<LibraryResult> {
    if (!scope.notes) throw new BridgeError('FORBIDDEN');
    if (query.kind === 'metrics-definitions')
      return (await this.definitions(scope.libraries, query.topic, check)).report;
    if (query.kind === 'metrics-validate') {
      if ('topic' in query) {
        const { report } = await this.definitions(scope.libraries, query.topic, check);
        const issues = report.issues.length
          ? report.issues
          : validateProposedMetrics(query.results, report.definitions);
        return { state: 'metrics-validation', issues };
      }
      if (!scope.libraries.includes(query.item.libraryID)) return { state: 'not-found' };
      const note = await this.zotero.Items.getByLibraryAndKeyAsync(query.item.libraryID, query.item.key);
      check();
      if (!note?.isNote() || note.deleted) return { state: 'not-found' };
      const parent = note.parentID && (await this.zotero.Items.getAsync(note.parentID));
      check();
      if (parent?.deleted) return { state: 'not-found' };
      if (!parent?.isRegularItem() || parent.libraryID !== note.libraryID)
        return { state: 'metrics-validation', issues: [{ code: 'invalid-parent' }] };
      await note.loadDataType('note');
      const tags = await this.tags(parent, check);
      const topic = this.topic(tags);
      const definitions = topic
        ? (await this.definitions([parent.libraryID], topic, check)).report
        : undefined;
      const { issues } = this.parsed(parseMetrics(note.getNote()), definitions);
      const siblings = await this.childNotes(parent, check);
      issues.push(
        ...this.tagIssues(
          tags,
          siblings.map(({ html }) => parseMetrics(html)),
        ),
      );
      return { state: 'metrics-validation', issues };
    }
    return this.list(query, scope, check);
  }

  private async index(
    query: Extract<MetricsQuery, { kind: 'metrics-list' }>,
    scope: LibraryScope,
    check: Check,
  ) {
    let collection;
    if (query.collection) {
      if (!scope.libraries.includes(query.collection.libraryID)) throw new BridgeError('FORBIDDEN');
      collection = await this.zotero.Collections.getByLibraryAndKeyAsync(
        query.collection.libraryID,
        query.collection.key,
      );
      check();
      const seen = new Set<number>();
      let ancestor = collection;
      while (ancestor?.parentID) {
        if (
          ancestor.deleted ||
          ancestor.libraryID !== query.collection.libraryID ||
          seen.has(ancestor.id) ||
          seen.size >= 256
        )
          return [];
        seen.add(ancestor.id);
        ancestor = await this.zotero.Collections.getAsync(ancestor.parentID);
        check();
      }
      if (!ancestor || ancestor.deleted || ancestor.libraryID !== query.collection.libraryID) return [];
    }
    const entries: ListEntry[] = [];
    const libraries = collection ? [collection.libraryID] : scope.libraries;
    for await (const parent of this.tagged(libraries, 'metrics', check, query.topic)) {
      if (!parent.isRegularItem() || parent.parentID) continue;
      const tags = await this.tags(parent, check);
      const names = new Set(tags.map(([tag]) => tag));
      if (!names.has('metrics') || (query.topic && !names.has('topic/' + query.topic))) continue;
      if (collection) {
        await parent.loadDataType('collections');
        check();
        if (!parent.getCollections().includes(collection.id)) continue;
      }
      const notes = await this.childNotes(parent, check);
      const item = identity(parent);
      if (entries.length + Math.max(1, notes.length) > MAX_TAGGED) throw new BridgeError('RESULT_TOO_LARGE');
      for (const note of notes.length ? notes.map(({ note }) => identity(note)) : [null])
        entries.push({ type: 'metrics', item, note, parentID: parent.id });
    }
    return entries.sort((a, b) =>
      libraryRowKey(a) < libraryRowKey(b) ? -1 : libraryRowKey(a) > libraryRowKey(b) ? 1 : 0,
    );
  }

  private async list(
    query: Extract<MetricsQuery, { kind: 'metrics-list' }>,
    scope: LibraryScope,
    check: Check,
  ) {
    const key = JSON.stringify([scope.libraries, query.topic, query.collection]);
    if (this.listIndex?.key !== key) {
      const entries = await this.index(query, scope, check);
      check();
      this.listIndex = { key, entries, parents: new Map() };
    }
    const { entries, parents } = this.listIndex;
    const page = entries.slice(query.offset, query.offset + query.limit);
    const notes = new Map<string, { parsed: ReturnType<typeof parseMetrics>; etag: string }>();
    const topicsByLibrary = new Map<number, Set<string>>();
    for (const entry of page) {
      let summary = parents.get(entry.parentID);
      if (!summary) {
        const parent = await this.zotero.Items.getAsync(entry.parentID);
        check();
        if (
          !parent?.isRegularItem() ||
          parent.deleted ||
          parent.parentID ||
          parent.libraryID !== entry.item.libraryID ||
          parent.key !== entry.item.key
        )
          throw new BridgeError('STATE_CHANGED');
        const tags = await this.tags(parent, check);
        const siblings = await this.childNotes(parent, check);
        const parsed = siblings.map(({ note, html }) => {
          const result = parseMetrics(html);
          if (page.some((row) => row.parentID === entry.parentID && row.note?.key === note.key))
            notes.set(libraryRowKey({ ...entry, note: identity(note) }), {
              parsed: result,
              etag: noteEtag(note, html, this.hash),
            });
          return result;
        });
        summary = { topic: this.topic(tags), issues: this.tagIssues(tags, parsed) };
        parents.set(entry.parentID, summary);
      }
      if (entry.note && summary.topic) {
        const topics = topicsByLibrary.get(entry.item.libraryID) ?? new Set<string>();
        topics.add(summary.topic);
        topicsByLibrary.set(entry.item.libraryID, topics);
      }
    }
    const reports = new Map<number, Map<string, Definitions>>();
    for (const [libraryID, topics] of topicsByLibrary) {
      const directory = await this.definitionDirectory([libraryID], check, topics);
      const libraryReports = new Map<string, Definitions>();
      for (const topic of topics)
        libraryReports.set(topic, (await this.resolve(topic, directory.get(topic) ?? [], check)).report);
      reports.set(libraryID, libraryReports);
    }
    const rows: MetricsRow[] = [];
    for (const { type, item, note, parentID } of page) {
      const { topic, issues } = parents.get(parentID)!;
      if (!note) {
        rows.push({
          type,
          item,
          note,
          etag: null,
          topic,
          results: [],
          issues: [...issues, { code: 'missing-table' }],
        });
        continue;
      }
      const current =
        notes.get(libraryRowKey({ type, item, note })) ?? (await this.listNote(note, parentID, check));
      const parsed = this.parsed(current.parsed, topic ? reports.get(item.libraryID)?.get(topic) : undefined);
      rows.push({
        type,
        item,
        note,
        etag: current.etag,
        topic,
        results: parsed.results,
        issues: [...issues, ...parsed.issues],
      });
    }
    return {
      state: 'page' as const,
      rows,
      hasMore: query.offset + rows.length < entries.length,
      total: entries.length,
    };
  }

  private async listNote({ libraryID, key }: LibraryItem, parentID: number, check: Check) {
    const note = await this.zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
    check();
    if (
      !note?.isNote() ||
      note.deleted ||
      note.parentID !== parentID ||
      note.libraryID !== libraryID ||
      note.key !== key
    )
      throw new BridgeError('STATE_CHANGED');
    await note.loadDataType('note');
    check();
    const html: string = note.getNote();
    return { parsed: parseMetrics(html), etag: noteEtag(note, html, this.hash) };
  }
}

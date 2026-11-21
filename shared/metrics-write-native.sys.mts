import { metricsChange } from './capability-catalog.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { noteEtag, type LibraryItem } from './library-read-contract.sys.mjs';
import {
  DEFINITIONS_MARKER,
  DEFINITIONS_TAG,
  METRICS_BYTES,
  REVIEWED_TAG,
  UNREVIEWED_TAG,
  matchesMetricGrid,
  metricGrid,
  parseMetrics,
  proposedMetricGrid,
  protectedMetricCells,
  readMetricResults,
  renderMetrics,
  tableMarkers,
  type MetricTable,
  type MetricsPreview,
  type MetricTagState,
} from './metrics-codec.sys.mjs';
import { NativeMetrics, topicTags, unreviewed, type MetricsDefinitionGuard } from './metrics-native.sys.mjs';
import { type Command, type PreparedChange } from './note-mutation.sys.mjs';
import { type MetricsWriteDetails, type OperationItem } from './operation-log.sys.mjs';

type Check = () => void;
type Row = OperationItem & { details: MetricsWriteDetails };
type Track = (object: any, types: string[], manager?: any) => void;
const same = (first: unknown, second: unknown) => JSON.stringify(first) === JSON.stringify(second);
const mismatch = () => new BridgeError('STATE_CHANGED');

export class NativeMetricsWrites {
  readonly metrics: NativeMetrics;
  constructor(
    private readonly zotero: any,
    private readonly hash: (text: string) => string,
  ) {
    this.metrics = new NativeMetrics(zotero, hash);
  }

  private async lookup(identity: LibraryItem, check: Check) {
    const item = await this.zotero.Items.getByLibraryAndKeyAsync(identity.libraryID, identity.key);
    check();
    if (item) {
      if (item.libraryID !== identity.libraryID || item.key !== identity.key || item.hasChanged())
        throw mismatch();
      await item.reload(['primaryData'], true);
      check();
    }
    return item;
  }

  private editable(item: any) {
    if (!item.isEditable() || !this.zotero.Libraries.get(item.libraryID)?.editable)
      throw new BridgeError('FORBIDDEN');
  }

  private async parent(identity: LibraryItem, check: Check) {
    const item = await this.lookup(identity, check);
    if (!item?.isRegularItem() || item.parentID || item.deleted) throw mismatch();
    await item.loadDataType('tags');
    await item.loadDataType('childItems');
    await item.reload(['tags', 'childItems'], true);
    check();
    return item;
  }

  private async body(note: any, parent: any, check: Check, editable: boolean) {
    if (!note.isNote()) throw mismatch();
    if (editable) {
      this.editable(note);
      if ((await this.metrics.tagNames(note, check, true)).includes(DEFINITIONS_TAG))
        throw new BridgeError('FORBIDDEN');
    }
    if (note.parentID !== parent.id) throw mismatch();
    await note.loadDataType('note');
    await note.reload(['note'], true);
    check();
    const html: string = note.getNote();
    if (editable && tableMarkers(html).includes(DEFINITIONS_MARKER)) throw new BridgeError('FORBIDDEN');
    return html;
  }

  private async siblings(parent: any, target: LibraryItem, check: Check) {
    const notes = (await this.metrics.childNotes(parent, check, true)).filter(
      ({ note }) => note.key !== target.key,
    );
    const siblings = notes.map(({ note, html }) => noteEtag(note, html, this.hash)).sort();
    return { guard: this.hash(JSON.stringify(siblings)), notes };
  }

  private plan(
    input: ReturnType<typeof metricsChange>,
    definitions: Parameters<typeof proposedMetricGrid>[1],
    before: string | null,
    beforeTags: MetricTagState,
    siblings: { html: string }[],
  ) {
    let prior: MetricTable | undefined;
    if (before !== null) {
      prior = parseMetrics(before).table;
      if (!prior) throw new BridgeError('INVALID_INPUT');
    }
    const { grid } = proposedMetricGrid(input.results, definitions, prior);
    if (!grid) throw new BridgeError('INVALID_INPUT');
    const preserved = protectedMetricCells(grid, prior);
    const table = renderMetrics(grid, preserved);
    const html = prior ? before!.slice(0, prior.start) + table + before!.slice(prior.end) : table;
    if (new TextEncoder().encode(html).length > METRICS_BYTES) throw new BridgeError('RESULT_TOO_LARGE');
    const roundTrip = parseMetrics(html).table;
    if (!roundTrip || !matchesMetricGrid(roundTrip, grid, preserved)) throw new BridgeError('INVALID_INPUT');
    const typed = readMetricResults(roundTrip, definitions);
    if (typed.issues.length) throw new BridgeError('INVALID_INPUT');
    if (new TextEncoder().encode(JSON.stringify(typed.results)).length > METRICS_BYTES)
      throw new BridgeError('RESULT_TOO_LARGE');
    const topics = topicTags(beforeTags);
    if (topics.length > 1 || (topics.length === 1 && topics[0] !== input.topic))
      throw new BridgeError('INVALID_INPUT');
    const tags = new Map(beforeTags);
    const siblingTables = siblings.map(({ html }) => parseMetrics(html).table);
    if (siblingTables.some((table) => !table)) throw new BridgeError('INVALID_INPUT');
    const pending = unreviewed(grid) || siblingTables.some((table) => unreviewed(table!.rows));
    for (const tag of ['metrics', 'topic/' + input.topic, pending ? UNREVIEWED_TAG : REVIEWED_TAG]) {
      if (!tags.has(tag)) tags.set(tag, 0);
    }
    tags.delete(pending ? REVIEWED_TAG : UNREVIEWED_TAG);
    const afterTags = [...tags].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const preview = { before: prior ? metricGrid(prior) : null, after: grid };
    return { html, afterTags, preview, preserved };
  }

  async prepare(command: Command, check: Check): Promise<PreparedChange> {
    const preview = { parentTitle: null, beforeHTML: null, afterHTML: null, text: null };
    if (command.source) {
      const { source } = command;
      if (!source.details || !('metrics' in source.details) || !source.afterGuard)
        throw new BridgeError('FORBIDDEN');
      const { metrics } = source.details;
      if (!metrics.created && source.before === null) throw new BridgeError('FORBIDDEN');
      const details = {
        metrics: {
          ...metrics,
          beforeTags: metrics.afterTags,
          afterTags: metrics.beforeTags,
          preview: null,
        },
      };
      const baseGuard = command.undoGuard ?? source.afterGuard;
      const row = { ...source, subject: source.target, baseGuard, reverses: source.id, details };
      let before: string[][] | null = null;
      try {
        const state = await this.inspect(row, check);
        const table = parseMetrics(state.body!).table;
        if (table) before = metricGrid(table);
      } catch (error) {
        if (!(error instanceof BridgeError) || error.code !== 'STATE_CHANGED') throw error;
      }
      const restored = source.before === null ? null : parseMetrics(source.before).table;
      if (!metrics.created && !restored) throw new BridgeError('FORBIDDEN');
      const tables: MetricsPreview = { before, after: restored ? metricGrid(restored) : null };
      return {
        target: source.target,
        baseGuard,
        before: null,
        afterHash: source.before === null ? source.afterHash : this.hash(source.before),
        details: { metrics: { ...details.metrics, preview: tables.before || tables.after ? tables : null } },
        preview: { ...preview, metrics: tables, labels: await this.describe(row, check) },
      };
    }
    const input = metricsChange(command.input);
    const { parent: parentID, note, topic } = input;
    if (
      !command.metricsLibraries?.includes(parentID.libraryID) ||
      (note && note.item.libraryID !== parentID.libraryID)
    )
      throw new BridgeError('FORBIDDEN');
    const parent = await this.parent(parentID, check);
    this.editable(parent);
    const target = note?.item ?? {
      libraryID: parentID.libraryID,
      key: this.zotero.Utilities.generateObjectKey(),
    };
    const item = await this.lookup(target, check);
    if ((note && (!item || item.deleted)) || (!note && item)) throw mismatch();
    const before = note ? await this.body(item, parent, check, true) : null;
    if (note && noteEtag(item, before!, this.hash) !== note.baseEtag) throw mismatch();
    const definitions = await this.metrics.definitions([parentID.libraryID], topic, check, true);
    if (!definitions.guard) throw new BridgeError('INVALID_INPUT');
    const beforeTags = await this.metrics.tags(parent, check);
    const siblings = await this.siblings(parent, target, check);
    const plan = this.plan(input, definitions.report.definitions, before, beforeTags, siblings.notes);
    return {
      target,
      baseGuard: note?.baseEtag ?? null,
      before,
      afterHash: this.hash(plan.html),
      metricsDefinitionGuard: definitions.guard,
      details: {
        metrics: {
          parent: parentID,
          topic,
          created: !note,
          siblings: siblings.guard,
          beforeTags,
          afterTags: plan.afterTags,
          preview: plan.preview,
        },
      },
      preview: { ...preview, metrics: plan.preview, labels: await this.labels(parent, check) },
    };
  }

  async describe(row: Row, check: Check) {
    const parent = await this.zotero.Items.getByLibraryAndKeyAsync(
      row.details.metrics.parent.libraryID,
      row.details.metrics.parent.key,
    );
    check();
    if (!parent?.isRegularItem() || parent.deleted) return {};
    return this.labels(parent, check);
  }

  private async labels(parent: any, check: Check) {
    await parent.loadDataType('itemData');
    check();
    return { itemTitle: String(parent.getDisplayTitle()) };
  }

  private async inspect(row: Row, check: Check, reconcile = false) {
    const { metrics } = row.details;
    const parent = await this.parent(metrics.parent, check);
    if (!reconcile) this.editable(parent);
    const item = await this.lookup(row.target, check);
    const create = metrics.created && !row.reverses;
    const body = item ? await this.body(item, parent, check, !reconcile) : null;
    const tags = await this.metrics.tags(parent, check);
    const siblings = await this.siblings(parent, row.target, check);
    if (siblings.guard !== metrics.siblings) throw mismatch();
    if (
      !reconcile &&
      (!same(tags, metrics.beforeTags) ||
        (create ? !!item : !item || item.deleted || noteEtag(item, body!, this.hash) !== row.baseGuard))
    )
      throw mismatch();
    return { parent, item, body, tags, create, siblings: siblings.notes };
  }

  async preflight(
    command: Command,
    row: Row,
    definitionGuard: MetricsDefinitionGuard | undefined,
    check: Check,
  ) {
    const state = await this.inspect(row, check);
    if (command.source) {
      if (!parseMetrics(state.body!).table) throw mismatch();
      return { metricsState: state, html: command.source.before, expected: null };
    }
    const input = metricsChange(command.input);
    if (!definitionGuard) throw mismatch();
    await this.metrics.verifyDefinition(definitionGuard, input.topic, check);
    const plan = this.plan(input, definitionGuard.definitions, state.body, state.tags, state.siblings);
    if (!same(plan.afterTags, row.details.metrics.afterTags) || this.hash(plan.html) !== row.afterHash)
      throw mismatch();
    return {
      metricsState: state,
      html: plan.html,
      expected: { grid: plan.preview.after, preserved: plan.preserved },
    };
  }

  async apply(
    row: Row,
    {
      metricsState: { parent, item: current, create },
      html,
      expected,
    }: Awaited<ReturnType<NativeMetricsWrites['preflight']>>,
    check: Check,
    saveStarted: () => void,
    track: Track,
  ) {
    let item = current;
    const { beforeTags, afterTags } = row.details.metrics;
    const checkParent = async () => {
      if (!same(await this.metrics.tags(parent, check), beforeTags) || parent.deleted || parent.hasChanged())
        throw mismatch();
    };
    await checkParent();
    if (create) {
      item = new this.zotero.Item('note');
      item.libraryID = row.target.libraryID;
      item.key = row.target.key;
      await item.loadPrimaryData();
      check();
      track(item, [], this.zotero.Items);
      track(parent, ['childItems']);
      item.parentID = parent.id;
    } else track(item, ['primaryData', 'note']);
    if (
      !create &&
      (item.deleted || item.hasChanged() || noteEtag(item, item.getNote(), this.hash) !== row.baseGuard)
    )
      throw mismatch();
    if (html === null) {
      track(parent, ['childItems']);
      item.deleted = true;
    } else item.setNote(html);
    saveStarted();
    await item.save();
    await item.reload(['primaryData', 'note'], true);
    check();
    const saved: string = item.getNote();
    if (row.reverses && html !== null && saved !== html) throw new BridgeError('NATIVE_FAILED');
    if (expected) {
      const table = parseMetrics(saved).table;
      if (!table || !matchesMetricGrid(table, expected.grid, expected.preserved))
        throw new BridgeError('NATIVE_FAILED');
    }
    await checkParent();
    if (!same(beforeTags, afterTags)) {
      track(parent, ['primaryData', 'tags']);
      for (const [tag] of beforeTags) {
        if (!afterTags.some(([next]) => next === tag)) parent.removeTag(tag);
      }
      for (const [tag, type] of afterTags) {
        if (!beforeTags.some(([previous]) => previous === tag)) parent.addTag(tag, type);
      }
      saveStarted();
      if (!(await parent.save())) throw new BridgeError('NATIVE_FAILED');
      await parent.reload(['primaryData', 'tags'], true);
      check();
      if (!same(await this.metrics.tags(parent, check), afterTags)) throw new BridgeError('NATIVE_FAILED');
    }
    return { item, after: { afterHash: this.hash(saved), afterGuard: noteEtag(item, saved, this.hash) } };
  }

  async reconcile(row: Row, check: Check) {
    let state;
    try {
      state = await this.inspect(row, check, true);
    } catch (error) {
      if (error instanceof BridgeError && error.code === 'STATE_CHANGED') return 'unknown';
      throw error;
    }
    const { item, body, tags, create } = state;
    const { metrics } = row.details;
    const guard = item ? noteEtag(item, body!, this.hash) : null;
    if (
      item &&
      Boolean(item.deleted) === (metrics.created && !!row.reverses) &&
      row.afterGuard === guard &&
      row.afterHash === this.hash(body!) &&
      same(tags, metrics.afterTags)
    )
      return 'committed';
    if ((create ? !item : item && !item.deleted && guard === row.baseGuard) && same(tags, metrics.beforeTags))
      return 'failed';
    return 'unknown';
  }
}

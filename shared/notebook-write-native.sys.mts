import { notebookChange, notebookMyNotesChange } from './capability-catalog.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { noteEtag, type LibraryIdentity, type LibraryItem } from './library-read-contract.sys.mjs';
import {
  metricGrid,
  markNotebookReviewed,
  notebookBaseline,
  notebookFingerprints,
  notebookMyNotesHTML,
  notebookPreviewText,
  NOTEBOOK_MY_NOTES,
  parseNotebook,
  planNotebook,
  planNotebookMyNotes,
  planNotebookReview,
  replacesNotebookResults,
  type NotebookPreview,
  type NotebookBaseline,
} from './notebook-codec.sys.mjs';
import { notebookProtectionKey, type NotebookProtectionStore } from './notebook-protection.sys.mjs';
import { NativeNotebook, type NotebookDictionaryGuard } from './notebook-native.sys.mjs';
import { type Command, type PreparedChange } from './note-mutation.sys.mjs';
import { type NotebookWriteDetails, type OperationItem } from './operation-log.sys.mjs';

type Check = () => void;
type Row = OperationItem & { details: NotebookWriteDetails };
type Track = (object: any, types: string[], manager?: any) => void;
const mismatch = () => new BridgeError('STATE_CHANGED');

export class NativeNotebookWrites {
  readonly notebook: NativeNotebook;
  constructor(
    private readonly zotero: any,
    private readonly hash: (text: string) => string,
    private readonly protection: NotebookProtectionStore,
  ) {
    this.notebook = new NativeNotebook(zotero, hash);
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
    await item.loadDataType('childItems');
    await item.reload(['childItems'], true);
    check();
    return item;
  }

  private async body(note: any, parent: any, check: Check, editable: boolean) {
    if (!note.isNote()) throw mismatch();
    if (editable) this.editable(note);
    if (note.parentID !== parent.id) throw mismatch();
    await note.loadDataType('note');
    await note.reload(['note'], true);
    check();
    return note.getNote() as string;
  }

  private async assertUnique(parent: any, target: LibraryItem, check: Check) {
    const notes = await this.notebook.childNotes(parent, check, true);
    if (notes.some(({ note }) => note.key !== target.key)) throw mismatch();
  }

  private async plan(
    input: ReturnType<typeof notebookChange>,
    definitions: NotebookDictionaryGuard['definitions'],
    before: string | null,
    baseline: NotebookBaseline | undefined,
    target: LibraryItem,
    identity?: LibraryIdentity,
  ) {
    const prior = before === null ? undefined : parseNotebook(before).note;
    if (before !== null && !prior) throw new BridgeError('INVALID_INPUT');
    if (prior && !identity) throw new BridgeError('FORBIDDEN');
    const key = identity && notebookProtectionKey(identity, target.key, this.hash);
    const read = async () => {
      const stored = await this.protection.read(key!);
      const present = notebookFingerprints(prior!, this.hash);
      return new Set([...stored].filter((part) => present.has(part)));
    };
    const parts = prior && replacesNotebookResults(input, prior) ? await read() : undefined;
    const plan = planNotebook(input, definitions, prior, baseline, parts && { hash: this.hash, parts });
    if (!plan.note)
      throw new BridgeError(
        plan.issues.some(({ code }) => code === 'too-large') ? 'RESULT_TOO_LARGE' : 'INVALID_INPUT',
      );
    const reviewed = prior && plan.retainReviewProtection && notebookFingerprints(prior, this.hash, true);
    let protection;
    if (reviewed && reviewed.size) {
      const stored = parts ?? (await read());
      const next = notebookFingerprints(plan.note, this.hash);
      protection = {
        key: key!,
        parts: [...next].filter((part) => stored.has(part) || reviewed.has(part)).sort(),
      };
    }
    return { ...plan, preview: this.preview(prior, plan.note), protection };
  }

  private preview(
    before?: ReturnType<typeof parseNotebook>['note'],
    after?: ReturnType<typeof parseNotebook>['note'],
  ): NotebookPreview {
    return {
      before: before?.table ? metricGrid(before.table) : null,
      after: after?.table ? metricGrid(after.table) : null,
      beforeText: notebookPreviewText(before),
      afterText: notebookPreviewText(after),
    };
  }

  async prepare(command: Command, check: Check): Promise<PreparedChange> {
    const preview = { parentTitle: null, beforeHTML: null, afterHTML: null, text: null };
    if (command.source) {
      const { source } = command;
      if (!source.details || !('notebook' in source.details) || !source.afterGuard)
        throw new BridgeError('FORBIDDEN');
      const { notebook } = source.details;
      if (!notebook.created && source.before === null) throw new BridgeError('FORBIDDEN');
      const details = {
        notebook: {
          ...notebook,
          baseline: null,
          preview: null,
        },
      };
      const baseGuard = command.undoGuard ?? source.afterGuard;
      const row = { ...source, subject: source.target, baseGuard, reverses: source.id, details };
      let before: string | null = null;
      try {
        const state = await this.inspect(row, check);
        before = state.body;
      } catch (error) {
        if (!(error instanceof BridgeError) || error.code !== 'STATE_CHANGED') throw error;
      }
      const common = {
        target: source.target,
        baseGuard,
        before: null,
        afterHash: source.before === null ? source.afterHash : this.hash(source.before),
      };
      const labels = await this.describe(row, check);
      if (row.capability === NOTEBOOK_MY_NOTES) {
        return {
          ...common,
          details,
          preview: {
            ...preview,
            labels,
            beforeHTML: before === null ? null : notebookMyNotesHTML(before).content,
            afterHTML: notebookMyNotesHTML(source.before!).content,
          },
        };
      }
      const restored = source.before === null ? undefined : parseNotebook(source.before).note;
      if (!notebook.created && !restored) throw new BridgeError('FORBIDDEN');
      const tables = this.preview(before === null ? undefined : parseNotebook(before).note, restored);
      return {
        ...common,
        details: {
          notebook: {
            ...details.notebook,
            preview: tables.beforeText.length || tables.afterText.length ? tables : null,
          },
        },
        preview: { ...preview, notebook: tables, labels },
      };
    }
    if (command.notebookReview) {
      const parent = await this.parent(command.subject as LibraryItem, check);
      this.editable(parent);
      const target = command.notebookReview;
      const item = await this.lookup(target, check);
      if (!item || item.deleted) throw mismatch();
      const before = await this.body(item, parent, check, true);
      await this.assertUnique(parent, target, check);
      const { html, before: prior, note, baseline } = planNotebookReview(before, command.notebookBaseline);
      if (html === before) throw new BridgeError('NOTHING_TO_UNDO');
      const tables = this.preview(prior, note);
      return {
        target,
        baseGuard: noteEtag(item, before, this.hash),
        before,
        afterHash: this.hash(html),
        details: {
          notebook: {
            parent: command.subject as LibraryItem,
            created: false,
            action: 'review',
            baseline,
            preview: tables,
          },
        },
        preview: { ...preview, notebook: tables, labels: await this.labels(parent, check) },
      };
    }
    const input =
      command.capability === NOTEBOOK_MY_NOTES
        ? notebookMyNotesChange(command.input)
        : notebookChange(command.input);
    const { parent: parentID, note } = input;
    if (
      !command.notebookLibraries?.includes(parentID.libraryID) ||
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
    if (input.capability === NOTEBOOK_MY_NOTES) {
      await this.assertUnique(parent, target, check);
      const { html, beforeHTML, afterHTML } = planNotebookMyNotes(before!, input.text, !!input.replace);
      return {
        target,
        baseGuard: input.note.baseEtag,
        before,
        afterHash: this.hash(html),
        details: {
          notebook: { parent: parentID, created: false, action: 'write', baseline: null, preview: null },
        },
        preview: { ...preview, beforeHTML, afterHTML, labels: await this.labels(parent, check) },
      };
    }
    const definitions = await this.notebook.dictionary(parentID.libraryID, check, true);
    if (!definitions.guard) throw new BridgeError('INVALID_INPUT');
    await this.assertUnique(parent, target, check);
    const plan = await this.plan(
      input,
      definitions.report.definitions,
      before,
      command.notebookBaseline,
      target,
      command.notebookIdentity,
    );
    check();
    return {
      target,
      baseGuard: note?.baseEtag ?? null,
      before,
      afterHash: this.hash(plan.html),
      notebookDictionaryGuard: definitions.guard,
      notebookNeedsReview: plan.needsReview,
      details: {
        notebook: {
          parent: parentID,
          created: !note,
          action: 'write',
          baseline: notebookBaseline(plan.html, plan.note, plan.outside),
          preview: plan.preview,
        },
      },
      preview: { ...preview, notebook: plan.preview, labels: await this.labels(parent, check) },
    };
  }

  async describe(row: Row, check: Check) {
    const parent = await this.zotero.Items.getByLibraryAndKeyAsync(
      row.details.notebook.parent.libraryID,
      row.details.notebook.parent.key,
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
    const { notebook } = row.details;
    const parent = await this.parent(notebook.parent, check);
    if (!reconcile) this.editable(parent);
    const item = await this.lookup(row.target, check);
    const create = notebook.created && !row.reverses;
    const body = item ? await this.body(item, parent, check, !reconcile) : null;
    await this.assertUnique(parent, row.target, check);
    if (
      !reconcile &&
      (create ? !!item : !item || item.deleted || noteEtag(item, body!, this.hash) !== row.baseGuard)
    )
      throw mismatch();
    return { parent, item, body, create };
  }

  async preflight(
    command: Command,
    row: Row,
    dictionaryGuard: NotebookDictionaryGuard | undefined,
    check: Check,
  ) {
    const state = await this.inspect(row, check);
    if (command.source) {
      if (!parseNotebook(state.body!).note) throw mismatch();
      return { notebookState: state, html: command.source.before, expected: null };
    }
    if (command.notebookReview) {
      const html = markNotebookReviewed(state.body!);
      if (this.hash(html) !== row.afterHash) throw mismatch();
      return { notebookState: state, html, expected: null };
    }
    if (row.capability === NOTEBOOK_MY_NOTES) {
      const { text, replace } = notebookMyNotesChange(command.input);
      const { html } = planNotebookMyNotes(state.body!, text, !!replace);
      if (this.hash(html) !== row.afterHash) throw mismatch();
      return { notebookState: state, html, expected: null };
    }
    const input = notebookChange(command.input);
    if (!dictionaryGuard) throw mismatch();
    await this.notebook.verifyDictionary(dictionaryGuard, check);
    const plan = await this.plan(
      input,
      dictionaryGuard.definitions,
      state.body,
      command.notebookBaseline,
      row.target,
      row.identity,
    );
    check();
    if (this.hash(plan.html) !== row.afterHash || (row.tier === 1 && plan.needsReview)) throw mismatch();
    return {
      notebookState: state,
      html: plan.html,
      expected: plan.matches,
      protection: plan.protection,
    };
  }

  async apply(
    row: Row,
    {
      notebookState: { parent, item: current, create, body },
      html,
      expected,
    }: Awaited<ReturnType<NativeNotebookWrites['preflight']>>,
    check: Check,
    saveStarted: () => void,
    track: Track,
  ) {
    let item = current;
    if (parent.deleted || parent.hasChanged()) throw mismatch();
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
    await item.save({ notifierData: { mcpNotebookWrite: true } });
    await item.reload(['primaryData', 'note'], true);
    check();
    const saved: string = item.getNote();
    if (!expected && html !== null && saved !== html) throw new BridgeError('NATIVE_FAILED');
    const parsed = expected ? parseNotebook(saved).note : undefined;
    if (expected && (!parsed || !expected(parsed))) throw new BridgeError('NATIVE_FAILED');
    if (parent.deleted || parent.hasChanged()) throw mismatch();
    const prior =
      row.capability !== NOTEBOOK_MY_NOTES && body && html !== null ? parseNotebook(body).note : undefined;
    const next = prior && (parsed ?? parseNotebook(saved).note);
    let protection;
    if (prior && next) {
      const present = notebookFingerprints(next, this.hash);
      protection = {
        key: notebookProtectionKey(row.identity, row.target.key, this.hash),
        present: new Set([...notebookFingerprints(prior, this.hash)].filter((part) => present.has(part))),
      };
    }
    const { notebook } = row.details;
    return {
      item,
      protection,
      after: {
        afterHash: this.hash(saved),
        afterGuard: noteEtag(item, saved, this.hash),
        ...(notebook.baseline && parsed
          ? {
              details: {
                notebook: {
                  ...notebook,
                  baseline: notebookBaseline(saved, parsed, notebook.baseline.outside),
                },
              },
            }
          : {}),
      },
    };
  }

  async reconcile(row: Row, check: Check) {
    let state;
    try {
      state = await this.inspect(row, check, true);
    } catch (error) {
      if (error instanceof BridgeError && error.code === 'STATE_CHANGED') return 'unknown';
      throw error;
    }
    const { item, body, create } = state;
    const { notebook } = row.details;
    const guard = item ? noteEtag(item, body!, this.hash) : null;
    if (
      item &&
      Boolean(item.deleted) === (notebook.created && !!row.reverses) &&
      row.afterGuard === guard &&
      row.afterHash === this.hash(body!)
    )
      return 'committed';
    if (create ? !item : item && !item.deleted && guard === row.baseGuard) return 'failed';
    return 'unknown';
  }
}

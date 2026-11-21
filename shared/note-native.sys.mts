/** Executes Library operation batches and their inverses through Zotero. */
import { BridgeError } from './gateway-error.sys.mjs';
import {
  destructiveChangeIds,
  libraryChangeIds,
  noteChange,
  type LibraryChange,
} from './capability-catalog.sys.mjs';
import { NativeDestructiveChanges } from './destructive-native.sys.mjs';
import { NativeLibraryChanges } from './library-change-native.sys.mjs';
import { NativeIdentifierAdds } from './item-identifier-native.sys.mjs';
import { ADD_BY_IDENTIFIER, type Identifier, type IdentifierLookup } from './item-identifier.sys.mjs';
import { NativeItemMetadata } from './item-metadata-native.sys.mjs';
import { NOTEBOOK_MY_NOTES, NOTEBOOK_WRITE } from './notebook-codec.sys.mjs';
import { assertOrdinaryNote } from './notebook-native.sys.mjs';
import { NativeNotebookWrites } from './notebook-write-native.sys.mjs';
import type { NotebookProtectionStore } from './notebook-protection.sys.mjs';
import { NOTE_HISTORY_LENGTH, previewExcerpt } from './item-metadata.sys.mjs';
import {
  BatchConflict,
  type AppliedChange,
  type Command,
  type OperationAdapter,
  type PreparedChange,
} from './note-mutation.sys.mjs';
import { noteEtag, type LibraryItem } from './library-read-contract.sys.mjs';
import {
  BEFORE_BYTES,
  beforeBytes,
  isDestructiveDetails,
  isLibraryChangeDetails,
  type DestructiveDetails,
  type OperationItem,
} from './operation-log.sys.mjs';

type Hash = (text: string) => string;

function paragraphs(text: string) {
  return (
    '<p>' +
    text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replace(/\r\n?|\n/g, '</p><p>') +
    '</p>'
  );
}
function append(before: string, addition: string) {
  const trimmed = before.trimEnd();
  const end =
    before.trimStart().startsWith('<div data-schema-version=') && trimmed.endsWith('</div>')
      ? trimmed.length - '</div>'.length
      : before.length;
  return before.slice(0, end) + addition + before.slice(end);
}
function mismatch(): never {
  throw new BridgeError('STATE_CHANGED');
}

export class NativeNoteAdapter implements OperationAdapter {
  private readonly libraryChanges: NativeLibraryChanges;
  private readonly destructive: NativeDestructiveChanges;
  private readonly metadata: NativeItemMetadata;
  private readonly identifierAdds: NativeIdentifierAdds;
  private readonly notebookWrites: NativeNotebookWrites;
  constructor(
    private readonly zotero: any,
    private readonly hash: Hash,
    schedule: ConstructorParameters<typeof NativeIdentifierAdds>[3],
    private readonly protection: NotebookProtectionStore,
  ) {
    this.libraryChanges = new NativeLibraryChanges(zotero, hash);
    this.destructive = new NativeDestructiveChanges(zotero, hash);
    this.metadata = new NativeItemMetadata(zotero, hash);
    this.identifierAdds = new NativeIdentifierAdds(zotero, hash, this.libraryChanges, schedule);
    this.notebookWrites = new NativeNotebookWrites(zotero, hash, protection);
  }

  resetNotebookProtection() {
    return this.protection.reset();
  }

  private lookup(identity: LibraryItem) {
    return this.zotero.Items.getByLibraryAndKeyAsync(identity.libraryID, identity.key);
  }

  private editable(item: any, libraryID: number) {
    if (!item.isEditable() || !this.zotero.Libraries.get(libraryID)?.editable)
      throw new BridgeError('FORBIDDEN');
  }

  private async parent(item: any, check: () => void, strict: boolean) {
    if (!item?.parentID) return null;
    const parent = await this.zotero.Items.getAsync(item.parentID);
    check();
    if (!parent || parent.deleted || parent.libraryID !== item.libraryID) {
      if (strict) mismatch();
      return null;
    }
    return parent;
  }

  private async title(parent: any, check: () => void) {
    if (!parent) return null;
    await parent.loadDataType('itemData');
    check();
    return String(parent.getDisplayTitle());
  }

  private checkedBody(item: any, baseEtag: string): string {
    if (!item?.isNote() || item.deleted || item.hasChanged()) mismatch();
    const html: string = item.getNote();
    if (noteEtag(item, html, this.hash) !== baseEtag) mismatch();
    return html;
  }

  lookupIdentifier(identifier: Identifier, signal: AbortSignal) {
    return this.identifierAdds.lookup(identifier, signal);
  }

  async prepare(command: Command, check: () => void, lookup?: IdentifierLookup): Promise<PreparedChange> {
    check();
    if (command.capability === ADD_BY_IDENTIFIER) return this.identifierAdds.prepare(command, check, lookup);
    if (destructiveChangeIds.some((id) => id === command.capability))
      return this.destructive.prepare(command, check);
    if (libraryChangeIds.includes(command.capability as LibraryChange['capability']))
      return this.libraryChanges.prepare(command, check);
    if (command.capability === 'metadata.edit') return this.metadata.prepare(command, check);
    if (command.capability === NOTEBOOK_WRITE || command.capability === NOTEBOOK_MY_NOTES)
      return this.notebookWrites.prepare(command, check);
    const { libraryID, key } = command.subject;
    if (key === undefined) throw new BridgeError('INVALID_INPUT');
    const item = await this.lookup({ libraryID, key });
    check();
    const replacement = command.capability === 'note.replace';
    if (command.source) {
      const source = command.source;
      if (!source.afterGuard || (command.capability !== 'note.create' && source.before === null))
        throw new BridgeError('FORBIDDEN');
      const guard = command.undoGuard ?? source.afterGuard;
      const parent = await this.parent(item, check, false);
      let beforeHTML = null;
      if (item?.isNote() && !item.deleted && !item.hasChanged()) {
        await item.loadDataType('note');
        check();
        const html: string = item.getNote();
        assertOrdinaryNote(html);
        if (noteEtag(item, html, this.hash) === guard) beforeHTML = html;
      }
      if (source.before !== null) assertOrdinaryNote(source.before);
      return {
        target: source.target,
        baseGuard: guard,
        before: null,
        afterHash: source.before === null ? source.afterHash : this.hash(source.before),
        ...(replacement ? { details: this.replacementDetails(beforeHTML, source.before!) } : {}),
        preview: {
          parentTitle: await this.title(parent, check),
          beforeHTML,
          afterHTML: source.before,
          text: null,
        },
      };
    }
    const change = noteChange(command.input);
    const create = change.capability === 'note.create';
    if (!item || item.deleted) mismatch();
    this.editable(item, command.subject.libraryID);
    if (create && !item.isRegularItem()) throw new BridgeError('INVALID_INPUT');
    const target = create
      ? { libraryID: change.parent.libraryID, key: this.zotero.Utilities.generateObjectKey() }
      : change.item;
    let before = null;
    if (create) {
      if (await this.lookup(target)) mismatch();
      check();
    } else {
      if (!item.isNote()) mismatch();
      await item.loadDataType('note');
      check();
      before = this.checkedBody(item, change.baseEtag);
      assertOrdinaryNote(before);
    }
    const parent = create ? item : await this.parent(item, check, true);
    const addition = paragraphs(change.text);
    assertOrdinaryNote(before === null || replacement ? addition : append(before, addition));
    const retained = before !== null && beforeBytes(before) <= BEFORE_BYTES ? before : null;
    return {
      target,
      before: retained,
      baseGuard: create ? null : change.baseEtag,
      afterHash: this.hash(before === null || replacement ? addition : append(before, addition)),
      ...(replacement ? { details: this.replacementDetails(before, addition) } : {}),
      preview: {
        parentTitle: await this.title(parent, check),
        beforeHTML: replacement ? before : retained,
        afterHTML: replacement ? addition : null,
        text: replacement ? null : change.text,
      },
    };
  }

  private replacementDetails(beforeHTML: string | null, afterHTML: string) {
    return {
      replacement: {
        beforeHTML: previewExcerpt(beforeHTML, NOTE_HISTORY_LENGTH),
        afterHTML: previewExcerpt(afterHTML, NOTE_HISTORY_LENGTH)!,
      },
    };
  }

  private async checkTarget(row: OperationItem, check: () => void) {
    check();
    const item = await this.lookup(row.subject);
    check();
    if (!item || item.hasChanged()) mismatch();
    await item.reload(['primaryData'], true);
    check();
    if (!item || item.deleted) mismatch();
    this.editable(item, row.subject.libraryID);
    if (row.capability === 'note.create' && !row.reverses) {
      if (!item.isRegularItem() || (await this.lookup(row.target))) mismatch();
      check();
      return { item, body: null, parent: null };
    }
    if (!item.isNote()) mismatch();
    await item.loadDataType('note');
    await item.reload(['note'], true);
    const parent = await this.parent(item, check, true);
    check();
    const body = this.checkedBody(item, row.baseGuard!);
    assertOrdinaryNote(body);
    return { item, body, parent };
  }

  async describe(row: OperationItem, check: () => void) {
    if (isDestructiveDetails(row.details))
      return this.destructive.describe({ ...row, details: row.details }, check);
    if (row.details && 'notebook' in row.details)
      return this.notebookWrites.describe({ ...row, details: row.details }, check);
    if (isLibraryChangeDetails(row.details))
      return this.libraryChanges.describe({ ...row, details: row.details }, check);
    return row.capability === 'metadata.edit' ? this.metadata.describe(row, check) : {};
  }

  private noteAfter(item: any) {
    const html: string = item.getNote();
    return { afterHash: this.hash(html), afterGuard: noteEtag(item, html, this.hash) };
  }

  async execute(...[work, check, arm, saveStarted, seal]: Parameters<OperationAdapter['execute']>) {
    const touched = new Map<any, Set<string>>();
    const created = new Map<any, { manager: any; id?: number }>();
    const track = (object: any, types: string[], manager?: any) => {
      if (manager) created.set(object, { manager });
      else {
        const fields = touched.get(object) ?? new Set<string>();
        for (const type of types) fields.add(type);
        touched.set(object, fields);
      }
    };
    const reloadTouched = () =>
      Promise.allSettled(
        [...touched].map(async ([object, types]) => {
          await object.reload([...types], true);
        }),
      );
    const destructiveConflict = (id: string, error: unknown): never => {
      if (error instanceof BridgeError && error.code === 'TARGET_GONE')
        throw new BatchConflict([], new Map(), new Set([id]));
      if (error instanceof BridgeError && error.code === 'STATE_CHANGED') throw new BatchConflict([id]);
      throw error;
    };
    const merge = work.find(({ row }) => row.capability === 'item.merge');
    if (merge && work.length !== 1) throw new BridgeError('INVALID_INPUT');
    if (merge && !merge.row.reverses) {
      const { row } = merge;
      if (!row.details || !('merge' in row.details)) throw new BridgeError('NATIVE_FAILED');
      const target = { ...row, details: row.details };
      await this.destructive.preflight(target, check).catch((error) => destructiveConflict(row.id, error));
      await arm();
      let started = false;
      try {
        const after = await this.destructive.merge(
          target,
          check,
          () => {
            started = true;
            saveStarted();
          },
          track,
        );
        await seal([after]);
      } catch (error) {
        if (!started) destructiveConflict(row.id, error);
        // A merge can leave dirty objects even when its transaction rolls back.
        await reloadTouched();
        throw new BridgeError('NATIVE_FAILED');
      }
      return;
    }
    let rolledBack = false;
    const pruneProtection = new Map<string, ReadonlySet<string>>();
    const mutate = async () => {
      this.zotero.DB.addCurrentCallback('rollback', () => {
        rolledBack = true;
      });
      const preflight = async () => {
        const conflicts: string[] = [];
        const duplicates = new Map<string, string>();
        const gone = new Set<string>();
        const items = [];
        for (const { command, row, identifierMetadata, notebookDictionaryGuard } of work) {
          try {
            if (isDestructiveDetails(row.details)) {
              await this.destructive.preflight({ ...row, details: row.details }, check);
              items.push(null);
              continue;
            }
            if (row.details && 'identifier' in row.details) {
              const state = await this.identifierAdds.preflight(
                command,
                { ...row, details: row.details },
                identifierMetadata,
                check,
              );
              if (state.duplicateKey) duplicates.set(row.id, state.duplicateKey);
              items.push(state);
              continue;
            }
            if (row.details && 'notebook' in row.details) {
              items.push(
                await this.notebookWrites.preflight(
                  command,
                  { ...row, details: row.details },
                  notebookDictionaryGuard,
                  check,
                ),
              );
              continue;
            }
            items.push(
              row.capability === 'metadata.edit'
                ? await this.metadata.preflight(row, check)
                : isLibraryChangeDetails(row.details)
                  ? await this.libraryChanges.preflight({ ...row, details: row.details }, check)
                  : await this.checkTarget(row, check),
            );
          } catch (error) {
            if (error instanceof BridgeError && error.code === 'STATE_CHANGED') conflicts.push(row.id);
            else if (error instanceof BridgeError && error.code === 'TARGET_GONE') gone.add(row.id);
            else throw error;
          }
        }
        if (conflicts.length || duplicates.size || gone.size)
          throw new BatchConflict(conflicts, duplicates, gone);
        return items;
      };
      await preflight();
      await arm();
      // A filesystem await separates the marker from the first native write.
      const items = await preflight();
      const rememberProtection = new Map<string, string[]>();
      for (const state of items) {
        if (state && 'notebookState' in state && state.protection)
          rememberProtection.set(state.protection.key, state.protection.parts);
      }
      // Seal review evidence before the notes lose their reviewed status.
      if (rememberProtection.size) await this.protection.replace(rememberProtection);
      const auxiliaryNotes = new Map<any, { before: string; indexes: number[] }>();
      for (const [index, state] of items.entries()) {
        if (!state || !('collection' in state) || !state.item?.isNote()) continue;
        const note = state.item;
        let entry = auxiliaryNotes.get(note);
        if (!entry) {
          await note.loadDataType('note');
          await note.reload(['note'], true);
          check();
          entry = { before: this.noteAfter(note).afterGuard, indexes: [] };
          auxiliaryNotes.set(note, entry);
        }
        entry.indexes.push(index);
      }
      const noteRows = new Map<any, number>();
      const after: AppliedChange[] = [];
      const destructiveRows: { row: OperationItem & { details: DestructiveDetails }; index: number }[] = [];
      for (const [index, { command, row, identifierMetadata }] of work.entries()) {
        check();
        if (isDestructiveDetails(row.details)) {
          const target = { ...row, details: row.details };
          after.push(
            await this.destructive
              .apply(command, target, check, saveStarted, track)
              .catch((error) => destructiveConflict(row.id, error)),
          );
          destructiveRows.push({ row: target, index });
          continue;
        }
        const state = items[index]!;
        if ('identifierAdd' in state && row.details && 'identifier' in row.details) {
          after.push(
            await this.identifierAdds.apply(
              { ...row, details: row.details },
              state,
              identifierMetadata,
              check,
              saveStarted,
              track,
            ),
          );
          continue;
        }
        if ('metadataSelection' in state) {
          after.push(await this.metadata.apply(command, row, state, check, saveStarted, track));
          continue;
        }
        if ('notebookState' in state && row.details && 'notebook' in row.details) {
          const result = await this.notebookWrites
            .apply({ ...row, details: row.details }, state, check, saveStarted, track)
            .catch((error: unknown) => {
              if (error instanceof BridgeError && error.code === 'STATE_CHANGED')
                throw new BatchConflict([row.id]);
              throw error;
            });
          after.push(result.after);
          if (result.protection) pruneProtection.set(result.protection.key, result.protection.present);
          noteRows.set(result.item, index);
          continue;
        }
        if (isLibraryChangeDetails(row.details) && 'collection' in state) {
          after.push(
            await this.libraryChanges.apply(
              { ...row, details: row.details },
              state,
              check,
              saveStarted,
              (object, types, created) => track(object, types, created ? this.zotero.Collections : undefined),
            ),
          );
          continue;
        }
        if (!('body' in state)) throw new BridgeError('NATIVE_FAILED');
        const { item: current, body } = state;
        let item = current;
        const create = row.capability === 'note.create' && !row.reverses;
        if (create) {
          item = new this.zotero.Item('note');
          item.libraryID = row.target.libraryID;
          item.key = row.target.key;
          await item.loadPrimaryData();
          check();
          track(item, [], this.zotero.Items);
          track(current, ['childItems']);
          item.parentID = current.id;
        } else {
          track(item, ['primaryData', 'note']);
        }
        // Every selected precondition was checked before the first item was changed.
        if (row.capability === 'note.create' && row.reverses) {
          if (state.parent) track(state.parent, ['childItems']);
          item.deleted = true;
        } else if (command.source) item.setNote(command.source.before!);
        else {
          const addition = paragraphs(noteChange(command.input).text);
          item.setNote(create || row.capability === 'note.replace' ? addition : append(body!, addition));
        }
        saveStarted();
        await item.save();
        await item.reload(['primaryData', 'note'], true);
        check();
        after.push(this.noteAfter(item));
        noteRows.set(item, index);
      }
      // Auxiliary changes can update the note's timestamp even when they leave its HTML intact.
      for (const [note, { before, indexes }] of auxiliaryNotes) {
        await note.reload(['primaryData', 'note'], true);
        check();
        const fingerprint = this.noteAfter(note);
        const noteIndex = noteRows.get(note);
        if (noteIndex !== undefined) after[noteIndex] = fingerprint;
        for (const index of indexes) after[index]!.noteTransition = { before, after: fingerprint.afterGuard };
      }
      // A later selected operation must not invalidate a destructive inverse
      // within the same transaction (for example by touching a child or member).
      for (const { row, index } of destructiveRows) {
        const state = await this.destructive
          .reconcile({ ...row, afterGuard: after[index]!.afterGuard }, check)
          .catch((error) => destructiveConflict(row.id, error));
        if (state !== 'committed') throw new BatchConflict([row.id]);
      }
      await seal(after);
      check();
    };
    try {
      await this.zotero.DB.executeTransaction(async () => {
        try {
          await mutate();
        } finally {
          // A native rollback callback can clear an object's ID before executeTransaction rejects.
          for (const [object, entry] of created) entry.id = object.id;
        }
      });
    } catch (error) {
      if (rolledBack) {
        await Promise.allSettled(
          [...created.values()].map(async ({ manager, id }) => {
            if (id) manager.unload(id);
          }),
        );
        await reloadTouched();
      }
      // A late conflict can follow an earlier save in this transaction. Only report a
      // definite conflict after the native rollback callback confirms it.
      if (error instanceof BatchConflict && created.size + touched.size && !rolledBack)
        throw new BridgeError('NATIVE_FAILED');
      throw error;
    }
    // Pruning before commit could drop protection for a write that rolls back.
    if (pruneProtection.size) await this.protection.prune(pruneProtection).catch(() => {});
  }

  async reconcile(
    rows: readonly OperationItem[],
    check: () => void,
  ): ReturnType<OperationAdapter['reconcile']> {
    return this.zotero.DB.executeTransaction(async () => {
      const observations = [];
      for (const row of rows) {
        check();
        if (isDestructiveDetails(row.details)) {
          observations.push(await this.destructive.reconcile({ ...row, details: row.details }, check));
          continue;
        }
        if (row.capability === ADD_BY_IDENTIFIER) {
          observations.push(await this.identifierAdds.reconcile(row, check));
          continue;
        }
        if (row.capability === 'metadata.edit') {
          observations.push(await this.metadata.reconcile(row, check));
          continue;
        }
        if (row.details && 'notebook' in row.details) {
          observations.push(await this.notebookWrites.reconcile({ ...row, details: row.details }, check));
          continue;
        }
        if (isLibraryChangeDetails(row.details)) {
          observations.push(await this.libraryChanges.reconcile({ ...row, details: row.details }, check));
          continue;
        }
        const item = await this.lookup(row.target);
        check();
        if (!item) {
          observations.push(row.capability === 'note.create' && !row.reverses ? 'failed' : 'unknown');
          continue;
        }
        if (!item.isNote() || item.hasChanged()) return 'unknown';
        await item.reload(['primaryData', 'note'], true);
        check();
        if (item.hasChanged()) return 'unknown';
        const html: string = item.getNote();
        const etag = noteEtag(item, html, this.hash);
        const expectTrash = row.capability === 'note.create' && !!row.reverses;
        if (
          Boolean(item.deleted) === expectTrash &&
          row.afterGuard === etag &&
          row.afterHash === this.hash(html)
        )
          observations.push('committed');
        else if (!item.deleted && row.baseGuard === etag) observations.push('failed');
        else observations.push('unknown');
      }
      if (observations.every((value) => value === 'committed')) return 'committed';
      if (observations.every((value) => value === 'failed')) return 'failed';
      if (observations.length === 1 && typeof observations[0] === 'object') return observations[0];
      return 'unknown';
    });
  }
}

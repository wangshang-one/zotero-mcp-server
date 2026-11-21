/** Executes the two registered note capabilities and their inverses through Zotero. */
import { BridgeError } from './gateway-error.sys.mjs';
import { noteChange } from './capability-catalog.sys.mjs';
import {
  BatchConflict,
  type Command,
  type OperationAdapter,
  type PreparedChange,
} from './note-mutation.sys.mjs';
import { noteEtag, type LibraryItem } from './library-read-contract.sys.mjs';
import { BEFORE_BYTES, beforeBytes, type OperationItem } from './operation-log.sys.mjs';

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
  constructor(
    private readonly zotero: any,
    private readonly hash: Hash,
  ) {}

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

  async prepare(command: Command, check: () => void): Promise<PreparedChange> {
    check();
    const item = await this.lookup(command.subject);
    check();
    if (command.source) {
      if (command.capability !== 'note.create' && command.capability !== 'note.append')
        throw new BridgeError('INVALID_INPUT');
      const source = command.source;
      if (!source.afterEtag || (command.capability === 'note.append' && source.before === null))
        throw new BridgeError('FORBIDDEN');
      const parent = await this.parent(item, check, false);
      let beforeHTML = null;
      if (item?.isNote() && !item.deleted && !item.hasChanged()) {
        await item.loadDataType('note');
        check();
        const html: string = item.getNote();
        if (noteEtag(item, html, this.hash) === source.afterEtag) beforeHTML = html;
      }
      return {
        target: source.target,
        baseEtag: source.afterEtag,
        before: null,
        afterHash: source.before === null ? source.afterHash : this.hash(source.before),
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
    if (!item || item.deleted) {
      if (create) throw new BridgeError('FORBIDDEN');
      mismatch();
    }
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
    }
    const parent = create ? item : await this.parent(item, check, true);
    const addition = paragraphs(change.text);
    const retained = before !== null && beforeBytes(before) <= BEFORE_BYTES ? before : null;
    return {
      target,
      before: retained,
      baseEtag: create ? null : change.baseEtag,
      afterHash: this.hash(before === null ? addition : append(before, addition)),
      preview: {
        parentTitle: await this.title(parent, check),
        beforeHTML: retained,
        afterHTML: null,
        text: change.text,
      },
    };
  }

  private async checkTarget(row: OperationItem, check: () => void) {
    check();
    if (row.capability !== 'note.create' && row.capability !== 'note.append')
      throw new BridgeError('INVALID_INPUT');
    const item = await this.lookup(row.subject);
    check();
    if (!item || item.deleted) mismatch();
    this.editable(item, row.subject.libraryID);
    if (row.capability === 'note.create' && !row.reverses) {
      if (!item.isRegularItem() || (await this.lookup(row.target))) mismatch();
      check();
      return { item, body: null };
    }
    if (!item.isNote()) mismatch();
    await item.loadDataType('note');
    await this.parent(item, check, true);
    check();
    return { item, body: this.checkedBody(item, row.baseEtag!) };
  }

  async execute(...[work, check, arm, saveStarted, seal]: Parameters<OperationAdapter['execute']>) {
    await this.zotero.DB.executeTransaction(async () => {
      const preflight = async () => {
        const conflicts: string[] = [];
        const items = [];
        for (const { row } of work) {
          try {
            items.push(await this.checkTarget(row, check));
          } catch (error) {
            if (!(error instanceof BridgeError) || error.code !== 'STATE_CHANGED') throw error;
            conflicts.push(row.id);
          }
        }
        if (conflicts.length) throw new BatchConflict(conflicts);
        return items;
      };
      await preflight();
      await arm();
      // A filesystem await separates the marker from the first native write.
      const items = await preflight();
      const after = [];
      for (const [index, { command, row }] of work.entries()) {
        check();
        const { item: current, body } = items[index]!;
        let item = current;
        const create = row.capability === 'note.create' && !row.reverses;
        if (create) {
          item = new this.zotero.Item('note');
          item.libraryID = row.target.libraryID;
          item.key = row.target.key;
          await item.loadPrimaryData();
          check();
          item.parentID = current.id;
        }
        // Every selected precondition was checked before the first item was changed.
        if (row.capability === 'note.create' && row.reverses) item.deleted = true;
        else if (command.source) item.setNote(command.source.before!);
        else {
          const addition = paragraphs(noteChange(command.input).text);
          item.setNote(create ? addition : append(body!, addition));
        }
        saveStarted();
        await item.save();
        await item.reload(['primaryData', 'note'], true);
        check();
        const html: string = item.getNote();
        after.push({ afterHash: this.hash(html), afterEtag: noteEtag(item, html, this.hash) });
      }
      await seal(after);
      check();
    });
  }

  async reconcile(
    rows: readonly OperationItem[],
    check: () => void,
  ): ReturnType<OperationAdapter['reconcile']> {
    return this.zotero.DB.executeTransaction(async () => {
      const observations = [];
      for (const row of rows) {
        check();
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
          row.afterEtag === etag &&
          row.afterHash === this.hash(html)
        )
          observations.push('committed');
        else if (!item.deleted && row.baseEtag === etag) observations.push('failed');
        else observations.push('unknown');
      }
      if (observations.every((value) => value === 'committed')) return 'committed';
      if (observations.every((value) => value === 'failed')) return 'failed';
      return 'unknown';
    });
  }
}

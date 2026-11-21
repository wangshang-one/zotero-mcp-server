/** Note writes through Zotero's item and transaction APIs. */
import { BridgeError } from './gateway-error.sys.mjs';
import {
  NOTE_BEFORE_BYTES,
  noteBytes,
  type NoteAdapter,
  type NoteChange,
  type NotePreview,
} from './note-mutation.sys.mjs';
import { noteEtag, type LibraryItem } from './library-read-contract.sys.mjs';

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

function wrapperEnd(html: string) {
  if (!html.trimStart().startsWith('<div data-schema-version=')) return;
  const trimmed = html.trimEnd();
  if (trimmed.endsWith('</div>')) return trimmed.length - '</div>'.length;
}

function append(before: string, addition: string) {
  const end = wrapperEnd(before) ?? before.length;
  return before.slice(0, end) + addition + before.slice(end);
}

export class NativeNoteAdapter implements NoteAdapter {
  constructor(
    private readonly zotero: any,
    private readonly hash: Hash,
  ) {}

  private lookup(identity: LibraryItem) {
    return this.zotero.Items.getByLibraryAndKeyAsync(identity.libraryID, identity.key);
  }

  private async item(change: NoteChange, check: () => void) {
    const identity = change.kind === 'create' ? change.parent : change.item;
    check();
    const item = await this.lookup(identity);
    check();
    if (!item || item.deleted)
      throw new BridgeError(change.kind === 'append' ? 'STATE_CHANGED' : 'FORBIDDEN');
    if (!item.isEditable() || !this.zotero.Libraries.get(identity.libraryID)?.editable)
      throw new BridgeError('FORBIDDEN');
    if (change.kind === 'create' && !item.isRegularItem()) throw new BridgeError('INVALID_INPUT');
    if (change.kind === 'append') {
      if (!item.isNote()) throw new BridgeError('STATE_CHANGED');
      await item.loadDataType('note');
      check();
      this.checkedBody(item, change.baseEtag);
    }
    return item;
  }

  private checkedBody(item: any, baseEtag: string): string {
    const html: string = item.getNote();
    if (item.deleted || noteEtag(item, html, this.hash) !== baseEtag) throw new BridgeError('STATE_CHANGED');
    if (noteBytes(html) > NOTE_BEFORE_BYTES) throw new BridgeError('RESULT_TOO_LARGE');
    return html;
  }

  private async parent(item: any, check: () => void) {
    if (!item.parentID) return null;
    const parent = await this.zotero.Items.getAsync(item.parentID);
    check();
    if (!parent || parent.deleted || parent.libraryID !== item.libraryID) throw new BridgeError('FORBIDDEN');
    return parent;
  }

  async prepare(change: NoteChange, check: () => void): Promise<NotePreview> {
    const item = await this.item(change, check);
    let parent = item;
    if (change.kind === 'append') parent = await this.parent(item, check);
    if (parent) {
      await parent.loadDataType('itemData');
      check();
    }
    const target =
      change.kind === 'create'
        ? { libraryID: change.parent.libraryID, key: this.zotero.Utilities.generateObjectKey() }
        : change.item;
    const beforeHTML = change.kind === 'append' ? this.checkedBody(item, change.baseEtag) : null;
    const addition = paragraphs(change.text);
    const html = beforeHTML === null ? addition : append(beforeHTML, addition);
    return {
      target,
      parentTitle: parent ? String(parent.getDisplayTitle()) : null,
      beforeHTML,
      after: { hash: this.hash(html), bytes: noteBytes(html) },
    };
  }

  async execute(
    change: NoteChange,
    preview: NotePreview,
    check: () => void,
    armSave: () => Promise<void>,
    saveStarted: () => void,
  ) {
    await this.zotero.DB.executeTransaction(async () => {
      const current = await this.item(change, check);
      const addition = paragraphs(change.text);
      let item = current;
      if (change.kind === 'create') {
        if (await this.lookup(preview.target)) throw new BridgeError('STATE_CHANGED');
        check();
        item = new this.zotero.Item('note');
        item.libraryID = preview.target.libraryID;
        item.key = preview.target.key;
        // Native setters require primary data to have been loaded for this key.
        await item.loadPrimaryData();
        check();
      } else {
        await this.parent(current, check);
      }
      check();
      await armSave();
      check();
      if (current.deleted || !current.isEditable() || !this.zotero.Libraries.get(current.libraryID)?.editable)
        throw new BridgeError('FORBIDDEN');
      const html =
        change.kind === 'create' ? addition : append(this.checkedBody(item, change.baseEtag), addition);
      if (change.kind === 'create') item.parentID = current.id;
      item.setNote(html);
      saveStarted();
      await item.save();
    });
  }

  async reconcile(
    row: Parameters<NoteAdapter['reconcile']>[0],
    check: () => void,
  ): ReturnType<NoteAdapter['reconcile']> {
    return this.zotero.DB.executeTransaction(async () => {
      check();
      const item = await this.lookup(row.target);
      check();
      if (!item) return row.kind === 'create' ? 'failed' : 'unknown';
      // Reload durable state after a rejected transaction. Leave unsaved changes alone.
      if (!item.isNote() || item.hasChanged()) return 'unknown';
      await item.reload(['primaryData', 'note'], true);
      check();
      if (item.deleted || item.hasChanged()) return 'unknown';
      const html: string = item.getNote();
      const matches = (body: string) =>
        row.after?.bytes === noteBytes(body) && row.after.hash === this.hash(body);
      if (matches(html)) return 'committed';
      // Zotero can wrap a new note body in its schema container.
      if (row.kind === 'create') {
        const end = wrapperEnd(html);
        const start = html.indexOf('>');
        if (end !== undefined && start >= 0 && start < end && matches(html.slice(start + 1, end)))
          return 'committed';
      }
      if (row.base?.hash === noteEtag(item, html, this.hash)) return 'failed';
      return 'unknown';
    });
  }
}

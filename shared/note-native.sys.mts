/** Business writes through Zotero JavaScript API only. No SQL, marker fields,
 * hidden tags, indexing, downloads or metadata edits. Plain text is escaped. */
import { BridgeError } from './gateway-error.sys.mjs';
import type { NoteAdapter, NoteChange, NotePreview } from './note-mutation.sys.mjs';
import type { LibraryItem } from './library-read-contract.sys.mjs';
export class NativeNoteAdapter implements NoteAdapter {
  constructor(
    private readonly zotero: any,
    private readonly revision: () => number,
  ) {}
  private html(text: string) {
    return (
      '<p>' +
      text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\n', '</p><p>') +
      '</p>'
    );
  }
  private async item(identity: LibraryItem, check: () => void) {
    check();
    const item = await this.zotero.Items.getByLibraryAndKeyAsync(identity.libraryID, identity.key);
    check();
    if (
      !item ||
      item.deleted ||
      !item.isEditable() ||
      !this.zotero.Libraries.get(identity.libraryID)?.editable
    )
      throw new BridgeError('FORBIDDEN');
    return item;
  }
  private async snapshot(change: NoteChange, check: () => void) {
    const item = await this.item(change.kind === 'create' ? change.parent : change.item, check);
    if ((change.kind === 'create' && !item.isRegularItem()) || (change.kind === 'edit' && !item.isNote()))
      throw new BridgeError('INVALID_INPUT');
    if (change.kind === 'edit') await item.loadDataType('note');
    check();
    let parent: LibraryItem | null = null;
    if (item.parentID) {
      const owner = await this.zotero.Items.getAsync(item.parentID);
      check();
      if (!owner || owner.deleted) throw new BridgeError('FORBIDDEN');
      parent = { libraryID: owner.libraryID, key: owner.key };
    }
    const before = change.kind === 'edit' ? item.getNote() : null;
    if (before !== null && new TextEncoder().encode(before).length > 65536)
      throw new BridgeError('RESULT_TOO_LARGE');
    return {
      item,
      parent,
      before,
      version: JSON.stringify([
        this.revision(),
        item.libraryID,
        item.key,
        item.parentKey || null,
        item.dateModified,
        item.version,
        item.clientVersion,
        before === null ? null : this.zotero.Utilities.Internal.md5(before),
      ]),
    };
  }
  async prepare(change: NoteChange, check: () => void): Promise<NotePreview> {
    const current = await this.snapshot(change, check);
    const identity =
      change.kind === 'create'
        ? { libraryID: change.parent.libraryID, key: this.zotero.Utilities.generateObjectKey() }
        : change.item;
    return {
      target: identity,
      parent: change.kind === 'create' ? change.parent : current.parent,
      before: current.before,
      after: this.html(change.text),
      version: current.version,
    };
  }
  async execute(change: NoteChange, preview: NotePreview, check: () => void) {
    await this.zotero.DB.executeTransaction(async () => {
      const current = await this.snapshot(change, check);
      check();
      if (current.version !== preview.version || current.before !== preview.before)
        throw new BridgeError('STATE_CHANGED');
      let item = current.item;
      if (change.kind === 'create') {
        if (await this.zotero.Items.getByLibraryAndKeyAsync(preview.target.libraryID, preview.target.key))
          throw new BridgeError('STATE_CHANGED');
        check();
        item = new this.zotero.Item('note');
        item.libraryID = preview.target.libraryID;
        item.key = preview.target.key;
        // Setting a native key identifies the unsaved object. Public native
        // loadPrimaryData marks a missing key's data loaded before setters;
        // otherwise parentID/setNote throw UnloadedDataException.
        await item.loadPrimaryData();
        check();
        item.parentID = current.item.id;
      }
      check();
      item.setNote(preview.after);
      await item.save();
      // A cancellation/revocation after save is not a rollback request.
    });
  }
}

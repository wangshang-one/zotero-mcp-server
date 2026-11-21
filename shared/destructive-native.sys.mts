/** Confirmed Zotero trash and duplicate merge operations. */
import { destructiveChange } from './capability-catalog.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { METADATA_PREVIEW_LENGTH, previewExcerpt, type MetadataPreview } from './item-metadata.sys.mjs';
import type { LibraryItem } from './library-read-contract.sys.mjs';
import {
  DEFINITIONS_MARKER,
  DEFINITIONS_TAG,
  METRICS_MARKER,
  metricsTag,
  parseMetrics,
  tableMarkers,
} from './metrics-codec.sys.mjs';
import type {
  AppliedChange,
  ChangePreview,
  Command,
  OperationLabels,
  PreparedChange,
} from './note-mutation.sys.mjs';
import {
  BATCH_ITEMS,
  parseCollectionTrashBefore,
  parseMergeBefore,
  type DestructiveDetails,
  type MergeBefore,
  type OperationItem,
} from './operation-log.sys.mjs';

type Row = Pick<OperationItem, 'target' | 'reverses'> & { details: DestructiveDetails };
type MergeRow = Row & { details: Extract<DestructiveDetails, { merge: unknown }> };
type Check = () => void;
type Track = (object: any, types: string[], manager?: any) => void;
type ItemTree = { item: any; children: any[]; ancestors: any[] };
type CollectionTree = { entries: { collection: any; members: number[] }[]; ancestors: any[] };
type MergeState = { trees: ItemTree[]; incoming: any[] };
type State = { guard: string } & (
  | { trash: ItemTree }
  | { collectionTrash: CollectionTree }
  | { merge: MergeState }
);
const itemTypes = [
  'primaryData',
  'itemData',
  'creators',
  'tags',
  'relations',
  'collections',
  'note',
  'childItems',
];
const collectionTypes = ['primaryData', 'childCollections', 'childItems'];
const mismatch = (): never => {
  throw new BridgeError('STATE_CHANGED');
};
const excerpt = (value: string) => previewExcerpt(value, METADATA_PREVIEW_LENGTH)!;
const keyOrder = (a: any, b: any) => a.key.localeCompare(b.key);
const relationJSON = (relations: Record<string, string[]>) =>
  Object.fromEntries(
    Object.keys(relations)
      .sort()
      .map((key) => [key, [...relations[key]!].sort()]),
  );

function canonicalJSON(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  );
}

function itemJSON(item: any): Record<string, unknown> {
  return item.toJSON({ mode: 'full', skipStorageProperties: true });
}

function canonicalItem(json: Record<string, unknown>) {
  const value = { ...json };
  if (Array.isArray(json.tags))
    value.tags = [...json.tags]
      .sort((a, b) => (a.tag < b.tag ? -1 : Number(a.tag > b.tag)))
      .map(canonicalJSON);
  if (Array.isArray(json.collections)) value.collections = [...json.collections].sort();
  if (Array.isArray(json.creators)) value.creators = json.creators.map(canonicalJSON);
  if (json.relations) value.relations = relationJSON(json.relations as Record<string, string[]>);
  return canonicalJSON(value);
}

const hiddenFields = new Set([
  'key',
  'version',
  'dateModified',
  'deleted',
  'tags',
  'collections',
  'relations',
  'inPublications',
]);
const display = (value: unknown) =>
  value === undefined || value === ''
    ? null
    : excerpt(typeof value === 'string' ? value : JSON.stringify(value));
const relationEntries = (
  relations: Record<string, string[]>,
  include: (predicate: string, uri: string) => boolean = () => true,
) =>
  Object.entries(relations).flatMap(([predicate, urls]) =>
    urls.filter((uri) => include(predicate, uri)).map((uri) => JSON.stringify([predicate, uri])),
  );
const sortedUnique = (values: string[]) => [...new Set(values)].sort();

function mergeFields(json: Record<string, unknown>, after: Record<string, unknown>) {
  const fields = [...new Set([...Object.keys(json), ...Object.keys(after)])].filter(
    (key) => !hiddenFields.has(key),
  );
  return fields
    .filter((key) => key === 'title' || key === 'creators' || json[key] || after[key])
    .sort(
      (a, b) =>
        Number(b === 'title') - Number(a === 'title') ||
        Number(b === 'dateAdded') - Number(a === 'dateAdded') ||
        a.localeCompare(b),
    )
    .slice(0, BATCH_ITEMS)
    .map((field): MetadataPreview => ({ field, before: display(json[field]), after: display(after[field]) }));
}

function proposedMaster([master, ...others]: Record<string, unknown>[]) {
  const tags = new Map<string, number>();
  const collections = new Set<string>();
  for (const item of [master!, ...others]) {
    for (const { tag, type = 0 } of item.tags as { tag: string; type?: number }[])
      tags.set(tag, Math.min(tags.get(tag) ?? type, type));
    for (const key of item.collections as string[]) collections.add(key);
  }
  return {
    ...master,
    dateAdded: [master!, ...others].map(({ dateAdded }) => dateAdded).sort()[0],
    tags: [...tags].map(([tag, type]) => ({ tag, type })),
    collections: [...collections],
  };
}

function protectNote(item: any, merge: boolean) {
  if (merge && item.getTags().some(({ tag }: { tag: string }) => metricsTag(tag)))
    throw new BridgeError('FORBIDDEN');
  if (!item.isNote()) return;
  const html = item.getNote();
  const markers = tableMarkers(html);
  if (
    markers.includes(DEFINITIONS_MARKER) ||
    item.getTags().some(({ tag }: { tag: string }) => tag === DEFINITIONS_TAG)
  )
    throw new BridgeError('FORBIDDEN');
  if (!markers.includes(METRICS_MARKER)) return;
  const { table } = parseMetrics(html);
  if (
    merge ||
    !table ||
    table.rows
      .find(([field]) => field === 'status')!
      .slice(1)
      .some((status) => status !== 'unreviewed')
  )
    throw new BridgeError('FORBIDDEN');
}

export class NativeDestructiveChanges {
  constructor(
    private readonly zotero: any,
    private readonly hash: (text: string) => string,
  ) {}

  private editable(object: any) {
    const library = this.zotero.Libraries.get(object.libraryID);
    if (!library?.editable || library.hasTrash === false || !object.isEditable())
      throw new BridgeError('FORBIDDEN');
  }

  private async lookup(manager: any, target: LibraryItem, check: Check, inverse: boolean) {
    const object = await manager.getByLibraryAndKeyAsync(target.libraryID, target.key);
    check();
    if (!object) throw new BridgeError(inverse ? 'TARGET_GONE' : 'STATE_CHANGED');
    return object;
  }

  private async refreshItem(item: any, check: Check) {
    if (!item || item.hasChanged()) mismatch();
    await item.loadAllData(true);
    check();
  }

  private async refreshCollection(collection: any, check: Check) {
    if (!collection || collection.hasChanged()) mismatch();
    for (const type of collectionTypes) await collection.loadDataType(type);
    await collection.reload(collectionTypes, true);
    check();
  }

  private async ancestors(object: any, manager: any, check: Check) {
    const result = [];
    const seen = new Set([object.id]);
    let id = object.parentID;
    while (id) {
      const parent = await manager.getAsync(id);
      if (!parent || parent.hasChanged() || parent.libraryID !== object.libraryID || seen.has(id)) mismatch();
      await parent.loadDataType('primaryData');
      await parent.reload(['primaryData'], true);
      check();
      seen.add(id);
      result.push(parent);
      id = parent.parentID;
    }
    return result;
  }

  private async itemTree(target: LibraryItem, check: Check, inverse: boolean): Promise<ItemTree> {
    const manager = this.zotero.Items;
    const item = await this.lookup(manager, target, check, inverse);
    const children = [];
    const seen = new Set([item.id]);
    const queue = [item];
    for (const current of queue) {
      await this.refreshItem(current, check);
      if (current !== item) children.push(current);
      const ids = current.isRegularItem()
        ? [...current.getNotes(true), ...current.getAttachments(true)]
        : current.isFileAttachment()
          ? current.getAnnotations(true, true)
          : [];
      for (const id of ids) {
        const child = await manager.getAsync(id);
        if (!child || seen.has(id) || child.libraryID !== item.libraryID || child.parentID !== current.id)
          mismatch();
        seen.add(id);
        queue.push(child);
      }
    }
    return { item, children: children.sort(keyOrder), ancestors: await this.ancestors(item, manager, check) };
  }

  private async collectionTree(target: LibraryItem, check: Check, inverse: boolean): Promise<CollectionTree> {
    const manager = this.zotero.Collections;
    const root = await this.lookup(manager, target, check, inverse);
    const entries = [];
    const queue = [root];
    const seen = new Set([root.id]);
    for (const collection of queue) {
      await this.refreshCollection(collection, check);
      entries.push({
        collection,
        members: collection.getChildItems(true, true).sort((a: number, b: number) => a - b),
      });
      for (const id of collection.getChildCollections(true, true)) {
        const child = await manager.getAsync(id);
        if (!child || seen.has(id) || child.libraryID !== root.libraryID || child.parentID !== collection.id)
          mismatch();
        seen.add(id);
        queue.push(child);
      }
    }
    return { entries, ancestors: await this.ancestors(root, manager, check) };
  }

  private itemFingerprint({ item, children, ancestors }: ItemTree) {
    return [
      item.dateModified,
      [item, ...children].map((entry) => [
        entry.key,
        entry.parentKey || null,
        Boolean(entry.deleted),
        canonicalItem(itemJSON(entry)),
      ]),
      ancestors.map((entry) => [entry.key, Boolean(entry.deleted)]),
    ];
  }

  private async mergeState(row: MergeRow, check: Check): Promise<MergeState> {
    const trees = [];
    for (const target of [row.target, ...row.details.merge])
      trees.push(await this.itemTree(target, check, !!row.reverses));
    const treeItems = trees.flatMap(({ item, children }) => [item, ...children]);
    const known = new Set(treeItems.map(({ id }) => id));
    const incoming = [];
    for (const item of treeItems.filter((item) => item.isRegularItem() || item.isAttachment())) {
      const refs = await this.zotero.Relations.getByObject('item', this.zotero.URI.getItemURI(item));
      check();
      for (const { subject, predicate } of refs) {
        if (
          predicate === this.zotero.Relations.replacedItemPredicate ||
          subject.libraryID !== row.target.libraryID ||
          known.has(subject.id)
        )
          continue;
        await this.refreshItem(subject, check);
        known.add(subject.id);
        incoming.push(subject);
      }
    }
    return { trees, incoming: incoming.sort(keyOrder) };
  }

  private checkState(row: Row, state: State) {
    const inverse = !!row.reverses;
    if ('collectionTrash' in state) {
      const { entries, ancestors } = state.collectionTrash;
      if (Boolean(entries[0]!.collection.deleted) !== inverse || ancestors.some((parent) => parent.deleted))
        mismatch();
      for (const { collection } of entries) this.editable(collection);
    } else if ('merge' in state) {
      const { trees, incoming } = state.merge;
      const master = trees[0]!.item;
      for (const [index, { item, children }] of trees.entries()) {
        if (!item.isRegularItem() || item.parentID || master.itemTypeID !== item.itemTypeID)
          throw new BridgeError('INVALID_INPUT');
        if (Boolean(item.deleted) !== (inverse && index > 0)) mismatch();
        for (const entry of [item, ...children]) {
          this.editable(entry);
          if (!inverse) protectNote(entry, true);
        }
      }
      for (const item of incoming) this.editable(item);
    } else {
      const { item, children, ancestors } = state.trash;
      if (!item.isRegularItem() && !item.isNote() && !item.isAttachment())
        throw new BridgeError('INVALID_INPUT');
      this.editable(item);
      if (Boolean(item.deleted) !== inverse || ancestors.some((parent) => parent.deleted)) mismatch();
      if (!inverse) for (const entry of [item, ...children]) if (!entry.deleted) protectNote(entry, false);
    }
  }

  private async inspect(row: Row, check: Check): Promise<State> {
    const { details, reverses, target } = row;
    if ('collectionTrash' in details) {
      const tree = await this.collectionTree(target, check, !!reverses);
      const { entries, ancestors } = tree;
      const guard = this.hash(
        JSON.stringify([
          entries
            .map(({ collection, members }) => [
              collection.key,
              collection.name,
              collection.parentKey || null,
              Boolean(collection.deleted),
              members,
            ])
            .sort(([a], [b]) => a.localeCompare(b)),
          ancestors.map((parent) => [parent.key, parent.name, Boolean(parent.deleted)]),
        ]),
      );
      return { collectionTrash: tree, guard };
    }
    if ('merge' in details) {
      const merge = await this.mergeState({ ...row, details }, check);
      const { trees, incoming } = merge;
      const guard = this.hash(
        JSON.stringify([
          trees.map((tree) => this.itemFingerprint(tree)),
          incoming.map((item) => [item.key, item.dateModified, relationJSON(item.getRelations())]),
        ]),
      );
      return { merge, guard };
    }
    const tree = await this.itemTree(target, check, !!reverses);
    return { trash: tree, guard: this.hash(JSON.stringify(this.itemFingerprint(tree))) };
  }

  private affected(item: any): MergeBefore['affected'][number] {
    return {
      key: item.key,
      parent: item.parentKey || null,
      deleted: Boolean(item.deleted),
      note: item.isNote() ? item.getNote() : null,
      relations: item.getRelations(),
    };
  }

  private masterProof(json: Record<string, unknown>, state: MergeState, proposed = false) {
    const value = { ...json };
    for (const field of ['dateModified', 'version', 'relations', 'deleted']) delete value[field];
    value.tags = (json.tags as { tag: string; type?: number }[]).map(({ tag, type = 0 }) => ({ tag, type }));
    const items = state.trees.map(({ item }) => item);
    const uris = items.map((item) => this.zotero.URI.getItemURI(item));
    const replaced = this.zotero.Relations.replacedItemPredicate;
    // Verify external relations and replacement links independently of how
    // Zotero handles references between the items being merged.
    const related = (item: any) =>
      relationEntries(item.getRelations(), (predicate, uri) => predicate === replaced || !uris.includes(uri));
    const relations = proposed
      ? [...items.flatMap(related), ...uris.slice(1).map((uri) => JSON.stringify([replaced, uri]))]
      : related(items[0]);
    return this.hash(JSON.stringify([canonicalItem(value), sortedUnique(relations)]));
  }

  private mergeImpact(state: MergeState, json: Record<string, unknown>[], after: Record<string, unknown>) {
    const [master, ...others] = state.trees.map(({ item }) => item);
    const uri = (item: any) => this.zotero.URI.getItemURI(item);
    const masterURI = uri(master);
    const otherURIs = new Set(others.map(uri));
    const replaced = this.zotero.Relations.replacedItemPredicate;
    const external = (predicate: string, url: string) =>
      predicate === replaced || (url !== masterURI && !otherURIs.has(url));
    const kept = new Set(relationEntries(master.getRelations(), external));
    const added = new Set<string>();
    for (const other of others) {
      for (const entry of relationEntries(other.getRelations(), external))
        if (!kept.has(entry)) added.add(entry);
      const replacement = JSON.stringify([replaced, uri(other)]);
      if (!kept.has(replacement)) added.add(replacement);
    }
    const subjects = [...others, ...state.trees.flatMap(({ children }) => children), ...state.incoming];
    const moved = subjects.reduce(
      (count, item) =>
        count +
        Object.entries(item.getRelations() as Record<string, string[]>)
          .filter(([predicate]) => predicate !== replaced)
          .flatMap(([, urls]) => urls.filter((url) => otherURIs.has(url))).length,
      0,
    );
    const count = (field: 'tags' | 'collections') => {
      const kept = (json[0]![field] as unknown[]).length;
      return { kept, added: (after[field] as unknown[]).length - kept };
    };
    const canonicalAfter = canonicalItem(after);
    return {
      discarded: others.map((item, index) => ({
        item: excerpt(String(item.getDisplayTitle())) + ' (' + item.libraryID + ':' + item.key + ')',
        fields: Object.entries(canonicalItem(json[index + 1]!))
          .filter(
            ([field, value]) =>
              !hiddenFields.has(field) &&
              value !== '' &&
              value !== null &&
              value !== undefined &&
              (!Array.isArray(value) || value.length > 0) &&
              JSON.stringify(value) !== JSON.stringify(canonicalAfter[field]),
          )
          .map(([field, value]) => ({ field, before: display(value), after: display(after[field]) })),
      })),
      tags: count('tags'),
      collections: count('collections'),
      relations: { kept: kept.size, moved, added: added.size },
    };
  }

  async prepare(command: Command, check: Check): Promise<PreparedChange> {
    const change = command.source ? null : destructiveChange(command.input);
    const target = command.source?.target ?? {
      libraryID: command.subject.libraryID,
      key: command.subject.key!,
    };
    let details: DestructiveDetails;
    if (command.source) details = command.source.details as DestructiveDetails;
    else if (change?.capability === 'item.merge') details = { merge: change.others, preview: null };
    else if (change?.capability === 'collection.delete')
      details = { collectionTrash: { itemCount: 0, subcollectionCount: 0 }, preview: null };
    else details = { trash: true };
    const row = { target, details, reverses: command.source?.id ?? null };
    const state = await this.inspect(row, check);
    if (!command.source) this.checkState(row, state);
    let before = null;
    let afterHash = state.guard;
    let mergeImpact: ChangePreview['mergeImpact'];
    let labels: OperationLabels;
    if ('collectionTrash' in state && 'collectionTrash' in details) {
      const { entries, ancestors } = state.collectionTrash;
      if (!command.source) {
        const active = new Set([entries[0]!.collection.id]);
        const collections = entries
          .map(({ collection }) => collection)
          .filter((collection, index) => {
            if (index && (collection.deleted || !active.has(collection.parentID))) return false;
            active.add(collection.id);
            return true;
          });
        before = JSON.stringify(collections.map(({ key }) => key));
        const members = new Set<number>();
        for (const collection of collections)
          for (const id of collection.getChildItems(true, false)) members.add(id);
        details = {
          collectionTrash: { itemCount: members.size, subcollectionCount: collections.length - 1 },
          preview: collections.slice(1, BATCH_ITEMS + 1).map(({ name }) => excerpt(name)),
        };
      }
      labels = {
        collectionPath: [...ancestors]
          .reverse()
          .concat(entries[0]!.collection)
          .map((entry) => excerpt(entry.name))
          .join(' › '),
      };
    } else if ('merge' in state && 'merge' in details) {
      const [master, ...otherTrees] = state.merge.trees;
      const merge = details.merge;
      const json = state.merge.trees.map(({ item }) => itemJSON(item));
      const inverse = command.source?.before
        ? parseMergeBefore(command.source.before, target, merge)
        : undefined;
      const after = inverse?.master ?? proposedMaster(json);
      if (!command.source) {
        await this.mergeCollections(state.merge, check);
        afterHash = this.masterProof(after, state.merge, true);
        mergeImpact = this.mergeImpact(state.merge, json, after);
        if (otherTrees.every(({ children }) => children.every((child) => child.isNote()))) {
          const affected = [
            ...master!.children,
            ...otherTrees.flatMap(({ item, children }) => [item, ...children]),
            ...state.merge.incoming,
          ];
          const snapshot = JSON.stringify({
            master: json[0],
            affected: affected.map((item) => this.affected(item)),
          });
          try {
            parseMergeBefore(snapshot, target, merge);
            before = snapshot;
          } catch {
            // Native data outside the log's strict snapshot shape cannot be restored safely.
          }
        }
      }
      details = {
        merge,
        preview: {
          titles: otherTrees.map(({ item }) => excerpt(String(item.getDisplayTitle()))),
          fields: mergeFields(json[0]!, after),
        },
      };
      labels = { itemTitle: excerpt(String(master!.item.getDisplayTitle())) };
    } else if ('trash' in state) labels = { itemTitle: excerpt(String(state.trash.item.getDisplayTitle())) };
    else throw new BridgeError('NATIVE_FAILED');
    return {
      target,
      baseGuard: command.source?.afterGuard ?? state.guard,
      before,
      afterHash,
      details,
      preview: {
        labels,
        destructive: details,
        trashAutoEmptyDays: command.source ? undefined : this.trashAutoEmptyDays(),
        mergeImpact,
        parentTitle: null,
        beforeHTML: null,
        afterHTML: null,
        text: null,
      },
    };
  }

  private trashAutoEmptyDays() {
    const value = this.zotero.Prefs.get('trashAutoEmptyDays');
    return Number.isSafeInteger(value) ? Math.max(0, value) : 30;
  }

  private async mergeCollections({ trees }: MergeState, check: Check) {
    const ids = new Set(trees.flatMap(({ item }) => item.getCollections(true) as number[]));
    const collections = [];
    for (const id of ids) {
      const collection = await this.zotero.Collections.getAsync(id);
      check();
      if (!collection) mismatch();
      this.editable(collection);
      collections.push(collection);
    }
    return collections;
  }

  private async trackMerge(state: MergeState, check: Check, track: Track) {
    for (const { item, children } of state.trees) {
      track(item, itemTypes);
      for (const child of children) track(child, itemTypes);
    }
    for (const item of state.incoming) track(item, itemTypes);
    for (const collection of await this.mergeCollections(state, check)) track(collection, ['childItems']);
  }

  async describe({ target, details }: Row, check: Check): Promise<OperationLabels> {
    if ('collectionTrash' in details) {
      const manager = this.zotero.Collections;
      const collection = await manager.getByLibraryAndKeyAsync(target.libraryID, target.key);
      check();
      if (!collection) return {};
      const ancestors = await this.ancestors(collection, manager, check);
      return {
        collectionPath: ancestors
          .reverse()
          .concat(collection)
          .map((entry) => excerpt(entry.name))
          .join(' › '),
      };
    }
    const item = await this.zotero.Items.getByLibraryAndKeyAsync(target.libraryID, target.key);
    check();
    if (!item) return {};
    await item.loadDataType(item.isNote() ? 'note' : 'itemData');
    check();
    return { itemTitle: excerpt(String(item.getDisplayTitle())) };
  }

  async preflight(row: Row & Pick<OperationItem, 'baseGuard'>, check: Check) {
    const state = await this.inspect(row, check);
    if (state.guard !== row.baseGuard) mismatch();
    this.checkState(row, state);
    return state;
  }

  async merge(
    row: MergeRow & Pick<OperationItem, 'baseGuard' | 'afterHash' | 'before'>,
    check: Check,
    saveStarted: () => void,
    track: Track,
  ): Promise<AppliedChange> {
    const state = await this.preflight(row, check);
    if (!('merge' in state)) throw new BridgeError('NATIVE_FAILED');
    await this.trackMerge(state.merge, check, track);
    const [master, ...others] = state.merge.trees.map(({ item }) => item);
    saveStarted();
    await this.zotero.Items.merge(master, others);
    const after = await this.inspect(row, check);
    if (!('merge' in after) || !this.verifiedMerge(after.merge, row.afterHash))
      throw new BridgeError('NATIVE_FAILED');
    const observed = { afterGuard: after.guard, afterHash: after.guard };
    if (
      row.before !== null &&
      !this.matchesMergeInverse(after.merge, parseMergeBefore(row.before, row.target, row.details.merge))
    )
      return { ...observed, before: null };
    return observed;
  }

  private verifiedMerge(state: MergeState, proof: string) {
    const [master, ...others] = state.trees.map(({ item }) => item);
    return (
      !master.deleted &&
      others.every((item) => item.deleted) &&
      this.masterProof(itemJSON(master), state) === proof
    );
  }

  private matchesMergeInverse({ trees, incoming }: MergeState, before: MergeBefore) {
    // Keep an inverse only when the observed children and relations match its snapshot.
    const [master, ...others] = trees.map(({ item }) => item);
    const otherKeys = new Set(others.map(({ key }) => key));
    const mergeURIs = new Set([master, ...others].map((item) => this.zotero.URI.getItemURI(item)));
    const replaced = this.zotero.Relations.replacedItemPredicate;
    const external = (relations: Record<string, string[]>) =>
      relationEntries(relations, (predicate, uri) => predicate !== replaced && !mergeURIs.has(uri));
    const equal = (actual: string[], expected: string[]) =>
      JSON.stringify(sortedUnique(actual)) === JSON.stringify(sortedUnique(expected));
    const children = trees.flatMap((tree) => tree.children);
    const affected = new Map([...others, ...children, ...incoming].map((item) => [item.key, item]));
    const saved = new Set(before.affected.map(({ key }) => key));
    if (children.some(({ key }) => !saved.has(key))) return false;
    return before.affected.every(({ key, parent, deleted, note, relations }) => {
      const item = affected.get(key);
      if (!item) return false;
      const after = this.affected(item);
      const other = otherKeys.has(key);
      return (
        after.deleted === (other || deleted) &&
        (after.parent === parent ||
          (parent !== null && otherKeys.has(parent) && item.isNote() && after.parent === master.key)) &&
        after.note === note &&
        equal(external(after.relations), external(relations)) &&
        equal(after.relations[replaced] ?? [], other ? [] : (relations[replaced] ?? []))
      );
    });
  }

  private async setDeleted(object: any, deleted: boolean, check: Check) {
    object.deleted = deleted;
    if (!(await object.save())) throw new BridgeError('NATIVE_FAILED');
    check();
  }

  private async applyCollection(
    tree: CollectionTree,
    command: Command,
    row: Row,
    check: Check,
    track: Track,
  ) {
    for (const { collection } of tree.entries) track(collection, collectionTypes);
    for (const parent of tree.ancestors) track(parent, ['childCollections']);
    const root = tree.entries[0]!.collection;
    if (!command.source) {
      await this.setDeleted(root, true, check);
      return;
    }
    const keys = new Set(parseCollectionTrashBefore(command.source.before!, row.target.key));
    for (const { collection } of tree.entries)
      if (keys.has(collection.key)) await this.setDeleted(collection, false, check);
  }

  private async restoreMerge(state: MergeState, source: OperationItem, check: Check) {
    const { target, details } = source;
    if (!details || !('merge' in details)) throw new BridgeError('NATIVE_FAILED');
    const before = parseMergeBefore(source.before!, target, details.merge);
    const master = state.trees[0]!.item;
    if (itemJSON(master).itemType !== before.master.itemType || !this.matchesMergeInverse(state, before))
      mismatch();
    const affected = new Map(
      [...state.trees.flatMap(({ item, children }) => [item, ...children]), ...state.incoming].map((item) => [
        item.key,
        item,
      ]),
    );
    const expected = { ...before.master };
    delete expected.dateModified;
    delete expected.version;
    master.fromJSON(expected, { strict: true });
    await master.save();
    check();
    const restored = itemJSON(master);
    delete restored.dateModified;
    delete restored.version;
    if (JSON.stringify(canonicalItem(restored)) !== JSON.stringify(canonicalItem(expected)))
      throw new BridgeError('NATIVE_FAILED');

    for (const { key, parent, deleted, note, relations } of before.affected) {
      const item = affected.get(key)!;
      const prior = this.affected(item);
      if (prior.note !== note || (prior.parent !== parent && !item.isNote())) mismatch();
      const sameRelations =
        JSON.stringify(relationJSON(prior.relations)) === JSON.stringify(relationJSON(relations));
      if (prior.parent === parent && prior.deleted === deleted && sameRelations) continue;
      if (prior.parent !== parent) item.parentKey = parent || false;
      if (prior.deleted !== deleted) item.deleted = deleted;
      if (!sameRelations) item.setRelations(relations);
      if (!(await item.save())) throw new BridgeError('NATIVE_FAILED');
      check();
      const restored = this.affected(item);
      if (
        restored.parent !== parent ||
        restored.deleted !== deleted ||
        restored.note !== note ||
        JSON.stringify(relationJSON(restored.relations)) !== JSON.stringify(relationJSON(relations))
      )
        throw new BridgeError('NATIVE_FAILED');
    }
  }

  async apply(
    command: Command,
    row: Row & Pick<OperationItem, 'baseGuard'>,
    check: Check,
    saveStarted: () => void,
    track: Track,
  ) {
    const state = await this.preflight(row, check);
    saveStarted();
    if ('trash' in state) {
      const { item, ancestors } = state.trash;
      track(item, itemTypes);
      for (const parent of ancestors) track(parent, ['childItems']);
      await this.setDeleted(item, !row.reverses, check);
    } else if ('collectionTrash' in state) {
      await this.applyCollection(state.collectionTrash, command, row, check, track);
    } else {
      if (!command.source) throw new BridgeError('NATIVE_FAILED');
      await this.trackMerge(state.merge, check, track);
      await this.restoreMerge(state.merge, command.source, check);
    }
    const after = await this.inspect(row, check);
    const inverse = !!row.reverses;
    if (
      ('trash' in after && Boolean(after.trash.item.deleted) === inverse) ||
      ('collectionTrash' in after &&
        Boolean(after.collectionTrash.entries[0]!.collection.deleted) === inverse) ||
      ('merge' in after && after.merge.trees.some(({ item }) => item.deleted))
    )
      throw new BridgeError('NATIVE_FAILED');
    if ('collectionTrash' in after && command.source) {
      const live = new Set(
        after.collectionTrash.entries
          .filter(({ collection }) => !collection.deleted)
          .map(({ collection }) => collection.key),
      );
      if (parseCollectionTrashBefore(command.source.before!, row.target.key).some((key) => !live.has(key)))
        throw new BridgeError('NATIVE_FAILED');
    }
    return { afterGuard: after.guard, afterHash: after.guard };
  }

  async reconcile(
    row: Row & Pick<OperationItem, 'baseGuard' | 'afterGuard' | 'afterHash' | 'before'>,
    check: Check,
  ) {
    const state = await this.inspect(row, check);
    const { guard } = state;
    if (row.afterGuard === guard) return 'committed';
    if (row.baseGuard === guard) return 'failed';
    if (
      !row.reverses &&
      !row.afterGuard &&
      'merge' in row.details &&
      'merge' in state &&
      this.verifiedMerge(state.merge, row.afterHash) &&
      (row.before === null ||
        this.matchesMergeInverse(state.merge, parseMergeBefore(row.before, row.target, row.details.merge)))
    )
      return { afterGuard: guard, afterHash: guard };
    return 'unknown';
  }
}

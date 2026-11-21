/** Native state and inverses for Library tags and collections. */
import { libraryChange, utf8Bytes } from './capability-catalog.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { DEFINITIONS_TAG, metricsTopicTag, reservedMetricsTag } from './metrics-codec.sys.mjs';
import { NativeMetrics } from './metrics-native.sys.mjs';
import type { LibraryItem } from './library-read-contract.sys.mjs';
import type { Command, OperationLabels, PreparedChange } from './note-mutation.sys.mjs';
import {
  isLibraryChangeDetails,
  PREVIOUS_NAME_BYTES,
  type OperationItem,
  type LibraryChangeDetails,
} from './operation-log.sys.mjs';

type Target = Pick<OperationItem, 'capability' | 'target' | 'reverses'> & { details: LibraryChangeDetails };
type Check = () => void;
const mismatch = (): never => {
  throw new BridgeError('STATE_CHANGED');
};

export class NativeLibraryChanges {
  private readonly metrics: NativeMetrics;

  constructor(
    private readonly zotero: any,
    private readonly hash: (text: string) => string,
  ) {
    this.metrics = new NativeMetrics(zotero, hash);
  }

  private async protectMetricsTopic(item: any, tag: string, check: Check) {
    if (!metricsTopicTag(tag) || !item?.isRegularItem() || item.deleted || item.parentID) return;
    await item.loadDataType('childItems');
    await item.reload(['childItems'], true);
    check();
    if ((await this.metrics.childNotes(item, check, true)).length) throw new BridgeError('FORBIDDEN');
  }

  private guard(value: unknown) {
    return this.hash(JSON.stringify(value));
  }

  private async lookup(objects: any, { libraryID, key }: LibraryItem, check: Check) {
    const object = await objects.getByLibraryAndKeyAsync(libraryID, key);
    check();
    return object;
  }

  private async path(collection: any, check: Check, includeDeletedTarget = false, refresh = false) {
    const names: string[] = [];
    const seen = new Set<number>();
    const libraryID = collection?.libraryID;
    while (collection) {
      if (refresh) {
        if (collection.hasChanged()) mismatch();
        await collection.reload(['primaryData'], true);
        check();
      }
      if (
        (collection.deleted && !(includeDeletedTarget && !names.length)) ||
        collection.libraryID !== libraryID ||
        seen.has(collection.id) ||
        seen.size >= 256
      )
        return undefined;
      seen.add(collection.id);
      names.unshift(collection.name);
      if (!collection.parentID) return names.join(' › ');
      collection = await this.zotero.Collections.getAsync(collection.parentID);
      check();
    }
    return undefined;
  }

  private async activeItem(item: any, check: Check) {
    const seen = new Set<number>();
    const libraryID = item?.libraryID;
    while (item) {
      if (item.deleted || item.libraryID !== libraryID || seen.has(item.id) || seen.size >= 16) mismatch();
      seen.add(item.id);
      if (!item.parentID) return;
      item = await this.zotero.Items.getAsync(item.parentID);
      check();
      if (item) {
        if (item.hasChanged()) mismatch();
        await item.reload(['primaryData'], true);
        check();
      }
    }
    mismatch();
  }

  private async itemTitle(item: any, check: Check) {
    if (!item) return undefined;
    await item.loadDataType(item.isNote() ? 'note' : 'itemData');
    check();
    return String(item.getDisplayTitle()) || undefined;
  }

  private editable(object: any, libraryID: number) {
    if (!this.zotero.Libraries.get(libraryID)?.editable || (object && !object.isEditable()))
      throw new BridgeError('FORBIDDEN');
  }

  async itemDestination(libraryID: number, identity: LibraryItem | undefined, check: Check) {
    this.editable(null, libraryID);
    if (!identity) return { collection: null, path: undefined };
    if (identity.libraryID !== libraryID) throw new BridgeError('FORBIDDEN');
    const collection = await this.lookup(this.zotero.Collections, identity, check);
    const path = await this.path(collection, check, false, true);
    if (!path) throw new BridgeError('FORBIDDEN');
    this.editable(collection, libraryID);
    return { collection, path };
  }

  private tagType(item: any, tag: string): number | null {
    const entry = item.getTags().find((entry: { tag: string }) => entry.tag === tag);
    return entry ? (entry.type ?? 0) : null;
  }

  private equivalentTag(item: any, tag: string) {
    const normalized = tag.normalize();
    return item.getTags().some((entry: { tag: string }) => entry.tag.normalize() === normalized);
  }

  private creationGuard(name: string, parentKey: string | null, deleted: boolean, empty: boolean) {
    return this.guard([name, parentKey, deleted, empty]);
  }

  private async collectionGuard(collection: any, check: Check, refresh: boolean) {
    await collection.loadDataType('childItems');
    await collection.loadDataType('childCollections');
    if (refresh) await collection.reload(['childItems', 'childCollections'], true);
    check();
    const empty =
      !collection.getChildItems(true, true).length && !collection.getChildCollections(true, true).length;
    return this.creationGuard(
      collection.name,
      collection.parentKey || null,
      Boolean(collection.deleted),
      empty,
    );
  }

  private async inspect(row: Target, check: Check, phase: 'prepare' | 'execute' | 'reconcile') {
    check();
    const reconcile = phase === 'reconcile';
    const { details, target } = row;
    const hasItem = 'tag' in details || 'collection' in details;
    const collectionID = 'collection' in details ? details.collection : hasItem ? null : target;
    const collection = collectionID && (await this.lookup(this.zotero.Collections, collectionID, check));
    const item = hasItem ? await this.lookup(this.zotero.Items, target, check) : null;
    if (item?.hasChanged() || collection?.hasChanged()) mismatch();
    if (item) {
      await item.reload(['primaryData'], true);
      check();
    }
    if ('parent' in details) {
      const parent =
        !reconcile && details.parent
          ? await this.lookup(this.zotero.Collections, details.parent, check)
          : null;
      if (!row.reverses && !reconcile) {
        if (details.parent && !(await this.path(parent, check, false, true))) mismatch();
        this.editable(parent, target.libraryID);
        if (collection) mismatch();
      }
      if (collection && !(await this.path(collection, check, reconcile && !!row.reverses, true))) mismatch();
      if (!reconcile) this.editable(collection, target.libraryID);
      const guard = collection ? await this.collectionGuard(collection, check, true) : null;
      return { item, collection, guard, parent };
    }
    if (collectionID && !(await this.path(collection, check, false, true))) mismatch();
    if (collection && !reconcile) this.editable(collection, target.libraryID);
    if ('previousName' in details)
      return { item, collection, guard: this.guard(collection.name), parent: null };
    await this.activeItem(item, check);
    if (!reconcile) this.editable(item, target.libraryID);
    const tags = 'tag' in details;
    if (!reconcile && tags && reservedMetricsTag(details.tag)) throw new BridgeError('FORBIDDEN');
    const supported = tags
      ? item.isRegularItem() || item.isNote() || item.isAttachment()
      : !item.parentID && (item.isRegularItem() || item.isNote() || item.isAttachment());
    if (!supported) {
      if (phase === 'prepare') throw new BridgeError('INVALID_INPUT');
      mismatch();
    }
    const data = tags ? 'tags' : 'collections';
    await item.loadDataType(data);
    await item.reload([data], true);
    check();
    if (!reconcile && tags && item.isNote() && this.tagType(item, DEFINITIONS_TAG) !== null)
      throw new BridgeError('FORBIDDEN');
    if (!reconcile && tags) await this.protectMetricsTopic(item, details.tag, check);
    if (phase === 'execute' && 'tag' in details && this.adds(row) && this.equivalentTag(item, details.tag))
      mismatch();
    const guard = tags
      ? this.guard(this.tagType(item, details.tag))
      : this.guard(item.getCollections().includes(collection.id));
    return { item, collection, guard, parent: null };
  }

  async describe(row: Target, check: Check): Promise<OperationLabels> {
    const { target, details } = row;
    const item =
      'tag' in details || 'collection' in details
        ? await this.lookup(this.zotero.Items, target, check)
        : null;
    const collectionID = 'collection' in details ? details.collection : 'name' in details ? target : null;
    const collection = collectionID && (await this.lookup(this.zotero.Collections, collectionID, check));
    let collectionPath = await this.path(collection, check, true);
    if (!collectionPath && 'parent' in details) {
      const parent = details.parent && (await this.lookup(this.zotero.Collections, details.parent, check));
      const parentPath = await this.path(parent, check);
      collectionPath = parentPath ? parentPath + ' › ' + details.name : details.name;
    }
    return { itemTitle: await this.itemTitle(item, check), collectionPath };
  }

  async prepare(command: Command, check: Check): Promise<PreparedChange> {
    const preview = { parentTitle: null, beforeHTML: null, afterHTML: null, text: null };
    if (command.source) {
      const { source } = command;
      if (!isLibraryChangeDetails(source.details) || !source.afterGuard) throw new BridgeError('FORBIDDEN');
      if ('tag' in source.details) {
        const { tag } = source.details;
        if (reservedMetricsTag(tag)) throw new BridgeError('FORBIDDEN');
        if (metricsTopicTag(tag))
          await this.protectMetricsTopic(
            await this.lookup(this.zotero.Items, source.target, check),
            tag,
            check,
          );
      }
      const row = { ...source, details: source.details, reverses: source.id };
      return {
        target: row.target,
        baseGuard: source.afterGuard,
        before: null,
        afterHash: this.desiredGuard(row),
        details: row.details,
        preview: { ...preview, labels: await this.describe(row, check) },
      };
    }
    const change = libraryChange(command.input);
    let target: LibraryItem;
    let details: LibraryChangeDetails;
    switch (change.capability) {
      case 'item.tag.add':
      case 'item.tag.remove':
        target = change.item;
        details = { tag: change.tag };
        break;
      case 'collection.item.add':
      case 'collection.item.remove':
        target = change.item;
        details = { collection: change.collection };
        break;
      case 'collection.create':
        target = { libraryID: change.library, key: this.zotero.Utilities.generateObjectKey() };
        details = { name: change.name, parent: change.parent ?? null };
        break;
      case 'collection.rename':
        target = change.collection;
        details = { name: change.name, previousName: null };
        break;
    }
    const row = { target, details, capability: change.capability, reverses: null };
    const state = await this.inspect(row, check, 'prepare');
    let oldName: string | undefined;
    switch (change.capability) {
      case 'item.tag.add':
        if (this.equivalentTag(state.item, change.tag)) throw new BridgeError('TAG_ALREADY_PRESENT');
        break;
      case 'item.tag.remove': {
        const type = this.tagType(state.item, change.tag);
        if (type === null) throw new BridgeError('TAG_ABSENT');
        if (type !== 0) throw new BridgeError('TAG_NOT_MANUAL');
        break;
      }
      case 'collection.item.add':
        if (state.item.getCollections().includes(state.collection.id))
          throw new BridgeError('COLLECTION_ITEM_ALREADY_PRESENT');
        break;
      case 'collection.item.remove':
        if (!state.item.getCollections().includes(state.collection.id))
          throw new BridgeError('COLLECTION_ITEM_ABSENT');
        break;
      case 'collection.rename': {
        const previousName: string = state.collection.name;
        if (previousName === change.name) throw new BridgeError('COLLECTION_NAME_UNCHANGED');
        oldName = previousName;
        row.details = {
          name: change.name,
          previousName: utf8Bytes(previousName) <= PREVIOUS_NAME_BYTES ? previousName : null,
        };
        break;
      }
    }
    return {
      target,
      baseGuard: state.guard,
      before: null,
      details: row.details,
      afterHash: this.desiredGuard(row),
      preview: { ...preview, labels: { ...(await this.describe(row, check)), previousName: oldName } },
    };
  }

  private adds({ capability, reverses }: Target) {
    return capability.endsWith('.add') !== !!reverses;
  }

  private desiredGuard(row: Target) {
    const { details, reverses } = row;
    if ('tag' in details) return this.guard(this.adds(row) ? 0 : null);
    if ('collection' in details) return this.guard(this.adds(row));
    if ('parent' in details)
      return this.creationGuard(details.name, details.parent?.key ?? null, !!reverses, true);
    return this.guard(reverses ? details.previousName : details.name);
  }

  async preflight(row: Target & Pick<OperationItem, 'baseGuard'>, check: Check) {
    const state = await this.inspect(row, check, 'execute');
    if (state.guard !== row.baseGuard) mismatch();
    return state;
  }

  async apply(
    row: Target & Pick<OperationItem, 'afterHash'>,
    state: Awaited<ReturnType<NativeLibraryChanges['preflight']>>,
    check: Check,
    saveStarted: () => void,
    track: (object: any, types: string[], created?: boolean) => void,
  ) {
    const { details, reverses } = row;
    const { item, collection, parent } = state;
    let object = item || collection;
    if ('tag' in details) {
      track(item, ['primaryData', 'tags']);
      if (this.adds(row)) item.addTag(details.tag, 0);
      else item.removeTag(details.tag);
    } else if ('collection' in details) {
      track(item, ['primaryData', 'collections']);
      track(collection, ['childItems']);
      if (this.adds(row)) item.addToCollection(collection.id);
      else item.removeFromCollection(collection.id);
    } else if ('previousName' in details) {
      track(collection, ['primaryData']);
      collection.name = reverses ? details.previousName : details.name;
    } else if (reverses) {
      track(collection, ['primaryData', 'childItems', 'childCollections']);
      if (parent) track(parent, ['childCollections']);
      collection.deleted = true;
    } else {
      object = new this.zotero.Collection();
      object.libraryID = row.target.libraryID;
      object.key = row.target.key;
      await object.loadPrimaryData();
      check();
      track(object, [], true);
      if (parent) track(parent, ['childCollections']);
      object.name = details.name;
      if (details.parent) object.parentKey = details.parent.key;
    }
    saveStarted();
    if (!(await object.save())) throw new BridgeError('NATIVE_FAILED');
    check();
    const afterGuard =
      'tag' in details
        ? this.guard(this.tagType(item, details.tag))
        : 'collection' in details
          ? this.guard(item.getCollections().includes(collection.id))
          : 'parent' in details
            ? await this.collectionGuard(object, check, false)
            : this.guard(collection.name);
    if (afterGuard !== row.afterHash) throw new BridgeError('NATIVE_FAILED');
    return { afterGuard, afterHash: afterGuard };
  }

  async reconcile(row: Target & Pick<OperationItem, 'baseGuard' | 'afterGuard'>, check: Check) {
    const { guard } = await this.inspect(row, check, 'reconcile');
    if (row.afterGuard !== null && guard === row.afterGuard) return 'committed';
    return guard === row.baseGuard ? 'failed' : 'unknown';
  }
}

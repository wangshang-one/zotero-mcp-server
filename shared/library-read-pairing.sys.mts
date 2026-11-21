import {
  VersionedPairingAuthority,
  validateBoundPairingSnapshot,
  type PairingRules,
  type PairingRuntime,
  type BoundPairingStore,
} from './pairing-core.sys.mjs';
import { libraryBridgeIdentity } from './bridge-protocol.sys.mjs';
import { validateLibraryBinding, type LibraryBinding } from './library-read-contract.sys.mjs';
import { validateTrackerReadBinding, type TrackerReadBinding } from './tracker-read-contract.sys.mjs';
import type { Gateway } from './gateway-core.sys.mjs';
export type ReadSource = 'zotero-library' | 'citation-tracker';
export type ReadBinding = LibraryBinding | TrackerReadBinding;
const rules: PairingRules<ReadSource, ReadBinding, 5> = {
  schemaVersion: 5,
  defaultSources: [],
  sources(value: unknown, allowEmpty = false): value is ReadSource[] {
    return (
      Array.isArray(value) &&
      (allowEmpty || value.length > 0) &&
      value.length <= 2 &&
      new Set(value).size === value.length &&
      value.every((source) => ['zotero-library', 'citation-tracker'].includes(source))
    );
  },
  binding(value: unknown) {
    return (value as { providerId?: string })?.providerId === 'zotero-library'
      ? validateLibraryBinding(value)
      : validateTrackerReadBinding(value);
  },
  sameBinding(a, b) {
    return JSON.stringify(this.binding(a)) === JSON.stringify(this.binding(b));
  },
  identity: libraryBridgeIdentity,
};
export function validateLibraryPairingSnapshot(value: unknown, instance: string) {
  return validateBoundPairingSnapshot(value, instance, rules);
}
export class LibraryPairingAuthority extends VersionedPairingAuthority<ReadSource, ReadBinding, 5> {
  private retire: () => void;
  constructor(
    instance: string,
    runtime: PairingRuntime,
    store: BoundPairingStore<ReadSource, ReadBinding, 5>,
    gateway: Gateway,
  ) {
    let retired = false;
    super(
      instance,
      runtime,
      store,
      (client, sources, bindings) => {
        if (retired) {
          gateway.libraryRead.revoke(client);
          gateway.trackerRead.revoke(client);
          return;
        }
        gateway.revokeClient(client);
        for (const binding of bindings)
          if (sources.includes(binding.providerId)) {
            if (binding.providerId === 'zotero-library') gateway.libraryRead.grant(client, binding);
            else gateway.trackerRead.grant(client, binding);
          }
      },
      (source) =>
        source === 'zotero-library' ? gateway.libraryRead.getBinding() : gateway.trackerRead.getBinding(),
      rules,
    );
    this.retire = () => {
      retired = true;
    };
  }
  override close() {
    this.retire();
    return super.close();
  }
}

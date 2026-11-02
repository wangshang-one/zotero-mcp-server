import { createHash, timingSafeEqual, randomBytes, randomUUID, randomInt } from 'node:crypto';
import { PairingAuthority, type PairingStore } from '../shared/pairing-core.sys.mjs';
export { PairingError } from '../shared/pairing-core.sys.mjs';
import { providerBinding, syntheticDescriptor } from '../shared/provider-contract.sys.mjs';

/** Node-only synthetic harness adapter; the portable authority owns permissions. */
export function syntheticPairing(instanceId: string, store: PairingStore, now = Date.now,
  permissionsChanged?: ConstructorParameters<typeof PairingAuthority>[3],
  resolveBinding: ConstructorParameters<typeof PairingAuthority>[4] = source => providerBinding(syntheticDescriptor(source, 'synthetic-test-owner'))) {
  return new PairingAuthority(instanceId, { now, id: randomUUID, secret: () => randomBytes(32).toString('hex'),
    code: () => randomInt(1_000_000).toString().padStart(6, '0'), hash: value => createHash('sha256').update(value).digest('hex'),
    equal: (first, second) => first.length === second.length && timingSafeEqual(Buffer.from(first, 'hex'), Buffer.from(second, 'hex')) },
  store, permissionsChanged ?? (() => {}), resolveBinding);
}

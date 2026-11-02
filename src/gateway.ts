import { randomUUID } from 'node:crypto';
import { Gateway as PortableGateway } from '../shared/gateway-core.sys.mjs';
export { BridgeError } from '../shared/gateway-core.sys.mjs';

/** Node test harness adapter; real source authorization belongs in Zotero. */
export class Gateway extends PortableGateway {
  override register(provider: SyntheticBridge.Provider, trustedOwner = 'synthetic-test-owner') { return super.register(provider, trustedOwner); }
  constructor(now = Date.now, limits: SyntheticBridge.Limits = {}) {
    super({ now, createId: randomUUID, schedule(callback, milliseconds) {
      const timer = setTimeout(callback, milliseconds);
      return () => clearTimeout(timer);
    } }, limits);
  }
}

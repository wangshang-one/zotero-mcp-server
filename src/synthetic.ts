import { Gateway } from './gateway.js';
import type { Provider } from '../shared/contract.js';
import { syntheticDescriptor } from '../shared/provider-contract.sys.mjs';

export function fixture(id: string, count = 5): Provider {
  return { ...syntheticDescriptor(id, 'synthetic-test-owner'), revision: 1, getStatus: () => 'ready',
    async read(offset, limit, signal) {
      signal.throwIfAborted();
      return Array.from({ length: Math.max(0, Math.min(limit, count - offset)) }, (_, i) => ({
        id: `${id}:${offset + i}`, title: `Synthetic record ${offset + i}`,
      }));
    } };
}

export function syntheticGateway() {
  const gateway = new Gateway();
  gateway.register(fixture('synthetic.alpha'));
  gateway.register(fixture('synthetic.beta'));
  gateway.grant('synthetic-client', ['synthetic.alpha']);
  return gateway;
}

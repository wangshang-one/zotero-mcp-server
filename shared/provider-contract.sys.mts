/// <reference path="./contract-types.d.ts" />
/** Reviewed synthetic schemas only. No arbitrary plugin schemas become model tools. */
export const readCapability: Readonly<SyntheticBridge.ReadCapability> = Object.freeze({ id: 'synthetic.read', version: 1,
  kind: 'read', content: 'synthetic-records', network: 'none', pagination: 'revision-bound',
  inputSchema: 'synthetic.query.v1', outputSchema: 'synthetic.page.v2' });
export function syntheticDescriptor(id: string, owner: string): SyntheticBridge.ProviderDescriptor {
  return { id, owner, displayName: `Synthetic ${id}`, pluginVersion: '0.0.0', contractVersion: 2, capabilities: [{ ...readCapability }] };
}
export class ProviderContractError extends Error { constructor(public readonly code: string) { super(code); } }
export function describeProvider(provider: SyntheticBridge.Provider, trustedOwner: string): SyntheticBridge.ProviderDescriptor {
  const reject = (code: string): never => { throw new ProviderContractError(code); };
  if (!provider || typeof provider !== 'object' || typeof trustedOwner !== 'string' || !trustedOwner || trustedOwner.length > 128 ||
      typeof provider.id !== 'string' || provider.id.length > 64 || !/^[a-z][a-z0-9.-]*$/.test(provider.id) || provider.id.trim() !== provider.id ||
      typeof provider.owner !== 'string' || !provider.owner || provider.owner.length > 128 ||
      typeof provider.displayName !== 'string' || !provider.displayName.trim() || provider.displayName.length > 128 ||
      typeof provider.pluginVersion !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(provider.pluginVersion) || provider.pluginVersion.length > 64 || provider.pluginVersion.trim() !== provider.pluginVersion ||
      typeof provider.read !== 'function' || typeof provider.getStatus !== 'function' || !Number.isSafeInteger(provider.revision) || provider.revision < 0) return reject('INVALID_PROVIDER');
  if (provider.owner !== trustedOwner) return reject('OWNER_MISMATCH');
  if (provider.contractVersion !== 2) return reject('INCOMPATIBLE_PROTOCOL');
  if (!Array.isArray(provider.capabilities) || provider.capabilities.length !== 1) return reject('UNSUPPORTED_CAPABILITY');
  const capability = provider.capabilities[0];
  if (!capability || typeof capability !== 'object' || Object.keys(capability).sort().join(',') !== Object.keys(readCapability).sort().join(',') ||
      Object.entries(readCapability).some(([key, value]) => (capability as Record<string, unknown>)[key] !== value)) return reject('UNSUPPORTED_CAPABILITY');
  return Object.freeze({ id: provider.id, owner: trustedOwner, displayName: provider.displayName, pluginVersion: provider.pluginVersion,
    contractVersion: 2 as const, capabilities: Object.freeze([Object.freeze({ ...readCapability })]) });
}
export function sameDescriptor(first: SyntheticBridge.ProviderDescriptor, second: SyntheticBridge.ProviderDescriptor): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

/** Stable permission identity; display names, plugin patch version and runtime revisions are excluded. */
export function validateProviderBinding(value: unknown): SyntheticBridge.ProviderBinding {
  const invalid = (): never => { throw new ProviderContractError('INVALID_PROVIDER'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const binding = value as Record<string, unknown>;
  if (Object.keys(binding).sort().join(',') !== 'capabilities,contractVersion,owner,providerId' || typeof binding.providerId !== 'string' ||
      binding.providerId.length > 64 || binding.providerId.trim() !== binding.providerId || !/^[a-z][a-z0-9.-]*$/.test(binding.providerId) ||
      typeof binding.owner !== 'string' || !binding.owner || binding.owner.length > 128 || binding.contractVersion !== 2 ||
      !Array.isArray(binding.capabilities) || binding.capabilities.length !== 1) return invalid();
  const capability = binding.capabilities[0];
  if (!capability || typeof capability !== 'object' || Object.keys(capability).sort().join(',') !== Object.keys(readCapability).sort().join(',') ||
      Object.entries(readCapability).some(([key, expected]) => (capability as Record<string, unknown>)[key] !== expected)) return invalid();
  return Object.freeze({ providerId: binding.providerId, owner: binding.owner, contractVersion: 2 as const,
    capabilities: Object.freeze([Object.freeze({ ...readCapability })]) });
}
export function providerBinding(descriptor: SyntheticBridge.ProviderDescriptor): SyntheticBridge.ProviderBinding {
  return validateProviderBinding({ providerId: descriptor.id, owner: descriptor.owner, contractVersion: descriptor.contractVersion, capabilities: descriptor.capabilities });
}
export function sameBinding(first: SyntheticBridge.ProviderBinding, second: SyntheticBridge.ProviderBinding): boolean {
  return JSON.stringify(validateProviderBinding(first)) === JSON.stringify(validateProviderBinding(second));
}

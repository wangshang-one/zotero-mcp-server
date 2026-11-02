/** Portable Socket application contract. Independent of MCP and provider lifecycle revisions. */
export const bridgeVersion = 1;
export const providerContractVersion = 2;
export const requiredCapabilities = ['pairing.v1', 'synthetic.read', 'source-binding.v1'] as const;
export type LegacyBridgeIdentity = { synthetic: true; instanceId: string; bridgeVersion: 1; providerContractVersion: 2; capabilities: string[] };
export type TrackerBridgeIdentity = { synthetic: true; instanceId: string; bridgeVersion: 2; providerContractVersion: 3; capabilities: string[] };
export type TrackerReadBridgeIdentity = { synthetic: false; instanceId: string; bridgeVersion: 3; providerContractVersion: 4; capabilities: string[] };
export type LibraryBridgeIdentity = { synthetic: false; instanceId: string; bridgeVersion: 4; providerContractVersion: 5; capabilities: string[] };
export type BridgeIdentity = LegacyBridgeIdentity | TrackerBridgeIdentity | TrackerReadBridgeIdentity | LibraryBridgeIdentity;
export const libraryRequiredCapabilities = ['pairing.v1','source-binding.v1','library.read.api.v1','library.scope.v1'] as const;
export function libraryBridgeIdentity(instanceId: string): LibraryBridgeIdentity {
  return { synthetic: false, instanceId, bridgeVersion: 4, providerContractVersion: 5, capabilities: [...libraryRequiredCapabilities] };
}
export function checkLibraryBridgeIdentity(value: unknown, expected: string): {identity: LibraryBridgeIdentity} | {error: string} {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'bridgeVersion,capabilities,instanceId,providerContractVersion,synthetic' ||
    typeof value.synthetic !== 'boolean' || !Number.isSafeInteger(value.bridgeVersion) || (value.bridgeVersion as number) < 1 ||
    !Number.isSafeInteger(value.providerContractVersion) || (value.providerContractVersion as number) < 1 ||
    typeof value.instanceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.instanceId) ||
    !Array.isArray(value.capabilities) || value.capabilities.length > 32 || new Set(value.capabilities).size !== value.capabilities.length ||
    value.capabilities.some(c => typeof c !== 'string' || c.length > 64 || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(c))) return {error:'INVALID_RESPONSE'};
  if (value.instanceId !== expected) return {error:'INSTANCE_MISMATCH'};
  if (value.synthetic !== false || value.bridgeVersion !== 4 || value.providerContractVersion !== 5) return {error:'INCOMPATIBLE_PROTOCOL'};
  if (libraryRequiredCapabilities.some(c => !(value.capabilities as string[]).includes(c))) return {error:'UNSUPPORTED_CAPABILITY'};
  return {identity:{...libraryBridgeIdentity(expected),capabilities:[...value.capabilities as string[]]}};
}
export const trackerReadRequiredCapabilities = ['pairing.v1','source-binding.v1','tracker.read.api.v1','tracker.records.read','tracker.details.read','tracker.relations.read'] as const;
export function trackerReadBridgeIdentity(instanceId: string): TrackerReadBridgeIdentity {
  return { synthetic: false, instanceId, bridgeVersion: 3, providerContractVersion: 4, capabilities: [...trackerReadRequiredCapabilities] };
}
export function checkTrackerReadBridgeIdentity(value: unknown, expectedInstance: string): { identity: TrackerReadBridgeIdentity } | { error: string } {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'bridgeVersion,capabilities,instanceId,providerContractVersion,synthetic' ||
    typeof value.synthetic !== 'boolean' || !Number.isSafeInteger(value.bridgeVersion) || (value.bridgeVersion as number) < 1 ||
    !Number.isSafeInteger(value.providerContractVersion) || (value.providerContractVersion as number) < 1 ||
    typeof value.instanceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.instanceId) ||
    !Array.isArray(value.capabilities) || value.capabilities.length > 32 || new Set(value.capabilities).size !== value.capabilities.length ||
    value.capabilities.some(c => typeof c !== 'string' || c.length > 64 || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(c))) return { error: 'INVALID_RESPONSE' };
  if (value.instanceId !== expectedInstance) return { error: 'INSTANCE_MISMATCH' };
  if (value.synthetic !== false || value.bridgeVersion !== 3 || value.providerContractVersion !== 4) return { error: 'INCOMPATIBLE_PROTOCOL' };
  const capabilities = value.capabilities as string[];
  if (trackerReadRequiredCapabilities.some(c => !capabilities.includes(c))) return { error: 'UNSUPPORTED_CAPABILITY' };
  return { identity: { ...trackerReadBridgeIdentity(expectedInstance), capabilities: [...value.capabilities] } };
}
export const trackerRequiredCapabilities = ['pairing.v1', 'synthetic.read', 'source-binding.v1', 'tracker.records.read', 'tracker-binding.v1'] as const;
export function trackerBridgeIdentity(instanceId: string): TrackerBridgeIdentity {
  return { synthetic: true, instanceId, bridgeVersion: 2, providerContractVersion: 3, capabilities: [...trackerRequiredCapabilities] };
}
export function bridgeIdentity(instanceId: string): LegacyBridgeIdentity {
  return { synthetic: true, instanceId, bridgeVersion, providerContractVersion, capabilities: [...requiredCapabilities] };
}

export const wireErrorCodes = ['INVALID_INPUT','INVALID_OPERATION','SERVICE_UNAVAILABLE','PAIRING_CLOSED','PAIRING_BUSY','RATE_LIMIT',
  'PAIRING_INVALID','UNAUTHENTICATED','NOT_APPROVED','ALREADY_CLAIMED','STATE_STORE_UNAVAILABLE','CLIENT_LIMIT','NOT_ACTIVE','INTERNAL_ERROR',
  'INCOMPATIBLE_PROTOCOL','INSTANCE_MISMATCH','FORBIDDEN','PROVIDER_UNAVAILABLE','STATE_CHANGED','CURSOR_EXPIRED','CANCELLED','TIMEOUT','BUSY',
  'PROVIDER_FAILED','INVALID_OUTPUT','RESULT_TOO_LARGE','CURSOR_LIMIT'] as const;
type WireError = typeof wireErrorCodes[number];
const trackerWireErrors = new Set(['SOURCE_CORRUPT', 'SOURCE_RECOVERY_REQUIRED']);
const wireErrors = new Set<string>(wireErrorCodes);
const publicErrors = new Set<string>([...wireErrorCodes, 'INVALID_RESPONSE', 'REMOTE_ERROR', 'UNSUPPORTED_CAPABILITY',
  'BRIDGE_UNAVAILABLE', 'CONNECTION_CLOSED', 'REQUEST_TOO_LARGE', 'INVALID_PROBE_CONFIG', 'UNSUPPORTED']);
export function wireErrorCode(code: unknown, tracker = false): WireError | 'SOURCE_CORRUPT' | 'SOURCE_RECOVERY_REQUIRED' {
  if (tracker && typeof code === 'string' && trackerWireErrors.has(code)) return code as 'SOURCE_CORRUPT' | 'SOURCE_RECOVERY_REQUIRED';
  return typeof code === 'string' && wireErrors.has(code) ? code as WireError : 'INTERNAL_ERROR';
}
export function publicErrorCode(code: unknown): string {
  return typeof code === 'string' && publicErrors.has(code) ? code : 'INTERNAL_ERROR';
}
function object(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)); }

/** Unknown well-formed peer errors remain failures without copying peer-controlled text. */
export function remoteErrorCode(value: unknown, tracker = false): string | undefined {
  if (!object(value) || !Object.hasOwn(value, 'error')) return undefined;
  if (Object.keys(value).length !== 1 || typeof value.error !== 'string' || value.error.trim() !== value.error || !/^[A-Z_]{1,64}$/.test(value.error)) return 'INVALID_RESPONSE';
  return wireErrors.has(value.error) || (tracker && trackerWireErrors.has(value.error)) ? value.error : 'REMOTE_ERROR';
}

function checkIdentity(value: unknown, expectedInstance: string, tracker: boolean): { identity: BridgeIdentity } | { error: string } {
  const invalid = { error: 'INVALID_RESPONSE' };
  if (!object(value) || Object.keys(value).sort().join(',') !== 'bridgeVersion,capabilities,instanceId,providerContractVersion,synthetic' ||
      value.synthetic !== true || typeof value.instanceId !== 'string' || value.instanceId.length !== 36 || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.instanceId) ||
      !Number.isSafeInteger(value.bridgeVersion) || (value.bridgeVersion as number) < 1 ||
      !Number.isSafeInteger(value.providerContractVersion) || (value.providerContractVersion as number) < 1 ||
      !Array.isArray(value.capabilities) || value.capabilities.length > 32 || new Set(value.capabilities).size !== value.capabilities.length ||
      value.capabilities.some(capability => typeof capability !== 'string' || capability.length > 64 || capability.trim() !== capability || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(capability))) return invalid;
  if (value.instanceId !== expectedInstance) return { error: 'INSTANCE_MISMATCH' };
  const expected = tracker ? trackerBridgeIdentity(expectedInstance) : bridgeIdentity(expectedInstance);
  if (value.bridgeVersion !== expected.bridgeVersion || value.providerContractVersion !== expected.providerContractVersion) return { error: 'INCOMPATIBLE_PROTOCOL' };
  const capabilities = value.capabilities as string[];
  if (expected.capabilities.some(capability => !capabilities.includes(capability))) return { error: 'UNSUPPORTED_CAPABILITY' };
  // Optional capabilities are tolerated, never activated or converted into grants.
  return { identity: { ...expected, capabilities: [...capabilities] } };
}
export function checkBridgeIdentity(value: unknown, expectedInstance: string): { identity: LegacyBridgeIdentity } | { error: string } {
  return checkIdentity(value, expectedInstance, false) as { identity: LegacyBridgeIdentity } | { error: string };
}
/** Explicit opt-in only. Unknown optional v2 capabilities never enable this contract. */
export function checkTrackerBridgeIdentity(value: unknown, expectedInstance: string): { identity: TrackerBridgeIdentity } | { error: string } {
  return checkIdentity(value, expectedInstance, true) as { identity: TrackerBridgeIdentity } | { error: string };
}

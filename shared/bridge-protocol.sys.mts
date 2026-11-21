/** Portable Socket application contract (version 1).
 * Independent of MCP and provider lifecycle revisions. */
export const SOCKET_REQUEST_BYTES = 1024 * 1024;
export const SOCKET_RESPONSE_BYTES = 256 * 1024;

export type LibraryBridgeIdentity = {
  instanceId: string;
  bridgeVersion: 1;
  providerContractVersion: 1;
  capabilities: string[];
};
export type BridgeIdentity = LibraryBridgeIdentity;
export const libraryRequiredCapabilities = [
  'pairing.v1',
  'source-binding.v1',
  'library.read.api.v1',
  'library.scope.v1',
] as const;
export function libraryBridgeIdentity(instanceId: string): LibraryBridgeIdentity {
  return {
    instanceId,
    bridgeVersion: 1,
    providerContractVersion: 1,
    capabilities: [...libraryRequiredCapabilities],
  };
}
export function checkLibraryBridgeIdentity(
  value: unknown,
  expected: string,
): { identity: LibraryBridgeIdentity } | { error: string } {
  if (
    !object(value) ||
    !Number.isSafeInteger(value.bridgeVersion) ||
    (value.bridgeVersion as number) < 1 ||
    !Number.isSafeInteger(value.providerContractVersion) ||
    (value.providerContractVersion as number) < 1 ||
    typeof value.instanceId !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.instanceId) ||
    !Array.isArray(value.capabilities) ||
    value.capabilities.length > 32 ||
    new Set(value.capabilities).size !== value.capabilities.length ||
    value.capabilities.some(
      (c) => typeof c !== 'string' || c.length > 64 || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(c),
    )
  )
    return { error: 'INVALID_RESPONSE' };
  if (value.instanceId !== expected) return { error: 'INSTANCE_MISMATCH' };
  if (value.bridgeVersion !== 1 || value.providerContractVersion !== 1)
    return { error: 'INCOMPATIBLE_PROTOCOL' };
  if (Object.keys(value).sort().join(',') !== 'bridgeVersion,capabilities,instanceId,providerContractVersion')
    return { error: 'INVALID_RESPONSE' };
  if (libraryRequiredCapabilities.some((c) => !(value.capabilities as string[]).includes(c)))
    return { error: 'UNSUPPORTED_CAPABILITY' };
  return {
    identity: { ...libraryBridgeIdentity(expected), capabilities: [...(value.capabilities as string[])] },
  };
}

export const wireErrorCodes = [
  'INVALID_INPUT',
  'INVALID_OPERATION',
  'SERVICE_UNAVAILABLE',
  'PAIRING_CLOSED',
  'PAIRING_BUSY',
  'RATE_LIMIT',
  'PAIRING_INVALID',
  'UNAUTHENTICATED',
  'NOT_APPROVED',
  'ALREADY_CLAIMED',
  'STATE_STORE_UNAVAILABLE',
  'CLIENT_LIMIT',
  'NOT_ACTIVE',
  'INTERNAL_ERROR',
  'INCOMPATIBLE_PROTOCOL',
  'INSTANCE_MISMATCH',
  'FORBIDDEN',
  'PROVIDER_UNAVAILABLE',
  'STATE_CHANGED',
  'TARGET_GONE',
  'TAG_ALREADY_PRESENT',
  'TAG_ABSENT',
  'TAG_NOT_MANUAL',
  'COLLECTION_ITEM_ALREADY_PRESENT',
  'COLLECTION_ITEM_ABSENT',
  'COLLECTION_NAME_UNCHANGED',
  'NOTHING_TO_UNDO',
  'CURSOR_EXPIRED',
  'CANCELLED',
  'TIMEOUT',
  'BUSY',
  'PROVIDER_FAILED',
  'INVALID_OUTPUT',
  'RESULT_TOO_LARGE',
  'CURSOR_LIMIT',
] as const;
type WireError = (typeof wireErrorCodes)[number];
const trackerWireErrors = new Set(['SOURCE_CORRUPT', 'SOURCE_RECOVERY_REQUIRED']);
const wireErrors = new Set<string>(wireErrorCodes);
const publicErrors = new Set<string>([
  ...wireErrorCodes,
  'INVALID_RESPONSE',
  'REMOTE_ERROR',
  'UNSUPPORTED_CAPABILITY',
  'BRIDGE_UNAVAILABLE',
  'CONNECTION_CLOSED',
  'REQUEST_TOO_LARGE',
  'INVALID_PROBE_CONFIG',
  'UNSUPPORTED',
]);
export function wireErrorCode(
  code: unknown,
  tracker = false,
): WireError | 'SOURCE_CORRUPT' | 'SOURCE_RECOVERY_REQUIRED' {
  if (tracker && typeof code === 'string' && trackerWireErrors.has(code))
    return code as 'SOURCE_CORRUPT' | 'SOURCE_RECOVERY_REQUIRED';
  return typeof code === 'string' && wireErrors.has(code) ? (code as WireError) : 'INTERNAL_ERROR';
}
export function publicErrorCode(code: unknown): string {
  return typeof code === 'string' && publicErrors.has(code) ? code : 'INTERNAL_ERROR';
}
function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** Unknown well-formed peer errors remain failures without copying peer-controlled text. */
export function remoteErrorCode(value: unknown, tracker = false): string | undefined {
  if (!object(value) || !Object.hasOwn(value, 'error')) return undefined;
  if (
    Object.keys(value).length !== 1 ||
    typeof value.error !== 'string' ||
    value.error.trim() !== value.error ||
    !/^[A-Z_]{1,64}$/.test(value.error)
  )
    return 'INVALID_RESPONSE';
  return wireErrors.has(value.error) || (tracker && trackerWireErrors.has(value.error))
    ? value.error
    : 'REMOTE_ERROR';
}

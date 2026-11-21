/** Tested Node 24 baseline; older Windows builds can fast-fail in loopback I/O. */
export function supportedNodeVersion(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return Boolean(match && Number(match[1]) === 24 && Number(match[2]) >= 19);
}
export const runtimeRequirement =
  'Node.js 24.19 or later within 24.x is required. No connection was opened.\n';

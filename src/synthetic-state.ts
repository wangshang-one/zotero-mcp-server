import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve, basename, isAbsolute, relative, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PairingError } from '../shared/pairing-core.sys.mjs';

export type SyntheticStateRoot = Readonly<{ root: string; stateId: string }>;
const prepared = new WeakSet<object>();
const programRoot = fileURLToPath(new URL('../../', import.meta.url));
const markerSchema = z.object({ schemaVersion: z.literal(1), syntheticOnly: z.literal(true), stateId: z.string().regex(/^[a-f0-9]{32}$/) }).strict();
const invalid = (): never => { throw new PairingError('INVALID_SYNTHETIC_STATE_ROOT'); };
const contains = (parent: string, child: string) => {
  const rel = relative(resolve(parent), resolve(child)); return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
};
export function assertSyntheticStateRoot(value: SyntheticStateRoot): void { if (!prepared.has(value)) invalid(); }
export async function readSyntheticStateRoot(path: string): Promise<SyntheticStateRoot> {
  try {
    if (!isAbsolute(path) || /[\x00-\x1f]/.test(path) || /^(?:\\\\|\/\/)/.test(path) || path !== resolve(path)) return invalid();
    const root = resolve(path), match = /^state-([a-f0-9]{32})$/.exec(basename(root)); if (!match) return invalid();
    // Canonical-path comparison rejects ancestor junctions without requiring
    // permission to read parent directories outside this selected subtree.
    const rootInfo = await lstat(root); if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return invalid();
    if ((await realpath(root)).toLowerCase() !== root.toLowerCase() || contains(root, programRoot) ||
        contains(join(programRoot, 'dist'), root) || contains(join(programRoot, 'node_modules'), root)) return invalid();
    const marker = join(root, 'synthetic-state.json'), info = await lstat(marker);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 2048) return invalid();
    const bytes = await readFile(marker); if (bytes.length > 2048) return invalid();
    const value = markerSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (value.stateId !== match[1]) return invalid();
    const result = Object.freeze({ root, stateId: value.stateId }); prepared.add(result); return result;
  } catch { return invalid(); }
}
export async function recheckSyntheticStateRoot(value: SyntheticStateRoot): Promise<void> {
  assertSyntheticStateRoot(value); const current = await readSyntheticStateRoot(value.root);
  if (current.stateId !== value.stateId) invalid();
}
/** Packaged candidates require an explicit marked root; source probes retain their old default. */
export async function resolveCliStateRoot(path?: string): Promise<SyntheticStateRoot | undefined> {
  let required: unknown;
  try { required = JSON.parse(await readFile(join(programRoot, 'package.json'), 'utf8')).syntheticStateRootRequired; }
  catch { return invalid(); }
  if (required !== undefined && required !== true) return invalid();
  if (path === undefined) {
    if (required) throw new PairingError('SYNTHETIC_STATE_ROOT_REQUIRED');
    return undefined;
  }
  const state = await readSyntheticStateRoot(path);
  if (required && contains(programRoot, state.root)) return invalid();
  return state;
}
export function syntheticCredentialNamespace(profileId: string, state?: SyntheticStateRoot): string {
  if (!/^[a-f0-9]{32}$/.test(profileId)) return invalid();
  if (state) assertSyntheticStateRoot(state);
  const id = state ? createHash('sha256').update('zotero-mcp-synthetic-state.v1\0' + state.stateId + '\0' + profileId).digest('hex').slice(0, 32) : profileId;
  return 'zotero-mcp-synthetic-f4e9ddf1-' + id;
}

import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { verifyCandidate } from './candidate-package.js';
import { readSyntheticStateRoot, recheckSyntheticStateRoot, type SyntheticStateRoot } from '../src/synthetic-state.js';

/** Local test capability, issued only after full inventory verification. Not publisher authentication. */
export type CandidateContext = Readonly<{ payload: string; manifestSha256: string; cliPath: string; addonPath: string; state: SyntheticStateRoot }>;
const verified = new WeakSet<object>();
export async function readCandidateContext(payload: string, manifestSha256: string, statePath: string): Promise<CandidateContext> {
  if (!isAbsolute(payload) || payload !== resolve(payload) || (await realpath(payload)).toLowerCase() !== payload.toLowerCase()) throw new Error('INVALID_CANDIDATE_CONTEXT');
  const manifest = await verifyCandidate(payload, manifestSha256);
  for (const name of ['bridge/dist/src/cli.js', 'addon/bootstrap.js', 'addon/manifest.json']) {
    if (!manifest.files.some(file => file.path === name)) throw new Error('INVALID_CANDIDATE_CONTEXT');
  }
  const state = await readSyntheticStateRoot(statePath), rel = relative(payload, state.root);
  if (rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))) throw new Error('INVALID_CANDIDATE_CONTEXT');
  const context = Object.freeze({ payload, manifestSha256, cliPath: join(payload, 'bridge/dist/src/cli.js'), addonPath: join(payload, 'addon'), state });
  verified.add(context); return context;
}
export async function recheckCandidateContext(context: CandidateContext): Promise<void> {
  if (!verified.has(context)) throw new Error('INVALID_CANDIDATE_CONTEXT');
  await recheckSyntheticStateRoot(context.state);
  await readCandidateContext(context.payload, context.manifestSha256, context.state.root);
}

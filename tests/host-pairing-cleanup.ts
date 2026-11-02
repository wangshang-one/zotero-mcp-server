import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { readSyntheticStateRoot, syntheticCredentialNamespace } from '../src/synthetic-state.js';

// Invoked by the outer probe's finally, even if round two never starts. It
// only acts on predeclared owned targets, never enumerates the OS credential DB.
let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const config = z.object({ instanceId: z.string().uuid(), pairingRunId: z.string().regex(/^[a-f0-9]{32}$/), stateRoot: z.string().optional() }).strict().parse(JSON.parse(input));
// Cleanup needs the recorded state identity, not an executable package that
// might have failed its final integrity check. Never fall back to another root.
const state = config.stateRoot ? await readSyntheticStateRoot(config.stateRoot) : undefined;
const directory = state ? join(state.root, 'pairing-' + config.pairingRunId) : fileURLToPath(new URL(`../../.artifacts/pairing-${config.pairingRunId}/`, import.meta.url));
const credentials = new WindowsCredentialProbeStore(syntheticCredentialNamespace(config.pairingRunId, state));
const results: { name: string; passed: boolean }[] = [];
try {
  let content: string | undefined;
  try { content = await readFile(join(directory, 'owned-targets.json'), 'utf8'); }
  catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
  if (content !== undefined) {
    if (Buffer.byteLength(content) > 8192) throw new Error('Invalid ownership');
    const ownership = z.object({ instanceId: z.literal(config.instanceId), references: z.array(z.string().regex(/^c-[a-f0-9]{32}$/)).max(64) }).strict().parse(JSON.parse(content));
    for (const reference of new Set(ownership.references)) {
      try { await credentials.remove(reference); results.push({ name: 'owned-target-confirmed-absent', passed: (await credentials.inspect(reference)).found === false }); }
      catch { results.push({ name: 'owned-target-confirmed-absent', passed: false }); }
    }
  }
  results.push({ name: 'owned-target-list-validated', passed: true });
} catch { results.push({ name: 'owned-target-list-validated', passed: false }); }
await writeFile(join(directory, 'cleanup-result.json'), JSON.stringify(results, null, 2));
process.exitCode = results.some(result => !result.passed) ? 1 : 0;

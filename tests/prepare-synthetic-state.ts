import { mkdir, lstat, open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readSyntheticStateRoot } from '../src/synthetic-state.js';

if (process.argv.length !== 2) throw new Error('SYNTHETIC_STATE_USAGE');
const artifacts = fileURLToPath(new URL('../../.artifacts/', import.meta.url));
await mkdir(artifacts, { recursive: true }); const info = await lstat(artifacts);
if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('INVALID_SYNTHETIC_STATE_ROOT');
const stateId = randomUUID().replace(/-/g, ''), root = join(artifacts, 'state-' + stateId); await mkdir(root);
const marker = await open(join(root, 'synthetic-state.json'), 'wx', 0o600);
try { await marker.writeFile(JSON.stringify({ schemaVersion: 1, syntheticOnly: true, stateId })); await marker.sync(); }
finally { await marker.close(); }
process.stdout.write(JSON.stringify(await readSyntheticStateRoot(root)) + '\n');

import { z } from 'zod';
import { maintainSyntheticAuthority } from './authority-maintenance.js';
import { PairingError } from '../shared/pairing-core.sys.mjs';
import { supportedNodeVersion, runtimeRequirement } from './runtime.js';
import { resolveCliStateRoot } from './synthetic-state.js';

async function run() {
  const [command, action, ...args] = process.argv.slice(2);
  if (!['preview','apply'].includes(command ?? '') || (action !== 'archive-legacy' && action !== 'prune-history' && action !== 'archive-v2') || args.length % 2) throw new Error();
  const fields: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]!, value = args[index + 1]!;
    if (!['--synthetic-profile','--synthetic-state-root','--instance','--clients','--expect'].includes(key) || key in fields || !value || value.startsWith('--')) throw new Error();
    fields[key] = value;
  }
  const id = z.string().regex(/^[a-f0-9]{32}$/).parse(fields['--synthetic-profile']), instance = z.string().uuid().parse(fields['--instance']);
  if (command === 'apply' ? !/^[a-f0-9]{64}$/.test(fields['--expect'] ?? '') : fields['--expect'] !== undefined) throw new Error();
  const selected = fields['--clients']?.split(',') ?? [];
  if ((action === 'archive-legacy' || action === 'archive-v2') && fields['--clients'] !== undefined) throw new Error();
  const state = await resolveCliStateRoot(fields['--synthetic-state-root']);
  const result = await maintainSyntheticAuthority(id, instance, action, selected, command === 'apply' ? fields['--expect'] : undefined, undefined, state);
  process.stdout.write(JSON.stringify(result) + '\n');
}
if (!supportedNodeVersion(process.versions.node)) { process.stderr.write(runtimeRequirement); process.exitCode = 2; }
else try { await run(); }
catch (error) {
  const allowed = ['INVALID_MAINTENANCE','INVALID_STATE_STORE','INVALID_PROBE_PATH','STATE_STORE_BUSY','STATE_STORE_UNAVAILABLE','MAINTENANCE_STALE','MAINTENANCE_ARCHIVE_CONFLICT','INVALID_SYNTHETIC_STATE_ROOT','SYNTHETIC_STATE_ROOT_REQUIRED'];
  const code = error instanceof PairingError && allowed.includes(error.code) ? error.code : 'MAINTENANCE_FAILED';
  process.stderr.write(JSON.stringify({ error: code }) + '\n'); process.exitCode = 2;
}

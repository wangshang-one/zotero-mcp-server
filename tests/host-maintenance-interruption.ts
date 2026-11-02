import { z } from 'zod';
import assert from 'node:assert/strict';
import { readFile, writeFile, rename, unlink, readdir, lstat } from 'node:fs/promises';
import { resolve, dirname, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validateLegacyPairingSnapshot, validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';

let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Input limit'); }
const config = z.object({ controlDir: z.string(), instanceId: z.string().uuid(), stage: z.enum(['archive-published','target-published']),
  phase: z.enum(['pause','after-stop','after-restart']) }).strict().parse(JSON.parse(input));
const root = resolve(fileURLToPath(new URL('../../.artifacts/', import.meta.url))), profile = resolve(config.controlDir), run = dirname(profile);
if (basename(profile) !== 'profile' || !/^listener-[a-f0-9]{32}$/.test(basename(run)) || dirname(run).toLowerCase() !== root.toLowerCase()) throw new Error('Invalid synthetic profile');
const output = join(run, `interruption-${config.phase}-result.json`), proofPath = join(run, 'interruption-proof.json');
const results: { name: string; passed: boolean }[] = [];
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function bytes(path: string, limit = 128 * 1024) {
  const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink() || info.size > limit) throw new Error('Invalid synthetic file');
  const value = await readFile(path); if (value.length > limit) throw new Error('Invalid synthetic file'); return value;
}
async function check(name: string, task: () => Promise<void>) {
  try { await task(); results.push({ name, passed: true }); }
  catch { results.push({ name, passed: false }); throw new Error('Synthetic interruption check failed'); }
}
async function send(operation: string) {
  const result = join(profile, 'lifecycle-result.json'), request = join(profile, 'lifecycle-request.json');
  await unlink(result).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(request + '.tmp', JSON.stringify({ operation })); await rename(request + '.tmp', request);
}
async function control(operation: string) {
  await send(operation); const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try { const result = JSON.parse((await bytes(join(profile, 'lifecycle-result.json'), 16384)).toString('utf8'));
      assert.equal(result.operation, operation); assert.equal(result.passed, true); return result.ui as Record<string, unknown>; }
    catch (error) { if (!(error instanceof SyntaxError) && !(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
    await delay(25);
  }
  throw new Error('Synthetic control timeout');
}
const proofSchema = z.object({ instanceId: z.literal(config.instanceId), stage: z.literal(config.stage), originalHash: z.string().regex(/^[a-f0-9]{64}$/),
  pausedStateHash: z.string().regex(/^[a-f0-9]{64}$/), archiveName: z.string().regex(/^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/) }).strict();
try {
  if (config.phase === 'pause') {
    const original = await bytes(join(profile, 'synthetic-pairing.json'));
    validateLegacyPairingSnapshot(JSON.parse(original.toString('utf8')), config.instanceId);
    await check('interruption-opens-trusted-default-cancel-review', async () => {
      assert.equal((await control('ui-recovery-open')).readerAbsent, true);
      assert.equal((await control('ui-recovery-review')).defaultCancel, true);
      assert.deepEqual(await bytes(join(profile, 'synthetic-pairing.json')), original);
    });
    await writeFile(join(profile, 'maintenance-pause.json'), JSON.stringify({ stage: config.stage, instanceId: config.instanceId }));
    await send('ui-accept');
    await check('interruption-reaches-exact-native-file-checkpoint', async () => {
      const deadline = Date.now() + 10000; let marker: unknown;
      while (Date.now() < deadline) {
        try { marker = JSON.parse((await bytes(join(profile, 'maintenance-paused.json'), 1024)).toString('utf8')); break; }
        catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
        await delay(25);
      }
      assert.deepEqual(marker, { stage: config.stage, instanceId: config.instanceId });
    });
    await check('interruption-persists-exact-archive-and-expected-source-before-kill', async () => {
      const names = (await readdir(profile)).filter(name => /^synthetic-pairing\.archive-[a-f0-9]{64}\.json$/.test(name)); assert.equal(names.length, 1);
      assert.deepEqual(await bytes(join(profile, names[0]!)), original);
      const state = await bytes(join(profile, 'synthetic-pairing.json'));
      if (config.stage === 'archive-published') assert.deepEqual(state, original);
      else { const value = validatePairingSnapshot(JSON.parse(state.toString('utf8')), config.instanceId); assert.deepEqual(value.sources, []); assert.deepEqual(value.clients, []); }
      await writeFile(proofPath, JSON.stringify(proofSchema.parse({ instanceId: config.instanceId, stage: config.stage,
        originalHash: hash(original), pausedStateHash: hash(state), archiveName: names[0] }), null, 2));
    });
  } else {
    const proof = proofSchema.parse(JSON.parse((await bytes(proofPath, 4096)).toString('utf8')));
    await check(`interruption-${config.phase}-preserves-archive-and-state-bytes`, async () => {
      const state = await bytes(join(profile, 'synthetic-pairing.json'));
      assert.equal(hash(state), proof.pausedStateHash); assert.equal(hash(await bytes(join(profile, proof.archiveName))), proof.originalHash);
      if (config.stage === 'archive-published') validateLegacyPairingSnapshot(JSON.parse(state.toString('utf8')), config.instanceId);
      else { const value = validatePairingSnapshot(JSON.parse(state.toString('utf8')), config.instanceId); assert.deepEqual(value.sources, []); assert.deepEqual(value.clients, []); }
    });
  }
} catch { results.push({ name: `interruption-${config.phase}-completed`, passed: false }); }
await writeFile(output, JSON.stringify(results, null, 2)); process.exitCode = results.some(result => !result.passed) ? 1 : 0;

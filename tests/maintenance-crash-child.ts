import { z } from 'zod';
import { maintainSyntheticAuthority } from '../src/authority-maintenance.js';

// Test companion only; no credentials, environment secret input or model tools.
if (!process.send || process.argv[2] !== '--synthetic-maintenance-test') process.exitCode = 2;
else process.once('message', async value => {
  try {
    const input = z.object({ id: z.string().regex(/^[a-f0-9]{32}$/), instanceId: z.string().uuid(), planId: z.string().regex(/^[a-f0-9]{64}$/),
      stage: z.enum(['archive-published','target-published']), action: z.enum(['archive-legacy','archive-v2']).default('archive-legacy') }).strict().parse(value);
    await maintainSyntheticAuthority(input.id, input.instanceId, input.action, [], input.planId, async stage => {
      if (stage !== input.stage) return;
      process.send!({ paused: stage });
      await new Promise<void>(() => { setInterval(() => {}, 1000); });
    });
    process.exitCode = 1;
  } catch { process.exitCode = 1; if (process.connected) process.disconnect(); }
});

import { z } from 'zod';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { supportedNodeVersion } from '../src/runtime.js';

if (!process.send || !supportedNodeVersion(process.versions.node)) {
  process.exitCode = 2;
  if (process.connected) process.disconnect();
} else {
  const timer = setTimeout(() => {
    process.disconnect();
    process.exitCode = 2;
  }, 5000);
  process.once('message', async (input: unknown) => {
    clearTimeout(timer);
    let passed = false;
    try {
      const request = z
        .object({
          namespace: z.string(),
          operation: z.enum(['put', 'verify']),
          value: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict()
        .parse(input);
      const store = new WindowsCredentialProbeStore(request.namespace);
      if (request.operation === 'put') await store.put('primary', request.value);
      passed = (await store.get('primary')) === request.value;
    } catch {
      /* No raw backend error or value is returned. */
    }
    process.exitCode = passed ? 0 : 1;
    process.send!({ passed }, undefined, undefined, () => process.disconnect());
  });
}

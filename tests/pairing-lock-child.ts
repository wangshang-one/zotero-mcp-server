import { z } from 'zod';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { validateClientProfile } from '../src/pairing-client.js';

if (!process.send || process.platform !== 'win32') process.exitCode = 2;
else {
  const timeout = setTimeout(() => { process.exitCode = 2; process.disconnect(); }, 15000);
  process.once('message', async input => {
    let store: PairingFileStore<ReturnType<typeof validateClientProfile>> | undefined;
    try {
      const config = z.object({ directory: z.string(), profile: z.unknown() }).strict().parse(input);
      const profile = validateClientProfile(config.profile);
      store = new PairingFileStore(config.directory, 'profile', validateClientProfile);
      await store.load(); await store.save(profile);
      process.send!({ locked: true });
      // Deliberately remain alive until the parent kills this owned test child.
      // No finally handler can release the lease during that forced exit.
    } catch {
      await store?.close(); clearTimeout(timeout); process.exitCode = 1;
      process.send!({ locked: false }, undefined, undefined, () => process.disconnect());
    }
  });
}

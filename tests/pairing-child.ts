import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { WindowsCredentialProbeStore } from '../src/credential-store.js';
import { PairingFileStore } from '../src/pairing-file-store.js';
import { PairingClient, validateClientProfile } from '../src/pairing-client.js';
import { validatePairingSnapshot } from '../shared/pairing-core.sys.mjs';
import { syntheticPairing } from '../src/pairing.js';
import { Gateway } from '../src/gateway.js';
import { fixture } from '../src/synthetic.js';
import { supportedNodeVersion } from '../src/runtime.js';
import assert from 'node:assert/strict';

// No CLI/environment secret input; this child is only an owned probe driver.
if (!process.send || process.platform !== 'win32' || !supportedNodeVersion(process.versions.node)) process.exitCode = 2;
else process.once('message', async input => {
  let passed = false;
  let close = async () => {};
  try {
    const { runId, instanceId, clientId, variant } = z.object({ runId: z.string().regex(/^[a-f0-9]{32}$/), instanceId: z.string().uuid(), clientId: z.string().uuid(),
      variant: z.enum(['compatible','wrong-owner']).default('compatible') }).strict().parse(input);
    const directory = fileURLToPath(new URL(`../../.artifacts/pairing-${runId}/`, import.meta.url));
    const state = new PairingFileStore(directory, 'authority', value => validatePairingSnapshot(value, instanceId));
    const profiles = new PairingFileStore(directory, 'profile', validateClientProfile);
    const credentials = new WindowsCredentialProbeStore(`zotero-mcp-synthetic-f4e9ddf1-${runId}`);
    const gateway = new Gateway(); let reads = 0;
    if (variant === 'wrong-owner') gateway.register({ ...fixture('synthetic.alpha'), owner: 'different-owner', async read() { reads++; return []; } }, 'different-owner');
    else gateway.register(fixture('synthetic.alpha'));
    gateway.register(fixture('synthetic.beta'));
    const authority = syntheticPairing(instanceId, state, Date.now, (id, sources, bindings) => gateway.grant(id, sources, bindings), source => gateway.getBinding(source));
    close = async () => { await authority.close(); gateway.close(); await state.close(); await profiles.close(); };
    await authority.initialize();
    const profile = await new PairingClient(instanceId, authority, credentials, profiles).recover();
    assert.equal(profile.state, 'active'); assert.equal(profile.clientId, clientId);
    assert.deepEqual(await credentials.inspect(profile.credentialRef), { found: true, type: 1, persistence: 2 });
    const token = (await credentials.get(profile.credentialRef))!, principal = authority.authorize(token);
    if (variant === 'wrong-owner') { await assert.rejects(gateway.query(principal.clientId, 'synthetic.alpha'), /FORBIDDEN/); assert.equal(reads, 0); }
    else assert.ok((await gateway.query(principal.clientId, 'synthetic.alpha')).data.length > 0);
    await assert.rejects(gateway.query(principal.clientId, 'synthetic.beta'), /FORBIDDEN/);
    passed = true;
  } catch { /* Private failure details and token values never enter IPC/logs. */ }
  finally {
    try { await close(); } catch { passed = false; }
    process.exitCode = passed ? 0 : 1;
    process.send!({ passed }, undefined, undefined, () => process.disconnect());
  }
});

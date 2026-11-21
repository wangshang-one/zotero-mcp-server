import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WindowsCredentialProbeStore, type CredentialHelper } from '../src/credential-store.js';

const namespace = 'zotero-mcp-synthetic-f4e9ddf1-' + 'a'.repeat(32);
test('credential operations serialize across adapters and verify writes', async () => {
  const records = new Map<string, string>();
  const helper: CredentialHelper = async (request) => {
    await new Promise((resolve) => setImmediate(resolve));
    if (request.operation === 'put') records.set(request.entry, request.value!);
    if (request.operation === 'remove') return { ok: true, deleted: records.delete(request.entry) };
    const value = records.get(request.entry);
    return value
      ? { ok: true, found: true, persistence: 2, type: 1, ...(request.operation === 'get' ? { value } : {}) }
      : { ok: true, found: false };
  };
  const first = new WindowsCredentialProbeStore(namespace, helper, 'win32');
  const second = new WindowsCredentialProbeStore(namespace, helper, 'win32');
  await Promise.all([first.put('one', 'a'.repeat(64)), second.put('one', 'b'.repeat(64))]);
  assert.equal(await first.get('one'), 'b'.repeat(64));
  assert.equal(await first.remove('one'), true);
  assert.equal(await second.remove('one'), false);
  assert.equal(await first.get('one'), undefined);
});
test('credential loading/write/read/delete failures are sanitized and never become missing success', async () => {
  const failing: CredentialHelper = async () => {
    throw new Error('private credential or path');
  };
  const store = new WindowsCredentialProbeStore(namespace, failing, 'win32');
  for (const operation of [
    () => store.get('one'),
    () => store.put('one', 'a'.repeat(64)),
    () => store.remove('one'),
  ]) {
    await assert.rejects(
      operation(),
      (error) => error instanceof Error && error.message === 'CREDENTIAL_STORE_UNAVAILABLE',
    );
  }
});
test('wrong persistence and readback mismatch reject instead of falling back', async () => {
  for (const helper of [
    async () => ({ ok: true, found: true, persistence: 3, type: 1, value: 'a'.repeat(64) }),
    async () => ({ ok: true, found: true, persistence: 2, type: 1, value: 'b'.repeat(64) }),
  ]) {
    const store = new WindowsCredentialProbeStore(namespace, helper, 'win32');
    await assert.rejects(store.put('one', 'a'.repeat(64)), /CREDENTIAL_STORE_UNAVAILABLE/);
  }
  const inconsistent = new WindowsCredentialProbeStore(
    namespace,
    async () => ({ ok: true, found: false, value: 'a'.repeat(64) }),
    'win32',
  );
  await assert.rejects(inconsistent.get('one'), /CREDENTIAL_STORE_UNAVAILABLE/);
});
test('unsupported platforms and invalid namespaces never invoke the backend', async () => {
  const helper: CredentialHelper = async () => {
    assert.fail('Backend must not be invoked');
  };
  assert.throws(
    () => new WindowsCredentialProbeStore(namespace, helper, 'linux'),
    /CREDENTIAL_STORE_UNAVAILABLE/,
  );
  assert.throws(
    () => new WindowsCredentialProbeStore('unrelated', helper, 'win32'),
    /INVALID_CREDENTIAL_INPUT/,
  );
  const store = new WindowsCredentialProbeStore(namespace, helper, 'win32');
  await assert.rejects(store.put('one', 'invalid'), /INVALID_CREDENTIAL_INPUT/);
  await assert.rejects(store.get('../other'), /INVALID_CREDENTIAL_INPUT/);
});

test('metadata-only operations reject accidentally returned secrets', async () => {
  const helper: CredentialHelper = async () => ({
    ok: true,
    found: true,
    persistence: 2,
    type: 1,
    value: 'a'.repeat(64),
  });
  const store = new WindowsCredentialProbeStore(namespace, helper, 'win32');
  await assert.rejects(store.inspect('one'), /CREDENTIAL_STORE_UNAVAILABLE/);
  await assert.rejects(store.put('one', 'a'.repeat(64)), /CREDENTIAL_STORE_UNAVAILABLE/);
});

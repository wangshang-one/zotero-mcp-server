import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  encodeCredentialRequest,
  runCredentialHelperProcess,
  validateCredentialPackage,
} from '../src/credential-helper.js';

const request = {
  namespace: 'zotero-mcp-synthetic-f4e9ddf1-' + 'a'.repeat(32),
  entry: 'one',
  operation: 'get' as const,
};

test('credential package rejects mismatched, future, oversized and malformed artifacts', () => {
  const binary = Buffer.from('package fixture, never executed');
  const manifest = {
    version: 1,
    protocol: 'ZMC1',
    executable: 'credential-helper-v1.exe',
    sha256: createHash('sha256').update(binary).digest('hex'),
    sourceSha256: 'a'.repeat(64),
    runtime: 'net-framework-4',
    platform: 'anycpu',
  };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
  validateCredentialPackage(encode(manifest), binary);
  for (const invalid of [
    { ...manifest, version: 2 },
    { ...manifest, protocol: 'ZMC2' },
    { ...manifest, sha256: 'b'.repeat(64) },
    { ...manifest, executable: 'other.exe' },
    { ...manifest, extra: true },
  ]) {
    assert.throws(() => validateCredentialPackage(encode(invalid), binary));
  }
  assert.throws(() => validateCredentialPackage(encode(manifest), Buffer.concat([binary, Buffer.from([0])])));
  assert.throws(() => validateCredentialPackage(Buffer.from([255]), binary));
  assert.throws(() => validateCredentialPackage(Buffer.alloc(2049), binary));
  assert.throws(() => validateCredentialPackage(encode(manifest), Buffer.alloc(1024 * 1024 + 1)));
});

test('credential wire frame is versioned, bounded and rejects out-of-scope requests', () => {
  const get = encodeCredentialRequest(request);
  assert.equal(get.length, 41);
  assert.equal(get.subarray(0, 4).toString(), 'ZMC1');
  const common = { entry: 'c-generated', operation: 'inspect' as const },
    suffix = 'a'.repeat(32);
  const synthetic = encodeCredentialRequest({
    ...common,
    namespace: 'zotero-mcp-synthetic-f4e9ddf1-' + suffix,
  });
  const live = encodeCredentialRequest({ ...common, namespace: 'zotero-mcp-server-wangshang-one-' + suffix });
  assert.equal(synthetic.subarray(0, 4).toString(), 'ZMC1');
  assert.equal(live.subarray(0, 4).toString(), 'ZMC2');
  assert.equal(get[4], 2);
  assert.equal(get[5], 3);
  assert.equal(get.subarray(6).toString(), 'a'.repeat(32) + 'one');
  assert.equal(
    encodeCredentialRequest({ ...request, operation: 'put', entry: 'a'.repeat(40), value: 'b'.repeat(64) })
      .length,
    142,
  );
  for (const invalid of [
    { ...request, namespace: 'another-store' },
    { ...request, entry: '../one' },
    { ...request, operation: 'put' as const },
    { ...request, value: 'a'.repeat(64) },
    { ...request, operation: 'put' as const, value: 'G'.repeat(64) },
  ]) {
    assert.throws(() => encodeCredentialRequest(invalid), /CREDENTIAL_STORE_UNAVAILABLE/);
  }
});

// Real private pipes, but only a Node fixture: no native helper or OS credentials in npm test.
const fixture = `process.stdin.resume(); process.stdin.on('end', () => {
  const mode = process.argv[1];
  if (mode === 'timeout') return setInterval(() => {}, 1000);
  if (mode === 'stderr') process.stderr.write('private-marker');
  if (mode === 'exit') process.exitCode = 1;
  if (mode === 'oversize') return process.stdout.write('x'.repeat(8193));
  if (mode === 'utf8') return process.stdout.write(Buffer.from([255]));
  if (mode === 'invalid') return process.stdout.write('private-marker');
  if (mode === 'version') return process.stdout.write('{"version":2,"result":{}}');
  if (mode === 'extra') return process.stdout.write('{"version":1,"result":{},"extra":1}');
  if (mode === 'missing') return process.stdout.write('{"version":1}');
  process.stdout.write('{"version":1,"result":{"ok":true,"found":false}}');
});`;

test('credential process accepts only a successful versioned private-pipe response', async () => {
  const input = encodeCredentialRequest(request);
  assert.deepEqual(await runCredentialHelperProcess(process.execPath, ['-e', fixture, 'valid'], input), {
    ok: true,
    found: false,
  });
  assert.ok(input.every((byte) => byte === 0));
});

test('credential process bounds output/deadline and sanitizes all child failures', async () => {
  for (const mode of [
    'stderr',
    'exit',
    'oversize',
    'utf8',
    'invalid',
    'version',
    'extra',
    'missing',
    'timeout',
  ]) {
    const input = encodeCredentialRequest(request);
    await assert.rejects(
      runCredentialHelperProcess(
        process.execPath,
        ['-e', fixture, mode],
        input,
        mode === 'timeout' ? 100 : 10000,
      ),
      (error) => error instanceof Error && error.message === 'CREDENTIAL_STORE_UNAVAILABLE',
    );
    assert.ok(input.every((byte) => byte === 0));
  }
  await assert.rejects(
    runCredentialHelperProcess(process.execPath + '.missing', [], Buffer.alloc(0)),
    /CREDENTIAL_STORE_UNAVAILABLE/,
  );
});

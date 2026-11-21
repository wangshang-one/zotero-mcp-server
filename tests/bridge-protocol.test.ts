import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  libraryBridgeIdentity,
  checkLibraryBridgeIdentity,
  remoteErrorCode,
  wireErrorCode,
  publicErrorCode,
  wireErrorCodes,
} from '../shared/bridge-protocol.sys.mjs';

test('bridge capabilities are an unordered bounded set and optional capabilities grant nothing', () => {
  const id = randomUUID(),
    identity = libraryBridgeIdentity(id);
  const capabilities = [
    'future.read',
    'library.scope.v1',
    'pairing.v1',
    'library.read.api.v1',
    'source-binding.v1',
  ];
  const checked = checkLibraryBridgeIdentity({ ...identity, capabilities }, id);
  assert.ok('identity' in checked);
  assert.deepEqual(checked.identity.capabilities, capabilities);
  checked.identity.capabilities.push('local.change');
  assert.equal(capabilities.length, 5);
  assert.deepEqual(libraryBridgeIdentity(id), identity);
});

test('bridge identity separates incompatible versions, missing capability and foreign instance', () => {
  const id = randomUUID(),
    identity = libraryBridgeIdentity(id),
    required = [...identity.capabilities];
  for (const patch of [
    { bridgeVersion: 1 },
    { bridgeVersion: 3 },
    { providerContractVersion: 4 },
    { providerContractVersion: 6 },
    { synthetic: true },
  ]) {
    assert.deepEqual(checkLibraryBridgeIdentity({ ...identity, ...patch }, id), {
      error: 'INCOMPATIBLE_PROTOCOL',
    });
  }
  assert.deepEqual(checkLibraryBridgeIdentity({ ...identity, instanceId: randomUUID() }, id), {
    error: 'INSTANCE_MISMATCH',
  });
  assert.deepEqual(checkLibraryBridgeIdentity({ ...identity, capabilities: ['pairing.v1'] }, id), {
    error: 'UNSUPPORTED_CAPABILITY',
  });
  for (const patch of [
    { synthetic: 'false' },
    { instanceId: 'invalid' },
    { bridgeVersion: '4' },
    { providerContractVersion: 5.1 },
    { capabilities: [...required, 'pairing.v1'] },
    { capabilities: Array.from({ length: 33 }, (_, i) => `future.cap${i}`) },
    { capabilities: [...required, 'a'.repeat(65)] },
    { capabilities: [...required, 1] },
    { capabilities: [...required, 'future.Read'] },
    { capabilities: [...required, 'future.read\n'] },
    { instanceId: id + '\n' },
    { extra: true },
  ]) {
    assert.deepEqual(checkLibraryBridgeIdentity({ ...identity, ...patch }, id), {
      error: 'INVALID_RESPONSE',
    });
  }
});

test('wire and model errors expose fixed codes, never arbitrary exception text', () => {
  for (const code of wireErrorCodes) {
    assert.equal(wireErrorCode(code), code);
    assert.equal(publicErrorCode(code), code);
    assert.equal(remoteErrorCode({ error: code }), code);
  }
  assert.equal(remoteErrorCode({ error: 'NEW_REMOTE_FAILURE' }), 'REMOTE_ERROR');
  assert.equal(remoteErrorCode({ error: 'private-path/token' }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ error: 'FORBIDDEN\n' }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ error: 'FORBIDDEN', message: 'private' }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ error: null }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ synthetic: false }), undefined);
  assert.equal(remoteErrorCode({ error: 'SOURCE_CORRUPT' }), 'REMOTE_ERROR');
  assert.equal(remoteErrorCode({ error: 'SOURCE_CORRUPT' }, true), 'SOURCE_CORRUPT');
  for (const value of ['PRIVATE_TOKEN', 'private-path/token', null, new Error('private')]) {
    assert.equal(wireErrorCode(value), 'INTERNAL_ERROR');
    assert.equal(publicErrorCode(value), 'INTERNAL_ERROR');
  }
  assert.equal(publicErrorCode('REMOTE_ERROR'), 'REMOTE_ERROR');
  assert.equal(publicErrorCode('UNSUPPORTED_CAPABILITY'), 'UNSUPPORTED_CAPABILITY');
});

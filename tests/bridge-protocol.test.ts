import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bridgeIdentity, checkBridgeIdentity, remoteErrorCode, wireErrorCode, publicErrorCode, wireErrorCodes } from '../shared/bridge-protocol.sys.mjs';

test('bridge capabilities are an unordered bounded set and optional capabilities grant nothing', () => {
  const id = randomUUID(), identity = bridgeIdentity(id);
  const capabilities = ['future.read', 'synthetic.read', 'pairing.v1', 'source-binding.v1'];
  const checked = checkBridgeIdentity({ ...identity, capabilities }, id);
  assert.ok('identity' in checked);
  assert.deepEqual(checked.identity.capabilities, capabilities);
  checked.identity.capabilities.push('local.change');
  assert.equal(capabilities.length, 4); assert.deepEqual(bridgeIdentity(id), identity);
});

test('bridge identity separates incompatible versions, missing capability and foreign instance', () => {
  const id = randomUUID(), identity = bridgeIdentity(id);
  for (const patch of [{ bridgeVersion: 2 }, { providerContractVersion: 1 }, { providerContractVersion: 3 }]) {
    assert.deepEqual(checkBridgeIdentity({ ...identity, ...patch }, id), { error: 'INCOMPATIBLE_PROTOCOL' });
  }
  assert.deepEqual(checkBridgeIdentity({ ...identity, instanceId: randomUUID() }, id), { error: 'INSTANCE_MISMATCH' });
  assert.deepEqual(checkBridgeIdentity({ ...identity, capabilities: ['pairing.v1'] }, id), { error: 'UNSUPPORTED_CAPABILITY' });
  for (const patch of [{ synthetic: false }, { instanceId: 'invalid' }, { bridgeVersion: '1' }, { providerContractVersion: 1.1 },
    { capabilities: ['pairing.v1','pairing.v1','synthetic.read'] }, { capabilities: Array.from({ length: 33 }, (_, i) => `future.cap${i}`) },
    { capabilities: ['pairing.v1','synthetic.read', 'a'.repeat(65)] }, { capabilities: ['pairing.v1', 1] },
    { capabilities: ['pairing.v1','synthetic.read','future.Read'] }, { capabilities: ['pairing.v1','synthetic.read','future.read\n'] },
    { instanceId: id + '\n' }, { extra: true }]) {
    assert.deepEqual(checkBridgeIdentity({ ...identity, ...patch }, id), { error: 'INVALID_RESPONSE' });
  }
});

test('wire and model errors expose fixed codes, never arbitrary exception text', () => {
  for (const code of wireErrorCodes) {
    assert.equal(wireErrorCode(code), code); assert.equal(publicErrorCode(code), code);
    assert.equal(remoteErrorCode({ error: code }), code);
  }
  assert.equal(remoteErrorCode({ error: 'NEW_REMOTE_FAILURE' }), 'REMOTE_ERROR');
  assert.equal(remoteErrorCode({ error: 'private-path/token' }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ error: 'FORBIDDEN\n' }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ error: 'FORBIDDEN', message: 'private' }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ error: null }), 'INVALID_RESPONSE');
  assert.equal(remoteErrorCode({ synthetic: true }), undefined);
  for (const value of ['PRIVATE_TOKEN', 'private-path/token', null, new Error('private')]) {
    assert.equal(wireErrorCode(value), 'INTERNAL_ERROR'); assert.equal(publicErrorCode(value), 'INTERNAL_ERROR');
  }
  assert.equal(publicErrorCode('REMOTE_ERROR'), 'REMOTE_ERROR');
  assert.equal(publicErrorCode('UNSUPPORTED_CAPABILITY'), 'UNSUPPORTED_CAPABILITY');
});

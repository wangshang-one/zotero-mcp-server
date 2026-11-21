import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supportedNodeVersion } from '../src/runtime.js';

test('runtime gate rejects older and unverified major versions', () => {
  for (const version of ['24.15.0', '24.18.9', '22.23.2', '25.0.0', '24.19.0-custom', 'invalid'])
    assert.equal(supportedNodeVersion(version), false);
  for (const version of ['24.19.0', '24.19.1', '24.20.0']) assert.equal(supportedNodeVersion(version), true);
});

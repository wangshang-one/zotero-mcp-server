import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingsSourceStatus, type SettingsView } from '../shared/settings-ui.sys.mjs';

const ready = (): SettingsView => ({
  enabled: true,
  serviceFaulted: false,
  running: true,
  faulted: false,
  listening: true,
  sources: ['citation-tracker'],
  windowExpiresAt: null,
  session: null,
  clients: [
    {
      clientId: 'generated',
      name: 'Generated',
      lastUsed: null,
      state: 'active',
      sources: ['citation-tracker'],
    },
  ],
  availability: { 'citation-tracker': 'ready' },
});

test('active approval cannot imply source readiness or override disabled service, policy or pause', () => {
  for (const [change, expected] of [
    [{ enabled: false }, 'service-off'],
    [{ sources: [] }, 'off'],
    [{ running: false }, 'paused'],
    [{ serviceFaulted: true }, 'error'],
    [{ faulted: true }, 'error'],
    [{ availability: undefined }, 'unknown'],
  ] as const) {
    const view = { ...ready(), ...change } as SettingsView,
      before = JSON.stringify(view);
    assert.equal(settingsSourceStatus(view, 'citation-tracker'), 'zmp-source-status-' + expected);
    assert.equal(JSON.stringify(view), before);
  }
});

test('source health diagnostics stay distinct and never consult a business-data port', () => {
  const view = ready();
  for (const state of ['ready', 'unavailable', 'corrupt', 'recovery-required', 'error'] as const) {
    view.availability!['citation-tracker'] = state;
    assert.equal(settingsSourceStatus(view, 'citation-tracker'), 'zmp-source-status-' + state);
    assert.equal(settingsSourceStatus(view, 'zotero-library'), 'zmp-source-status-off');
    assert.equal(view.clients[0]!.state, 'active');
  }
});

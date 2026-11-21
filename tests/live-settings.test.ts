import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';

async function settingsFixture(chromeFailure = false) {
  const mappings = new Map<string, unknown>();
  const calls = { unmounted: 0, unregistered: 0, chromeClosed: 0 };
  const zotero: any = {
    PreferencePanes: {
      async register() {
        return 'generated-pane';
      },
      unregister() {
        calls.unregistered++;
      },
    },
  };
  const resource = {
    QueryInterface() {
      return this;
    },
    setSubstitution(name: string, value: unknown) {
      if (value === null) mappings.delete(name);
      else mappings.set(name, value);
    },
  };
  const context = createContext({
    Zotero: zotero,
    Services: { io: { getProtocolHandler: () => resource, newURI: (value: string) => value } },
    Components: {
      interfaces: {},
      classes: {
        '@mozilla.org/addons/addon-manager-startup;1': {
          getService() {
            return {
              registerChrome() {
                if (chromeFailure) throw new Error('generated chrome failure');
                return {
                  destruct() {
                    calls.chromeClosed++;
                  },
                };
              },
            };
          },
        },
      },
    },
    ChromeUtils: {
      importESModule() {
        return {
          mountPreferences(window: { fail: boolean }) {
            return () => {
              calls.unmounted++;
              if (window.fail) throw new Error('generated unmount failure');
            };
          },
        };
      },
    },
  });
  const script = (
    await readFile(new URL('../../plugin/live-settings.sys.mjs', import.meta.url), 'utf8')
  ).replace('export async function', 'async function');
  runInContext(script, context);
  const attach = (fail: boolean) =>
    zotero.__mcpTrackerSettings.attach({
      fail,
      document: {
        createElementNS: () => ({ style: {} }),
        getElementById: () => ({ prepend() {} }),
      },
    });
  return {
    mappings,
    calls,
    zotero,
    attach,
    register: () =>
      context.registerLiveSettings(
        'generated://addon/',
        {},
        { port: 23129, instanceId: 'generated' },
      ) as Promise<() => void>,
  };
}

test('preferences chrome registration failure releases its acquired resource mapping', async () => {
  const f = await settingsFixture(true);
  await assert.rejects(f.register());
  assert.equal(f.mappings.size, 0);
  assert.equal(f.zotero.__mcpTrackerSettings, undefined);
});

test('a failed window unmount does not prevent other preference resources from closing', async () => {
  const f = await settingsFixture(),
    dispose = await f.register();
  f.attach(true);
  f.attach(false);
  try {
    dispose();
  } catch {
    /* Cleanup may report failure after releasing every resource. */
  }
  assert.equal(f.calls.unmounted, 2);
  assert.equal(f.calls.unregistered, 1);
  assert.equal(f.calls.chromeClosed, 1);
  assert.equal(f.mappings.size, 0);
  assert.equal(f.zotero.__mcpTrackerSettings, undefined);
  dispose();
  assert.equal(f.calls.chromeClosed, 1);
});

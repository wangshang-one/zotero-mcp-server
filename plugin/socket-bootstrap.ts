/// <reference path="../shared/contract-types.d.ts" />
// Synthetic probe: one bounded frame per connection, no HTTP parsing.
interface Input {
  available(): number; close(): void;
  QueryInterface(type: unknown): Input;
  asyncWait(callback: { onInputStreamReady(stream: Input): void }, flags: number, count: number, target: unknown): void;
}
interface Output { close(): void }
interface SocketTransport {
  openInputStream(flags: number, segmentSize: number, segmentCount: number): Input;
  openOutputStream(flags: number, segmentSize: number, segmentCount: number): Output;
  close(status: number): void;
}
interface Listener {
  init(port: number, loopback: boolean, backlog: number): void;
  asyncListen(handler: { onSocketAccepted(server: Listener, transport: SocketTransport): void; onStopListening(): void }): void;
  close(): void;
}
interface Timer { initWithCallback(callback: () => void, delay: number, type: number): void; cancel(): void }
interface BinaryInput { setInputStream(stream: Input): void; readByteArray(count: number): number[] }
interface StringInput { setByteStringData(data: string): void }
interface Hash { SHA256: number; init(algorithm: number): void; update(bytes: Uint8Array, length: number): void; finish(ascii: boolean): string }
interface RandomGenerator { generateRandomBytes(count: number): number[] }
interface ResourceHandler { QueryInterface(type: unknown): ResourceHandler; setSubstitution(name: string, uri: unknown): void }
declare const Cc: Record<string, { createInstance(type: unknown): unknown; getService(type: unknown): unknown }>;
declare const Ci: Record<string, unknown>;
declare const Services: { dirsvc: { get(key: string, type: unknown): { path: string } }; tm: { currentThread: unknown }; uuid: { generateUUID(): { toString(): string } };
  io: { getProtocolHandler(name: string): ResourceHandler; newURI(uri: string): unknown } };
declare const IOUtils: { readUTF8(path: string): Promise<string>; read(path: string, options: { maxBytes: number }): Promise<Uint8Array>;
  stat(path: string): Promise<{ type: string; size: number }>;
  write(path: string, data: Uint8Array, options: { mode?: 'create'; tmpPath?: string; flush: boolean }): Promise<unknown>;
  move(source: string, target: string, options: { noOverwrite: boolean }): Promise<void>;
  remove(path: string, options: { ignoreAbsent: boolean }): Promise<void>;
  writeUTF8(path: string, data: string, options?: { tmpPath: string; flush: boolean }): Promise<unknown> };
declare const PathUtils: { join(...parts: string[]): string };
declare const ChromeUtils: { importESModule(uri: string): unknown };
declare const Zotero: { __mcpSyntheticControl?: (operation: string) => object | Promise<object>;
  __mcpSyntheticSettings?: { attach(window: Window): void };
  PreferencePanes: { register(options: object): Promise<string>; unregister(id: string): void } };

type CoreModule = { Gateway: new (runtime: SyntheticBridge.Runtime, limits?: SyntheticBridge.Limits) => SyntheticBridge.Gateway;
  syntheticDescriptor(id: string, owner: string): SyntheticBridge.ProviderDescriptor;
  createController(): AbortController; BridgeError: new (code: string) => Error & { code: string } };
let core: CoreModule;
let gateway: SyntheticBridge.Gateway | undefined;
// Minimal bootstrap boundary; the shared module owns all state transitions.
interface HostPairingAuthority {
  maintainHistory(selected: string[], expectedPlanId?: string): Promise<{ planId: string; applied: boolean }>;
  initialize(startPaused?: boolean): Promise<void>; close(): Promise<void>; openWindow(sources: string[]): Promise<unknown>;
  closeWindow(): Promise<void>; approve(id: string): Promise<void>; revoke(id: string): Promise<void>; setPolicy(sources: string[]): Promise<void>;
  pause(): Promise<void>; resume(): Promise<void>; reject(id: string): Promise<void>;
  settings(): { running: boolean; faulted: boolean; sources: string[]; windowExpiresAt: number | null;
    session: { state: string; expiresAt: number } | null; clients: { clientId: string; name: string; state: string; sources: string[] }[] };
  pendingConfirmation(): { sessionId: string; name: string; verificationCode: string; sources: string[]; expiresAt: number } | undefined;
  clients(): { clientId: string; state: string }[];
}
type HostPairingModule = {
  PairingAuthority: new (id: string, runtime: { now(): number; id(): string; secret(): string; code(): string; hash(value: string): string; equal(a: string, b: string): boolean },
    store: { load(): Promise<unknown>; save(value: unknown): Promise<void>; maintainHistory?(current: unknown, selected: readonly string[], planId?: string): Promise<unknown> },
    changed: (id: string, sources: string[], bindings: readonly SyntheticBridge.ProviderBinding[]) => void,
    resolveBinding: (source: string) => SyntheticBridge.ProviderBinding | undefined) => HostPairingAuthority;
  validatePairingSnapshot(value: unknown, instanceId: string): unknown;
  validateLegacyPairingSnapshot(value: unknown, instanceId: string): unknown;
};
let recovery: { maintain(planId?: string): Promise<object>; view(): object; close(): Promise<void> } | undefined;
let pairing: HostPairingAuthority | undefined;
let service: { initialize(): Promise<void>; setEnabled(enabled: boolean): Promise<void>; resume(): Promise<void>;
  view(): { enabled: boolean; serviceFaulted: boolean }; close(): Promise<void> } | undefined;
let pairingRouter: { handle(input: unknown, signal: AbortSignal): Promise<object> } | undefined;
let preferencePaneId: string | undefined;
let chromeHandle: { destruct(): void } | undefined;
let lastAccess: number | null = null;
const settingsDisposers = new Set<() => void>();
async function registerSettings(rootURI: string, recoveryOnly: boolean, backend: object) {
  const addonStartup = Cc['@mozilla.org/addons/addon-manager-startup;1'].getService(Ci.amIAddonManagerStartup) as {
    registerChrome(uri: unknown, entries: string[][]): { destruct(): void };
  };
  chromeHandle = addonStartup.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [['content', resourceName, rootURI]]);
  const ui = ChromeUtils.importESModule(`resource://${resourceName}/settings-ui.sys.mjs`) as {
    mountPreferences(window: Window, backend: object, dialogURL: string, onDispose: () => void): () => void;
    mountRecoveryPreferences(window: Window, backend: object, dialogURL: string, onDispose: () => void): () => void;
  };
  Zotero.__mcpSyntheticSettings = { attach(window) {
    let dispose: () => void;
    dispose = (recoveryOnly ? ui.mountRecoveryPreferences : ui.mountPreferences)(window, backend,
      `chrome://${resourceName}/content/ui/confirmation.xhtml`, () => settingsDisposers.delete(dispose));
    settingsDisposers.add(dispose);
  } };
  preferencePaneId = await Zotero.PreferencePanes.register({ pluginID: '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}', id: 'zotero-mcp-synthetic-preferences',
    label: 'Zotero MCP Server', src: rootURI + (recoveryOnly ? 'ui/recovery.xhtml' : 'ui/preferences.xhtml'), image: 'chrome://zotero/skin/20/universal/cog.svg' });
}
let resources: ResourceHandler | undefined;
const resourceName = 'zotero-mcp-synthetic-f4e9ddf1';
let disposeAlpha: (() => void) | undefined;
let alphaMode: 'normal' | 'delay' | 'fail' | 'degraded' | 'initializing' = 'normal';
const providerStats = { started: 0, completed: 0, aborted: 0, betaStarted: 0 };
function schedule(callback: () => void, milliseconds: number): () => void {
  const timer = component<Timer>('@mozilla.org/timer;1', 'nsITimer');
  timer.initWithCallback(callback, milliseconds, 0);
  return () => timer.cancel();
}
function fixture(id: string): SyntheticBridge.Provider {
  return { ...core.syntheticDescriptor(id, '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}'), revision: 1,
    getStatus: () => id === 'synthetic.alpha' && (alphaMode === 'degraded' || alphaMode === 'initializing') ? alphaMode : 'ready',
    async read(offset, limit, signal) {
    if (signal.aborted) throw new Error('cancelled');
    if (id === 'synthetic.alpha') {
      providerStats.started++;
      if (alphaMode === 'fail') throw new Error('synthetic failure');
      if (alphaMode === 'delay') await new Promise<void>((resolve, reject) => {
        const abort = () => { cancel(); signal.removeEventListener('abort', abort); providerStats.aborted++; reject(new Error('cancelled')); };
        const cancel = schedule(() => { signal.removeEventListener('abort', abort); resolve(); }, 1300);
        signal.addEventListener('abort', abort, { once: true });
      });
      providerStats.completed++;
    } else providerStats.betaStarted++;
    return Array.from({ length: Math.max(0, Math.min(limit, 7 - offset)) }, (_, index) => ({
      id: `${id}:${offset + index}`, title: `Synthetic record ${offset + index}`,
    }));
  } };
}
async function control(operation: string): Promise<object> {
  if (!gateway) return { passed: false };
  if (operation.startsWith('pair-')) {
    if (!pairing) return { passed: false };
    if (operation === 'pair-open') await pairing.openWindow(['synthetic.alpha']);
    else if (operation === 'pair-approve') {
      const confirmation = pairing.pendingConfirmation(); if (!confirmation) return { passed: false };
      await pairing.approve(confirmation.sessionId);
    } else if (operation === 'pair-close') await pairing.closeWindow();
    else if (operation === 'pair-policy-both') await pairing.setPolicy(['synthetic.alpha','synthetic.beta']);
    else if (operation === 'pair-revoke-active') {
      for (const client of pairing.clients()) if (client.state === 'active') await pairing.revoke(client.clientId);
    } else return { passed: false };
    return { passed: true, stats: { ...providerStats } };
  }
  // Legacy fixture controls cannot grant access to paired clients.
  if (pairing && ['grant-beta','revoke-alpha','grant-alpha-only'].includes(operation)) return { passed: false };
  if (operation === 'grant-beta') gateway.grant('synthetic-client', ['synthetic.alpha', 'synthetic.beta']);
  else if (operation === 'revoke-alpha') gateway.grant('synthetic-client', ['synthetic.beta']);
  else if (operation === 'grant-alpha-only') gateway.grant('synthetic-client', ['synthetic.alpha']);
  else if (operation === 'unload-alpha') { disposeAlpha?.(); disposeAlpha = undefined; }
  else if (operation === 'register-alpha') { if (!disposeAlpha) disposeAlpha = gateway.register(fixture('synthetic.alpha'), '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}'); }
  else if (operation === 'delay-alpha') alphaMode = 'delay';
  else if (operation === 'fail-alpha') alphaMode = 'fail';
  else if (operation === 'normal-alpha') alphaMode = 'normal';
  else if (operation === 'degraded-alpha') alphaMode = 'degraded';
  else if (operation === 'initializing-alpha') alphaMode = 'initializing';
  else if (operation !== 'stats') return { passed: false };
  return { passed: true, stats: { ...providerStats } };
}

function component<T>(contract: string, type: string): T { return Cc[contract].createInstance(Ci[type]) as T; }
let listener: Listener | undefined;
const connections = new Set<() => void>();
function stopListening() {
  listener?.close(); listener = undefined;
  for (const close of [...connections]) close();
}
function startListening(port: number) {
  if (listener) return;
  const socket = component<Listener>('@mozilla.org/network/server-socket;1', 'nsIServerSocket');
  try {
    socket.init(port, true, 8);
    socket.asyncListen({ onSocketAccepted(_server, transport) { accept(transport); }, onStopListening() {} });
    listener = socket;
  } catch (error) { socket.close(); throw error; }
}
let profilePath = '';
let credentialHash = '';
// Bounded synthetic diagnostics: no request fields, token, payload or peer address.
let acceptedCount = 0;
const events: { connection: number; event: string; elapsedMs: number; status?: number }[] = [];
function recordProbeEvent(connection: number, started: number, name: string, status?: number) {
  if (events.length >= 32) events.shift();
  events.push({ connection, event: name, elapsedMs: Date.now() - started, ...(status === undefined ? {} : { status }) });
}
function digest(token: string): string {
  return digestBytes(new TextEncoder().encode(token));
}
function digestBytes(bytes: Uint8Array): string {
  const hash = component<Hash>('@mozilla.org/security/hash;1', 'nsICryptoHash');
  hash.init(hash.SHA256); hash.update(bytes, bytes.length);
  return Array.from(hash.finish(false), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}
function equal(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
  return diff === 0;
}
function accept(transport: SocketTransport) {
  const connection = ++acceptedCount, started = Date.now();
  if (connections.size >= 8) { recordProbeEvent(connection, started, 'capacity-rejected'); transport.close(0); return; }
  const timer = component<Timer>('@mozilla.org/timer;1', 'nsITimer');
  const cancellation = core.createController();
  let closed = false;
  const close = (force = true) => {
    if (closed) return; closed = true;
    recordProbeEvent(connection, started, force ? 'transport-closed' : 'streams-closed');
    timer.cancel(); connections.delete(close);
    cancellation.abort();
    if (force) transport.close(0);
  };
  connections.add(close);
  // Absolute deadline from accept, not reset by a slow trickle of bytes.
  timer.initWithCallback(() => { recordProbeEvent(connection, started, 'deadline'); close(); }, 1500, 0);
  try {
    const input = transport.openInputStream(0, 1024, 4).QueryInterface(Ci.nsIAsyncInputStream);
    const output = transport.openOutputStream(0, 1024, 4);
    const binary = component<BinaryInput>('@mozilla.org/binaryinputstream;1', 'nsIBinaryInputStream');
    binary.setInputStream(input);
    const bytes: number[] = [];
    let expected = -1;
    const callback = { async onInputStreamReady() {
      if (closed) return;
      let stage = 'read';
      try {
        const available = input.available(); if (!available) { close(); return; }
        // Never read more than the frame budget, including before authentication.
        if (available > 4104 - bytes.length) { close(); return; }
        bytes.push(...binary.readByteArray(available));
        if (bytes.length >= 4 && (bytes[0] !== 90 || bytes[1] !== 77 || bytes[2] !== 80 || bytes[3] !== 49)) { close(); return; }
        if (bytes.length >= 8 && expected < 0) {
          expected = new DataView(new Uint8Array(bytes.slice(4, 8)).buffer).getUint32(0);
          if (expected < 2 || expected > 4096) { close(); return; }
        }
        if (expected >= 0 && bytes.length > expected + 8) { close(); return; }
        if (expected < 0 || bytes.length < expected + 8) {
          input.asyncWait(callback, 0, 0, Services.tm.currentThread); return;
        }
        stage = 'decode';
        const request: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes.slice(8))));
        if (!request || typeof request !== 'object' || Array.isArray(request)) { close(); return; }
        const value = request as Record<string, unknown>;
        if (!pairingRouter && (Object.keys(value).some(key => !['operation','token','provider','limit','cursor'].includes(key)) || typeof value.token !== 'string' ||
            !/^[a-f0-9]{64}$/.test(value.token) || typeof value.operation !== 'string')) { close(); return; }
        if (!pairingRouter && value.operation !== 'query' && Object.keys(value).length !== 2) { close(); return; }
        // A peer closing or sending extra bytes cancels any in-flight provider.
        input.asyncWait({ onInputStreamReady() { close(); } }, 0, 0, Services.tm.currentThread);
        let result: object;
        let stop = false;
        stage = 'hash';
        if (pairingRouter) {
          if (value.operation === 'stop' && Object.keys(value).length === 2 && typeof value.token === 'string' && /^[a-f0-9]{64}$/.test(value.token) && equal(digest(value.token), credentialHash)) {
            result = { stopped: true }; stop = true;
          } else result = await pairingRouter.handle(value, cancellation.signal);
        }
        else if (!equal(digest(value.token as string), credentialHash)) result = { error: 'UNAUTHENTICATED' };
        else if (value.operation === 'stop') { result = { stopped: true }; stop = true; }
        else if (['query','alpha','beta'].includes(value.operation as string)) {
          const source = value.operation === 'query' ? value.provider : `synthetic.${value.operation}`;
          if ((source !== 'synthetic.alpha' && source !== 'synthetic.beta') ||
              (value.limit !== undefined && (!Number.isInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 200)) ||
              (value.cursor !== undefined && (typeof value.cursor !== 'string' || value.cursor.length > 100))) result = { error: 'INVALID_INPUT' };
          else try {
            result = await gateway!.query('synthetic-client', source, value.limit as number | undefined,
              value.cursor as string | undefined, cancellation.signal);
          } catch (error) { result = { error: error instanceof core.BridgeError ? error.code : 'INTERNAL_ERROR' }; }
        } else result = { error: 'INVALID_OPERATION' };
        if (closed) return;
        const body = new TextEncoder().encode(JSON.stringify(result));
        if (body.length > 4096) { close(); return; }
        const frame = new Uint8Array(body.length + 8); frame.set([90,77,80,49]); new DataView(frame.buffer).setUint32(4, body.length); frame.set(body, 8);
        stage = 'string-input';
        const stringInput = component<StringInput>('@mozilla.org/io/string-input-stream;1', 'nsIStringInputStream');
        stringInput.setByteStringData(Array.from(frame, byte => String.fromCharCode(byte)).join(''));
        stage = 'netutil';
        const { NetUtil } = ChromeUtils.importESModule('resource://gre/modules/NetUtil.sys.mjs') as {
          NetUtil: { asyncCopy(source: StringInput, target: Output, done: (status: number) => void): unknown }
        };
        stage = 'copy';
        NetUtil.asyncCopy(stringInput, output, status => {
          recordProbeEvent(connection, started, 'copy-completed', status);
          // NetUtil auto-closes its output stream. Let it drain normally: forcing
          // nsISocketTransport.close here can discard buffered response bytes.
          // Close the input half too so neither stream retains the connection.
          if (status === 0 && !closed) { input.close(); close(false); }
          else close();
          if (stop && status === 0) void shutdown().then(() => IOUtils.writeUTF8(PathUtils.join(profilePath, 'probe-stopped.json'), '{"stopped":true}'));
        });
      } catch (error) {
        // Test-only diagnostic records the error class, never message/request/credential contents.
        void IOUtils.writeUTF8(PathUtils.join(profilePath, 'probe-socket-error.json'), JSON.stringify({ stage, name: error instanceof Error ? error.name : 'HOST_ERROR' }));
        close();
      }
    } };
    input.asyncWait(callback, 0, 0, Services.tm.currentThread);
  } catch { close(); }
}
async function startup(data: { rootURI: string }) {
  profilePath = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  let config: { syntheticOnly?: boolean; transport?: string; port?: number; tokenHash?: string; lifecycle?: boolean; pairing?: boolean; instanceId?: string };
  try { config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(profilePath, 'synthetic-probe.json'))); }
  catch { return; }
  if (config.syntheticOnly !== true || config.transport !== 'bounded-socket' || !Number.isInteger(config.port) ||
      config.port! < 1024 || config.port! > 65535 || !/^[a-f0-9]{64}$/.test(config.tokenHash ?? '') ||
      (config.pairing === true && (config.lifecycle !== true || !/^[a-f0-9-]{36}$/.test(config.instanceId ?? '')))) return;
  let startupStage = 'load-core';
  try {
    resources = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
    resources.setSubstitution(resourceName, Services.io.newURI(data.rootURI));
    core = ChromeUtils.importESModule(`resource://${resourceName}/gateway-core.sys.mjs`) as CoreModule;
    startupStage = 'create-gateway';
    gateway = new core.Gateway({ now: Date.now, createId: () => Services.uuid.generateUUID().toString().replace(/[{}]/g, ''), schedule },
      { timeoutMs: 1000, maxResultBytes: 4000 });
    alphaMode = 'normal';
    lastAccess = null;
    startupStage = 'register-providers';
    disposeAlpha = gateway.register(fixture('synthetic.alpha'), '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}');
    gateway.register(fixture('synthetic.beta'), '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}');
    if (config.pairing === true) {
      startupStage = 'load-pairing';
      const module = ChromeUtils.importESModule(`resource://${resourceName}/pairing-core.sys.mjs`) as HostPairingModule;
      const routerModule = ChromeUtils.importESModule(`resource://${resourceName}/pairing-router.sys.mjs`) as {
        PairingRouter: new (authority: HostPairingAuthority, gateway: SyntheticBridge.Gateway, readCompleted?: () => void) => NonNullable<typeof pairingRouter>;
      };
      const id = () => Services.uuid.generateUUID().toString().replace(/[{}]/g, '');
      const random = component<RandomGenerator>('@mozilla.org/security/random-generator;1', 'nsIRandomGenerator');
      const randomBytes = (count: number) => { const bytes = random.generateRandomBytes(count); if (bytes.length !== count) throw new Error('RNG unavailable'); return bytes; };
      const statePath = PathUtils.join(profilePath, 'synthetic-pairing.json');
      const maintenance = ChromeUtils.importESModule(`resource://${resourceName}/host-maintenance.sys.mjs`) as {
        maintainHostHistory(current: unknown, selected: readonly string[], files: object, hash: (bytes: Uint8Array) => string, planId?: string): Promise<unknown>;
      };
      const readBytes = async (path: string): Promise<Uint8Array> => {
        const info = await IOUtils.stat(path);
        if (info.type !== 'regular' || info.size > 128 * 1024) throw new Error('Invalid state');
        const bytes = await IOUtils.read(path, { maxBytes: 128 * 1024 + 1 });
        if (bytes.length > 128 * 1024) throw new Error('Invalid state'); return bytes;
      };
      const archivePath = (planId: string) => {
        if (!/^[a-f0-9]{64}$/.test(planId)) throw new Error('Invalid plan');
        return PathUtils.join(profilePath, `synthetic-pairing.archive-${planId}.json`);
      };
      const historyFiles = {
        readCurrent: () => readBytes(statePath),
        async readArchive(planId: string) {
          try { return await readBytes(archivePath(planId)); }
          catch (error) { if ((error as { name?: string })?.name === 'NotFoundError') return undefined; throw error; }
        },
        async publishArchive(planId: string, bytes: Uint8Array) {
          const path = archivePath(planId), temporary = path + '.tmp-' + id();
          try {
            // A complete synced temporary file is moved create-only. IOUtils
            // provides native file I/O; no raw profile access leaves the host.
            await IOUtils.write(temporary, bytes, { mode: 'create', flush: true });
            await IOUtils.move(temporary, path, { noOverwrite: true });
          } finally { await IOUtils.remove(temporary, { ignoreAbsent: true }); }
        },
        replaceCurrent: (bytes: Uint8Array) => IOUtils.write(statePath, bytes, { tmpPath: statePath + '.tmp-' + id(), flush: true })
      };
      // Only a complete, instance-bound legacy file gets the recovery-only UI.
      // Unknown/corrupt files still fail startup unchanged. No listener or
      // PairingAuthority is created on this path, even after successful apply.
      let legacy = false;
      try {
        const candidate = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(statePath))) as { schemaVersion?: unknown } | null;
        if (candidate?.schemaVersion === 1) { module.validateLegacyPairingSnapshot(candidate, config.instanceId!); legacy = true; }
      } catch (error) { if ((error as { name?: string })?.name !== 'NotFoundError') throw error; }
      if (legacy) {
        startupStage = 'register-recovery';
        const recoveryModule = ChromeUtils.importESModule(`resource://${resourceName}/legacy-recovery.sys.mjs`) as {
          LegacyRecovery: new (instanceId: string, files: object, hash: (bytes: Uint8Array) => string) => NonNullable<typeof recovery>;
        };
        recovery = new recoveryModule.LegacyRecovery(config.instanceId!, historyFiles, digestBytes);
        const controller = recovery;
        await registerSettings(data.rootURI, true, { view: () => controller.view(), maintain: (planId?: string) => controller.maintain(planId) });
        await IOUtils.writeUTF8(PathUtils.join(profilePath, 'probe-ready.json'), '{"ready":false,"recovery":true}');
        return;
      }
      const read = async () => {
        let bytes: Uint8Array;
        try { bytes = await IOUtils.read(statePath, { maxBytes: 128 * 1024 + 1 }); }
        catch (error) { if ((error as { name?: string })?.name === 'NotFoundError') return undefined; throw error; }
        if (bytes.length > 128 * 1024) throw new Error('State too large');
        return module.validatePairingSnapshot(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), config.instanceId!);
      };
      pairing = new module.PairingAuthority(config.instanceId!, { now: Date.now, id, hash: digest, equal,
        secret: () => Array.from(randomBytes(32), byte => byte.toString(16).padStart(2, '0')).join(''),
        code: () => { let value: number; do { const b = randomBytes(3); value = b[0] * 65536 + b[1] * 256 + b[2]; } while (value >= 16_000_000); return (value % 1_000_000).toString().padStart(6, '0'); }
      }, { load: read, maintainHistory: (current, selected, planId) => maintenance.maintainHostHistory(current, selected, historyFiles, digestBytes, planId), async save(value) {
        // The Zotero profile itself has a native process lock. No custom stale
        // authority lock is introduced. Pending records are invalidated on load.
        await read(); const body = JSON.stringify(module.validatePairingSnapshot(value, config.instanceId!));
        if (new TextEncoder().encode(body).length > 128 * 1024) throw new Error('State too large');
        await IOUtils.writeUTF8(statePath, body, { tmpPath: statePath + '.tmp-' + id(), flush: true });
      } }, (client, sources, bindings) => gateway!.grant(client, sources, bindings), source => gateway!.getBinding(source));
      // Restore grants only after persistent service consent has been checked.
      await pairing.initialize(true); pairingRouter = new routerModule.PairingRouter(pairing, gateway, () => { lastAccess = Date.now(); });
      startupStage = 'load-service-config';
      const serviceModule = ChromeUtils.importESModule(`resource://${resourceName}/service-control.sys.mjs`) as {
        ServiceControl: new (instanceId: string, store: object, ports: object) => NonNullable<typeof service>;
      };
      const servicePath = PathUtils.join(profilePath, 'synthetic-service.json');
      let expectedServiceText: string | undefined;
      const readServiceText = async () => {
        try {
          const info = await IOUtils.stat(servicePath);
          if (info.type !== 'regular' || info.size > 2048) throw new Error('Invalid service config');
          const bytes = await IOUtils.read(servicePath, { maxBytes: 2049 });
          if (bytes.length > 2048) throw new Error('Invalid service config');
          return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (error) { if ((error as { name?: string })?.name === 'NotFoundError') return undefined; throw error; }
      };
      const authority = pairing;
      service = new serviceModule.ServiceControl(config.instanceId!, {
        async load() { expectedServiceText = await readServiceText(); return expectedServiceText === undefined ? undefined : JSON.parse(expectedServiceText); },
        async save(value: unknown) {
          if (await readServiceText() !== expectedServiceText) throw new Error('Service config changed');
          const body = JSON.stringify(value);
          await IOUtils.writeUTF8(servicePath, body, { tmpPath: servicePath + '.tmp-' + id(), flush: true });
          if (await readServiceText() !== body) throw new Error('Service config result unknown');
        }
      }, { pause: () => authority.pause(), resume: () => authority.resume(), startListening: () => startListening(config.port!), stopListening });
      // A bad config or bind failure leaves the local pane available, with no
      // listener and no grant restoration from cached configuration.
      await service.initialize().catch(() => {});
      startupStage = 'register-preferences';
      const serviceControl = service;
      const backend = { view: () => ({ ...authority.settings(), ...serviceControl.view(), listening: Boolean(listener), lastAccess }),
        setServiceEnabled: (enabled: boolean) => serviceControl.setEnabled(enabled),
        pause: () => authority.pause(), resume: () => serviceControl.resume(), setSources: (sources: string[]) => authority.setPolicy(sources),
        openPairing: () => authority.openWindow(authority.settings().sources), closePairing: () => authority.closeWindow(),
        confirmation: () => authority.pendingConfirmation(), approve: (id: string) => authority.approve(id), reject: (id: string) => authority.reject(id),
        revoke: (id: string) => authority.revoke(id), maintainHistory: (selected: string[], planId?: string) => authority.maintainHistory(selected, planId) };
      await registerSettings(data.rootURI, false, backend);
    } else gateway.grant('synthetic-client', ['synthetic.alpha']);
    if (config.lifecycle === true) Zotero.__mcpSyntheticControl = control;
    startupStage = 'bind';
    credentialHash = config.tokenHash!;
    if (!pairing) startListening(config.port!);
    await IOUtils.writeUTF8(PathUtils.join(profilePath, 'probe-ready.json'), JSON.stringify({ ready: true, listening: Boolean(listener) }));
  } catch (error) {
    const details = error as { name?: unknown; result?: unknown } | null;
    await IOUtils.writeUTF8(PathUtils.join(profilePath, 'probe-startup-error.json'), JSON.stringify({ stage: startupStage,
      name: typeof details?.name === 'string' && /^[A-Z_a-z]{1,64}$/.test(details.name) ? details.name : 'HOST_ERROR',
      result: typeof details?.result === 'number' ? details.result : undefined }));
    await shutdown(); await IOUtils.writeUTF8(PathUtils.join(profilePath, 'probe-ready.json'), '{"ready":false}');
  }
}
async function shutdown() {
  delete Zotero.__mcpSyntheticControl;
  settingsDisposers.forEach(dispose => dispose()); settingsDisposers.clear(); delete Zotero.__mcpSyntheticSettings;
  if (preferencePaneId) { Zotero.PreferencePanes.unregister(preferencePaneId); preferencePaneId = undefined; }
  const serviceControl = service; service = undefined; await serviceControl?.close();
  stopListening();
  const authority = pairing; pairing = undefined; pairingRouter = undefined;
  await authority?.close();
  const legacyController = recovery; recovery = undefined; await legacyController?.close();
  gateway?.close(); gateway = undefined; disposeAlpha = undefined;
  resources?.setSubstitution(resourceName, null); resources = undefined;
  chromeHandle?.destruct(); chromeHandle = undefined;
  credentialHash = '';
  if (profilePath) await IOUtils.writeUTF8(PathUtils.join(profilePath, 'probe-socket-events.json'), JSON.stringify({ acceptedCount, events }));
}
function install() {}
function uninstall() {}

// Host declarations are deliberately confined to the Zotero build.
interface ProbeRequest {
  method: string; httpVersion: string; queryString: string;
  hasHeader(name: string): boolean; getHeader(name: string): string;
}
interface ProbeResponse {
  setStatusLine(version: string, status: number, reason: string): void;
  setHeader(name: string, value: string, merge: boolean): void;
  write(body: string): void;
}
interface ProbeServer {
  start(port: number): void;
  stop(callback: () => void): void;
  registerPathHandler(path: string, handler: (r: ProbeRequest, s: ProbeResponse) => void): void;
}
declare const ChromeUtils: { importESModule(uri: string): { HttpServer: new () => ProbeServer } };
declare const Services: {
  dirsvc: { get(key: string, type: unknown): { path: string } };
  startup: { quit(flags: number): void };
};
declare const Ci: { nsIFile: unknown; nsICryptoHash: unknown };
declare const Cc: Record<string, { createInstance(type: unknown): {
  SHA256: number; init(algorithm: number): void; update(bytes: Uint8Array, length: number): void; finish(ascii: boolean): string;
} }>;
declare const IOUtils: { readUTF8(path: string): Promise<string>; writeUTF8(path: string, data: string): Promise<unknown> };
declare const PathUtils: { join(...parts: string[]): string };

let probeServer: ProbeServer | undefined;
let probeRoot = '';
let probeDigest = '';
let probePort = 0;

function probeHash(value: string): string {
  const hash = Cc['@mozilla.org/security/hash;1'].createInstance(Ci.nsICryptoHash);
  hash.init(hash.SHA256);
  const bytes = new TextEncoder().encode(value); hash.update(bytes, bytes.length);
  return Array.from(hash.finish(false), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}
function probeEqual(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) difference |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
  return difference === 0;
}
function probeAuthorize(request: ProbeRequest): number {
  if (!request.hasHeader('Host') || request.getHeader('Host') !== `127.0.0.1:${probePort}`) return 403;
  if (['Origin', 'Forwarded', 'X-Forwarded-For', 'X-Forwarded-Host'].some(h => request.hasHeader(h))) return 403;
  if (request.method !== 'GET' || request.queryString || request.hasHeader('Transfer-Encoding') ||
      (request.hasHeader('Content-Length') && request.getHeader('Content-Length') !== '0')) return 400;
  if (!request.hasHeader('Authorization')) return 401;
  const header = request.getHeader('Authorization');
  if (!/^Bearer [a-f0-9]{64}$/.test(header)) return 401;
  return probeEqual(probeHash(header.slice(7)), probeDigest) ? 200 : 401;
}
function probeReply(response: ProbeResponse, status: number, payload: object) {
  response.setStatusLine('1.1', status, status === 200 ? 'OK' : 'Rejected');
  response.setHeader('Content-Type', 'application/json', false);
  response.setHeader('Cache-Control', 'no-store', false);
  response.write(JSON.stringify(payload));
}

async function startup() {
  probeRoot = Services.dirsvc.get('ProfD', Ci.nsIFile).path;
  // A test-only marker is mandatory. Installing this into a normal profile does nothing.
  let config: { syntheticOnly?: boolean; port?: number; tokenHash?: string };
  try { config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(probeRoot, 'synthetic-probe.json'))); }
  catch { return; }
  if (config.syntheticOnly !== true || !Number.isInteger(config.port) ||
      config.port! < 1024 || config.port! > 65535 || !/^[a-f0-9]{64}$/.test(config.tokenHash ?? '')) return;
  probePort = config.port!; probeDigest = config.tokenHash!;
  try {
    const { HttpServer } = ChromeUtils.importESModule('chrome://remote/content/server/httpd.sys.mjs');
    const server = new HttpServer();
    for (const source of ['alpha', 'beta']) {
      server.registerPathHandler(`/synthetic/${source}`, (request, response) => {
        let status = probeAuthorize(request);
        if (status === 200 && source === 'beta') status = 403;
        probeReply(response, status, status === 200
          ? { synthetic: true, providerId: 'synthetic.alpha', data: [{ id: 'alpha:0', title: 'Synthetic record 0' }] }
          : { error: 'REQUEST_REJECTED' });
      });
    }
    server.registerPathHandler('/probe/stop', (request, response) => {
      const status = probeAuthorize(request); probeReply(response, status, { stopped: status === 200 });
      if (status === 200) void shutdown().then(() => {
        return IOUtils.writeUTF8(PathUtils.join(probeRoot, 'probe-stopped.json'), '{"stopped":true}');
      });
    });
    // Public host API binds IPv4 loopback; actual socket address is checked by the harness.
    server.start(probePort); probeServer = server;
    await IOUtils.writeUTF8(PathUtils.join(probeRoot, 'probe-ready.json'), '{"ready":true}');
  } catch {
    await shutdown();
    await IOUtils.writeUTF8(PathUtils.join(probeRoot, 'probe-ready.json'), '{"ready":false,"error":"LISTENER_START_FAILED"}');
  }
}
async function shutdown() {
  const server = probeServer; probeServer = undefined; probeDigest = '';
  if (server) await new Promise<void>(resolve => server.stop(resolve));
}
function install() {}
function uninstall() {}

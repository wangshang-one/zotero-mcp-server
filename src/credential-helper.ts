import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export type CredentialRequest = {
  namespace: string;
  entry: string;
  operation: 'put' | 'get' | 'remove' | 'inspect';
  value?: string;
};
const prefix = 'zotero-mcp-synthetic-f4e9ddf1-';
export const credentialExecutable = fileURLToPath(
  new URL('../native/credential-helper-v1.exe', import.meta.url),
);
const manifestPath = fileURLToPath(new URL('../native/credential-helper-v1.json', import.meta.url));
const unavailable = () => new Error('CREDENTIAL_STORE_UNAVAILABLE');

export function encodeCredentialRequest(request: CredentialRequest): Buffer {
  const operations = { put: 1, get: 2, remove: 3, inspect: 4 } as const;
  const livePrefix = 'zotero-mcp-server-wangshang-one-',
    live = request.namespace.startsWith(livePrefix),
    selectedPrefix = live ? livePrefix : prefix;
  if (
    !new RegExp(`^${selectedPrefix}[a-f0-9]{32}$`).test(request.namespace) ||
    !/^[a-z0-9-]{1,40}$/.test(request.entry) ||
    !Object.hasOwn(operations, request.operation) ||
    (request.operation === 'put' ? !/^[a-f0-9]{64}$/.test(request.value ?? '') : request.value !== undefined)
  )
    throw unavailable();
  return Buffer.concat([
    Buffer.from(live ? 'ZMC2' : 'ZMC1'),
    Buffer.from([operations[request.operation], request.entry.length]),
    Buffer.from(
      request.namespace.slice(selectedPrefix.length) + request.entry + (request.value ?? ''),
      'ascii',
    ),
  ]);
}

async function boundedFile(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, null);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length > maxBytes) throw unavailable();
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

export function validateCredentialPackage(manifestBytes: Uint8Array, binary: Uint8Array): void {
  if (manifestBytes.length > 2048 || binary.length > 1024 * 1024) throw unavailable();
  const manifest = z
    .object({
      version: z.literal(1),
      protocol: z.literal('ZMC1'),
      executable: z.literal('credential-helper-v1.exe'),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
      runtime: z.literal('net-framework-4'),
      platform: z.literal('anycpu'),
    })
    .strict()
    .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)));
  if (createHash('sha256').update(binary).digest('hex') !== manifest.sha256) throw unavailable();
}

export async function verifyCredentialExecutable(): Promise<void> {
  validateCredentialPackage(
    await boundedFile(manifestPath, 2048),
    await boundedFile(credentialExecutable, 1024 * 1024),
  );
}

/** Internal subprocess boundary; injectable command/deadline is for isolated transport regressions only. */
export function runCredentialHelperProcess(
  executable: string,
  args: string[],
  input: Buffer,
  deadlineMs = 10000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let outputBytes = 0,
      stopped = false;
    const finish = (failed: boolean) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      input.fill(0);
      try {
        if (failed) {
          child.kill();
          throw unavailable();
        }
        const response = z
          .object({ version: z.literal(1), result: z.unknown() })
          .strict()
          .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
        if (!Object.hasOwn(response, 'result')) throw unavailable();
        resolve(response.result);
      } catch {
        reject(unavailable());
      } finally {
        for (const chunk of chunks) chunk.fill(0);
      }
    };
    const timer = setTimeout(() => finish(true), deadlineMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (stopped) {
        chunk.fill(0);
        return;
      }
      outputBytes += chunk.length;
      if (outputBytes > 8192) {
        chunk.fill(0);
        finish(true);
      } else chunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      chunk.fill(0);
      finish(true);
    });
    child.on('error', () => finish(true));
    child.stdin.on('error', () => finish(true));
    child.once('close', (code) => finish(code !== 0));
    child.stdin.end(input, () => input.fill(0));
  });
}

export async function runWindowsHelper(request: CredentialRequest): Promise<unknown> {
  try {
    await verifyCredentialExecutable();
    return await runCredentialHelperProcess(credentialExecutable, [], encodeCredentialRequest(request));
  } catch {
    throw unavailable();
  }
}

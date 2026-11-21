import { z } from 'zod';
import { runWindowsHelper, type CredentialRequest } from './credential-helper.js';

export class CredentialStoreError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
export type CredentialHelper = (request: CredentialRequest) => Promise<unknown>;
const queues = new Map<string, Promise<void>>();
const namespacePattern = /^(?:zotero-mcp-synthetic-f4e9ddf1-|zotero-mcp-server-wangshang-one-)[a-f0-9]{32}$/;
const metadataSchema = z
  .object({
    ok: z.literal(true),
    found: z.boolean(),
    persistence: z.literal(2).optional(),
    type: z.literal(1).optional(),
    value: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();

/** Explicit Win32 Generic/Local credential backend. Fixed, disjoint synthetic
 * and local-product namespaces; no plaintext or cross-platform fallback. */
export class WindowsCredentialProbeStore {
  constructor(
    private readonly namespace: string,
    private readonly helper = runWindowsHelper,
    platform = process.platform,
  ) {
    if (platform !== 'win32') throw new CredentialStoreError('CREDENTIAL_STORE_UNAVAILABLE');
    if (!namespacePattern.test(namespace)) throw new CredentialStoreError('INVALID_CREDENTIAL_INPUT');
  }
  private async operation<T>(entry: string, action: () => Promise<T>): Promise<T> {
    if (!/^[a-z0-9-]{1,40}$/.test(entry)) throw new CredentialStoreError('INVALID_CREDENTIAL_INPUT');
    const key = `${this.namespace}:${entry}`;
    const task = (queues.get(key) ?? Promise.resolve()).then(action);
    const settled = task.then(
      () => {},
      () => {},
    );
    queues.set(key, settled);
    try {
      return await task;
    } catch {
      throw new CredentialStoreError('CREDENTIAL_STORE_UNAVAILABLE');
    } finally {
      if (queues.get(key) === settled) queues.delete(key);
    }
  }
  private async read(entry: string, operation: 'get' | 'inspect') {
    const result = metadataSchema.parse(await this.helper({ namespace: this.namespace, entry, operation }));
    if (
      result.found &&
      (result.persistence !== 2 || result.type !== 1 || (operation === 'get' && !result.value))
    )
      throw new Error('Invalid store result');
    if (operation === 'inspect' && result.value !== undefined) throw new Error('Unexpected secret');
    if (
      !result.found &&
      (result.value !== undefined || result.persistence !== undefined || result.type !== undefined)
    )
      throw new Error('Invalid missing result');
    return result;
  }
  get(entry: string): Promise<string | undefined> {
    return this.operation(entry, async () => (await this.read(entry, 'get')).value);
  }
  inspect(entry: string): Promise<{ found: boolean; persistence?: 2; type?: 1 }> {
    return this.operation(entry, async () => {
      const { found, persistence, type } = await this.read(entry, 'inspect');
      return { found, ...(found ? { persistence, type } : {}) };
    });
  }
  put(entry: string, value: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(value))
      return Promise.reject(new CredentialStoreError('INVALID_CREDENTIAL_INPUT'));
    return this.operation(entry, async () => {
      const result = metadataSchema.parse(
        await this.helper({ namespace: this.namespace, entry, operation: 'put', value }),
      );
      if (
        !result.found ||
        result.persistence !== 2 ||
        result.type !== 1 ||
        result.value !== undefined ||
        (await this.read(entry, 'get')).value !== value
      )
        throw new Error('Verification failed');
    });
  }
  remove(entry: string): Promise<boolean> {
    return this.operation(
      entry,
      async () =>
        z
          .object({ ok: z.literal(true), deleted: z.boolean() })
          .strict()
          .parse(await this.helper({ namespace: this.namespace, entry, operation: 'remove' })).deleted,
    );
  }
}

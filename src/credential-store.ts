import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';
import type { ClientCredentials } from './pairing-client.js';

export class CredentialStoreError extends Error {
  constructor(
    public readonly code:
      | 'CREDENTIAL_ACL_UNSAFE'
      | 'CREDENTIAL_ACL_UNSAFE_LOCAL_ADMINISTRATOR'
      | 'CREDENTIAL_STORE_UNAVAILABLE'
      | 'INVALID_CREDENTIAL_INPUT',
  ) {
    super(code);
  }
}

const execute = promisify(execFile);
const systemRoot = process.env.SystemRoot ?? '';
const runSystem = (name: string, args: string[], target?: string) => {
  if (!/^[a-z]:\\/i.test(systemRoot) || win32.normalize(systemRoot) !== systemRoot)
    throw new CredentialStoreError('CREDENTIAL_STORE_UNAVAILABLE');
  return execute(win32.join(systemRoot, 'System32', name), args, {
    shell: false,
    env: { ...process.env, ZOTERO_MCP_ACL_TARGET: target },
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 16384,
  });
};

type SystemRunner = (name: string, args: string[], target?: string) => Promise<{ stdout: string }>;
type AclRunner = (
  path: string,
  directory: string,
) => Promise<{ userSid: string; dacl: string; owner: string }>;
async function currentSid(run: SystemRunner) {
  const { stdout } = await run('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const sid = /^"(?:[^"\r\n]|"")+"\s*,\s*"(S-1-\d+(?:-\d+)+)"\s*$/i.exec(stdout)?.[1];
  if (!sid) throw new Error();
  return sid.toUpperCase();
}

export function createAclRunner(run: SystemRunner = runSystem): AclRunner {
  return async (path, directory) => {
    // icacls /save returns the DACL without the owner. Read the owner SID
    // separately with a fixed Get-Acl command and a literal path.
    const scratch = join(directory, '.acl-' + randomUUID());
    try {
      const userSid = await currentSid(run);
      await run('icacls.exe', [path, '/save', scratch, '/L']);
      const bytes = await readFile(scratch);
      if (bytes.length > 16384 || bytes.length % 2 !== 0) throw new Error();
      const [name, descriptor, ...extra] = bytes
        .toString('utf16le')
        .replace(/^\uFEFF/, '')
        .trimEnd()
        .split(/\r?\n/);
      if (extra.length || !descriptor || name?.toLowerCase() !== win32.basename(path).toLowerCase())
        throw new Error();
      const { stdout } = await run(
        'WindowsPowerShell\\v1.0\\powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '$ErrorActionPreference = "Stop"; Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1"; (Get-Acl -LiteralPath $env:ZOTERO_MCP_ACL_TARGET).GetOwner([System.Security.Principal.SecurityIdentifier]).Value',
        ],
        path,
      );
      return { userSid, dacl: descriptor.split('S:', 1)[0]!, owner: stdout.trim() };
    } finally {
      await unlink(scratch).catch(() => {});
    }
  };
}

function privateAcl(userSid: string, dacl: string, owner: string): boolean {
  if (!/^S-1-\d+(?:-\d+)+$/.test(userSid)) return false;
  const header = /^D:(?:P|AR|AI)*(?=\()/.exec(dacl);
  if (!header) return false;
  const allowed = new Set([userSid, 'SY', 'S-1-5-18', 'BA', 'S-1-5-32-544']);
  if (!allowed.has(owner)) return false;
  const ace =
    /\((A|D);((?:CI|OI|NP|IO|ID)*);(0x[0-9a-fA-F]{1,8}|(?:GA|GR|GW|GX|FA|FR|FW|FX|RC|SD|WD|WO|CC|DC|LC|SW|RP|WP|DT|LO|CR|AS|MA)+);;;([A-Z]{2}|S-1-\d+(?:-\d+)+)\)/y;
  let end = header[0].length;
  while (end < dacl.length) {
    ace.lastIndex = end;
    const match = ace.exec(dacl);
    if (!match) return false;
    const [, type, flags, rights, sid] = match;
    if (
      type === 'A' &&
      !flags!.includes('IO') &&
      !allowed.has(sid!) &&
      !(rights!.startsWith('0x') && Number(rights) === 0)
    ) {
      if (sid === 'LA') throw new CredentialStoreError('CREDENTIAL_ACL_UNSAFE_LOCAL_ADMINISTRATOR');
      return false;
    }
    end = ace.lastIndex;
  }
  return true;
}

/** One token per pairing reference inside the leased client directory. */
export class FileCredentialStore implements ClientCredentials {
  constructor(
    private readonly directory: string,
    private readonly acl: AclRunner = createAclRunner(),
    private readonly publish = rename,
  ) {}

  private path(reference: string) {
    if (!/^c-[a-f0-9]{32}$/.test(reference)) throw new CredentialStoreError('INVALID_CREDENTIAL_INPUT');
    return join(this.directory, reference + '.token');
  }

  private async requirePrivate(path: string) {
    let info;
    try {
      info = await this.acl(path, this.directory);
    } catch {
      throw new CredentialStoreError('CREDENTIAL_STORE_UNAVAILABLE');
    }
    if (info.owner === 'LA') throw new CredentialStoreError('CREDENTIAL_ACL_UNSAFE_LOCAL_ADMINISTRATOR');
    if (!privateAcl(info.userSid, info.dacl, info.owner))
      throw new CredentialStoreError('CREDENTIAL_ACL_UNSAFE');
  }

  private async operation<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof CredentialStoreError) throw error;
      throw new CredentialStoreError('CREDENTIAL_STORE_UNAVAILABLE');
    }
  }

  async prepareDirectory(created: boolean) {
    return this.operation(async () => {
      if (created) {
        const userSid = await currentSid(runSystem);
        await runSystem('icacls.exe', [
          this.directory,
          '/inheritance:r',
          '/grant:r',
          ...[userSid, 'S-1-5-18', 'S-1-5-32-544'].map((sid) => `*${sid}:(OI)(CI)F`),
        ]);
      }
      await this.requirePrivate(this.directory);
      for (const entry of await readdir(this.directory, { withFileTypes: true })) {
        if (
          entry.isFile() &&
          /^(?:\.acl-|c-[a-f0-9]{32}\.token\.tmp-)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
            entry.name,
          )
        )
          await unlink(join(this.directory, entry.name));
      }
    });
  }

  private async fileInfo(path: string) {
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)) throw new Error();
    return info;
  }

  async get(reference: string) {
    const path = this.path(reference);
    return this.operation(async () => {
      const info = await this.fileInfo(path);
      if (!info) return undefined;
      await this.requirePrivate(this.directory);
      await this.requirePrivate(path);
      if (info.size !== 64) throw new Error();
      const file = await open(path, 'r');
      try {
        const bytes = Buffer.alloc(65);
        const { bytesRead } = await file.read(bytes);
        const value = bytes.subarray(0, bytesRead).toString('latin1');
        if (!/^[a-f0-9]{64}$/.test(value)) throw new Error();
        return value;
      } finally {
        await file.close();
      }
    });
  }

  async put(reference: string, value: string) {
    const path = this.path(reference);
    if (!/^[a-f0-9]{64}$/.test(value)) throw new CredentialStoreError('INVALID_CREDENTIAL_INPUT');
    return this.operation(async () => {
      await this.requirePrivate(this.directory);
      if (await this.fileInfo(path)) throw new Error();
      const temporary = path + '.tmp-' + randomUUID();
      const file = await open(temporary, 'wx', 0o600);
      try {
        // Check the actual inherited file ACL before writing any secret.
        await this.requirePrivate(temporary);
        await file.writeFile(value, 'ascii');
        await file.sync();
        await file.close();
        await this.publish(temporary, path);
      } finally {
        await file.close();
        await unlink(temporary).catch(() => {});
      }
    });
  }

  async remove(reference: string) {
    const path = this.path(reference);
    return this.operation(async () => {
      if (!(await this.fileInfo(path))) return false;
      await this.requirePrivate(this.directory);
      await unlink(path);
      return true;
    });
  }
}

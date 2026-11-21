/** Explicit local build/export; no persistent environment, install, pairing or Zotero startup. */
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, ...options] = process.argv.slice(2);
if (
  !['credentials', 'export'].includes(mode) ||
  options.some((x) => x !== '--include-zip') ||
  (mode === 'credentials' && options.length)
)
  throw new Error('Usage: local-build.mjs credentials|export [--include-zip]');
const minimum = readFileSync(join(root, '.node-version'), 'utf8').trim().split('.').map(Number);
const current = process.versions.node.split('.').map(Number);
if (
  process.platform !== 'win32' ||
  current[0] !== minimum[0] ||
  current[1] < minimum[1] ||
  (current[1] === minimum[1] && current[2] < minimum[2])
) {
  throw new Error(
    `Use Windows and Node ${minimum.join('.')} or a newer patch/minor in the same major; no automatic installation.`,
  );
}
const powershell = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32/WindowsPowerShell/v1.0/powershell.exe',
);
if (!existsSync(powershell)) throw new Error('Windows PowerShell 5.1 executable is missing.');
function run(executable, args) {
  const result = spawnSync(executable, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Build step failed (${result.signal ?? result.status}): ${args.join(' ')}`);
}
const ps = (file, args = []) =>
  run(powershell, [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(root, 'scripts', file),
    ...args,
  ]);
ps('build-environment.ps1');
const compiler = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
);
if (!existsSync(compiler))
  throw new Error('Windows .NET Framework 4.x C# compiler is required; no download fallback.');
if (mode === 'export') {
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  if (!existsSync(tsc)) throw new Error('Build dependencies are missing; run npm ci --ignore-scripts first.');
  // Type-check the TypeScript sources and the shipped plugin JavaScript, then emit dist.
  run(process.execPath, [tsc, '-p', 'tsconfig.json', '--noEmit']);
  run(process.execPath, [tsc, '-p', 'plugin/tsconfig.json']);
  run(process.execPath, [tsc, '-p', 'tsconfig.json']);
}
ps('build-credential-helper.ps1');
if (mode === 'export')
  ps('package-local.ps1', ['-NodeExe', process.execPath, ...(options.length ? ['-IncludeZip'] : [])]);

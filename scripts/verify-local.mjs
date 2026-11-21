/** Offline XPI checksum and exact-tree verification using a trusted export digest. */
import { readFile, lstat, readdir } from 'node:fs/promises';
import { join, parse, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
const directory = resolve(process.argv[2] ?? ''),
  expected = process.argv[3];
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const safe = (name) =>
  typeof name === 'string' &&
  name.length < 240 &&
  !/[\\:\x00-\x1f]/.test(name) &&
  !name.startsWith('/') &&
  name.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
async function plain(name, max = 16 * 1024 * 1024) {
  if (!safe(name)) throw new Error();
  let current = directory;
  for (const segment of name.split('/')) {
    current = join(current, segment);
    if ((await lstat(current)).isSymbolicLink()) throw new Error();
  }
  const info = await lstat(current);
  if (!info.isFile() || info.size > max) throw new Error();
  const bytes = await readFile(current);
  if (bytes.length > max) throw new Error();
  return bytes;
}
async function verifyDirectory() {
  const bytes = await plain('local-manifest.json', 1024 * 1024);
  if (digest(bytes) !== expected) throw new Error();
  const manifest = JSON.parse(bytes);
  if (
    manifest.schemaVersion !== 1 ||
    manifest.localOnly !== true ||
    manifest.unsigned !== true ||
    manifest.publicReleaseReady !== false ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > 5000 ||
    new Set(manifest.files.map((file) => file.path.toLowerCase())).size !== manifest.files.length
  )
    throw new Error();
  let total = 0;
  for (const file of manifest.files) {
    const bytes = await plain(file.path);
    if (bytes.length !== file.bytes || digest(bytes) !== file.sha256) throw new Error();
    total += bytes.length;
  }
  if (total !== manifest.totalBytes || total > 64 * 1024 * 1024) throw new Error();
  async function names(folder, prefix = '') {
    const result = [];
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error();
      const name = prefix + entry.name;
      if (entry.isDirectory()) result.push(...(await names(join(folder, entry.name), name + '/')));
      else result.push(name);
    }
    return result;
  }
  const trees = [
    'bridge',
    'addon',
    'audit',
    ...(manifest.files.some((file) => file.path.startsWith('licenses/')) ? ['licenses'] : []),
  ];
  const actual = (await Promise.all(trees.map((name) => names(join(directory, name), name + '/'))))
      .flat()
      .sort(),
    listed = manifest.files
      .map((file) => file.path)
      .filter((name) => trees.some((tree) => name.startsWith(tree + '/')))
      .sort();
  if (JSON.stringify(actual) !== JSON.stringify(listed)) throw new Error();
  return { files: manifest.files.length, totalBytes: total, manifestSha256: expected };
}

try {
  if (!/^[a-f0-9]{64}$/.test(expected ?? '')) throw new Error();
  const { root } = parse(directory);
  let current = root;
  let info = await lstat(root);
  for (const segment of relative(root, directory).split(sep).filter(Boolean)) {
    current = join(current, segment);
    info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error();
  }
  let report;
  if (info.isDirectory()) {
    report = await verifyDirectory();
  } else {
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error();
    const bytes = await readFile(directory);
    if (bytes.length > 64 * 1024 * 1024 || digest(bytes) !== expected) throw new Error();
    report = { xpiSha256: expected, totalBytes: bytes.length };
  }
  process.stdout.write(JSON.stringify({ verified: true, ...report }) + '\n');
} catch {
  process.stderr.write('LOCAL_DELIVERY_VERIFICATION_FAILED\n');
  process.exitCode = 1;
}

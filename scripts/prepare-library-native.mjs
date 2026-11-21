// Creates only a disposable, generated Library acceptance profile/add-on.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = path.join(root, '.artifacts', 'library-native-' + randomUUID().replaceAll('-', '')),
  folder = path.join(run, 'addon');
await mkdir(folder, { recursive: true });
const centerID = 'zotero-mcp-server@wangshang-one',
  context = {
    schemaVersion: 1,
    generatedOnly: true,
    readV1: true,
    preferencesUI: true,
    run,
    runID: randomUUID(),
    instanceId: randomUUID(),
    centerID,
    folder,
  };
const inputs = [
  fileURLToPath(import.meta.url),
  path.join(root, 'scripts/library-native-addon.js'),
  path.join(root, 'scripts/library-native-settings.js'),
];
await writeFile(
  path.join(folder, 'manifest.json'),
  JSON.stringify({
    manifest_version: 2,
    name: 'Generated Library Read Acceptance',
    version: '0.0.0',
    applications: {
      zotero: {
        id: centerID,
        strict_min_version: '10.0.6',
        strict_max_version: '10.0.*',
        update_url: 'https://example.invalid/fixture/updates.json',
      },
    },
  }),
);
await writeFile(path.join(folder, 'bootstrap.js'), await readFile(inputs[1]));
await writeFile(path.join(folder, 'library-native-settings.sys.mjs'), await readFile(inputs[2]));
// Copy only the import closure of the modules this probe loads, so stale dist output cannot ship.
const probeModules = [
  'library-read-native',
  'library-read-host',
  'native-read-socket',
  'library-read-contract',
  'gateway-core',
  'native-port-probe',
  'settings-ui',
].map((name) => name + '.sys.mjs');
for (const pending = [...probeModules], copied = new Set(); pending.length; ) {
  const name = pending.pop();
  if (copied.has(name)) continue;
  copied.add(name);
  if (!/^[a-z0-9-]+\.sys\.mjs$/.test(name)) throw new Error('INVALID_IMPORT');
  const input = path.join(root, 'dist/shared', name),
    bytes = await readFile(input);
  inputs.push(input);
  await writeFile(path.join(folder, name), bytes);
  for (const match of bytes
    .toString('utf8')
    .matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s*'\.\/([^']+)'/g))
    pending.push(match[1]);
}
await mkdir(path.join(folder, 'ui'));
for (const name of ['preferences.xhtml', 'confirmation.xhtml', 'confirmation.js', 'settings.css']) {
  const input = path.join(root, 'plugin/ui', name);
  inputs.push(input);
  await writeFile(path.join(folder, 'ui', name), await readFile(input));
}
for (const locale of ['en-US', 'zh-CN']) {
  const input = path.join(root, 'plugin/locale', locale, 'zotero-mcp-local.ftl');
  inputs.push(input);
  await mkdir(path.join(folder, 'locale', locale), { recursive: true });
  await writeFile(path.join(folder, 'locale', locale, 'zotero-mcp-local.ftl'), await readFile(input));
}
// RC4 here only creates a password-protected PDF fixture; it is never used for
// bridge authentication, credential storage, or any product security feature.
function rc4(key, input) {
  const state = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + state[i] + key[i % key.length]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
  }
  let i = 0;
  j = 0;
  return Buffer.from(
    input.map((byte) => {
      i = (i + 1) & 255;
      j = (j + state[i]) & 255;
      [state[i], state[j]] = [state[j], state[i]];
      return byte ^ state[(state[i] + state[j]) & 255];
    }),
  );
}
function pdf(pages, { encrypted = false, image = false } = {}) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const refs = [];
  for (const text of pages) {
    const page = objects.length + 1,
      stream = page + 1,
      imageID = stream + 1;
    refs.push(page + ' 0 R');
    const content = image
      ? 'q 100 0 0 100 72 600 cm /Im0 Do Q'
      : text
        ? `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`
        : '';
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> ${image ? `/XObject << /Im0 ${imageID} 0 R >>` : ''} >> /Contents ${stream} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    );
    if (image)
      objects.push(
        '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\nff0000>\nendstream',
      );
  }
  objects[1] = `<< /Type /Pages /Kids [${refs.join(' ')}] /Count ${pages.length} >>`;
  let encryptRef = '',
    identifier = '';
  if (encrypted) {
    const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex'),
      pad = (value) => Buffer.concat([Buffer.from(value), padding]).subarray(0, 32),
      md5 = (value) => createHash('md5').update(value).digest(),
      fileID = Buffer.alloc(16, 0x42);
    const owner = rc4(md5(pad('generated-owner')).subarray(0, 5), pad('generated-password')),
      permissions = Buffer.alloc(4);
    permissions.writeInt32LE(-4);
    const encryptionKey = md5(
        Buffer.concat([pad('generated-password'), owner, permissions, fileID]),
      ).subarray(0, 5),
      user = rc4(encryptionKey, padding);
    for (let i = 0; i < objects.length; i++)
      if (objects[i].includes('\nstream\n')) {
        const number = Buffer.from([(i + 1) & 255, ((i + 1) >> 8) & 255, ((i + 1) >> 16) & 255, 0, 0]),
          key = md5(Buffer.concat([encryptionKey, number])).subarray(0, 10);
        objects[i] = objects[i].replace(
          /\nstream\n([\s\S]*)\nendstream$/,
          (_whole, data) =>
            '\nstream\n' + rc4(key, Buffer.from(data, 'latin1')).toString('latin1') + '\nendstream',
        );
      }
    objects.push(
      `<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> /P -4 >>`,
    );
    encryptRef = ` /Encrypt ${objects.length} 0 R`;
    identifier = ` /ID [<${fileID.toString('hex')}> <${fileID.toString('hex')}>]`;
  }
  let body = '%PDF-1.4\n',
    offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const start = Buffer.byteLength(body, 'latin1');
  body +=
    `xref\n0 ${offsets.length}\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n')
      .join('') +
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R${encryptRef}${identifier} >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
await writeFile(
  path.join(run, 'pages.pdf'),
  pdf(['Generated first physical page', 'Generated second physical page']),
);
await writeFile(path.join(run, 'empty.pdf'), pdf(['']));
await writeFile(path.join(run, 'image.pdf'), pdf([''], { image: true }));
await writeFile(path.join(run, 'encrypted.pdf'), pdf(['Generated protected text'], { encrypted: true }));
await writeFile(path.join(run, 'corrupt.pdf'), 'Generated invalid PDF');
context.hashes = Object.fromEntries(
  await Promise.all(
    inputs.map(async (input) => [
      input,
      createHash('sha256')
        .update(await readFile(input))
        .digest('hex'),
    ]),
  ),
);
await writeFile(path.join(run, 'context.json'), JSON.stringify(context, null, 2));
process.stdout.write(JSON.stringify(context));

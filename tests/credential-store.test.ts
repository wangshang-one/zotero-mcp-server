import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createAclRunner, FileCredentialStore } from '../src/credential-store.js';

const sid = 'S-1-5-21-1-2-3-1001';
const privateDacl = `D:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;0x1301bf;;;${sid})`;
const reference = 'c-' + '1'.repeat(32);
const token = 'a'.repeat(64);

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'zotero-mcp-token-test-'));
  const path = join(directory, reference + '.token');
  t.after(async () => {
    for (const entry of await readdir(directory)) await unlink(join(directory, entry));
    await rmdir(directory);
  });
  return { directory, path };
}

test('credential publication checks the directory and empty temp file before atomic rename', async (t) => {
  const { directory, path } = await fixture(t);
  const checked: string[] = [];
  const store = new FileCredentialStore(directory, async (target) => {
    checked.push(target);
    if (target.includes('.tmp-')) {
      assert.equal(await readFile(target, 'utf8'), '');
      await assert.rejects(readFile(path), { code: 'ENOENT' });
    }
    return { userSid: sid, owner: sid, dacl: privateDacl };
  });
  assert.equal(await store.get(reference), undefined);
  await store.put(reference, token);
  assert.equal(checked[0], directory);
  assert.ok(checked[1]?.startsWith(path + '.tmp-'));
  assert.deepEqual(await readdir(directory), [reference + '.token']);
  assert.equal(await store.get(reference), token);
  assert.deepEqual(checked.slice(2), [directory, path]);
  await assert.rejects(store.put(reference, 'b'.repeat(64)), /CREDENTIAL_STORE_UNAVAILABLE/);
  assert.equal(await store.get(reference), token);
  assert.equal(await store.remove(reference), true);
  assert.equal(await store.remove(reference), false);
});

test('credential ACL refuses additional principals and unrecognized descriptors on every read', async (t) => {
  const { directory, path } = await fixture(t);
  let dacl = privateDacl;
  const store = new FileCredentialStore(directory, async (target) => ({
    userSid: sid,
    owner: sid,
    dacl: target === path ? dacl : privateDacl,
  }));
  await store.put(reference, token);
  for (const unsafe of [
    ...['BU', 'WD', 'AU', 'S-1-5-21-1-2-3-999'].map((principal) => privateDacl + `(A;ID;FR;;;${principal})`),
    'D:NO_ACCESS_CONTROL',
    privateDacl + '(XA;;FR;;;WD;(@User.Test == 1))',
    privateDacl + 'unexpected',
    'D:AI',
  ]) {
    dacl = unsafe;
    await assert.rejects(store.get(reference), { message: 'CREDENTIAL_ACL_UNSAFE' });
  }
  dacl = privateDacl + '(D;;FR;;;WD)';
  assert.equal(await store.get(reference), token);
});

test('credential creation refuses unsafe directory and temp ACLs without publishing the token', async (t) => {
  const { directory } = await fixture(t);
  for (const stage of ['directory', 'temporary']) {
    const store = new FileCredentialStore(directory, async (target) => ({
      userSid: sid,
      owner: sid,
      dacl: (stage === 'directory') === (target === directory) ? privateDacl + '(A;;GR;;;AU)' : privateDacl,
    }));
    await assert.rejects(store.put(reference, token), { message: 'CREDENTIAL_ACL_UNSAFE' });
    assert.deepEqual(await readdir(directory), []);
  }
});

test('credential failures expose fixed errors even with sensitive runner or file input', async (t) => {
  const { directory, path } = await fixture(t);
  const store = new FileCredentialStore(directory, async () => {
    throw new Error(token);
  });
  await assert.rejects(store.put(reference, token), { message: 'CREDENTIAL_STORE_UNAVAILABLE' });
  await assert.rejects(store.put(reference, token + 'x'), { message: 'INVALID_CREDENTIAL_INPUT' });
  await assert.rejects(store.get('../other'), { message: 'INVALID_CREDENTIAL_INPUT' });
  await writeFile(path, token);
  await assert.rejects(store.get(reference), { message: 'CREDENTIAL_STORE_UNAVAILABLE' });
  const privateStore = new FileCredentialStore(directory, async () => ({
    userSid: sid,
    owner: sid,
    dacl: privateDacl,
  }));
  await writeFile(path, 'g' + token.slice(1));
  await assert.rejects(privateStore.get(reference), { message: 'CREDENTIAL_STORE_UNAVAILABLE' });
});

test('the actual ACL reader handles no-BOM icacls output and whoami CSV', async (t) => {
  const { directory, path } = await fixture(t);
  let owner = sid;
  let dacl = privateDacl + '(A;OICIIO;FR;;;BU)(A;;0x0;;;WD)S:AI(ML;;NW;;;ME)';
  const acl = createAclRunner(async (program, args, target) => {
    if (program === 'whoami.exe') {
      assert.deepEqual(args, ['/user', '/fo', 'csv', '/nh']);
      return { stdout: '"WORKSTATION\\Fixture User","' + sid + '"\r\n' };
    }
    if (program === 'icacls.exe') {
      const [file, operation, scratch, link] = args;
      assert.equal(operation, '/save');
      assert.equal(link, '/L');
      assert.equal(dirname(scratch!), directory);
      assert.match(basename(scratch!), /^\.acl-/);
      await writeFile(scratch!, Buffer.from(basename(file!) + '\r\n' + dacl + '\r\n', 'utf16le'));
      return { stdout: 'processed file' };
    }
    assert.ok(program.endsWith('\\powershell.exe'));
    assert.ok(target === directory || target === path);
    return { stdout: owner + '\r\n' };
  });
  const store = new FileCredentialStore(directory, acl);
  await writeFile(path, token);
  for (owner of [sid, 'S-1-5-18', 'S-1-5-32-544']) assert.equal(await store.get(reference), token);
  owner = 'S-1-5-21-1-2-3-1234';
  await assert.rejects(store.get(reference), { message: 'CREDENTIAL_ACL_UNSAFE' });
  owner = 'LA';
  await assert.rejects(store.get(reference), { message: 'CREDENTIAL_ACL_UNSAFE_LOCAL_ADMINISTRATOR' });
  owner = sid;
  // Generated SID for the CodexSandboxUsers RX inheritance pattern.
  dacl = privateDacl + '(A;OICIID;0x1200a9;;;S-1-5-21-1-2-3-1234)';
  await assert.rejects(store.get(reference), { message: 'CREDENTIAL_ACL_UNSAFE' });
  dacl = privateDacl + '(A;ID;FR;;;LA)';
  await assert.rejects(store.get(reference), { message: 'CREDENTIAL_ACL_UNSAFE_LOCAL_ADMINISTRATOR' });
  assert.deepEqual(await readdir(directory), [basename(path)]);
});

test('rename failure removes the fully written temporary token and keeps the reference retryable', async (t) => {
  const { directory, path } = await fixture(t);
  const acl = async () => ({ userSid: sid, owner: sid, dacl: privateDacl });
  const store = new FileCredentialStore(directory, acl, async (temporary, target) => {
    assert.equal(target, path);
    assert.equal(await readFile(temporary, 'ascii'), token);
    throw new Error(token);
  });
  await assert.rejects(store.put(reference, token), { message: 'CREDENTIAL_STORE_UNAVAILABLE' });
  assert.deepEqual(await readdir(directory), []);
  await new FileCredentialStore(directory, acl).put(reference, token);
});

test('opening a leased client directory sweeps only credential scratch files', async (t) => {
  const { directory } = await fixture(t);
  const suffix = '00112233-4455-4677-8899-aabbccddeeff';
  const kept = reference + '.token';
  for (const name of [kept, '.acl-' + suffix, kept + '.tmp-' + suffix, 'unrelated.tmp'])
    await writeFile(join(directory, name), '');
  const store = new FileCredentialStore(directory, async () => ({
    userSid: sid,
    owner: sid,
    dacl: privateDacl,
  }));
  await store.prepareDirectory(false);
  assert.deepEqual((await readdir(directory)).sort(), [kept, 'unrelated.tmp']);
});

/** Review/clean exact test-owned credential references only, never enumerate
 * the Windows credential vault. Profiles are unique generated run directories. */
import {readdir,readFile,writeFile,lstat,mkdir} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateClientProfile} from '../dist/src/pairing-client.js';
import {WindowsCredentialProbeStore} from '../dist/src/credential-store.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),artifacts=join(root,'.artifacts'),checked=[],runs=[];
for(const run of await readdir(artifacts,{withFileTypes:true})){if(!/^live-native-[a-f0-9]{32}$/.test(run.name))continue;if(!run.isDirectory()||run.isSymbolicLink())throw new Error('INVALID_TEST_ROOT');runs.push(run.name);const state=join(artifacts,run.name,'client-state');
  try{const info=await lstat(state);if(!info.isDirectory()||info.isSymbolicLink())throw new Error('INVALID_TEST_STATE');}catch(error){if(error.code==='ENOENT')continue;throw error;}
  for(const folder of await readdir(state,{withFileTypes:true})){if(!/^client-[a-f0-9]{32}$/.test(folder.name)||!folder.isDirectory()||folder.isSymbolicLink())throw new Error('INVALID_TEST_CLIENT');
    const references=new Set();for(const entry of await readdir(join(state,folder.name),{withFileTypes:true})){if(!/^profile\.json(?:\.invalid-[a-f0-9-]{36})?$/.test(entry.name))continue;if(!entry.isFile()||entry.isSymbolicLink())throw new Error('INVALID_TEST_PROFILE');const path=join(state,folder.name,entry.name);if((await lstat(path)).size>8192)throw new Error('INVALID_TEST_PROFILE');const profile=validateClientProfile(JSON.parse(await readFile(path,'utf8')));if(profile.schemaVersion!==3)throw new Error('INVALID_TEST_PROFILE');references.add(profile.credentialRef);}
    const namespace='zotero-mcp-server-wangshang-one-'+folder.name.slice(7),store=new WindowsCredentialProbeStore(namespace);
    for(const reference of references){const before=await store.inspect(reference);if(before.found)await store.remove(reference);const after=await store.inspect(reference);if(after.found)throw new Error('TEST_CREDENTIAL_CLEANUP_FAILED');checked.push({run:run.name,profile:folder.name,reference,recoveredCleanup:before.found,absent:true});}
  }
}
const evidence=join(artifacts,'phase56-20261101');await mkdir(evidence,{recursive:true});await writeFile(join(evidence,'credential-review.json'),JSON.stringify({passed:true,runs:runs.length,references:checked.length,recoveredCleanup:checked.filter(row=>row.recoveredCleanup).length,checked,scope:'Only exact references from validated schema3 profiles created by owned live-native runs. No vault enumeration or secret reads.'},null,2));process.stdout.write(JSON.stringify({passed:true,runs:runs.length,references:checked.length,recoveredCleanup:checked.filter(row=>row.recoveredCleanup).length})+'\n');

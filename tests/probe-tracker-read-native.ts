import { readFile, writeFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { TrackerReadSocketClient, trackerReadSocketReader } from '../src/tracker-read-socket-client.js';
import { createTrackerReadServer } from '../src/tracker-read-mcp.js';
import { TrackerPairingSocketClient } from '../src/tracker-pairing-socket-client.js';
const run = resolve(process.argv[2]??'');
if (process.argv.length!==3 || !run.includes(join('.artifacts','tracker-read-native-'))) throw new Error('Explicit generated run required');
const config=JSON.parse(await readFile(join(run,'profile/tracker-read-native.json'),'utf8'));
if (config.syntheticOnly!==true || config.readV4!==true || config.run!==run) throw new Error('Generated marker required');
const checks: {name:string;passed:boolean}[]=[];
async function check(name:string, action:()=>Promise<void>) { try { await action(); checks.push({name,passed:true}); } catch(error) { checks.push({name,passed:false}); throw error; } }
async function control(action:string, fields:object={}) {
  const id=randomUUID(),file=join(run,'profile/read-control.json'); await writeFile(file+'.tmp',JSON.stringify({runID:config.runID,id,action,...fields})); await rename(file+'.tmp',file);
  const end=Date.now()+30000;
  while(Date.now()<end) { let result; try { result=JSON.parse(await readFile(join(run,'profile/read-control-result-'+id+'.json'),'utf8')); } catch {}
    if(result?.runID===config.runID&&result.id===id) { assert.equal(result.passed,true,JSON.stringify(result)); return result; } await new Promise(resolve=>setTimeout(resolve,30)); }
  throw new Error('Control deadline:'+action);
}
const socket=new TrackerReadSocketClient(config.port,{instanceId:config.instanceId,bridgeVersion:3});
const signal=()=>new AbortController().signal;
const errorCode=(code:string)=>(error:unknown)=>!!error&&typeof error==='object'&&'code' in error&&error.code===code;
let server:ReturnType<typeof createTrackerReadServer>|undefined; const client=new Client({name:'native-generated-tracker-read',version:'0.0.0'});
try {
  await check('service-off-has-no-listener',async()=>{ await assert.rejects(socket.verify(config.instanceId)); assert.equal((await control('stats')).stats,0); });
  await control('enable');
  await check('new-protocol-negotiates-before-credentials-and-rejects-v3',async()=>{
    const identity=await socket.verify(config.instanceId); assert.equal(identity.synthetic,false); assert.equal(identity.providerContractVersion,4);
    await assert.rejects(new TrackerPairingSocketClient(config.port,{instanceId:config.instanceId,bridgeVersion:2}).verify(config.instanceId),errorCode('INCOMPATIBLE_PROTOCOL'));
    assert.equal((await control('stats')).stats,0);
  });
  await control('open'); const session=await socket.request('Native contract4 generated client'); await control('approve');
  const claim=await socket.claim(session.sessionId,session.sessionSecret);
  await check('pending-credential-does-not-read',async()=>{await assert.rejects(socket.readTracker(claim.token,{kind:'records',limit:2},signal()),errorCode('NOT_ACTIVE'));assert.equal((await control('stats')).stats,0);});
  await socket.activate(claim.token);
  server=createTrackerReadServer(trackerReadSocketReader(socket,claim.token)); const [host,remote]=InMemoryTransport.createLinkedPair(); await server.connect(host);await client.connect(remote);
  await check('actual-sdk-three-tools-and-more-than-two-record-pages-without-cache-io',async()=>{
    assert.equal((await client.listTools()).tools.length,3); const ids=[];let cursor:string|undefined;
    do { const page=await socket.readTracker(claim.token,{kind:'records',limit:2,...(cursor?{cursor}:{})},signal()); assert.equal(page.data.kind,'records'); if(page.data.kind!=='records')throw new Error(); ids.push(...page.data.records.map(row=>row.id));cursor=page.nextCursor; }while(cursor);
    assert.equal(ids.length,8);assert.equal(new Set(ids).size,8);assert.equal((await control('stats')).stats,0);
  });
  await check('native-bounded-files-preserve-cache-provenance-and-unread',async()=>{
    for(const availability of ['current','stale','corrupt','mismatch','missing'] as const) {
      await control('cache',{value:availability});const result=await client.callTool({name:'tracker_details',arguments:{item:{libraryID:1,key:'ITEM0000'}}});assert.notEqual(result.isError,true);
      const page=result.structuredContent as any;assert.equal(page.data.record.metadata.availability,availability);assert.equal(page.data.record.history.unreadCitations,1);
      if(availability!=='current'){assert.equal(page.data.record.metadata.title,null);assert.equal(page.data.record.metadata.doi,null);}
    }
    await control('cache',{value:'large'});const before=(await control('stats')).reads;
    await assert.rejects(socket.readTracker(claim.token,{kind:'detail',item:{libraryID:1,key:'ITEM0000'}},signal()),errorCode('RESULT_TOO_LARGE'));assert.equal((await control('stats')).reads,before);
    await control('cache',{value:'current'});
  });
  await check('saved-citing-to-seed-edges-page-with-explicit-reference-unavailability',async()=>{
    const ids=[];let cursor:string|undefined;
    do{const page=await socket.readTracker(claim.token,{kind:'relations',item:{libraryID:1,key:'ITEM0000'},direction:'citations',limit:2,...(cursor?{cursor}:{})},signal());
      if(page.data.kind!=='relations'||page.data.state!=='present')throw new Error();for(const edge of page.data.edges){ids.push(edge.citingWorkId);assert.equal(edge.citedWorkId,'W100');assert.equal(edge.discoveredAt,null);}cursor=page.nextCursor;}while(cursor);
    assert.equal(new Set(ids).size,7);
    const reference=await socket.readTracker(claim.token,{kind:'relations',item:{libraryID:1,key:'ITEM0000'},direction:'references',limit:2},signal());assert.deepEqual(reference.data,{kind:'relations',state:'unavailable',reason:'not-persisted'});
  });
  await check('native-state-errors-never-return-successful-empty-data',async()=>{
    for(const [value,code] of [['corrupt','SOURCE_CORRUPT'],['recovery-required','SOURCE_RECOVERY_REQUIRED']] as const){await control('state',{value});await assert.rejects(socket.readTracker(claim.token,{kind:'records',limit:2},signal()),errorCode(code));}
    await control('state',{value:'ready'});
  });
  await check('revision-change-invalidates-continuation',async()=>{const first=await socket.readTracker(claim.token,{kind:'records',limit:2},signal());await control('bump');await assert.rejects(socket.readTracker(claim.token,{kind:'records',limit:2,cursor:first.nextCursor!},signal()),errorCode('CURSOR_EXPIRED'));});
  await check('revocation-discards-inflight-native-cache-read',async()=>{
    await control('block');const pending=socket.readTracker(claim.token,{kind:'detail',item:{libraryID:1,key:'ITEM0000'}},signal());const rejected=assert.rejects(pending,errorCode('FORBIDDEN'));
    await control('entered');await control('revoke');await rejected;await control('release');
    const before=(await control('stats')).reads;await assert.rejects(socket.readTracker(claim.token,{kind:'records',limit:2},signal()),errorCode('NOT_ACTIVE'));assert.equal((await control('stats')).reads,before);
  });
  await check('source-disable-is-contained-and-source-reenable-uses-new-lifetime',async()=>{await control('source-disable');assert.equal((await control('source-enable')).passed,true);assert.equal((await control('stats')).sourceStatus,'registered');});
  await check('native-tracker-readonly-status-jump-and-bilingual-layout',async()=>{assert.equal((await control('ui')).screenshots,true);});
  await control('finish');
}finally{await client.close().catch(()=>{});await server?.close();await writeFile(join(run,'client-result.json'),JSON.stringify({passed:checks.length>0&&checks.every(check=>check.passed),checks},null,2));}

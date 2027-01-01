import test from 'node:test';
import assert from 'node:assert/strict';
import {syncHosted} from '../scripts/sync-hosted.mjs';
const env={STUDIO_URL:'https://studio.example.workers.invalid/',CF_ACCESS_CLIENT_ID:'test-id',CF_ACCESS_CLIENT_SECRET:'test-secret',INGEST_TOKEN:'test-bearer'};
test('missing machine credentials fail before a request',async()=>{
 await assert.rejects(syncHosted({STUDIO_URL:env.STUDIO_URL},()=>assert.fail('Unexpected network')),/not configured/);
});
test('without STUDIO_URL nothing is sent anywhere',async()=>{
 await assert.rejects(syncHosted({...env,STUDIO_URL:''},()=>assert.fail('Unexpected network')),/STUDIO_URL is not set/);
});
test('hosted sync sends both layers only to the fixed ingest path without following redirects',async()=>{
 const result=await syncHosted(env,async(url,options)=>{
  assert.equal(url,'https://studio.example.workers.invalid/api/sync');
  assert.equal(options.method,'POST');assert.equal(options.redirect,'manual');
  assert.equal(options.headers['CF-Access-Client-Id'],env.CF_ACCESS_CLIENT_ID);
  assert.equal(options.headers['CF-Access-Client-Secret'],env.CF_ACCESS_CLIENT_SECRET);
  assert.equal(options.headers.Authorization,'Bearer '+env.INGEST_TOKEN);
  return Response.json({ran:true,imported:567,skipped_snapshots:2});
 });
 assert.deepEqual(result,{status:200,imported:567,skipped_snapshots:2});
});
for(const status of [302,401,403,500])test(`HTTP ${status} is rejected without printing server text`,async()=>{
 await assert.rejects(syncHosted(env,async()=>new Response('test-secret',{status})),error=>{
  assert.match(error.message,new RegExp('HTTP '+status));assert.ok(!error.message.includes('test-secret'));return true;
 });
});
test('network exceptions and JSON provider errors cannot echo tokens',async()=>{
 await assert.rejects(syncHosted(env,()=>{throw new Error(env.CF_ACCESS_CLIENT_SECRET);}),/Not retried/);
 await assert.rejects(syncHosted(env,async()=>Response.json({ran:true,imported:2,error:env.INGEST_TOKEN})),/incomplete/);
 await assert.rejects(syncHosted(env,async()=>new Response('<html>login</html>')),/not return JSON/);
});
test('malformed JSON values and count text cannot reach terminal output',async()=>{
 for(const body of [null,{ran:true,imported:1,skipped_snapshots:'test-secret\u001b[31m'},{ran:true,imported:1,skipped_snapshots:-1}]){
  await assert.rejects(syncHosted(env,async()=>Response.json(body)),error=>{
   assert.ok(!error.message.includes('test-secret'));assert.match(error.message,/invalid|incomplete/);return true;
  });
 }
});

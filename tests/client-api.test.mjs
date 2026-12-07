// lib/client-api.ts: the browser reads every owner route's {error, code} the same way, shows the server's sentence, and
// adds the one next step for the codes the owner can act on. No page matches on the wording of an error.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
const {readApi,failureText,ApiFailure,NEXT_STEP}=await import('../lib/client-api.ts');

const res=(body,status=200)=>new Response(typeof body==='string'?body:JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

test('a failure carries the server sentence and its code, and the next step is added for the codes that have one',async()=>{
 await assert.rejects(readApi(res({error:'The decode tables are missing.',code:'db_missing'},503)),e=>{
  assert.ok(e instanceof ApiFailure);assert.equal(e.code,'db_missing');assert.equal(e.status,503);
  assert.equal(failureText(e),'The decode tables are missing. '+NEXT_STEP.db_missing);return true;});
 for(const code of ['not_configured','unauthorized']){
  const e=await readApi(res({error:'No.',code},code==='unauthorized'?401:503)).catch(x=>x);
  assert.match(failureText(e),new RegExp(NEXT_STEP[code].slice(0,20)));
 }
 const plain=await readApi(res({error:'That URL is not a post.',code:'invalid_request'},400)).catch(x=>x);
 assert.equal(failureText(plain),'That URL is not a post.','a code without a next step shows the sentence alone');
});

test('an error body on HTTP 200 is still a failure; a body that is not JSON says so with the status',async()=>{
 await assert.rejects(readApi(res({error:'Refused.'})),/Refused\./);
 const html=await readApi(new Response('<html>502 Bad Gateway</html>',{status:502}),'Loading Hot now').catch(x=>x);
 assert.match(html.message,/^Loading Hot now failed: the server answered HTTP 502/);
 const bare401=await readApi(new Response('',{status:401})).catch(x=>x);
 assert.equal(bare401.code,'unauthorized');assert.match(failureText(bare401),/Reload the page to sign in again/);
 assert.deepEqual(await readApi(res({ok:true})),{ok:true});
});

test('no component matches an error by its wording any more',()=>{
 const offenders=[];
 for(const dir of ['components','components/content-workspace'])for(const f of readdirSync(new URL('../'+dir+'/',import.meta.url)).filter(f=>/\.tsx?$/.test(f))){
  const src=readFileSync(new URL('../'+dir+'/'+f,import.meta.url),'utf8');
  if(/(error|message)\??\.(includes|startsWith|match)\(|not initialized/.test(src))offenders.push(dir+'/'+f);
 }
 assert.deepEqual(offenders,[]);
});

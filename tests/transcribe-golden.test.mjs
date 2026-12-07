// The paid transcript paths, pinned before lane W3b reordered transcribeOutliers' reads and moved the Apify run and the
// ledgers into shared helpers. Every request (path, charge ceiling, body), result, daily_jobs row and written post must
// match tests/fixtures/transcribe-golden.json, which was captured from the code before those changes. Apify is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {scenarios}=await import('./fixtures/transcribe-cases.mjs');
const golden=JSON.parse(readFileSync(new URL('./fixtures/transcribe-golden.json',import.meta.url),'utf8'));

test('transcribeOutliers, transcribeBacklog and transcribeOne spend, refuse, claim and write exactly as before',async()=>{
 const now=await scenarios();
 assert.deepEqual(now.map(s=>s.name),golden.map(s=>s.name));
 for(const [i,s] of now.entries()){
  const want=golden[i];
  assert.deepEqual(s.requests,want.requests,s.name+': requests');
  assert.deepEqual(s.results,want.results,s.name+': results');
  assert.deepEqual(s.jobs,want.jobs,s.name+': daily_jobs');
  assert.deepEqual(s.written,want.written,s.name+': written posts');
 }
});

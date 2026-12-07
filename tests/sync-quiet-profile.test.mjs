// A TikTok profile with nothing in the date window comes back as one author-only row. That is a
// quiet day, not a rejected row or a missing source.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('/config/sources.json'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {profileOnly}=await import('../lib/sync.ts');
const sources=JSON.parse(readFileSync(new URL('../config/sources.json',import.meta.url),'utf8')).sources;
const tiktok=sources.find(s=>s.account_id==='example_creator_two-TikTok');

test('example_creator_two has a TikTok source on the weekly task',()=>{
 assert.ok(tiktok);assert.equal(tiktok.enabled,true);assert.equal(tiktok.shared_task_env,'APIFY_TASK_TT_COMPETITORS_WEEKLY');
});
test('an author-only row is recognised as a quiet profile, a video row is not',()=>{
 // The shape clockworks/tiktok-profile-scraper returns for a quiet profile.
 assert.equal(profileOnly({authorMeta:{id:'3761127623581678962',name:'example_creator_one',profileUrl:'https://www.tiktok.com/@example_creator_one'}},tiktok),true);
 assert.equal(profileOnly({id:'3724873792249334059',webVideoUrl:'https://www.tiktok.com/@example_creator_three/video/3724873792249334059',createTimeISO:'2026-10-06T09:30:00.000Z',authorMeta:{name:'example_creator_three'}},tiktok),false);
 // A broken video row still has its id, so it is still reported as rejected rather than hidden.
 assert.equal(profileOnly({id:'1',authorMeta:{name:'example_creator_three'}},tiktok),false);
 assert.equal(profileOnly({},tiktok),false);
});

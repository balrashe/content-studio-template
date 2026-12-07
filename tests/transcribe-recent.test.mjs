// The daily transcript rule since 2026-09-28: every new post in the scrape window, own included.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(/\/config\/[a-z-]+\.json$/.test(url))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});

const {reviewRecentForTranscription}=await import('../lib/transcripts.ts');
const {transcriptWindow}=await import('../lib/automation.ts');
const NOW=new Date('2026-09-28T18:00:00Z');
const day=n=>new Date(NOW.getTime()-n*86400000).toISOString();
const post=(id,extra)=>({id,platform:'Instagram',url:'https://www.instagram.com/p/'+id,published_at:day(1),views:100,own:false,example:false,transcript:null,is_outlier:false,...extra});

test('picks every untranscribed post inside the window, own posts included, biggest first',()=>{
 const posts=[post('a',{views:50}),post('b',{own:true,views:900}),post('c',{platform:'TikTok',url:'https://www.tiktok.com/@x/video/1',views:300})];
 const {candidates}=reviewRecentForTranscription(posts,7,NOW,()=>null);
 assert.deepEqual(candidates.map(c=>c.id),['b','c','a']);
});

test('never rebuys a script, reaches past the window, or buys an unsupported platform',()=>{
 const posts=[post('old',{published_at:day(8)}),post('done',{transcript:'already bought'}),post('yt',{platform:'YouTube'}),post('ex',{example:true}),post('ok')];
 assert.deepEqual(reviewRecentForTranscription(posts,7,NOW,()=>null).candidates.map(c=>c.id),['ok']);
});

test('a paid partnership or a post with no URL is refused with its reason, not dropped',()=>{
 const {candidates,skipped}=reviewRecentForTranscription([post('ad'),post('nourl',{url:null})],7,NOW,p=>p.id==='ad'?'Paid partnership':null);
 assert.equal(candidates.length,0);
 assert.deepEqual(skipped.map(s=>s.id).sort(),['ad','nourl']);
});

test('the transcript window defaults to the 7-day scrape window and rejects nonsense',()=>{
 assert.equal(transcriptWindow({}),7);
 assert.equal(transcriptWindow({TRANSCRIPT_WINDOW_DAYS:'3'}),3);
 assert.equal(transcriptWindow({TRANSCRIPT_WINDOW_DAYS:'-2'}),7);
 assert.equal(transcriptWindow({TRANSCRIPT_WINDOW_DAYS:'abc'}),7);
});

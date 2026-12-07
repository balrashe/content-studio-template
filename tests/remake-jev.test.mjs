// Lane W3b, parts 1 and 2: remakeResearch reads the remake labels only when they are passed, current and confident, and
// is byte-identical to the rules otherwise (pinned against a golden captured before the change); the cron's remake pass
// costs nothing while switched off; and the small consistency fixes (one Jev currency test, one median, given-up posts
// apart from the label backlog). Every Jev request goes to an injected fetch; nothing here reaches TypeSafe.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});

const {posts,NOW}=await import('./fixtures/remake-cases.mjs');
const {remakeResearch,remakeRun,skeletonOf,scriptMapOf,lines,baselineOf,verdictOf}=await import('../lib/remake.ts');
const R=await import('../lib/jev-remake.ts');
const J=await import('../lib/jev.ts');
const {median}=await import('../lib/metrics.ts');
const H=await import('../lib/hot-now.ts');
const {labelHealth}=await import('../lib/agent-api.ts');
const {currentLabel}=await import('../lib/decode-weekly.ts');
const golden=JSON.parse(readFileSync(new URL('./fixtures/remake-golden.json',import.meta.url),'utf8'));

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const log=[];
 const statement=(query,values)=>({bind(...v){return statement(query,v);},async all(){log.push(query);return {results:sql.prepare(query).all(...values)};},async first(){log.push(query);return sql.prepare(query).get(...values)??null;},async run(){log.push(query);const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}});
 return {db:{prepare:q=>statement(q,[]),async batch(list){return Promise.all(list.map(s=>s.run()));}},sql,log};
}
const research=(all,labels)=>Object.fromEntries(all.filter(p=>!/prior/.test(p.id)).map(p=>[p.id,remakeResearch(p,all,labels)]));
const label=(p,over={})=>({v:R.REMAKE_LABEL_VERSION,hash:R.remakeHash(p),model:'jev-test',hook_mechanic:'enemy_kill',hook_confidence:0.8,dropoff_risk:'hook_0_3s',dropoff_confidence:0.75,remake_fit:0.9,founder_relevance:0.4,input_tokens:500,labeled_at:'2026-10-26T12:00:00.000Z',...over});

/* ------------------------------------------------ characterization */

test('Without remake labels, remakeResearch and remakeRun are byte-identical to the rules-only output captured before the change',()=>{
 const all=posts();
 assert.equal(JSON.stringify(research(all)),JSON.stringify(golden.research));
 assert.equal(JSON.stringify(remakeRun(all,{now:NOW,days:30,max:4,queued:new Set(['keep'])})),JSON.stringify(golden.run));
 // An empty map, or labels about other posts, change nothing either.
 assert.equal(JSON.stringify(research(all,new Map())),JSON.stringify(golden.research));
 assert.equal(JSON.stringify(research(all,new Map([['nobody',label({id:'nobody',platform:'Instagram',raw:{},transcript:'x',duration:1})]]))),JSON.stringify(golden.research));
});

test('A stale, low-confidence or "none" remake label changes nothing',()=>{
 const all=posts(),keep=all.find(p=>p.id==='keep');
 const want=JSON.stringify(golden.research.keep);
 const cases=[label(keep,{hash:'stale'}),label(keep,{v:R.REMAKE_LABEL_VERSION+1}),label(keep,{hook_confidence:0.59,dropoff_confidence:0.59}),label(keep,{hook_mechanic:'none',dropoff_risk:'none',dropoff_confidence:0.4})];
 for(const l of cases)assert.equal(JSON.stringify(remakeResearch(keep,all,new Map([['keep',l]]))),want,JSON.stringify(l));
});

/* ------------------------------------------------ labels used, and marked */

test('A current, confident label names the drop-off and joins the verdict reasoning, and says it came from Jev',()=>{
 const all=posts(),keep=all.find(p=>p.id==='keep');
 const rules=golden.research.keep;
 assert.equal(rules.dropoff.label,'mid_slump','the rules put this script\'s weak point in the middle');
 const r=remakeResearch(keep,all,new Map([['keep',label(keep)]]));
 // Jev says the opening: the line quoted is still the creator's first sentence, verbatim.
 assert.equal(r.dropoff.label,'hook_0_3s');
 assert.equal(r.dropoff.line,rules.script.hook.text);
 assert.match(r.dropoff.why,/^Jev reads the first three seconds as the weak point \(75% sure\)/);
 assert.equal(r.map.firstRisk,0,'the retention map marks the line Jev picked');
 assert.equal(r.verdict.verdict,rules.verdict.verdict,'the verdict itself stays the rules\'');
 assert.equal(r.verdict.why,rules.verdict.why+' Jev reads the hook as an enemy kill (80% sure).');
 assert.deepEqual(r.jev,{dropoff:'jev',verdict:'rules+jev',dropoff_risk:'hook_0_3s',dropoff_confidence:0.75,hook_mechanic:'enemy_kill',hook_confidence:0.8,labeled_at:'2026-10-26T12:00:00.000Z'});
 // Everything else is the rules' output untouched.
 for(const k of ['baseline','script','own','skeleton','evidence'])assert.deepEqual(r[k],rules[k],k);
});

test('When Jev agrees with the rules the line is kept and the source says both',()=>{
 const all=posts(),keep=all.find(p=>p.id==='keep');
 const r=remakeResearch(keep,all,new Map([['keep',label(keep,{dropoff_risk:'mid_slump',hook_confidence:0.2})]]));
 assert.equal(r.dropoff.line,golden.research.keep.dropoff.line);
 assert.equal(r.dropoff.why,golden.research.keep.dropoff.why+' Jev also reads a slump in the middle as the weak point (75% sure).');
 assert.deepEqual([r.jev.dropoff,r.jev.verdict,r.jev.hook_mechanic],['rules+jev','rules',null]);
 assert.equal(r.verdict.why,golden.research.keep.verdict.why,'an unsure hook answer stays out of the reasoning');
});

test('soft_cta from Jev quotes the spoken CTA; a skip verdict never gains a hook mechanic',()=>{
 const all=posts(),keep=all.find(p=>p.id==='keep'),paid=all.find(p=>p.id==='paid');
 const r=remakeResearch(keep,all,new Map([['keep',label(keep,{dropoff_risk:'soft_cta'})]]));
 assert.equal(r.dropoff.label,'soft_cta');
 assert.equal(r.dropoff.line,golden.research.keep.script.cta.text);
 const s=remakeResearch(paid,all,new Map([['paid',label(paid)]]));
 assert.equal(s.verdict.why,golden.research.paid.verdict.why);
 assert.equal(s.jev.verdict,'rules');
});

test('remakeRun passes the labels through to each row\'s reasoning',()=>{
 const all=posts(),keep=all.find(p=>p.id==='keep');
 const run=remakeRun(all,{now:NOW,days:30,max:4,remakeLabels:new Map([['keep',label(keep)]])});
 assert.match(run.keepers.find(r=>r.id==='keep').why,/Jev reads the hook as an enemy kill/);
});

/* ------------------------------------------------ one Jev currency test */

test('The skeleton reads the post label\'s visual only when the label is about the current text',()=>{
 const all=posts(),hit=all.find(p=>p.id==='labelled');
 const study=p=>{const b=baselineOf(p,all),s=scriptMapOf(lines(p));return skeletonOf(p,s,verdictOf(p,b,lines(p),s),b);};
 assert.match(study(hit).format,/^screen recording with voiceover/);
 // Same version, different hash: the caption changed after Jev read it, so its visual is not this video's.
 const stale={...hit,jev:{...hit.jev,hash:'deadbeef'}};
 assert.match(study(stale).format,/source visual not labelled/);
 assert.equal(currentLabel(stale),null,'decode reads the same rule');
 assert.equal(currentLabel(hit),hit.jev);
});

/* ------------------------------------------------ the cron's remake pass */

test('Switched off, the cron\'s remake pass makes zero fetches and zero D1 reads or writes',async()=>{
 for(const flag of [undefined,'0','true']){
  let touched=0,fetched=0,rowsRead=0;
  const db={prepare(){touched++;throw new Error('no read');},async batch(){touched++;}};
  const env={TYPESAFE_API_KEY:'k'};if(flag!==undefined)env.JEV_REMAKE_ENABLED=flag;
  const r=await R.remakeAndRecord(db,env,NOW,{rows:async()=>{rowsRead++;return [];},fetcher:async()=>{fetched++;throw new Error('must not ask');}});
  assert.deepEqual([r,touched,fetched,rowsRead],[null,0,0,0],String(flag));
 }
});

test('Switched on, the remake pass labels on the shared rows, records its health, and swallows a failure',async()=>{
 const {db,sql,log}=database();
 const row={id:'tiktok:9',example:false,platform:'TikTok',published_at:new Date(NOW.getTime()-2*86400000).toISOString(),creator:'c',own:false,sponsored:false,views:90000,views_vs_floor:5,theme_tags:[],transcript:'Stop watering a lawn like this. Here is what to do. Comment HOSE.',duration:30,raw:{caption:'x'},jev:null,current:false,readable:true};
 let shared=0;const rows=async()=>{shared++;return [row];};
 const ok=async()=>Response.json({model:'m',answers:{hook_mechanic:{type:'choice',choice:'enemy_kill',confidence:0.8},dropoff_risk:{type:'choice',choice:'mid_slump',confidence:0.7},remake_fit:{type:'noul',noul:0.9},founder_relevance:{type:'noul',noul:0.4}},usage:{input_tokens:100}});
 const env={TYPESAFE_API_KEY:'k',JEV_REMAKE_ENABLED:'1'};
 const h=await R.remakeAndRecord(db,env,NOW,{rows,fetcher:ok});
 assert.deepEqual([h.status,h.run.labeled,shared],['succeeded',1,1]);
 assert.ok(!log.some(q=>/FROM posts/.test(q)),'the posts are read through the shared rows, not again');
 assert.equal(JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(R.REMAKE_HEALTH_ID).detail).run.labeled,1);
 // A second hour has nothing to ask and writes nothing.
 const before=sql.prepare('SELECT finished_at FROM daily_jobs WHERE id=?').get(R.REMAKE_HEALTH_ID).finished_at;
 const quiet=await R.remakeAndRecord(db,env,new Date(NOW.getTime()+3600000),{rows,fetcher:ok});
 assert.equal(quiet.run.labeled,0);
 assert.equal(sql.prepare('SELECT finished_at FROM daily_jobs WHERE id=?').get(R.REMAKE_HEALTH_ID).finished_at,before);
 // A thrown failure is swallowed into the health row.
 const broken=await R.remakeAndRecord(db,env,NOW,{rows:async()=>{throw new Error('D1 down');}});
 assert.deepEqual([broken.status,broken.error],['failed','D1 down']);
 assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(R.REMAKE_HEALTH_ID).status,'failed');
});

// The cron's order (remake after the outside tick) and its shared rows and budget are checked on the real module in tests/cron-gating.test.mjs.


/* ------------------------------------------------ one median */

test('Hot now\'s blowing-up multiple is the shared prior median, the one every other page uses',async()=>{
 const local=(a)=>{const s=[...a].sort((x,y)=>x-y);const i=Math.floor(s.length/2);return s.length?s.length%2?s[i]:(s[i-1]+s[i])/2:null;};
 for(const a of [[],[5],[3,1],[1,2,3],[0,0,7,9],[2400/30,2400/30,2400/31,240000/30],[1e-9,1e9,5,5,5]])assert.equal(median(a),local(a),JSON.stringify(a));
 const now=new Date('2026-10-12T12:00:00Z');
 const p=(id,creator,views,pub,obs)=>({id,account_id:creator,creator,platform:'TikTok',own:false,example:false,sponsored:false,url:null,hook:'h',raw:{},published_at:pub,observed_at:obs,views});
 const earlier=Array.from({length:12},(_,i)=>p('h'+i,'a',2400*(i+1),new Date(Date.parse('2026-10-05T00:00:00Z')-i*86400000).toISOString(),'2026-10-06T00:00:00Z'));
 const list=[p('hot','a',60000,'2026-10-12T06:00:00Z','2026-10-12T12:00:00Z'),...earlier];
 const hot=H.blowingUp(list,now).find(b=>b.id==='hot');
 assert.equal(hot.usual,local(earlier.map(x=>x.views)));
 assert.equal(hot.times,60000/hot.usual);
 assert.equal(hot.usual_n,12);
});

/* ------------------------------------------------ given-up posts apart from the backlog */

test('The agent label health counts given-up posts apart from the waiting backlog',async()=>{
 const {db,sql}=database();const now=new Date('2026-11-12T12:00:00Z');
 const base={account_id:'x-Instagram',creator:'x',platform:'Instagram',own:false,example:false,published_at:'2026-11-10T00:00:00Z',transcript:null,theme_tags:[],duration:30};
 const posts=[{...base,id:'a',raw:{caption:'one'}},{...base,id:'b',raw:{caption:'two'}},{...base,id:'c',raw:{caption:'three'}},{...base,id:'d',raw:{caption:''}}];
 posts[2].jev={v:J.LABEL_VERSION,hash:J.inputHash(posts[2])};
 const book={a:{hash:J.inputHash(posts[0]),attempts:3,transient:0,last_error:'bad',last_at:now.toISOString(),next_at:null},b:{hash:'other-text',attempts:3,transient:0,last_error:'bad',last_at:now.toISOString(),next_at:null}};
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'succeeded',?,?)").run(J.failuresId('posts'),now.toISOString(),JSON.stringify(book));
 const h=await labelHealth(db,posts,now);
 // a gave up on its current text; b's record is about older text, so b is still asked.
 assert.deepEqual([h.eligible,h.labelled_current,h.backlog,h.given_up],[3,1,1,1]);
});

// What a UGC post should earn, and what was received. The page shows these as estimates, so the
// tests hold the arithmetic to the terms exactly, never turn "no view count" into $0, and keep the
// payment ledger honest (unknown client refused, only real posts linked, delete works).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(/\/config\/[a-z-]+\.json$/.test(url))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {estimatePost,estimateClient,moneyFor,termsFor,termsLabel,payTermsByClient,money,reportedLabel,reportedTotals,reportedHeadline,retainerProgress,progressLabel,allocatePayments,CAPTION_LIMIT}=await import('../lib/ugc-pay.ts');
const {logPayment,listPayments,deletePayment,readUgc}=await import('../lib/ugc.ts');
const {ugcClients,ugcAccounts}=await import('../lib/ugc-model.ts');
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const NOW=new Date('2026-10-08T16:00:00.000Z');
const post=(views,over={})=>({id:over.id??Math.random()+'',views,published_at:'2026-10-05T12:00:00.000Z',caption:null,...over});
// The amount fields every estimate has; payable/unverified/high are checked where they matter.
const core=e=>e&&{est:e.est,qualifies:e.qualifies,note:e.note};
const eq=(actual,expected,message)=>assert.deepEqual(core(actual),expected,message);
const NONE={};

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const statement=(query,values)=>({async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},async run(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};},runSync(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}});
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.runSync());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql};
}

// Model mechanics are tested on inline example terms. They are invented and match no real agreement.
const T=o=>({confirmed:false,source:'',...o});
const tiers=xs=>xs.map(([views,usd])=>({views,usd}));
const CLIENT_FLAT=T({base_usd:15,usd_per_1k:2,min_views:2000});
const CLIENT_PLATFORM=T({measure:'best platform',base_usd:12,platform_minimums:{instagram:1500,tiktok:400},bonus_tiers:tiers([[4000,10],[20000,35],[80000,90],[400000,200],[2000000,500]]),extra_per_million_after:{views:4000000,usd:80}});
const STEPPED_CLIENT=T({measure:'best platform',base_usd:20,min_views:1500,base_steps:[{after_views:20000,base_usd:25},{after_views:250000,base_usd:35}],bonus_tiers:tiers([[20000,30],[200000,120]])});
// Every paying client has a written rate now; an unknown client ('free' has no entry) stands in for one without.
const NO_RATE=[];

test('rates come only from signed contracts: every paying client has terms, free and unassigned have none',()=>{
 assert.deepEqual(Object.keys(payTermsByClient).sort(),ugcClients.filter(c=>c.id!=='unassigned'&&!c.free).map(c=>c.id).sort());
 for(const id of NO_RATE){
  const t=termsFor(id);assert.equal(termsLabel(t),'No written rate yet',id);
  assert.deepEqual(Object.keys(t).sort(),['confirmed','source','status'],id+' carries no numbers');
 }
 assert.equal(termsLabel(termsFor('client_a')),'$10 + $2 CPM at 1k+ views, max $500 (day 14)');
 assert.equal(termsLabel(termsFor('client_c')),'$10 at 1k views, up to $500 at 1M (day 14)');
 assert.equal(termsLabel(termsFor('client_b')),'$20 per video at 1k+ views, max $200 (day 14)');
 for(const id of ['client_a','client_c','client_b']){const t=termsFor(id);assert.equal(t.measure,'best platform',id);assert.equal(t.min_tbd,undefined,id);assert.equal(t.cpm_tbd,undefined,id);assert.equal(t.trial_reels_unpaid,true,id);}
 assert.match(termsFor('client_b').pending.join(),/higher view tiers are not known yet/);assert.match(termsFor('client_a').pending.join(),/a higher scale may apply/);
 assert.equal(termsLabel(termsFor('client_d')),'$10 base (example); view minimum not confirmed');
 assert.equal(termsFor('client_d').platform_minimums,undefined,'a qualifier that is not in the contract is not a rate');assert.equal(termsFor('client_d').bonus_tiers,undefined);
 const status=Object.fromEntries(Object.entries(payTermsByClient).map(([id,t])=>[id,t.status]));
 assert.deepEqual(status,{client_a:'Active',client_b:'Active',client_c:'Active',client_d:'Active'});
 assert.equal(termsLabel(termsFor('free')),'No written rate yet');
});

test('a client with no written rate, and Client D, estimate null and never qualify',()=>{
 for(const id of ['free','client_d'])for(const views of [0,999,1000,50000,5_000_000,null]){
  const e=estimatePost(post(views,{account_id:'instagram-x'}),termsFor(id),NOW);
  assert.equal(e.est,null,`${id} ${views}`);assert.notEqual(e.qualifies,true,`${id} ${views}`);
 }
 eq(estimatePost(post(5000),termsFor('free'),NOW),{est:null,qualifies:null,note:'No written rate yet'});
 eq(estimatePost(post(5000),termsFor('client_d'),NOW),{est:null,qualifies:null,note:'Minimum views not set yet'});
 const e=estimateClient([post(9000,{id:'a'}),post(20000,{id:'b'})],termsFor('free'),NOW);
 assert.equal(moneyFor([...e.values()],[]).earned,null);assert.equal(moneyFor([...e.values()],[]).qualifying,0);
});

test('Client A: $0 below 1k, then $10 flat + $2 CPM, never more than $500 a video',()=>{
 const t=termsFor('client_a');
 eq(estimatePost(post(999),t,NOW),{est:0,qualifies:false,note:'Below the 1k-view minimum'});
 for(const [views,usd] of [[1000,12],[2500,15],[100_000,210],[245_000,500],[3_000_000,500],[50_000_000,500]])assert.equal(estimatePost(post(views),t,NOW).est,usd,String(views));
 const g=estimateClient([post(3000,{id:'ig',account_id:'instagram-x',caption:'Comment FORM for the link'}),post(1200,{id:'tt',account_id:'tiktok-x',caption:'Comment FORM for the link'})],t,NOW);
 assert.equal(g.get('ig').est,16);assert.equal(g.get('tt').est,0,'paid once, on the best platform');
 // The 5M-view cap per post bites when the money cap does not.
 const capped=T({base_usd:50,usd_per_1k:1,min_views:1000,views_cap:5000000});
 assert.equal(estimatePost(post(5_000_000),capped,NOW).est,5050);assert.equal(estimatePost(post(9_000_000),capped,NOW).est,5050);
 assert.match(estimatePost(post(5000,{published_at:'2026-09-20T00:00:00Z'}),t,NOW).note,/only the first 14 days are paid/);
});

test('Client C: single tier from $10 at 1k to $500 at 1M on a 14-day window',()=>{
 const t=termsFor('client_c');
 for(const [views,usd] of [[999,0],[1000,10],[9999,10],[10000,25],[99999,25],[100000,100],[999_999,100],[1_000_000,500],[50_000_000,500]])assert.equal(estimatePost(post(views),t,NOW).est,usd,String(views));
 assert.equal(estimatePost(post(999),t,NOW).qualifies,false);
 assert.equal(estimatePost(post(2000,{published_at:'2026-09-25T00:00:00Z'}),t,NOW).note,null,'inside the 14-day window');
 assert.match(estimatePost(post(2000,{published_at:'2026-09-22T00:00:00Z'}),t,NOW).note,/after day 14; only the first 14 days are paid/);
});

test('Client B: $20 per qualifying video on its best platform, $0 below 1k',()=>{
 const t=termsFor('client_b');
 assert.equal(estimatePost(post(999),t,NOW).est,0);assert.equal(estimatePost(post(1000),t,NOW).est,20);assert.equal(estimatePost(post(9_000_000),t,NOW).est,20);
 const g=estimateClient([post(1300,{id:'ig',account_id:'instagram-x',caption:'Comment GO for the steps'}),post(1100,{id:'yt',account_id:'youtube-x',caption:'Comment GO for the steps'})],t,NOW);
 assert.equal(g.get('ig').est,20);assert.equal(g.get('yt').est,0);
 assert.equal(estimatePost(post(9_000_000),T({base_usd:30,usd_per_1k:10,min_views:1000,max_usd_per_video:5000}),NOW).est,5000,'the $5,000 cap holds');
});

const cents=n=>Math.round(n*100)/100;

test('model mechanics: a minimum gates base and CPM; unknown views stay null',()=>{
 eq(estimatePost(post(1999),CLIENT_FLAT,NOW),{est:0,qualifies:false,note:'Below the 2k-view minimum'});
 eq(estimatePost(post(2000),CLIENT_FLAT,NOW),{est:19,qualifies:true,note:null});
 eq(estimatePost(post(null),CLIENT_FLAT,NOW),{est:null,qualifies:null,note:'No view count, so no estimate'});
 assert.equal(termsLabel(CLIENT_FLAT),'$15 + $2 CPM at 2k+ views');
 const each=estimateClient([post(4000,{id:'ig',caption:'Same video'}),post(2000,{id:'tt',caption:'Same video'})],CLIENT_FLAT,NOW);
 assert.equal(each.get('ig').est,23);assert.equal(each.get('tt').est,19,'per platform post pays each');
 const tbd=estimatePost(post(1_000_000),T({base_usd:20,cpm_tbd:true,min_tbd:true}),NOW);
 eq(tbd,{est:null,qualifies:null,note:'Minimum views not set yet'});
});

test('model mechanics: per-platform minimums, bonus on top of base, extra per million',()=>{
 const video=(ig,tt)=>estimateClient([post(ig,{id:'ig',account_id:'instagram-a',caption:'Top 3 worst habits #quiz'}),post(tt,{id:'tt',account_id:'tiktok-a',caption:'Top 3 worst habits #quiz',published_at:'2026-10-06T12:00:00Z'})],CLIENT_PLATFORM,NOW);
 assert.equal(termsLabel(CLIENT_PLATFORM),'$12 base at 1.5k IG + 400 TikTok views, bonuses from 4k');
 eq(video(5000,500).get('ig'),{est:22,qualifies:true,note:null});
 eq(video(5000,500).get('tt'),{est:0,qualifies:false,note:'Paid once, on the platform where this video did best'});
 eq(video(5000,399).get('ig'),{est:0,qualifies:false,note:'Needs 400 TikTok views too'});
 eq(video(1400,50000).get('tt'),{est:0,qualifies:false,note:'Needs 1.5k Instagram views too'});
 assert.equal(video(2_500_000,500).get('ig').est,512,'single highest tier, not cumulative');
 assert.equal(video(7_200_000,500).get('ig').est,752);
 eq(video(5000,null).get('ig'),{est:null,qualifies:null,note:'No TikTok view count, so no estimate'});
 eq(estimatePost(post(200000,{account_id:'instagram-a'}),CLIENT_PLATFORM,NOW),{est:0,qualifies:false,note:'Needs 400 TikTok views too'});
});

test('model mechanics: base steps from the best earlier video; best platform pays one video once',()=>{
 const e=estimateClient([
  post(2000,{id:'after',caption:'After the hit',published_at:'2026-09-25T00:00:00Z'}),
  post(25000,{id:'hit',caption:'The hit',published_at:'2026-09-20T00:00:00Z'}),
  post(1800,{id:'before',caption:'Before the hit',published_at:'2026-09-10T00:00:00Z'}),
  post(1200,{id:'small',caption:'Small one',published_at:'2026-09-28T00:00:00Z'}),
 ],STEPPED_CLIENT,NOW);
 assert.equal(e.get('before').est,20);assert.equal(e.get('hit').est,50);assert.equal(e.get('after').est,25);
 eq(e.get('small'),{est:0,qualifies:false,note:'Below the 1.5k-view minimum'});
 const t=T({measure:'best platform',base_usd:60,min_views:1500});
 const g=estimateClient([post(1000,{id:'ig',account_id:'instagram-x',caption:'Comment CREW for the guide #ai'}),post(1600,{id:'tt',account_id:'tiktok-x',caption:'Comment CREW for the guide 👇',published_at:'2026-10-06T12:00:00Z'}),post(3000,{id:'nocap'}),post(3000,{id:'nocap2'})],t,NOW);
 assert.equal(g.get('tt').est,60);assert.equal(g.get('ig').est,0);assert.equal(g.get('nocap').est,60);assert.equal(g.get('nocap2').est,60);
 const far=estimateClient([post(2000,{id:'a',account_id:'instagram-x',caption:'Same video here',published_at:'2026-09-01T00:00:00Z'}),post(2000,{id:'b',account_id:'tiktok-x',caption:'Same video here'})],t,NOW);
 assert.equal(far.get('a').est,60);assert.equal(far.get('b').est,60,'more than two days apart: two videos');
});

test('the platform reported figures sit beside the estimate and are never a payment',()=>{
 const rep=id=>termsFor(id).reported;
 assert.deepEqual(rep('client_a'),{source:'the platform',as_of:'2026-01-05',earned_usd:0,pending_usd:350,views:12000});
 assert.equal(rep('client_c').earned_usd,60);assert.equal(rep('client_b').earned_usd,120);
 assert.equal(rep('client_d'),undefined);
 assert.equal(reportedLabel(rep('client_a')),'the platform: $0 earned · $350 pending (Jan 5)');
 assert.equal(reportedLabel(rep('client_b')),'the platform: $120 earned · pending not reported (Jan 5)','an unreported figure stays unknown, never $0');
 const named=id=>({name:ugcClients.find(c=>c.id===id).name,reported:rep(id)});
 const all=reportedTotals(Object.keys(payTermsByClient).map(named));
 assert.equal(all.length,1);assert.equal(reportedHeadline(all[0]),'the platform reported $180 earned + $350 pending (not reported for Client B, Client C) on Jan 5, not a live feed');
 // A client with no pending figure never reads "$0 pending".
 assert.equal(reportedHeadline(reportedTotals([named('client_c')])[0]),'the platform reported $60 earned + pending not reported on Jan 5, not a live feed');
 const ui=read('components/content-workspace/ugc.tsx');
 assert.match(ui,/copied by hand from the app/);assert.match(ui,/not a live feed/);assert.doesNotMatch(read('lib/ugc.ts')+read('app/api/ugc/route.ts'),/\.reported|earned_usd|pending_usd/,'never written to ugc_payments');
 assert.match(ui,/const total=moneyFor\(scoped\.flatMap\(s=>s\.posts\.map\(shown\)\),payments,allocated\)/,'Received comes from logged payments only');
});

test('projected skips unknowns; owed is matched by video, not netted by date; money reads as dollars',()=>{
 const m=moneyFor([{id:'a',est:30,payable:30,qualifies:true,note:null},{id:'b',est:null,qualifies:null,note:null},{id:'c',est:0,payable:0,qualifies:false,note:null},{id:'d',est:20,payable:0,unverified:'Past day 14',qualifies:true,note:null}],[{amount_usd:10,post_ids:[]}]);
 assert.deepEqual(m,{earned:50,high:null,payable:30,received:10,owed:30,qualifying:2,unlinked:1},'a payment with no videos is not netted against video a');
 const linked=moneyFor([{id:'a',est:30,payable:30,qualifies:true,note:null},{id:'e',est:55,payable:55,qualifies:true,note:null}],[{amount_usd:30,post_ids:['a']}]);
 assert.equal(linked.owed,55,'only the video no payment covers is owed');assert.equal(linked.unlinked,0);
 // The old rule: earnings by publish date minus receipts by receipt date in the same window. A payment
 // received this month for last month's videos made this month's videos look paid.
 assert.equal(moneyFor([{id:'new',est:55,payable:55,qualifies:true,note:null}],[{amount_usd:55,post_ids:['old']}]).owed,55);
 assert.equal(moneyFor([{est:null,qualifies:null,note:null}],[]).earned,null);
 assert.equal(money(1234.5),'$1,234.50');assert.equal(money(30),'$30');assert.equal(money(null),'—');
});

test('payments: unknown client refused, only stored posts linked, read back with the page, deletable',async()=>{
 const d=database();
 d.sql.prepare("INSERT INTO ugc_posts (id,account_id,published_at,url,observed_at) VALUES ('tiktok:1','tiktok-example_ugc_04','2026-10-06T00:00:00Z','https://www.tiktok.com/@example_ugc_04/video/1','2026-10-08T00:00:00Z')").run();
 await assert.rejects(logPayment(d.db,{client:'nobody',paid_on:'2026-10-08',amount_usd:10}),/Unknown client/);
 const p=await logPayment(d.db,{client:'client_c',paid_on:'2026-10-07',amount_usd:120.456,amount_cad:165,note:' October ',post_ids:['tiktok:1','tiktok:999','tiktok:1']},NOW);
 assert.equal(p.amount_usd,120.46);assert.deepEqual(p.post_ids,['tiktok:1']);assert.equal(p.note,'October');
 const listed=await listPayments(d.db);assert.equal(listed.length,1);assert.deepEqual(listed[0].post_ids,['tiktok:1']);
 const page=await readUgc(d.db,NOW);assert.equal(page.payments[0].client,'client_c');assert.ok(page.clients.some(c=>c.name==='Client C'));
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n,0,'payments never touch the your_handle tables');
 assert.equal(await deletePayment(d.db,p.id),true);assert.equal(await deletePayment(d.db,p.id),false);
 assert.equal((await listPayments(d.db)).length,0);
});

// The payment endpoints' auth and input validation are exercised with real requests in tests/ugc-auth.test.mjs.

test('the page marks qualifying posts, labels estimates, and keeps the compact 3-post preview',()=>{
 const ui=read('components/content-workspace/ugc.tsx'),css=read('components/content-workspace/ugc.css');
 assert.match(ui,/cw-ugc-qualifies/);assert.match(ui,/est\.<\/span>/);assert.match(ui,/list\.slice\(0,3\)/);
 assert.match(ui,/Show all \{list\.length\}/);assert.match(ui,/>Paid<\/span>/);assert.match(ui,/>Qualifies<\/span>/);
 assert.match(css,/\.cw-ugc-post\.cw-ugc-qualifies\{box-shadow:inset 0 0 0 1\.5px var\(--cw-green\)/);
});


test('finding 12: qualification is never labelled as payment',()=>{
 const ui=read('components/content-workspace/ugc.tsx');
 assert.match(ui,/QUALIFYING VIDEOS/);assert.doesNotMatch(ui,/PAID-OUT VIDEOS/);
 assert.match(ui,/`Qualifying · \$\{qualifying\.length\}`/);assert.doesNotMatch(ui,/`Paid · /);
 assert.match(ui,/\{paid\?<span className="cw-ugc-chip cw-ugc-paid">Paid<\/span>/,'Paid shows only for a post a logged payment covers');
});

// Codex re-review of 0d02b48 (2026-10-09), each case exactly as reported.
test('re-review 1: a partial payment leaves the rest owed, split across the videos it lists',()=>{
 assert.equal(moneyFor([{id:'a',est:55,payable:55,qualifies:true,note:null}],[{amount_usd:1,post_ids:['a']}]).owed,54,'$55 payable with $1 paid leaves $54');
 const est=new Map([['a',{est:30}],['b',{est:90}]]);
 const split=allocatePayments([{amount_usd:60,post_ids:['a','b']}],est).byPost;
 assert.equal(split.get('a'),15);assert.equal(split.get('b'),45,'in proportion to what each was projected');
 const m=moneyFor([{id:'a',est:30,payable:30,qualifies:true,note:null},{id:'b',est:90,payable:90,qualifies:true,note:null}],[{amount_usd:60,post_ids:['a','b']}]);
 assert.equal(m.owed,60);
 assert.equal(moneyFor([{id:'a',est:30,payable:30,qualifies:true,note:null},{id:'c',est:20,payable:20,qualifies:true,note:null}],[{amount_usd:100,post_ids:['a']}]).owed,20,'overpaying one video never clears another');
 const est0=new Map([['x',{est:0}],['y',{est:0}]]);
 assert.deepEqual([...allocatePayments([{amount_usd:10,post_ids:['x','y']}],est0).byPost],[['x',5],['y',5]],'evenly when nothing was projected');
 assert.equal(allocatePayments([{amount_usd:10,post_ids:[]}],new Map()).byPost.size,0);
});

test('re-review 2: payable comes from the best copy that can be verified, projected from the best copy overall',()=>{
 const pf=termsFor('client_a'),pair=()=>[post(10000,{id:'ig',account_id:'instagram-x',caption:'Same video caption here'}),post(2000,{id:'tt',account_id:'tiktok-x',caption:'Same video caption here'})];
 // A marked Trial Reel pays $0 for certain, so the TikTok copy is the video's best copy.
 let e=estimateClient(pair(),pf,NOW,{trial_reel:{ig:true}});
 eq(e.get('ig'),{est:0,qualifies:false,note:'Instagram Trial Reel: pays $0'});
 assert.equal(e.get('tt').est,14);assert.equal(e.get('tt').payable,14);
 // Not known either way: projected stays on IG ($30), and the verified TikTok copy still pays $14.
 e=estimateClient(pair(),pf,NOW,NONE);
 assert.equal(e.get('ig').est,30);assert.equal(e.get('ig').payable,0);assert.match(e.get('ig').unverified,/the TikTok copy's \$14 is counted as verified payable instead/);
 assert.equal(e.get('tt').est,0);assert.equal(e.get('tt').payable,14);assert.equal(e.get('tt').qualifies,false,'the video is counted as qualifying once');
 const m=moneyFor([...e].map(([id,x])=>({...x,id})),[]);assert.equal(m.earned,30);assert.equal(m.payable,14);assert.equal(m.qualifying,1);
 // Checked as not a Trial Reel: the IG copy is verified and pays the whole video.
 e=estimateClient(pair(),pf,NOW,{trial_reel:{ig:false}});assert.equal(e.get('ig').payable,30);assert.equal(e.get('tt').payable,0);
});

test('re-review 3: hashtags count, and a caption that hit the stored limit never groups',()=>{
 const t=termsFor('client_b'),two=(a,b)=>[post(2000,{id:'ig',account_id:'instagram-x',caption:a}),post(2000,{id:'tt',account_id:'tiktok-x',caption:b})];
 const total=posts=>moneyFor([...estimateClient(posts,t,NOW,NONE).values()],[]).earned;
 assert.equal(total(two('Big story time video #storyA','Big story time video #storyB')),40,'#storyA and #storyB are two videos');
 assert.equal(total(two('Big story time video #storyA','Big story time video! #storyA 👀')),20,'punctuation, emoji and spacing still match');
 const long='x'.repeat(CAPTION_LIMIT-10)+' tail words here';
 assert.equal(long.length>=CAPTION_LIMIT,true);
 assert.equal(total(two(long,long)),40,'a caption at the stored limit may hide the difference, so it never groups');
 assert.equal(total(two(long,long)),40);assert.equal(estimateClient(two(long,long),t,NOW,{groups:[['ig','tt']]}).get('tt').est,0,'a hand group still can');
 assert.match(read('lib/ugc.ts'),/caption\.slice\(0,CAPTION_LIMIT\)/,'the stored cut and the grouping rule use one limit');
});

test('re-review 4: views read inside the paid window are a verified lower bound even after the deadline',()=>{
 const pf=termsFor('client_a');
 const inWindow=estimatePost(post(2000,{id:'yt',account_id:'youtube-x',published_at:'2026-09-24T12:00:00Z',views_observed_at:'2026-10-04T12:00:00Z'}),pf,NOW,NONE);
 assert.deepEqual([inWindow.est,inWindow.payable,inWindow.unverified,inWindow.note],[14,14,null,null],'read on day 10 of 14');
 const late=estimatePost(post(2000,{id:'yt',account_id:'youtube-x',published_at:'2026-09-24T12:00:00Z',views_observed_at:'2026-10-08T15:00:00Z'}),pf,NOW,NONE);
 assert.equal(late.payable,0);assert.match(late.unverified,/^Past day 14/);assert.match(late.note,/Includes views after day 14/);
 const unknownRead=estimatePost(post(2000,{id:'yt',account_id:'youtube-x',published_at:'2026-09-24T12:00:00Z'}),pf,NOW,NONE);
 assert.equal(unknownRead.payable,0,'with no read time, today is the read');
});

// Codex round 3 (2026-10-09): payments are matched to videos, and a video outside the loaded history is never assumed paid.
test('round 3, 1: a payment for a crossposted video clears the copy that carries its verified payable',()=>{
 const pf=termsFor('client_a'),pair=[post(10000,{id:'ig',account_id:'instagram-x',caption:'Same video caption here'}),post(2000,{id:'tt',account_id:'tiktok-x',caption:'Same video caption here'})];
 const e=estimateClient(pair,pf,NOW,NONE);
 assert.equal(e.get('ig').group,e.get('tt').group,'both copies are one video');
 assert.equal(e.get('ig').est,30);assert.equal(e.get('tt').payable,14);
 const rows=[...e].map(([id,x])=>({...x,id}));
 for(const ids of [['ig','tt'],['ig'],['tt']]){
  const pay=[{amount_usd:14,post_ids:ids}],a=allocatePayments(pay,e);
  assert.equal(moneyFor(rows,pay,a.byPost).owed,0,`$14 linked to ${ids.join('+')} clears the video`);
  assert.equal(a.byPost.get('tt'),14);assert.equal(a.unresolved,0);
 }
 const partial=[{amount_usd:5,post_ids:['ig']}];assert.equal(moneyFor(rows,partial,allocatePayments(partial,e).byPost).owed,9);
 const extra=[{amount_usd:100,post_ids:['ig']}],ex=allocatePayments(extra,e);
 assert.equal(ex.byPost.get('tt'),14);assert.equal(ex.byPost.get('ig'),86,'past the payable, the rest lands on the best copy');
 // The page offers every copy that earns or carries payable, so the verified TikTok copy can be linked.
 assert.match(read('components/content-workspace/ugc.tsx'),/candidates=\{posts\.filter\(p=>\{const e=estimates\.get\(p\.id\);return \(e\?\.est\?\?0\)>0\|\|\(e\?\.payable\?\?0\)>0;\}\)\}/);
});

test('round 3, 2: a payment split with a video that is not loaded keeps that share unresolved',()=>{
 const client_c=termsFor('client_c'),two=estimateClient([post(1000,{id:'a',account_id:'youtube-x',caption:'video one here'}),post(1000,{id:'b',account_id:'youtube-x',caption:'video two here'})],client_c,NOW,NONE);
 const pay=[{amount_usd:20,post_ids:['a','b']}];
 const onlyA=new Map([['a',two.get('a')]]),a=allocatePayments(pay,onlyA);
 assert.equal(a.byPost.get('a'),10);assert.equal(a.unresolved,10);
 assert.equal(moneyFor([{...two.get('a'),id:'a'}],pay,a.byPost).owed,0,'not $0: half the payment may be for the missing video');
 const both=allocatePayments(pay,two);assert.equal(both.unresolved,0);assert.equal(moneyFor([...two].map(([id,x])=>({...x,id})),pay,both.byPost).owed,0);
 assert.match(read('components/content-workspace/ugc.tsx'),/linked to videos no longer loaded and not netted/);
});

test('round 3, 2: readUgc loads every post a payment lists, however old',async()=>{
 const d=database();
 d.sql.prepare("INSERT INTO ugc_posts (id,account_id,published_at,url,views,observed_at) VALUES ('youtube:old','youtube-example_ugc_04_yt','2026-07-01T00:00:00Z','https://www.youtube.com/shorts/old',1500,'2026-07-10T00:00:00Z')").run();
 d.sql.prepare("INSERT INTO ugc_posts (id,account_id,published_at,url,views,observed_at) VALUES ('youtube:older','youtube-example_ugc_04_yt','2026-06-01T00:00:00Z','https://www.youtube.com/shorts/older',1500,'2026-06-10T00:00:00Z')").run();
 await logPayment(d.db,{client:'client_c',paid_on:'2026-10-07',amount_usd:55,post_ids:['youtube:old']},NOW);
 const page=await readUgc(d.db,NOW);
 assert.deepEqual(page.accounts.find(a=>a.id==='youtube-example_ugc_04_yt').posts.map(p=>p.id),['youtube:old'],'the linked July post is read; the unlinked June one is not');
});

// Codex round 4 (2026-10-09): a loaded video with an unknown value is weighed like a missing one.
test('round 4: a payment listing a video with unknown views keeps that video\'s share unresolved',()=>{
 const e=estimateClient([post(1000,{id:'a',account_id:'youtube-x',caption:'video one here'}),post(null,{id:'b',account_id:'youtube-x',caption:'video two here'})],termsFor('client_c'),NOW,NONE);
 assert.equal(e.get('a').payable,10);assert.equal(e.get('b').est,null);
 const pay=[{amount_usd:20,post_ids:['a','b']}],al=allocatePayments(pay,e);
 assert.equal(al.byPost.get('a'),10);assert.equal(al.unresolved,10);assert.equal(al.byPost.get('b'),undefined);
 assert.equal(moneyFor([...e].map(([id,x])=>({...x,id})),pay,al.byPost).owed,0,'not $0');
 // Every listed video unknown: the whole payment is unresolved, nothing is netted.
 const none=allocatePayments([{amount_usd:40,post_ids:['b']}],e);assert.equal(none.unresolved,40);assert.equal(none.byPost.size,0);
 // A known $0 video is valued at $0, not unknown: the known one takes the payment.
 const zero=estimateClient([post(1000,{id:'a',account_id:'youtube-x',caption:'video one here'}),post(10,{id:'z',account_id:'youtube-x',caption:'video zero here'})],termsFor('client_c'),NOW,NONE);
 const z=allocatePayments(pay.map(p=>({...p,post_ids:['a','z']})),zero);assert.equal(z.byPost.get('a'),20);assert.equal(z.unresolved,0);
});

// Characterization harness for the paid transcript paths (lane W3b, parts 3 and 4). It runs transcribeOutliers (both
// selection rules, a cap, a second call on a claimed day, a budget refusal, an Apify HTTP error), transcribeBacklog and
// transcribeOne against the shared posts world with a stubbed Apify, and returns everything a refactor must not change:
// every request sent (method, path with its charge ceiling, body), every result, every daily_jobs row, and every post a
// script was written to. transcribe-golden.json is this output captured before the refactor. Dates are normalised and the
// world is shifted to the real clock, so the golden does not age.
import {world,seedDb,now as WORLD_NOW} from './post-world.mjs';
import {LABEL_VERSION,inputHash} from '../../lib/jev.ts';
import {transcribeOutliers,transcribeBacklog,transcribeOne,storedSponsorship} from '../../lib/transcripts.ts';
import {sponsorSignal} from '../../lib/sponsored.ts';
import {beatsFromSegments} from '../../lib/beats.ts';

// The cron's and the route's check.
const sponsored=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);

/** The shared world, moved so its "now" is a minute ahead of the real one, plus current Jev labels on some competitors. */
export function shiftedWorld(){
 const delta=Date.now()+60000-WORLD_NOW.getTime(),move=s=>s?new Date(Date.parse(s)+delta).toISOString():s;
 return world().map((p,i)=>{
  const q={...p,published_at:move(p.published_at),observed_at:move(p.observed_at)};
  // Half the competitor scripts unbought, so the outlier rule has breakouts to choose from.
  if(!q.own&&!q.example&&q.transcript&&i%2===0)Object.assign(q,{transcript:null,transcript_source:null,transcript_segments:[]});
  if(!q.own&&!q.example&&i%7===0)q.jev={v:LABEL_VERSION,hash:inputHash(q),model:'m',theme_id:null,theme_confidence:0.9,visual:'screen',visual_confidence:0.9,structure:'single',structure_confidence:0.9,niche_fit:i%14===0?0.2:0.9,creative:'none',creative_confidence:0.5,comment_gate:0.1,input_tokens:1,labeled_at:'x'};
  return q;
 });
}

/** A stub Apify: every start succeeds at once, and the dataset answers two of every three URLs, the third with an error row. */
function apify(log,{failStart=false}={}){
 let n=0;const inputs=new Map();
 return async(url,init={})=>{
  const u=new URL(url),method=init.method??'GET',body=init.body?JSON.parse(init.body):undefined;
  log.push({method,path:u.pathname+u.search,body,auth:init.headers?.Authorization===('Bearer test-token')});
  if(failStart&&method==='POST')return Response.json({error:{type:'actor-is-not-rented'}},{status:403});
  if(method==='POST'&&/\/acts\/[^/]+\/runs$/.test(u.pathname)){n++;inputs.set('ds'+n,{actor:u.pathname,urls:body.bulkUrls??body.videos});return Response.json({data:{id:'run'+n,status:'SUCCEEDED',defaultDatasetId:'ds'+n}});}
  const ds=u.pathname.match(/\/datasets\/([^/]+)\/items$/)?.[1];
  if(ds){
   const {actor,urls}=inputs.get(ds);const tiktok=actor.includes('tiktok');
   return Response.json(urls.map((link,i)=>i%3===2?{url:link,error:'Video is private'}
    :tiktok?{url:link,transcript:`WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nSpoken opening ${i}.\n\n00:00:02.000 --> 00:00:05.000\nThe rest of it.`}
    :{url:link,text:`Spoken opening ${i}. The rest of it.`,segments:[{start:0,end:2,text:`Spoken opening ${i}.`},{start:2,end:5,text:'The rest of it.'}]}));
  }
  throw new Error('unexpected request '+method+' '+u.pathname);
 };
}

const ENV={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off'};
async function scenario(name,run,{env=ENV,failStart=false,seed=true}={}){
 const posts=shiftedWorld(),d=seed?seedDb(posts):seedDb([]);
 const before=new Map(d.sql.prepare('SELECT id,payload FROM posts').all().map(r=>[r.id,r.payload]));
 const log=[],original=globalThis.fetch;globalThis.fetch=apify(log,{failStart});
 const results=[];
 // post-world's batch answers like all(); the on-demand path reads run()'s meta.changes from its batch, as D1 returns it.
 const db={...d.db,async batch(list){const out=[];for(const st of list)out.push(await st.run());return out;}};
 try{for(const step of run)results.push(await step(db,env,posts));}finally{globalThis.fetch=original;}
 const jobs=d.sql.prepare('SELECT id,status,detail FROM daily_jobs ORDER BY id').all();
 const written=d.sql.prepare('SELECT id,hook,hook_source,transcript,transcript_source,payload FROM posts ORDER BY id').all().filter(r=>before.get(r.id)!==r.payload)
  .map(r=>{const p=JSON.parse(r.payload);return [r.id,r.hook,r.hook_source,r.transcript,r.transcript_source,p.beats,p.beats_source];});
 return {name,requests:log,results,jobs,written,statements:d.counter.statements.length};
}

/** Every scenario's observable outcome, with dates and times normalised. `statements` is reported but not compared. */
export async function scenarios(){
 const outliers=(options={})=>(db,env)=>transcribeOutliers(db,env,{sponsored,beats:beatsFromSegments,...options});
 // The first post of a platform the on-demand path would buy: organic, unscripted, with a URL.
 const one=platform=>(db,env,posts)=>transcribeOne(db,env,posts.find(p=>p.platform===platform&&!p.example&&!p.transcript&&p.url&&!sponsored(p)).id,{sponsored,beats:beatsFromSegments});
 const out=[
  await scenario('outliers, default cap, then a second call the same day',[outliers(),outliers()]),
  await scenario('recent posts, 7 days (the cron rule)',[outliers({recentDays:7})]),
  await scenario('outliers capped at 3',[outliers({limit:3})]),
  await scenario('cycle budget exhausted',[outliers()],{env:{...ENV,APIFY_CYCLE_BUDGET_USD:'0.01'}}),
  await scenario('Apify refuses the start',[outliers({recentDays:7})],{failStart:true}),
  await scenario('missing token',[outliers()],{env:{APIFY_PAID_FREEZE_UNTIL:'off'}}),
  await scenario('empty library',[outliers(),outliers({recentDays:7})],{seed:false}),
  await scenario('backlog, 30 asked, then again',[(db,env)=>transcribeBacklog(db,env,{limit:30,sponsored,beats:beatsFromSegments}),(db,env)=>transcribeBacklog(db,env,{sponsored,beats:beatsFromSegments})]),
  await scenario('one TikTok post on demand, then the same post again',[one('TikTok'),one('TikTok')]),
  await scenario('one Instagram post on demand',[one('Instagram')]),
  await scenario('one post refused by the budget',[one('Instagram')],{env:{...ENV,APIFY_CYCLE_BUDGET_USD:'0.01'}})
 ];
 return JSON.parse(JSON.stringify(out).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g,'<time>').replace(/\d{4}-\d{2}-\d{2}/g,'<day>'));
}

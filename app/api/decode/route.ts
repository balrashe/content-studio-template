import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {saveWeeklyDecodes,weeklyDecodes} from '@/lib/decode-weekly';
import {outsideConfig,RADAR_PREFIX,readOutside,readOutsideHealth,readPostDeep,sweepFinderNow,tiktokCost,tiktokSwitchedOn} from '@/lib/decode-outside';
import {finderConfig,finderEstimate,finderMonth,finderQuoteMatches,finderSwitchedOn,readRemoved,removeCreator,restoreCreator,FinderBusyError} from '@/lib/decode-finder';
import {runMaxUsd} from '@/lib/apify-budget';
import {readRotation,wideSwitchedOn} from '@/lib/wide-rotation';
import {readCoverViews} from '@/lib/jev-cover';
import {watchlistOf} from '@/lib/automation';
import {NEW_HOURS} from '@/lib/content-workspace/decode';
import {ApiError,readJson,serve} from '@/lib/api';
import {clearVerdict,readNiche,setVerdict,writeCut} from '@/lib/niche-store';
import {summarise} from '@/lib/niche-feedback';

const environment=env as unknown as Record<string,string|undefined>;
const PLATFORMS=new Set(['Instagram','TikTok','YouTube']);

/**
 * Everything the decode page needs beyond /api/data, all read from D1 and free: the saved weekly
 * rankings for "since last week", when each recent competitor video was first collected (its
 * earliest metric read) for "new since yesterday", the outside videos with their Jev labels, the deep
 * labels of recent competitor posts, and what the Instagram keyword sweep would cost and last did.
 */
export async function GET(req:Request){return serve('/api/decode',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
  const now=new Date();
  // Twice the "new" span, so a page left open overnight still marks yesterday's arrivals correctly.
  const since=new Date(now.getTime()-2*NEW_HOURS*3600000).toISOString();
  // Your niche verdicts and cut, read once and handed to both readers below, so every video's screen carries your word.
  const niche=await readNiche(env.DB);
  const [weeks,first,outside,health,postDeep,removed,month,rotations,covers]=await Promise.all([
   weeklyDecodes(env.DB),
   env.DB.prepare('SELECT post_id,MIN(observed_at) first FROM metric_snapshots GROUP BY post_id HAVING first>=?').bind(since).all<{post_id:string;first:string}>(),
   readOutside(env.DB,{now,niche}),
   readOutsideHealth(env.DB),
   // The deep labels are an extra on top of the page: a failed read shows none rather than failing the page.
   readPostDeep(env.DB,now,undefined,niche).catch(()=>({})),
   readRemoved(env.DB),
   finderMonth(env.DB,now),
   // Which terms the last sweep of each paid search used (lib/wide-rotation.ts); a failed read shows none.
   Promise.all([readRotation(env.DB,'finder'),readRotation(env.DB,'tiktok')]),
   // What each outside video's cover looks like (lib/jev-cover.ts), by video id. Free to read whether or not the labeller is on; a failed read shows no chips.
   readCoverViews(env.DB)
  ]);
  const tt=outsideConfig.tiktok_hashtags;
  return Response.json({weeks,firstSeen:Object.fromEntries(first.results.map(r=>[r.post_id,r.first])),outside,postDeep,covers,
   outsideStatus:{radar:{enabled:outsideConfig.radar.enabled,videos:outside.filter(v=>v.id.startsWith(RADAR_PREFIX)).length},youtube:{enabled:outsideConfig.youtube.enabled,configured:!!environment.YOUTUBE_API_KEY?.trim(),minViews:outsideConfig.youtube.min_views},
    tiktok:{enabled:tt.enabled&&tiktokSwitchedOn(environment),hashtags:tt.hashtags,resultsPerHashtag:tt.results_per_hashtag,everyDays:tt.every_days,...tiktokCost(tt),last:health?.last_tiktok??null},
    // `ready`: the sweep can buy (config on, deploy switch on, Apify key present). The price is quoted either way, so the page can say what turning it on costs.
    finder:{enabled:finderConfig.enabled,switchedOn:finderSwitchedOn(environment),ready:finderConfig.enabled&&finderSwitchedOn(environment)&&!!environment.APIFY_TOKEN?.trim(),keywords:finderConfig.keywords,reelsPerKeyword:finderConfig.reels_per_keyword,everyDays:finderConfig.every_days,
     estimate:finderEstimate(finderConfig,runMaxUsd(environment)),month,last:health?.last_finder??null},
    deep:{enabled:outsideConfig.deep.enabled,posts:health?.deep_posts??null},
    // Wide discovery (lib/wide-rotation.ts): whether it is on, which paid searches it can reach, and what each last used. Never a variable name.
    wide:{on:wideSwitchedOn(environment),paid:{instagram:finderConfig.enabled&&finderSwitchedOn(environment)&&!!environment.APIFY_TOKEN?.trim(),tiktok:tt.enabled&&tiktokSwitchedOn(environment)},
     instagram:{niche:finderConfig.keywords.length,wide:finderConfig.wide_keywords.length,perSweep:finderConfig.terms_per_sweep,share:finderConfig.wide_share,last:rotations[0]?.history[0]??null},
     tiktok:{niche:tt.hashtags.length,wide:tt.wide_hashtags.length,perSweep:tt.terms_per_run,share:tt.wide_share,last:rotations[1]?.history[0]??null}},
    niche:summarise(niche.rows,niche.cut,niche.examples),
    removed:[...removed].map(k=>{const i=k.indexOf('|');return {platform:k.slice(0,i),creator:k.slice(i+1)};}),
    labels:health?.labels??null,jevConfigured:!!environment.TYPESAFE_API_KEY},error:null},{headers:{'Cache-Control':'no-store'}});
},{missing:'Unable to read the decode data. Check the private database migrations.',extra:{weeks:[],outside:[],firstSeen:{},postDeep:{}},message:()=>'Unable to read the decode data. The server log has the details.'});}

/**
 * Owner-only, as every non-GET is (lib/auth.ts admits a bearer token only on /api/import and /api/sync), so a bearer
 * token never reaches this handler and can never spend. With no body it saves this week's snapshots (7 and 30 days):
 * free and idempotent, a week already saved is left as it was. Otherwise `action` is one of:
 *   `sweep`    the Sweep button: one Instagram keyword sweep. PAID, so the body must carry `max_usd` equal to the
 *              worst-case price the page quoted (the confirm-the-quote rule of POST /api/scrape and /api/formats); a
 *              figure that no longer matches is refused before anything is bought, and with the deploy switch off the
 *              sweep is a skip with a plain reason. One sweep runs at a time: a second press is a 409 `busy`.
 *   `remove`   take a creator out of the outside feed; it sticks until `restore`. Free.
 *   `restore`  put a removed creator back. Free.
 *   `niche_mark`  your word on one creator or one video: `in` or `out` (lib/niche-feedback.ts). Free; it takes effect on the
 *              next read and stops Jev being asked about a not-my-niche creator. Never reachable by a bearer token or the agent door.
 *   `niche_clear`  undo one verdict by its id. Free.
 *   `niche_cut`    move the niche cut, kept inside the safe bounds. Free.
 */
export async function POST(req:Request){return serve('/api/decode',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 const text=await req.text();
 if(!text.trim())return Response.json({...await saveWeeklyDecodes(env.DB),error:null});
 const body=await readJson(new Request(req.url,{method:'POST',body:text})) as {action?:unknown;max_usd?:unknown;platform?:unknown;creator?:unknown};
 if(body.action==='remove'||body.action==='restore'){
  if(typeof body.platform!=='string'||!PLATFORMS.has(body.platform)||typeof body.creator!=='string'||!body.creator.trim()||body.creator.length>120)throw new ApiError(400,'invalid_request','Pick a creator to '+body.action+'.');
  if(body.action==='remove')await removeCreator(env.DB,body.platform,body.creator);else await restoreCreator(env.DB,body.platform,body.creator);
  return Response.json({ok:true,error:null});
 }
 if(body.action==='niche_mark'||body.action==='niche_clear'||body.action==='niche_cut')return nicheAction(body as Record<string,unknown>);
 if(body.action!=='sweep')throw new ApiError(400,'invalid_request','Unknown action.');
 if(!finderQuoteMatches(body.max_usd,finderEstimate(finderConfig,runMaxUsd(environment)).total_usd))
  throw new ApiError(409,'quote_changed','The sweep price changed since this page loaded, or no price was confirmed. Nothing was searched or charged. Reload the page and press Sweep again.');
 // Up to three actor runs side by side, then one bounded label pass.
 const result=await sweepFinderNow(env.DB,environment,new Date(),{signal:AbortSignal.timeout(170000),watchlist:()=>watchlistOf(env.DB)});
 return Response.json({...result,error:null});
},{expose:e=>e instanceof FinderBusyError?{status:409,code:'busy'}:null,missing:'Unable to save the snapshot. Check the private database migrations.',extra:{saved:false},message:()=>'The request failed. The server log has the details.'});}

const text=(v:unknown,max:number)=>typeof v==='string'&&v.trim()&&v.length<=max?v.trim():null;
/** Your niche verdicts. Every field is checked here because the id and the stored text are built from them. */
async function nicheAction(body:Record<string,unknown>){
 if(body.action==='niche_cut'){
  if(typeof body.cut!=='number'||!Number.isFinite(body.cut))throw new ApiError(400,'invalid_request','Pick a cut between the two limits shown.');
  return Response.json({ok:true,cut:await writeCut(env.DB,body.cut),error:null});
 }
 if(body.action==='niche_clear'){
  const id=text(body.id,300);
  if(!id||!/^[cv]:/.test(id))throw new ApiError(400,'invalid_request','Pick the verdict to undo.');
  await clearVerdict(env.DB,id);
  return Response.json({ok:true,error:null});
 }
 const scope=body.scope==='creator'||body.scope==='video'?body.scope:null,verdict=body.verdict==='in'||body.verdict==='out'?body.verdict:null;
 const platform=typeof body.platform==='string'&&PLATFORMS.has(body.platform)?body.platform:null,creator=text(body.creator,120),video=text(body.video_id,200);
 if(!scope||!verdict||!platform||!creator||(scope==='video'&&!video))throw new ApiError(400,'invalid_request','Say which creator or video, and whether it is in your niche or not.');
 const prob=typeof body.jev_prob==='number'&&Number.isFinite(body.jev_prob)&&body.jev_prob>=0&&body.jev_prob<=1?body.jev_prob:null;
 const id=await setVerdict(env.DB,{scope,platform,handle:creator,video_id:video,verdict,jev_prob:prob,caption:typeof body.caption==='string'?body.caption:null});
 return Response.json({ok:true,id,error:null});
}

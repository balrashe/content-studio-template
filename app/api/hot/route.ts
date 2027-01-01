import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {blowingUp,readHot,readHotHealth,readViralRows,refreshAndRecord,viralThumbnails,viralVideos,config,type DiscoveredRow} from '@/lib/hot-now';
import {NO_KEY,readYoutubeHealth,unitsToday,youtubeAndRecord} from '@/lib/youtube-search';
import {readHotPosts} from '@/lib/posts-read';
import {apiError,fallback,serve} from '@/lib/api';

/**
 * The Hot now tab. GET reads what the cron stored: every story and viral video from the last seven
 * days (the page filters to 2h, 24h or 3 days itself) plus stored competitor posts blowing up. Free,
 * reads D1 only. POST is the Refresh button: fetch the free feeds now and ask Jev about new items
 * only, capped. It also runs the YouTube search when that is due, never sooner, so pressing Refresh
 * cannot spend the daily YouTube quota.
 */
const environment=env as unknown as Record<string,string|undefined>;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const WINDOW_HOURS=168;

export async function GET(req:Request){return serve('/api/hot',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
  const now=new Date();const since=new Date(now.getTime()-WINDOW_HOURS*3600000).toISOString();
  const [items,health,stored,viralRows,ytHealth,units]=await Promise.all([
   readHot(env.DB,now,WINDOW_HOURS),readHotHealth(env.DB),
   readHotPosts(env.DB,WINDOW_HOURS,now),
   // A database without the discovery migration still loads; the list is just empty.
   readViralRows(env.DB,since,fallback('/api/hot','discovered_posts',{results:[] as DiscoveredRow[]})),
   readYoutubeHealth(env.DB),
   unitsToday(env.DB,now)
  ]);
  const key=!!environment.YOUTUBE_API_KEY?.trim();
  return json({now:now.toISOString(),items,blowing:blowingUp(stored,now).slice(0,12),
   viral:await viralThumbnails(env.DB,viralVideos({posts:stored,...viralRows},now,WINDOW_HOURS).slice(0,60)),viral_min_views:config.viral_min_views,
   youtube:{configured:key,message:key?null:NO_KEY,health:ytHealth,units_today:units,daily_unit_cap:config.youtube.daily_unit_cap,every_hours:config.youtube.every_hours},
   health,fit_cut:config.fit_cut,jev_configured:!!environment.TYPESAFE_API_KEY,error:null});
},{missing:'Unable to read Hot now. Run npm run db:init to apply migration 0015.',extra:{items:[],blowing:[],viral:[],health:null}});}

export async function POST(req:Request){return serve('/api/hot',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 const now=new Date();
 const run=await refreshAndRecord(env.DB,environment,now,{signal:AbortSignal.timeout(90000)});
 const youtube=await youtubeAndRecord(env.DB,environment,now,{signal:AbortSignal.timeout(60000)});
 return run?json({run,youtube,error:null}):apiError(500,'refresh_failed','Hot now refresh failed; see the server log.',{run:null,youtube});
},{extra:{run:null,youtube:null}});}

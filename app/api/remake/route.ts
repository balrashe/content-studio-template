import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {readOutlierWindow,readPostById} from '@/lib/posts-read';
import {apiError,choiceParam,serve} from '@/lib/api';
import {remakeResearch,remakeRun,MAX_KEEPERS} from '@/lib/remake';
import {readRemakeLabels} from '@/lib/jev-remake';

// Remake labels exist only once JEV_REMAKE_ENABLED has been on; while it is off the read is skipped so the route costs what it did.
const remakeLabelsFor=(ids:string[])=>env.JEV_REMAKE_ENABLED==='1'?readRemakeLabels(env.DB,ids):Promise.resolve(undefined);

/**
 * Remake research (docs/REMAKE-RESEARCH-SPEC.md), read-only and free.
 *
 * `?id=` answers for one post: baseline, drop-off, script map, verdict, skeleton. With `days` as well, the post is placed in
 * that window's run, so a post held back for the four-keeper limit reads as that, as it does on the Ideas page. Without an id it
 * runs the window: every outlier judged, at most four keepers. Both read only the stored payloads their answer depends on;
 * no actor, model or purchase is started here.
 */
export async function GET(req:Request){return serve('/api/remake',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const url=new URL(req.url),id=url.searchParams.get('id');
 if(id!==null&&!id)return apiError(400,'invalid_request','A post ID is required.');
 if(id&&id.length>200)return apiError(400,'invalid_request','That post ID is too long.');
  const headers={'Cache-Control':'private, no-store'};
  const asked=url.searchParams.has('days')?choiceParam(req,'days',[7,14,30,90],30):null,days=asked??30;
  const now=new Date();
  const run=async()=>{
   const [posts,queue]=await Promise.all([readOutlierWindow(env.DB,now.getTime()-days*86400000,now),env.DB.prepare("SELECT post_id FROM remake_queue WHERE status!='removed'").all<{post_id:string}>()]);
   return remakeRun(posts,{now,days,max:MAX_KEEPERS,queued:new Set(queue.results.map(q=>q.post_id)),remakeLabels:await remakeLabelsFor(posts.map(p=>p.id))});
  };
  if(id){
   // The post and its own account's history (plus your other posts when it is your own), not the table.
   const {post,posts}=await readPostById(env.DB,id);
   if(!post)return apiError(404,'not_found','Post not found');
   return Response.json(remakeResearch(post,posts,await remakeLabelsFor([post.id]),asked&&!post.own?await run():undefined),{headers});
  }
  return Response.json(await run(),{headers});
},{missing:'Remake research is unavailable. Check the private database migrations.'});}

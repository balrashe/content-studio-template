import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {readPostById} from '@/lib/posts-read';
import {apiError,serve} from '@/lib/api';
import {researchBrief,type BrainDocument} from '@/lib/research';

export async function GET(req:Request){return serve('/api/research',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const id=new URL(req.url).searchParams.get('id');
 if(!id||id.length>200)return apiError(400,'invalid_request','A post ID is required');
  // The post with its baseline posts, and your own posts for the stronger and weaker comparisons, not the table.
  const [{post,posts},docs]=await Promise.all([readPostById(env.DB,id,{withOwn:true,ownTier:'caption'}),env.DB.prepare('SELECT id,title,content,origin,reference_at FROM brain_documents').all<BrainDocument>()]);
  if(!post)return apiError(404,'not_found','Post not found');
  return Response.json(researchBrief(post,posts,docs.results),{headers:{'Cache-Control':'private, no-store'}});
},{missing:'Research references are unavailable. Check the private database migrations and vault import.'});}

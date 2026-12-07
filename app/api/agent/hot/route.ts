import {env} from 'cloudflare:workers';
import {agentRoute,hotLimitParam,hotView,json,readAgentHot,type AgentEnv} from '@/lib/agent-api';
import {apiError,logFailure} from '@/lib/api';

const agent:AgentEnv=env;

/**
 * Trending content from the same readers as /api/hot (lib/hot-now.ts), without that route's tab extras and cut to the top
 * `?limit=` stories (1 to 30, default 10) before anything is serialised; hotView then trims each row to content fields.
 * Any failure is a generic 500, since the owner route's error text can carry SQL or upstream messages.
 * Read-only: POST (refresh) is not exposed.
 */
export async function GET(req:Request){
 return agentRoute(req,'/api/agent/hot',agent,async()=>{
  const limit=hotLimitParam(req);
  try{return json(hotView(await readAgentHot(agent.DB,new Date(),limit)));}
  catch(e){logFailure('/api/agent/hot','read',e);return apiError(500,'unavailable','Hot now is unavailable.');}
 });
}

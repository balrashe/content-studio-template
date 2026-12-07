import {env} from 'cloudflare:workers';
import {agentRoute,daysParam,json,ownView,readOwnPosts,type AgentEnv} from '@/lib/agent-api';

const agent:AgentEnv=env;

/** Your own posts across platforms over the last 7, 14, 30 (default) or 90 days. */
export async function GET(req:Request){
 return agentRoute(req,'/api/agent/own',agent,async()=>{const days=daysParam(req,[7,14,30,90],30);return json(ownView(await readOwnPosts(agent.DB,days),days));});
}

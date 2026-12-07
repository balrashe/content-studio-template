import {env} from 'cloudflare:workers';
import {agentRoute,daysParam,decodeView,json,type AgentEnv} from '@/lib/agent-api';

const agent:AgentEnv=env;

/** Read-only Decode data for outside agents: the page's 7-day default, or 14 or 30 days. */
export async function GET(req:Request){
 return agentRoute(req,'/api/agent/decode',agent,async()=>json(await decodeView(agent.DB,daysParam(req,[7,14,30],7))));
}

import {env} from 'cloudflare:workers';
import {agentRoute,competitorsView,json,type AgentEnv} from '@/lib/agent-api';

const agent:AgentEnv=env;

/** The watchlist and each creator's median views. Read-only: adding or toggling a competitor stays owner-only. */
export async function GET(req:Request){
 return agentRoute(req,'/api/agent/competitors',agent,async()=>json(await competitorsView(agent.DB)));
}

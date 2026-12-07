import {env} from 'cloudflare:workers';
import {agentRoute,daysParam,json,type AgentEnv} from '@/lib/agent-api';
import {readBrief} from '@/lib/agent-brief';
import {choiceParam} from '@/lib/api';

const agent:AgentEnv=env;

/** "What should I record today": at most 4 remake keepers with script maps and skeletons, your last 14 days, and shapes to avoid. Read-only. */
export async function GET(req:Request){
 return agentRoute(req,'/api/agent/brief',agent,async()=>{
  const limit=choiceParam(req,'limit',[1,2,3,4],4);
  return json(await readBrief(agent.DB,daysParam(req,[7,14,30,90],14),limit));
 });
}

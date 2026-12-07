import {env} from 'cloudflare:workers';
import {agentRoute,daysParam,json,type AgentEnv} from '@/lib/agent-api';
import {AUDIT_SCOPES,readAudit,type AuditScope} from '@/lib/agent-brief';
import {apiError} from '@/lib/api';

const agent:AgentEnv=env;

/** Analytics across all of your views and every competitor: `?days=` 7, 14, 30 (default), 60 or 90, `?scope=` own, competitors or all (default). Read-only. */
export async function GET(req:Request){
 return agentRoute(req,'/api/agent/audit',agent,async()=>{
  const scope=new URL(req.url).searchParams.get('scope')??'all';
  if(!AUDIT_SCOPES.includes(scope as AuditScope))return apiError(400,'invalid_request','scope must be own, competitors or all.');
  return json(await readAudit(agent.DB,daysParam(req,[7,14,30,60,90],30),scope as AuditScope));
 });
}

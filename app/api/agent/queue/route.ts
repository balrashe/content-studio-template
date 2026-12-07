import {env} from 'cloudflare:workers';
import {agentRoute,json,queueView,type AgentEnv} from '@/lib/agent-api';
import {QueueSaveError,saveQueue} from '@/lib/queue-save';
import {apiError,logFailure} from '@/lib/api';

const agent:AgentEnv=env;

/** The film list (remake_queue) with the post each row points at. */
export async function GET(req:Request){
 return agentRoute(req,'/api/agent/queue',agent,async()=>json(await queueView(agent.DB)));
}

/** Save or move one post on the film list. Off unless AGENT_WRITE_ENABLED is exactly "1"; the rules are the owner route's, in lib/queue-save.ts. */
export async function POST(req:Request){
 return agentRoute(req,'/api/agent/queue',agent,async()=>{
  if(agent.AGENT_WRITE_ENABLED!=='1')return apiError(403,'writes_disabled','Agent writes are disabled.');
  let body:unknown;
  try{body=await req.json();}catch{return apiError(400,'invalid_request','Invalid queue request');}
  if(!body||typeof body!=='object')return apiError(400,'invalid_request','Invalid queue request');
  try{await saveQueue(agent.DB,body);return json({ok:true});}
  catch(e){
   // A refusal is the agent's to read (400); a database fault is a 500 with a generic sentence, logged without its text reaching the agent.
   if(e instanceof QueueSaveError)return apiError(400,'refused',e.message);
   logFailure('/api/agent/queue','save',e);
   return apiError(500,'internal','Save failed.');
  }
 });
}

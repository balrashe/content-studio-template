import {env} from 'cloudflare:workers';
import {agentRoute,competitorsView,decodeView,hotView,ownView,queueView,readAgentHot,readOwnPosts,type AgentEnv} from '@/lib/agent-api';
import {logFailure} from '@/lib/api';
import {readAudit,readBrief} from '@/lib/agent-brief';
import {McpToolError,handleMcpPost,methodNotAllowed,type McpContext} from '@/lib/agent-mcp';
import {QueueSaveError,saveQueue} from '@/lib/queue-save';

const agent:AgentEnv=env;

/**
 * The remote MCP endpoint (Streamable HTTP, stateless). Each tool calls the same functions the REST routes under
 * /api/agent/* call, and nothing here requests another URL of this app.
 */
function context():McpContext{
 const db=agent.DB;
 return {
  writesEnabled:agent.AGENT_WRITE_ENABLED==='1',
  brief:(days,limit)=>readBrief(db,days,limit),
  audit:(days,scope)=>readAudit(db,days,scope),
  decode:days=>decodeView(db,days),
  // Same reader as /api/agent/hot, cut to the tool's own limit.
  hot:async limit=>{
   try{return hotView(await readAgentHot(db,new Date(),limit));}
   catch(e){logFailure('/api/agent/mcp','hot',e);throw new McpToolError('Hot now is unavailable.');}
  },
  own:async days=>ownView(await readOwnPosts(db,days),days),
  competitors:async()=>competitorsView(db),
  queue:async()=>queueView(db),
  addToQueue:async body=>{
   try{await saveQueue(db,body);}
   catch(e){throw e instanceof QueueSaveError?new McpToolError(e.message):e;}
  }
 };
}

export async function POST(req:Request){
 return agentRoute(req,'/api/agent/mcp',agent,()=>handleMcpPost(req,context()));
}

/** No stream and no session to open or close, so GET and DELETE are 405. Auth still runs first. */
export async function GET(req:Request){return agentRoute(req,'/api/agent/mcp',agent,async()=>methodNotAllowed());}
export async function DELETE(req:Request){return agentRoute(req,'/api/agent/mcp',agent,async()=>methodNotAllowed());}

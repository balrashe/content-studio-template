/**
 * A stateless remote MCP server over Streamable HTTP (JSON-RPC 2.0), served at /api/agent/mcp.
 *
 * Stateless on purpose: no sessions, no SSE stream, no server-initiated messages. Every POST is answered with one JSON
 * body (or 202 for notifications), which is all a Cloudflare Worker can do reliably and all the spec requires of a server
 * that only answers requests. GET returns 405 because there is no stream to open.
 *
 * Auth, rate limiting and logging are not here: the route wraps this in agentRoute() (lib/agent-api.ts), the same door every
 * /api/agent/* route uses. This module is pure over an injected McpContext, so tests run it with fakes and the route hands
 * it the very same functions the REST routes call. No tool makes an HTTP call to this app.
 */
import type {AuditScope} from './agent-brief.ts';
// One tool table for every agent client (this file, the stdio MCP and CLI, the Python SDK). A plain JSON import, so the Vinext build bundles it like config/sources.json.
import table from '../mcp/src/agent-tools.json';

export const SUPPORTED_PROTOCOLS=['2025-11-25','2025-06-18','2025-03-26'];
export const SERVER_INFO={name:'content-studio',title:'Content Studio',version:'1.0.0'};
const INSTRUCTIONS='Read-only content intelligence for one creator: their own posts, a competitor watchlist, outliers and remake candidates. Start with what_should_i_record_today. Null means unknown, never zero. Writes (add_to_film_list) are off unless the server enables them.';
const MAX_BODY=100_000;
const MAX_BATCH=10;
const CAPTION=280;

/** A failure whose message is safe to show the model. Anything else thrown inside a tool becomes a generic message. */
export class McpToolError extends Error{}

// `any` on purpose: the tool results are the agent API's own JSON, shaped by lib/agent-api.ts and only read key by key here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec=Record<string,any>;
export type McpContext={
 /** True only when AGENT_WRITE_ENABLED is exactly "1". Checked again here, on top of the route's own rules. */
 writesEnabled:boolean;
 brief(days:number,limit:number):Promise<Rec>;
 audit(days:number,scope:AuditScope):Promise<Rec>;
 decode(days:number):Promise<Rec>;
 /** The top `limit` stories and the lists beside them; the reader cuts before it builds anything the call would drop. */
 hot(limit:number):Promise<Rec>;
 own(days:number):Promise<Rec>;
 competitors():Promise<Rec>;
 queue():Promise<Rec>;
 /** Throws McpToolError with a safe message when your film-list rules refuse the row. */
 addToQueue(body:{post_id:string;status:string}):Promise<void>;
};

/* ----------------------------------------------------------------- argument schemas */

type Prop={type:'integer'|'string'|'boolean';description:string;enum?:(number|string)[];minimum?:number;maximum?:number;default?:number|string|boolean;maxLength?:number};
type Tool={
 name:string;title:string;description:string;props:Record<string,Prop>;required?:string[];readOnly:boolean;
 run(args:Rec,ctx:McpContext):Promise<{summary:string;data:unknown}>;
};
/** A table row. `send` and `shape` tell the stdio and Python clients how to apply a parameter; this server shapes its own output below. */
type TableTool={name:string;title:string;description:string;readOnly:boolean;required?:string[];params:Record<string,Prop&{send:string;fallback?:boolean}>};

/** The JSON Schema a client sees. Kept to a flat object of scalars so tools/list stays small and every client can read it. */
function inputSchema(t:Tool){
 return {type:'object',properties:t.props,...(t.required?.length?{required:t.required}:{}),additionalProperties:false};
}

/** Check args against a tool's props. Numeric strings are accepted for integers because models often send them. Returns the cleaned args or a message. */
function validate(t:Tool,raw:unknown):{ok:true;args:Rec}|{ok:false;error:string}{
 if(raw!==undefined&&(raw===null||typeof raw!=='object'||Array.isArray(raw)))return {ok:false,error:'arguments must be an object.'};
 const input=(raw??{}) as Rec,out:Rec={};
 for(const key of Object.keys(input))if(!(key in t.props))return {ok:false,error:`Unknown argument "${key}". Allowed: ${Object.keys(t.props).join(', ')||'none'}.`};
 for(const name of t.required??[])if(input[name]===undefined)return {ok:false,error:`Missing required argument "${name}".`};
 for(const [name,spec] of Object.entries(t.props)){
  let v=input[name];
  if(v===undefined){if(spec.default!==undefined)out[name]=spec.default;continue;}
  if(spec.type==='integer'){
   if(typeof v==='string'&&/^-?\d+$/.test(v.trim()))v=Number(v);
   if(typeof v!=='number'||!Number.isInteger(v))return {ok:false,error:`"${name}" must be an integer.`};
   if(spec.minimum!==undefined&&v<spec.minimum||spec.maximum!==undefined&&v>spec.maximum)return {ok:false,error:`"${name}" must be between ${spec.minimum} and ${spec.maximum}.`};
  }else if(spec.type==='boolean'){
   if(v==='true'||v==='false')v=v==='true';
   if(typeof v!=='boolean')return {ok:false,error:`"${name}" must be true or false.`};
  }else{
   if(typeof v!=='string'||!v.trim())return {ok:false,error:`"${name}" must be a non-empty string.`};
   v=v.trim();
   if(spec.maxLength&&v.length>spec.maxLength)return {ok:false,error:`"${name}" is too long (max ${spec.maxLength}).`};
  }
  if(spec.enum&&!spec.enum.includes(v))return {ok:false,error:`"${name}" must be one of: ${spec.enum.join(', ')}.`};
  out[name]=v;
 }
 return {ok:true,args:out};
}

/* ----------------------------------------------------------------- trimming for the model */

const clipText=(s:unknown,max=CAPTION)=>{if(typeof s!=='string')return null;const t=s.replace(/\s+/g,' ').trim();return t?(t.length>max?t.slice(0,max-1).trimEnd()+'…':t):null;};
const plural=(n:number,word:string)=>`${n} ${word}${n===1?'':'s'}`;
const arr=(v:unknown):Rec[]=>Array.isArray(v)?v as Rec[]:[];

/** The Decode view carries up to 500 videos with full transcripts; a model needs the ranking and the top few. */
function decodeCompact(d:Rec,limit:number,transcripts:boolean){
 return {
  now:d.now,days:d.days,summary:d.summary,formats:arr(d.formats).slice(0,10),
  videos:arr(d.videos).slice(0,limit).map(v=>({id:v.id,platform:v.platform,creator:v.creator,format:v.format,views:v.views,vs_creator_median:v.vs_creator_median,url:v.url,published_at:v.published_at,new_since_yesterday:v.new_since_yesterday,
   caption:clipText(v.caption),...(transcripts?{transcript:clipText(v.transcript,1200)}:{})})),
  outside:arr(d.outside).slice(0,Math.min(limit,8)).map(v=>({id:v.id,platform:v.platform,creator:v.creator,title:clipText(v.title,160),format:v.format,views:v.views,url:v.url,published_at:v.published_at,found_by:v.found_by})),
  weeks:arr(d.weeks).slice(0,2),videos_total:arr(d.videos).length
 };
}
function hotCompact(h:Rec,limit:number){
 return {
  now:h.now,
  items:arr(h.items).slice(0,limit).map(x=>({title:clipText(x.title,200),source:x.source,channel:x.channel,url:x.url,score:x.score,comments:x.comments,velocity:x.velocity,age_hours:x.age_hours,theme:x.theme,fit:x.fit,why:clipText(x.why,160)})),
  blowing:arr(h.blowing).slice(0,Math.min(limit,6)).map(x=>({creator:x.creator,platform:x.platform,url:x.url,hook:clipText(x.hook,160),views:x.views,age_hours:x.age_hours,times:x.times})),
  viral:arr(h.viral).slice(0,Math.min(limit,8)).map(x=>({platform:x.platform,creator:x.creator,title:clipText(x.title,160),url:x.url,views:x.views,age_hours:x.age_hours,fit:x.fit}))
 };
}
function ownCompact(o:Rec,limit:number){
 const posts=arr(o.posts);
 return {
  now:o.now,days:o.days,summary:o.summary,total_posts:posts.length,
  posts:posts.slice(0,limit).map(p=>({id:p.id,platform:p.platform,published_at:p.published_at,url:p.url,views:p.views,likes:p.likes,comments:p.comments,shares:p.shares,saves:p.saves,duration:p.duration,
   hook:clipText(p.hook,200),hook_source:p.hook_source,caption:clipText(p.caption),missing_reason:clipText(p.missing_reason,160)}))
 };
}
function queueCompact(q:Rec,status?:string){
 return arr(q.queue).filter(r=>!status||r.status===status).map(r=>({post_id:r.post_id,status:r.status,updated_at:r.updated_at,
  post:r.post?{creator:r.post.creator,platform:r.post.platform,url:r.post.url,views:r.post.views,vs_creator_median:r.post.vs_creator_median,hook:clipText(r.post.hook,200),caption:clipText(r.post.caption)}:null}));
}

/* ----------------------------------------------------------------- the tools */

/** Runners by tool name. Everything else about a tool (description, parameters, defaults, allowed values) comes from the shared table. */
const RUN:Record<string,Tool['run']>={
 what_should_i_record_today:async(a,c)=>{
  const d=await c.brief(a.days,a.limit),k=arr(d.keepers),twist=k.filter(x=>x.verdict==='twist').length;
  return {summary:`${plural(k.length,'keeper')} for the last ${d.days} days (${k.length-twist} keep, ${twist} twist), ${d.candidates} outlier candidate(s) judged, ${arr(d.pending).length} pending a transcript.`,data:d};
 },
 account_audit:async(a,c)=>{
  const d=await c.audit(a.days,a.scope),t=(d.own?.totals??d.competitors?.totals)as Rec|undefined;
  return {summary:`Audit of ${a.scope} over ${d.days} days${t?`: ${plural(t.posts,'post')}, median views ${t.median_views??'unknown'}`:''}.`,data:d};
 },
 decode:async(a,c)=>{
  const d=await c.decode(a.days),out=decodeCompact(d,a.limit,a.include_transcripts),w=d.summary?.winning_format;
  return {summary:`${out.videos_total} watchlist videos in ${d.days} days, showing ${out.videos.length}${w?`; winning format: ${w.label} (${w.multiple===null?'unranked':w.multiple.toFixed(1)+'x'})`:''}.`,data:out};
 },
 hot_now:async(a,c)=>{
  const h=hotCompact(await c.hot(a.limit),a.limit);
  return {summary:`${plural(h.items.length,'story')}, ${h.blowing.length} competitor post(s) blowing up, ${h.viral.length} viral video(s).`,data:h};
 },
 own_posts:async(a,c)=>{
  const o=ownCompact(await c.own(a.days),a.limit);
  return {summary:`${o.total_posts} of your posts in the last ${a.days} days, showing ${o.posts.length}.`,data:o};
 },
 competitors:async(a,c)=>{
  const d=await c.competitors();
  return {summary:`${d.watchlist?.creators??0} creators on ${d.watchlist?.accounts??0} accounts, watchlist median views ${d.watchlist?.median_views??'unknown'}.`,
   data:{watchlist:d.watchlist,creators:d.creators,...(a.include_accounts?{accounts:d.accounts}:{})}};
 },
 film_list:async(a,c)=>{
  const rows=queueCompact(await c.queue(),a.status);
  return {summary:`${plural(rows.length,'row')} on the film list${a.status?` with status ${a.status}`:''}.`,data:{queue:rows}};
 },
 add_to_film_list:async(a,c)=>{
  if(!c.writesEnabled)throw new McpToolError('Writes are off on this server (AGENT_WRITE_ENABLED is not 1). Nothing was changed. Ask the owner to save it in the dashboard.');
  await c.addToQueue({post_id:a.post_id,status:a.status});
  return {summary:`Saved ${a.post_id} to the film list as ${a.status}.`,data:{ok:true,post_id:a.post_id,status:a.status}};
 }
};

/** The tools as served: the shared table's definitions, each joined to its runner. A table row with no runner is a build-time mistake, so it throws on load. */
export const TOOLS:Tool[]=(table.tools as unknown as TableTool[]).map(t=>{
 const run=RUN[t.name];if(!run)throw new Error(`agent-tools.json lists ${t.name} but lib/agent-mcp.ts has no runner for it.`);
 return {name:t.name,title:t.title,description:t.description,readOnly:t.readOnly,required:t.required,props:Object.fromEntries(Object.entries(t.params).map(([k,{send:_send,fallback:_fallback,...spec}])=>[k,spec])) as Record<string,Prop>,run};
});

const toolList=()=>TOOLS.map(t=>({
 name:t.name,title:t.title,description:t.description,inputSchema:inputSchema(t),
 annotations:{title:t.title,readOnlyHint:t.readOnly,destructiveHint:false,idempotentHint:true,openWorldHint:false}
}));

/* ----------------------------------------------------------------- JSON-RPC */

export const RPC={parse:-32700,invalid:-32600,method:-32601,params:-32602,internal:-32603};
type Id=string|number|null;
const fail=(id:Id,code:number,message:string)=>({jsonrpc:'2.0' as const,id,error:{code,message}});
const ok=(id:Id,result:unknown)=>({jsonrpc:'2.0' as const,id,result});
const isId=(v:unknown):v is string|number=>typeof v==='string'||(typeof v==='number'&&Number.isFinite(v));
const toolResult=(text:string,isError=false)=>({content:[{type:'text',text}],...(isError?{isError:true}:{})});

async function callTool(params:Rec,ctx:McpContext){
 const tool=typeof params.name==='string'?TOOLS.find(t=>t.name===params.name):undefined;
 if(!tool)return {error:`Unknown tool "${typeof params.name==='string'?params.name.slice(0,80):''}".`};
 const checked=validate(tool,params.arguments);
 if(!checked.ok)return {result:toolResult(`Invalid arguments for ${tool.name}: ${checked.error}`,true)};
 try{
  const {summary,data}=await tool.run(checked.args,ctx);
  return {result:toolResult(`${summary}\n${JSON.stringify(data)}`)};
 }catch(e){
  // Only a McpToolError carries text meant for the model; anything else may hold SQL or upstream detail.
  return {result:toolResult(e instanceof McpToolError?e.message:`${tool.name} failed. Try again later.`,true)};
 }
}

/** One JSON-RPC message in, one response object out, or null when none is owed (notification or client response). */
export async function dispatch(msg:unknown,ctx:McpContext):Promise<Rec|null>{
 if(!msg||typeof msg!=='object'||Array.isArray(msg))return fail(null,RPC.invalid,'Invalid request.');
 const m=msg as Rec;
 if(m.jsonrpc!=='2.0')return fail(isId(m.id)?m.id:null,RPC.invalid,'jsonrpc must be "2.0".');
 const hasId=m.id!==undefined&&m.id!==null;
 // A message with an id and a result or error is the client answering a server request. This server sends none.
 if(typeof m.method!=='string')return hasId&&('result' in m||'error' in m)?null:fail(isId(m.id)?m.id:null,RPC.invalid,'method is required.');
 if(!hasId||!isId(m.id))return null; // notification: notifications/initialized, notifications/cancelled and the rest are accepted and ignored
 const id=m.id,params=(m.params&&typeof m.params==='object'&&!Array.isArray(m.params)?m.params:{}) as Rec;
 switch(m.method){
  case 'initialize':{
   if(typeof params.protocolVersion!=='string')return fail(id,RPC.params,'protocolVersion is required.');
   const version=SUPPORTED_PROTOCOLS.includes(params.protocolVersion)?params.protocolVersion:SUPPORTED_PROTOCOLS[0];
   return ok(id,{protocolVersion:version,capabilities:{tools:{listChanged:false}},serverInfo:SERVER_INFO,instructions:INSTRUCTIONS});
  }
  case 'ping':return ok(id,{});
  case 'tools/list':return ok(id,{tools:toolList()});
  case 'tools/call':{
   if(typeof params.name!=='string')return fail(id,RPC.params,'params.name is required.');
   const r=await callTool(params,ctx);
   return 'error' in r?fail(id,RPC.params,r.error!):ok(id,r.result);
  }
  default:return fail(id,RPC.method,`Method not found: ${m.method.slice(0,80)}.`);
 }
}

const noStore={'Cache-Control':'no-store'};
const rpcJson=(body:unknown,status=200)=>Response.json(body,{status,headers:noStore});

/**
 * The POST handler: parse, dispatch (single message or batch), and answer. Returns 202 with no body when every message was
 * a notification, as the Streamable HTTP transport requires. A body that is not JSON is a 400 with a JSON-RPC parse error.
 */
export async function handleMcpPost(req:Request,ctx:McpContext):Promise<Response>{
 const length=Number(req.headers.get('content-length')??0);
 if(length>MAX_BODY)return rpcJson(fail(null,RPC.invalid,'Request body too large.'),413);
 const text=await req.text();
 if(text.length>MAX_BODY)return rpcJson(fail(null,RPC.invalid,'Request body too large.'),413);
 let body:unknown;
 try{body=JSON.parse(text);}catch{return rpcJson(fail(null,RPC.parse,'Parse error.'),400);}
 if(Array.isArray(body)){
  if(!body.length)return rpcJson(fail(null,RPC.invalid,'Empty batch.'),400);
  if(body.length>MAX_BATCH)return rpcJson(fail(null,RPC.invalid,`Batch too large (max ${MAX_BATCH}).`),400);
  const out=(await Promise.all(body.map(m=>dispatch(m,ctx)))).filter((r):r is Rec=>r!==null);
  return out.length?rpcJson(out):new Response(null,{status:202,headers:noStore});
 }
 const res=await dispatch(body,ctx);
 if(res===null)return new Response(null,{status:202,headers:noStore});
 return rpcJson(res,res.error&&res.id===null?400:200);
}

/** GET and DELETE: this server opens no stream and keeps no session, so both are 405 with the one method it does allow. */
export const methodNotAllowed=()=>Response.json({error:'Use POST with a JSON-RPC 2.0 body.'},{status:405,headers:{Allow:'POST','Cache-Control':'no-store'}});

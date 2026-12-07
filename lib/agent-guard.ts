/** Dependency-free pieces of the agent API, kept apart from lib/agent-api.ts so node tests can import them directly. */
export type RateLimitedEnv={AGENT_CLIENT_ID?:string;AGENT_RL?:{limit(opts:{key:string}):Promise<{success:boolean}>}};

/**
 * Per-client rate limit that fails closed. An unlimited machine door is worse than a briefly unavailable one, so a
 * missing AGENT_RL binding (misconfigured deploy) or a limiter error returns 503 instead of letting the request through.
 * The log line carries the route only: no key, client id or error text. Returns null when the request may proceed.
 */
export async function rateLimit(env:RateLimitedEnv,route:string):Promise<Response|null>{
 const unavailable=(why:string)=>{console.log(`agent ${route} rate limiter ${why} ${new Date().toISOString()}`);return Response.json({error:'Rate limiter unavailable.',code:'rate_limiter_unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});};
 const limiter=env.AGENT_RL,clientId=env.AGENT_CLIENT_ID;
 if(!limiter||!clientId)return unavailable('binding missing');
 let allowed:boolean;
 try{allowed=(await limiter.limit({key:clientId})).success;}catch{return unavailable('error');}
 return allowed?null:Response.json({error:'Rate limit exceeded. Try again in a minute.',code:'rate_limited'},{status:429,headers:{'Retry-After':'60','Cache-Control':'no-store'}});
}

/**
 * The agent view of Hot now: trending content only. The owner payload also carries run health, YouTube quota and key
 * state, Jev token counts and config; none of that is an agent's business, so each field is picked rather than omitted.
 */
const rec=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const pick=(o:unknown,keys:string[])=>{const r=rec(o);return Object.fromEntries(keys.filter(k=>k in r).map(k=>[k,r[k]]));};
const list=(v:unknown)=>Array.isArray(v)?v:[];
export function hotView(body:unknown){
 const b=rec(body);
 return {
  now:typeof b.now==='string'?b.now:new Date().toISOString(),
  items:list(b.items).map(x=>({...pick(x,['id','source','channel','title','url','discussion_url','publisher','snippet','published_at','score','comments','velocity','age_hours','theme','heat','fit','why']),shown:rec(x).shown===true})),
  blowing:list(b.blowing).map(x=>pick(x,['id','creator','platform','url','hook','views','age_hours','pace','usual','times'])),
  viral:list(b.viral).map(x=>pick(x,['id','kind','platform','creator','title','url','views','published_at','age_hours','per_hour','fit','theme'])),
  error:null
 };
}


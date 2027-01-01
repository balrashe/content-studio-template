import {AsyncLocalStorage} from 'node:async_hooks';
import {createRemoteJWKSet,jwtVerify} from 'jose';

export type AuthEnv={APP_ENV?:string;ACCESS_TEAM_DOMAIN?:string;ACCESS_AUD?:string;OWNER_EMAIL?:string;INGEST_TOKEN?:string;AGENT_API_KEY?:string;AGENT_ACCESS_AUD?:string;AGENT_CLIENT_ID?:string;AGENT_WRITE_ENABLED?:string};
// Cloudflare's generated worker-configuration.d.ts declares this global namespace; merging AuthEnv into it is only possible this way.
// eslint-disable-next-line @typescript-eslint/no-namespace, @typescript-eslint/no-empty-object-type
declare global {namespace Cloudflare {interface Env extends AuthEnv {}}}
// Free paths only. /api/transcribe and /api/scrape start paid actors, so they stay owner-only: a bearer token must never spend.
const machinePaths=new Set(['/api/import','/api/sync']);
const agentRoot='/api/agent';
const keySets=new Map<string,ReturnType<typeof createRemoteJWKSet>>();

async function tokenMatches(actual:string,expected:string){
 const encode=new TextEncoder();
 const [a,b]=await Promise.all([actual,expected].map(v=>crypto.subtle.digest('SHA-256',encode.encode(v))));
 const left=new Uint8Array(a),right=new Uint8Array(b);
 let difference=0;for(let i=0;i<left.length;i++)difference|=left[i]^right[i];
 return difference===0;
}

/**
 * The path as a router could see it: percent-decoded (repeatedly, so %2561 cannot hide an 'a'), backslashes as slashes,
 * dot segments resolved, repeated slashes collapsed, lowercased, no trailing slash. Null when it cannot be decoded, which
 * callers must treat as hostile. Used only to pick the door; the owner logic still reads the raw pathname.
 */
function normalizedPath(pathname:string):string|null{
 let p=pathname;
 try{for(let i=0;i<4&&/%/.test(p);i++)p=decodeURIComponent(p);}catch{return null;}
 if(/%/.test(p))return null;
 const out:string[]=[];
 for(const seg of p.replace(/\\/g,'/').toLowerCase().split('/')){
  if(!seg||seg==='.')continue;
  if(seg==='..'){out.pop();continue;}
  out.push(seg);
 }
 return '/'+out.join('/');
}

/**
 * Verify once per request. The Worker entry verifies, then runs the app inside this context holding the exact inputs the
 * decision was made on; a route's own authorize() call is answered from it only when its request carries the same inputs.
 * The context lives in this isolate's memory, so no header or body a client sends can create or alter it, and a route
 * reached any other way (a test, a future entry point, a request object rebuilt with other credentials) finds no match
 * and runs the full check itself. `checks` counts the full verifications made for the request, for the log line.
 */
type Verified={key:string;checks:number};
const verified=new AsyncLocalStorage<Verified>();

/**
 * Everything authorize() reads from the request, and nothing else, so equal keys mean equal decisions. The agent door
 * reads only the normalized path and its two credentials; every other door reads the method, the full URL (path, host,
 * origin) and the token, bearer and Origin headers. Null when the path cannot be decoded: never memoised.
 */
function decisionKey(req:Request):string|null{
 const path=normalizedPath(new URL(req.url).pathname);
 if(path===null)return null;
 const h=(name:string)=>req.headers.get(name);
 if(path===agentRoot||path.startsWith(agentRoot+'/'))return JSON.stringify(['agent',path,h('cf-access-jwt-assertion'),h('x-studio-agent-key')]);
 return JSON.stringify(['owner',req.method,req.url,h('cf-access-jwt-assertion'),h('authorization'),h('origin')]);
}

/** Origin is a CSRF check after identity verification, never proof of identity. */
export async function authorize(req:Request,env:AuthEnv):Promise<Response|null>{
 const ctx=verified.getStore();
 if(ctx&&ctx.key===decisionKey(req))return null;
 if(ctx)ctx.checks++;
 return verify(req,env);
}

/**
 * The Worker entry's door: verify the request, then run the app with the verified decision in scope so routes do not
 * verify again. A refusal is returned as is and the app never runs.
 */
export async function authorizeOnce(req:Request,env:AuthEnv,next:()=>Promise<Response>):Promise<Response>{
 const denied=await verify(req,env);
 if(denied)return denied;
 const key=decisionKey(req);
 return key===null?next():verified.run({key,checks:1},next);
}

/** Full verifications made for the current request so far (1 when the Worker's check was reused), null outside the Worker. */
export const authChecks=()=>verified.getStore()?.checks??null;

async function verify(req:Request,env:AuthEnv):Promise<Response|null>{
 const url=new URL(req.url);
 const mutating=!['GET','HEAD','OPTIONS'].includes(req.method);
 // `code` is the stable machine-readable half of the error body every route returns (lib/api.ts).
 const denied=(status:number,error:string)=>Response.json({error,code:codeFor(status,error)},{status,headers:{'Cache-Control':'no-store'}});
 // Machine access for outside agents is its own door: only /api/agent/*, never the owner or ingest logic below, and no
 // local-dev bypass. Two independent secrets are required (an Access service-token JWT for one named client, plus an
 // app-level key) so that leaking either alone grants nothing. Same-origin is skipped: these are not browser calls.
 // The door is chosen on the normalized path, so encoded, upper-case or doubled-slash forms of /api/agent can never fall
 // through to the owner logic (an owner JWT or the dev bypass must never admit any form of it).
 const path=normalizedPath(url.pathname);
 if(path===null)return denied(400,'Invalid request path.');
 const agentDoor=path===agentRoot||path.startsWith(agentRoot+'/');
 if(!agentDoor&&path.startsWith(agentRoot))return denied(403,'Not allowed.');
 if(agentDoor){
  const {ACCESS_TEAM_DOMAIN:domain,AGENT_ACCESS_AUD:audience,AGENT_CLIENT_ID:clientId,AGENT_API_KEY:apiKey}=env;
  if(!domain||!audience||!clientId||!apiKey||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/?$/i.test(domain))return denied(503,'Agent access is not configured.');
  const token=req.headers.get('cf-access-jwt-assertion');
  if(!token)return denied(401,'Agent credentials required.');
  try{
   const issuer=domain.replace(/\/$/,'');
   let keys=keySets.get(issuer);
   if(!keys){keys=createRemoteJWKSet(new URL(issuer+'/cdn-cgi/access/certs'));keySets.set(issuer,keys);}
   // Service-token JWTs carry common_name (the client id) and no email, so an owner JWT can never satisfy this.
   const {payload}=await jwtVerify(token,keys,{issuer,audience,algorithms:['RS256'],requiredClaims:['exp','iat','sub']});
   if(typeof payload.common_name!=='string'||!await tokenMatches(payload.common_name,clientId))return denied(403,'Agent client not allowed.');
  }catch{return denied(401,'Invalid or expired agent identity.');}
  const key=req.headers.get('x-studio-agent-key');
  if(!key||!await tokenMatches(key,apiKey))return denied(401,'Agent key required.');
  return null;
 }
 if(env.INGEST_TOKEN&&req.method==='POST'&&machinePaths.has(url.pathname)){
  const bearer=req.headers.get('authorization');
  if(bearer&&await tokenMatches(bearer,`Bearer ${env.INGEST_TOKEN}`))return null;
 }
 // A script that sent a bearer token and got here has the wrong one, or the server has none: say which setting it is.
 if(req.method==='POST'&&machinePaths.has(url.pathname)&&/^bearer\b/i.test(req.headers.get('authorization')??''))
  return denied(401,env.INGEST_TOKEN?'INGEST_TOKEN does not match. Send the value of INGEST_TOKEN from .dev.vars (local) or the Worker secret (deployed).':'INGEST_TOKEN is blank on the server. Set it in .dev.vars (local) or as a Worker secret (deployed), then restart.');
 // Explicit development mode and a loopback host are both required. Production never trusts localhost alone.
 const local=env.APP_ENV==='development'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 if(!local){
  const {ACCESS_TEAM_DOMAIN:domain,ACCESS_AUD:audience,OWNER_EMAIL:owner}=env;
  if(!domain||!audience||!owner||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/?$/i.test(domain))return denied(503,'Private access is not configured.');
  const token=req.headers.get('cf-access-jwt-assertion');
  if(!token)return denied(401,'Owner sign-in required.');
  try{
   const issuer=domain.replace(/\/$/,'');
   let keys=keySets.get(issuer);
   if(!keys){keys=createRemoteJWKSet(new URL(issuer+'/cdn-cgi/access/certs'));keySets.set(issuer,keys);}
   const {payload}=await jwtVerify(token,keys,{issuer,audience,algorithms:['RS256'],requiredClaims:['exp','iat','sub','email']});
   if(typeof payload.email!=='string'||payload.email.toLowerCase()!==owner.toLowerCase())return denied(403,'Owner access required.');
  }catch{return denied(401,'Invalid or expired owner identity.');}
 }
 if(mutating&&req.headers.get('origin')!==url.origin)return denied(403,'Same-origin request required.');
 return null;
}

function codeFor(status:number,error:string):string{
 if(status===503)return 'not_configured';
 if(status===400)return 'bad_path';
 if(status===401)return 'unauthorized';
 return /Same-origin/.test(error)?'cross_origin':'forbidden';
}

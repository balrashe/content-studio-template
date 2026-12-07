/**
 * The owner API's shared surface: one error body, one log line per request, and one place an unexpected throw becomes a
 * generic 500. Every error body is `{error, code}` plus whatever route-specific fields its callers already read: `error`
 * is the sentence the page shows, `code` is stable for code to branch on. The log line goes to `wrangler tail`; it carries
 * the route, method, outcome, status, duration and, for a failure, the error's class and a scrubbed message. It never
 * carries a request body, a header, a token, an email, a transcript or a caption, because it is built only from those
 * fields and never from the request.
 */
import {authChecks} from './auth';

type Fields=Record<string,unknown>;
const NO_STORE={'Cache-Control':'no-store'};

/** A refusal or failure the caller is meant to read. Fields in `extra` come first so they can never replace `error` or `code`. */
export function apiError(status:number,code:string,error:string,extra?:Fields,headers?:HeadersInit):Response{
 const h=new Headers(NO_STORE);if(headers)new Headers(headers).forEach((v,k)=>h.set(k,v));
 return Response.json({...extra,error,code},{status,headers:h});
}

/**
 * The last word on a response's shape, applied by the Worker to everything the app answered. Under /api/ a client reads
 * {error, code}: an unknown path used to answer 404 with the 21 KB app page and a method a route does not export 405 with an
 * empty body, so both become the JSON error. A page address so badly encoded the door refuses it (400 bad_path) is a person
 * at a browser, so it gets a short not-found page instead of raw JSON.
 */
export async function finalShape(req:Request,res:Response):Promise<Response>{
 const path=new URL(req.url).pathname,json=/application\/json/i.test(res.headers.get('content-type')??'');
 if(path.toLowerCase().startsWith('/api/')){
  if(res.status===404&&!json)return apiError(404,'not_found','There is no API route at this address.');
  if(res.status===405&&!json)return apiError(405,'method_not_allowed',`This API route does not accept ${req.method}.`,undefined,res.headers.get('allow')?{Allow:res.headers.get('allow')!}:undefined);
  return res;
 }
 if(res.status===400&&json){
  const body=await res.clone().json().catch(()=>null) as {code?:string}|null;
  if(body?.code==='bad_path')return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found | Content Studio</title></head><body style="font-family:system-ui,sans-serif;margin:48px 16px;color:#222;background:#faf8f3"><h1 style="font-size:20px">Page not found</h1><p>That address is not a page here.</p><p><a href="/">Go to Overview</a></p></body></html>',{status:404,headers:{'Content-Type':'text/html; charset=utf-8'}});
 }
 return res;
}

/** A success body, never cached. */
export const apiOk=(body:unknown,status=200,headers?:HeadersInit)=>{const h=new Headers(NO_STORE);if(headers)new Headers(headers).forEach((v,k)=>h.set(k,v));return Response.json(body,{status,headers:h});};

/**
 * A large read the browser may keep but must check on every use: `no-cache` stores the body and revalidates it each time,
 * so nothing is ever shown without the server confirming it is current. The tag is a hash of the exact bytes, so any change
 * in the answer is a new tag; an unchanged answer is a 304 with no body, which saves the transfer (the work to build the
 * answer is still done, since only building it proves it is unchanged). A proxy that compresses marks the tag weak (W/),
 * which is still the same bytes to us.
 */
export async function revalidated(req:Request,body:unknown):Promise<Response>{
 const text=JSON.stringify(body),digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)));
 const etag='"'+Array.from(digest.subarray(0,16),b=>b.toString(16).padStart(2,'0')).join('')+'"';
 const headers={'Cache-Control':'private, no-cache',ETag:etag};
 const asked=(req.headers.get('if-none-match')??'').split(',').map(t=>t.trim().replace(/^W\//,''));
 if(asked.includes(etag)||asked.includes('*'))return new Response(null,{status:304,headers});
 return new Response(text,{headers:{...headers,'Content-Type':'application/json'}});
}

/** A deliberate, user-facing refusal. Thrown inside serve(), it becomes apiError() with its own message. */
export class ApiError extends Error{
 readonly status:number;readonly code:string;readonly extra?:Fields;
 // Plain fields rather than parameter properties, so node's type stripping can load this file (lib/agent-api.ts uses it).
 constructor(status:number,code:string,message:string,extra?:Fields){super(message);this.name='ApiError';this.status=status;this.code=code;this.extra=extra;}
}

/**
 * A number from a short allow-list in the query string, e.g. `?days=`. Absent is the default; anything else that is not on
 * the list is a 400 in the one error shape, never silently replaced by the default (`days=abc` used to answer 30 days).
 */
export function choiceParam(req:Request,name:string,allowed:readonly number[],fallback:number):number{
 const raw=new URL(req.url).searchParams.get(name);
 if(raw===null)return fallback;
 const n=Number(raw);
 if(!raw.trim()||!allowed.includes(n))throw new ApiError(400,'invalid_request',`${name} must be one of ${allowed.join(', ')}.`);
 return n;
}

/** The request body as JSON, or a 400 the caller can read. A route never echoes the parser's own message. */
export async function readJson(req:Request):Promise<unknown>{
 try{return await req.json();}catch{throw new ApiError(400,'invalid_json','The request body is not valid JSON.');}
}

/** Zod-style issues as the one sentence the pages already show. */
export const issuesText=(issues:{path:(string|number)[];message:string}[])=>issues.map(x=>x.path.join('.')+': '+x.message).join('\n');

/** Messages that reach the browser only when a route opts in: Apify's own refusals (bad key, missing task) the owner must act on. */
export const APIFY_MESSAGE=/^(Apify |Missing APIFY_TOKEN)/;
/** For serve()'s `expose`: a missing key is configuration (503), any other Apify refusal is upstream (502). */
export const apifyExposed=(e:Error)=>e.message.startsWith('Missing APIFY_TOKEN')?{status:503,code:'not_configured'}:APIFY_MESSAGE.test(e.message)?{status:502,code:'upstream'}:null;

/** A missing table or column means the migrations were not applied; anything else is a real fault. The one such rule. */
export const isMissingSchema=(e:unknown)=>/no such (table|column)/i.test(e instanceof Error?e.message:String(e));

const GENERIC='The request failed. The server log has the details.';

/**
 * Strip what must never reach a log even if an upstream library put it in an error message: bearer and query tokens,
 * JWT-shaped strings and email addresses. Then cap the length so one line stays one line.
 */
export function scrub(text:string):string{
 return text
  .replace(/Bearer\s+\S+/gi,'Bearer [redacted]')
  .replace(/([?&](?:token|key|api_key|apikey|access_token)=)[^&\s]+/gi,'$1[redacted]')
  .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g,'[jwt]')
  .replace(/[^\s@<>()"']+@[^\s@<>()"']+\.[a-z]{2,}/gi,'[email]')
  .replace(/\s+/g,' ').slice(0,300);
}

/**
 * The sentence a background job stores where the dashboard will show it (sources.last_error). Apify's own refusals are
 * your to act on (a dead key, a missing task) and keep their scrubbed wording; anything else, such as D1 or
 * network text, becomes one plain sentence that points at the log.
 */
export function storedError(e:unknown):string{
 const message=e instanceof Error?e.message:'';
 return APIFY_MESSAGE.test(message)?scrub(message):'The scheduled sync failed. The Worker log (wrangler tail) has the details; the next hourly run will try again.';
}

export type LogEntry={route:string;method:string;status:number;ms:number;outcome:'ok'|'refused'|'error';code?:string;error_class?:string;error?:string}&Fields;

/** One JSON line per request. Failures go to stderr so `wrangler tail --status error` style filters keep them. */
export function log(entry:LogEntry):void{
 const line=JSON.stringify({at:'api',...entry});
 if(entry.status>=500)console.error(line);else console.log(line);
}

/** Describe a caught value for the log: its class and scrubbed message. */
export const errorFields=(e:unknown)=>({error_class:e instanceof Error?e.name||e.constructor.name:typeof e,error:scrub(e instanceof Error?e.message:String(e))});

export type ServeOptions={
 /** The sentence for a missing table or column (503). Without it a missing table is a generic 500 like any other fault. */
 missing?:string;
 /** Route-specific fields every failure body keeps, so a caller that reads them (posts:[], ran:false, ...) still can. */
 extra?:Fields|(()=>Fields);
 /** Replace the generic 500 sentence, for routes whose page shows a step or request id. Must not include the error text. */
 message?:()=>string;
 /** Headers every failure carries (transcribe's x-request-id). */
 headers?:()=>HeadersInit;
 /** Opt a thrown lib error in as user-facing: return its status and code, or null to keep it generic. */
 expose?:(e:Error)=>{status:number;code:string}|null;
 /** Per-request facts for the log line, read when the request ends: identifiers and step names only, never content. */
 notes?:()=>Record<string,string|number|boolean|null>;
};

/**
 * Run one route handler: time it, turn a throw into a JSON error, and log one line. The handler still calls authorize()
 * itself as its first statement, so the check stays visible in every route file; this wrapper only adds the log and the
 * catch. A thrown ApiError or an exposed lib error keeps its message; anything else is logged in full here and answered
 * with the generic sentence, so no SQL, stack or upstream text reaches the browser.
 */
export async function serve(route:string,req:Request,handler:()=>Promise<Response>,options:ServeOptions={}):Promise<Response>{
 const started=Date.now();
 let res:Response,failure:Fields={};
 try{res=await handler();}
 catch(e){
  failure=errorFields(e);
  const extra=typeof options.extra==='function'?options.extra():options.extra,headers=options.headers?.();
  const exposed=e instanceof ApiError?{status:e.status,code:e.code}:e instanceof Error?options.expose?.(e)??null:null;
  if(exposed)res=apiError(exposed.status,exposed.code,(e as Error).message,{...extra,...(e instanceof ApiError?e.extra:{})},headers);
  else if(options.missing&&isMissingSchema(e))res=apiError(503,'db_missing',options.missing,extra,headers);
  else res=apiError(500,'internal',options.message?.()??GENERIC,extra,headers);
 }
 // A route's own refusal still names its code in the log; error bodies are small, and a non-JSON one simply has none.
 if(res.status>=400&&!failure.code)failure.code=await res.clone().json().then(b=>{const c=(b as {code?:unknown}|null)?.code;return typeof c==='string'?c:undefined;},()=>undefined);
 const checks=authChecks();
 log({route,method:req.method,status:res.status,ms:Date.now()-started,outcome:res.status>=500?'error':res.status>=400?'refused':'ok',...(checks===null?{}:{auth_checks:checks}),...options.notes?.(),...failure});
 return res;
}

/**
 * A swallowed failure that must still leave a trace: a best-effort read that falls back to empty or unknown. Logged as a
 * warning line with the route and what was skipped, then the fallback is returned.
 */
export function fallback<T>(route:string,what:string,value:T){
 return (e:unknown):T=>{console.warn(JSON.stringify({at:'api',route,outcome:'fallback',what,...errorFields(e)}));return value;};
}

/** A failure a route answers itself (not by throwing to serve()): logged as one error line with its class and scrubbed message. */
export function logFailure(route:string,what:string,e:unknown):void{
 console.error(JSON.stringify({at:'api',route,outcome:'error',what,...errorFields(e)}));
}

/**
 * The browser's half of lib/api.ts. Every owner route answers a failure as `{error, code}`: `error` is the sentence to
 * show, `code` is stable to branch on. readApi throws that sentence as an ApiFailure carrying the code, and
 * failureText adds the one next step the owner can take for the codes that have one. No page matches on error wording.
 */
export class ApiFailure extends Error{
 readonly code:string|null;readonly status:number;
 // Plain fields, not parameter properties, so node's type stripping can load this file in the tests.
 constructor(message:string,code:string|null,status:number){super(message);this.name='ApiFailure';this.code=code;this.status=status;}
}

/** The next step for a failure the owner can fix themselves. Codes without one show the server's sentence alone. */
export const NEXT_STEP:Record<string,string>={
 db_missing:'The database is missing a table: run npm run db:init locally, or apply the migrations to the remote database.',
 not_configured:'A connected service is not set up here. Settings & sources lists each service and the setting it needs.',
 unauthorized:'Your sign-in has expired. Reload the page to sign in again.',
 forbidden:'This request was refused. Reload the page; if it keeps happening, sign in again.',
 cross_origin:'This request came from another site and was refused. Reload the page from the dashboard itself.',
 rate_limited:'Too many requests in a minute. Wait a minute and try again.',
};

/** The sentence to show for any thrown value: the server's own sentence, then the next step when there is one. */
export function failureText(e:unknown,fallback='Something went wrong.'):string{
 const text=e instanceof Error&&e.message?e.message:fallback;
 const step=e instanceof ApiFailure&&e.code?NEXT_STEP[e.code]:undefined;
 return step&&!text.includes(step)?`${text} ${step}`:text;
}

/**
 * The body of an owner API response, or an ApiFailure. A body that is not JSON (a platform error page, an expired
 * Access sign-in redirect) becomes a sentence with the status, never a parser error. Routes that refuse with HTTP 200
 * and a `reason` (transcribe, lookup) are not read through this: their refusal is an answer, not a failure.
 */
export async function readApi<T>(response:Response,what='The request'):Promise<T>{
 const text=await response.text().catch(()=>'');
 let body:unknown=null;try{body=text?JSON.parse(text):null;}catch{body=null;}
 const b=body as {error?:unknown;code?:unknown}|null;
 const error=typeof b?.error==='string'&&b.error?b.error:null,code=typeof b?.code==='string'?b.code:null;
 if(!response.ok||error){
  const sentence=error??(response.status===401||response.status===403?`${what} was refused (HTTP ${response.status}).`:body===null?`${what} failed: the server answered HTTP ${response.status} with nothing this page could read.`:`${what} failed (HTTP ${response.status}).`);
  throw new ApiFailure(sentence,code??(response.status===401?'unauthorized':null),response.status);
 }
 if(body===null)throw new ApiFailure(`${what} returned nothing this page could read.`,null,response.status);
 return body as T;
}

/** fetch plus readApi. A request that never reached the server says so, since nothing on the server can have run. */
export async function api<T>(path:string,init?:RequestInit&{json?:unknown},what?:string):Promise<T>{
 const {json,...rest}=init??{};
 const options:RequestInit=json===undefined?rest:{...rest,headers:{'Content-Type':'application/json',...rest.headers},body:JSON.stringify(json)};
 let response:Response;
 try{response=await fetch(path,options);}
 catch(e){if(e instanceof DOMException&&e.name==='AbortError')throw e;throw new ApiFailure('The request did not reach the server. Check the connection and reload the page.',null,0);}
 return readApi<T>(response,what);
}

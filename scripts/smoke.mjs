// Post-deploy smoke check. `node scripts/smoke.mjs https://your-worker.example` (or SMOKE_URL=...).
//
// Read-only and free: plain GETs with no credentials, no cookies and no body. It never calls a scheduled handler, a sync, an
// import or anything that starts an actor, so it cannot spend. Behind Cloudflare Access an unsigned request is redirected to
// the team's sign-in page, which is the expected answer from the live site; the check is that the Worker is up and answers
// every page with something other than a server error, not that the dashboard's data is right.
//
// Exit 0: `/` answered 200, or redirected to Cloudflare Access, and no path answered 5xx. Exit 1 otherwise. Exit 2: bad usage.
import {pathToFileURL} from 'node:url';

/** The workspace pages, the favicon, an owner API a signed-out caller is refused, and an address that must be a 404 and not an error. */
export const PATHS=['/','/posts','/hot','/competitors','/leaderboard','/wins','/decode','/formats','/underperformers','/ideas','/ugc','/trials','/sources','/favicon.svg','/api/data','/smoke-check-no-such-page'];
const REDIRECTS=new Set([301,302,303,307,308]);
const TIMEOUT_MS=15_000;

/** Whether a redirect from `/` is Cloudflare Access's sign-in page. */
export const isAccessRedirect=(status,location)=>REDIRECTS.has(status)&&/cloudflareaccess\.com/i.test(location??'');

/** One GET, never following a redirect, so the redirect itself is what is judged. Resolves to a row; never throws. */
export async function probe(base,path,fetchImpl=fetch){
 const url=new URL(path,base);
 try{
  const response=await fetchImpl(url,{method:'GET',redirect:'manual',headers:{Accept:'text/html,application/json'},signal:AbortSignal.timeout(TIMEOUT_MS)});
  await response.arrayBuffer().catch(()=>{});
  return {path,status:response.status,location:response.headers.get('location'),error:null};
 }catch(e){return {path,status:null,location:null,error:e instanceof Error?e.message:String(e)};}
}

/** The rows and the verdict for one base address. */
export async function smoke(base,fetchImpl=fetch,paths=PATHS){
 const rows=[];
 for(const path of paths)rows.push(await probe(base,path,fetchImpl));
 const problems=[];
 for(const r of rows){
  if(r.error)problems.push(`${r.path}: no answer (${r.error})`);
  else if(r.status>=500)problems.push(`${r.path}: HTTP ${r.status}`);
 }
 const home=rows.find(r=>r.path==='/');
 if(home&&!home.error&&home.status<500&&home.status!==200&&!isAccessRedirect(home.status,home.location))problems.push(`/: expected 200 or the Cloudflare Access redirect, got HTTP ${home.status}${home.location?' to '+new URL(home.location,base).host:''}`);
 return {rows,problems,ok:!problems.length};
}

const line=r=>`${r.error?'ERR ':String(r.status).padEnd(4)} ${r.path}${r.location?'  ->  '+r.location.replace(/\?.*$/,'?...'):''}`;

async function main(argv,env){
 const base=argv.find(a=>!a.startsWith('-'))??env.SMOKE_URL;
 if(!base){console.error('Usage: node scripts/smoke.mjs <base url>   (or set SMOKE_URL)');return 2;}
 let url;try{url=new URL(base);}catch{console.error('Not a URL: '+base);return 2;}
 if(!/^https?:$/.test(url.protocol)){console.error('Only http and https addresses can be checked.');return 2;}
 const result=await smoke(url);
 for(const r of result.rows)console.log(line(r));
 if(result.ok){console.log(`\nSmoke check passed: ${result.rows.length} paths, none answered 5xx.`);return 0;}
 console.error('\nSmoke check FAILED:');for(const p of result.problems)console.error(' - '+p);
 return 1;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=await main(process.argv.slice(2),process.env);

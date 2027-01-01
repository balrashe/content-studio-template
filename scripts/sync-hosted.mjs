import {statSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// STUDIO_URL (the address of your own deployed Worker) has no default: the credentials are only ever sent to it.
export async function syncHosted(env=process.env,request=fetch){
 const names=['CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET','INGEST_TOKEN'];
 const url=env.STUDIO_URL?.trim().replace(/\/+$/,'');
 if(!url)throw new Error('STUDIO_URL is not set. Put the address of your deployed Worker in .env.local.');
 if(!url.startsWith('https://'))throw new Error('STUDIO_URL must start with https://.');
 const endpoint=url+'/api/sync';
 const missing=names.filter(name=>!env[name]?.trim());
 if(missing.length)throw new Error('Machine ingest is not configured: missing '+missing.join(', ')+'.');
 let response;
 try{response=await request(endpoint,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(120000),headers:{
  'CF-Access-Client-Id':env.CF_ACCESS_CLIENT_ID,
  'CF-Access-Client-Secret':env.CF_ACCESS_CLIENT_SECRET,
  Authorization:'Bearer '+env.INGEST_TOKEN,
  Accept:'application/json'
 }});}catch{throw new Error('Hosted sync request failed or timed out. Not retried; check hosted status before retrying.');}
 if(response.status>=300&&response.status<400)throw new Error('Cloudflare Access challenged machine ingest (HTTP '+response.status+'). Redirect was not followed.');
 if(!response.ok)throw new Error('Hosted sync rejected (HTTP '+response.status+'). No response body or credentials printed.');
 let result;
 try{result=await response.json();}catch{throw new Error('Hosted sync did not return JSON. Authentication success is unverified.');}
 if(!result||typeof result!=='object'||result.error||result.ran!==true||!Number.isSafeInteger(result.imported)||result.imported<0)throw new Error('Hosted sync reported an incomplete or invalid result. Inspect authenticated Sources; response details withheld.');
 if(result.skipped_snapshots!=null&&(!Number.isSafeInteger(result.skipped_snapshots)||result.skipped_snapshots<0))throw new Error('Hosted sync returned an invalid skipped-snapshot count. Response details withheld.');
 return {status:response.status,imported:result.imported,skipped_snapshots:result.skipped_snapshots??null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.platform!=='win32'&&existsSync('.env.local')&&(statSync('.env.local').mode&0o077)!==0)throw new Error('Protect .env.local with chmod 600 before using machine credentials.');
  const result=await syncHosted();
  console.log(`HTTP ${result.status}; imported/processed ${result.imported}; skipped snapshots ${result.skipped_snapshots??'unknown'}. Imported is not a net-new row count.`);
 }catch(error){console.error(error.message);process.exitCode=1;}
}

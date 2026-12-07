import {env} from 'cloudflare:workers';
import {ingest} from '@/lib/ingest';
import {importInput} from '@/lib/validation';
import {authorize} from '@/lib/auth';
import {apiError,issuesText,serve} from '@/lib/api';
/** lib/ingest.ts rejects a row with these sentences; they describe the caller's data, so they are the caller's to read. */
const INGEST_REFUSAL=/^(Unknown account: |Source URL does not match account platform|Future timestamps are not accepted|Missing fields require missing_reason)/;
export async function POST(req:Request){return serve('/api/import',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
  if(Number(req.headers.get('content-length')??0)>2_000_000)return apiError(413,'too_large','Import limit is 2 MB.');
  const body=await req.text();if(body.length>2_000_000)return apiError(413,'too_large','Import limit is 2 MB.');
  let json:unknown;try{json=JSON.parse(body);}catch{return apiError(400,'invalid_json','The request body is not valid JSON.');}
  const parsed=importInput.safeParse(json);
  if(!parsed.success)return apiError(400,'invalid_request',issuesText(parsed.error.issues));
  // Same merge the server-side Apify sync uses, so every write path behaves identically.
  return Response.json(await ingest(env.DB,parsed.data));
},{expose:e=>INGEST_REFUSAL.test(e.message)?{status:400,code:'invalid_import'}:null,message:()=>'Import failed. The server log has the details.'});}

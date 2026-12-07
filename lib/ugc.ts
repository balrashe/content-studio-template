import {get,normalize} from './normalize';
import {envelope,fetchOneUpFollowers,fetchOneUpPosts,oneupNotes,oneupSource,youtubeLagging,YOUTUBE_LAG_NOTE,type OneUpClient} from './oneup';
import {withReason,type Platform} from './model';
import {bulk} from './bulk';
import {ugcAccounts,ugcClients,type UgcAccount,type UgcAccountState,type UgcPayload,type UgcPost} from './ugc-model';
import {CAPTION_LIMIT,payTermsByClient,type UgcPayment} from './ugc-pay';

type Env=Record<string,string|undefined>;
/** How far back the UGC page reaches. OneUp's posts call is read with the same 30-day window. */
export const UGC_WINDOW_DAYS=30;

const SHARES:Record<Platform,string|null>={Instagram:'oneup.stats.shares',TikTok:'oneup.stats.shares',YouTube:'oneup.shares',Facebook:null};
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0?Math.round(v):null;

/**
 * One OneUp row as a UGC post, through the same envelope and normalizer as the own accounts. A
 * YouTube short under 72 hours keeps its row but not its views: OneUp reads 0 there while the real
 * count is in the thousands, and a 0 would look like a flop.
 */
export function toUgcPost(account:UgcAccount,row:Record<string,unknown>,observedAt:string,now=new Date()):UgcPost|null{
 const platform=account.platform;if(!platform)return null;
 const wrapped=envelope(platform,row,account.handle,new Map());
 if(!wrapped)return null;
 let p;try{p=normalize(wrapped,oneupSource(account.id,account.handle,platform),observedAt);}catch{return null;}
 if(!p)return null;
 const lagging=youtubeLagging(platform,p.published_at,now);
 const caption=get(wrapped,oneupSource(account.id,account.handle,platform).fields.caption);
 // The editorial "needs source review" line is about the your_handle library; it means nothing here.
 const reason=(p.missing_reason??'').split('; ').filter(r=>!r.startsWith('Hook, format')).join('; ')||null;
 return {id:p.id,account_id:account.id,published_at:p.published_at,url:p.url,caption:typeof caption==='string'?caption.slice(0,CAPTION_LIMIT):null,thumbnail:typeof wrapped.thumbnailUrl==='string'?wrapped.thumbnailUrl:null,
  views:lagging?null:p.views,likes:p.likes,comments:p.comments,shares:num(SHARES[platform]?get(wrapped,SHARES[platform]):null),saves:p.saves,observed_at:observedAt,
  views_observed_at:lagging||p.views===null?null:observedAt,views_source:lagging||p.views===null?null:'oneup',
  missing_reason:lagging?withReason(oneupNotes(platform,reason)??'',YOUTUBE_LAG_NOTE):oneupNotes(platform,reason)};
}

export type UgcSyncResult={ran:boolean;accounts:{account_id:string;status:'succeeded'|'failed'|'skipped';posts:number;reason:string|null}[];error:string|null};

/** Pull every connected UGC account from OneUp into ugc_posts / ugc_accounts. Read only on OneUp's side. */
export async function syncUgc(db:D1Database,env:Env,options:{client?:OneUpClient;now?:Date;accounts?:UgcAccount[]}={}):Promise<UgcSyncResult>{
 const key=env.ONEUP_API_KEY;
 if(!key)return {ran:false,accounts:[],error:'Missing ONEUP_API_KEY in the Worker environment.'};
 const now=options.now??new Date(),observedAt=now.toISOString();
 const out:UgcSyncResult['accounts']=[];
 for(const account of options.accounts??ugcAccounts){
  if(!account.platform){out.push({account_id:account.id,status:'skipped',posts:0,reason:'Platform not known yet'});continue;}
  if(!account.oneup_id){out.push({account_id:account.id,status:'skipped',posts:0,reason:'Not connected to OneUp'});continue;}
  try{
   const platform=account.platform;
   const rows=await fetchOneUpPosts(platform,account.oneup_id,key,options.client);
   const posts=rows.map(r=>toUgcPost(account,r,observedAt,now)).filter((p):p is UgcPost=>!!p);
   // Followers are a nice-to-have; a failed overview must not throw away the posts.
   const followers=await fetchOneUpFollowers(platform,account.oneup_id,key,options.client).catch(()=>null);
   const columns=['id','account_id','published_at','url','caption','thumbnail','views','likes','comments','shares','saves','observed_at','missing_reason','views_observed_at','views_source'] as const;
   // A read with no view count keeps the last good one, with the time and collector that read it.
   const kept:Record<string,string>={views:'COALESCE(excluded.views,ugc_posts.views)',views_observed_at:'CASE WHEN excluded.views IS NULL THEN ugc_posts.views_observed_at ELSE excluded.views_observed_at END',views_source:'CASE WHEN excluded.views IS NULL THEN ugc_posts.views_source ELSE excluded.views_source END'};
   const statements:D1PreparedStatement[]=[];
   for(let i=0;i<posts.length;i+=50)statements.push(bulk(db,'ugc_posts',[...columns],posts.slice(i,i+50).map(p=>columns.map(c=>p[c])),
    // A late retry of an older read never overwrites a newer one.
    `ON CONFLICT(id) DO UPDATE SET ${columns.slice(1).map(c=>`${c}=${kept[c]??`excluded.${c}`}`).join(',')} WHERE excluded.observed_at>=ugc_posts.observed_at`));
   statements.push(db.prepare(`INSERT INTO ugc_accounts (account_id,followers,followers_observed_at,last_run_at,last_status,last_error,posts_count,source) VALUES (?,?,?,?,'succeeded',NULL,?,'oneup')
    ON CONFLICT(account_id) DO UPDATE SET followers=COALESCE(excluded.followers,ugc_accounts.followers),followers_observed_at=CASE WHEN excluded.followers IS NULL THEN ugc_accounts.followers_observed_at ELSE excluded.followers_observed_at END,last_run_at=excluded.last_run_at,last_status='succeeded',last_error=NULL,posts_count=excluded.posts_count,source='oneup'`)
    .bind(account.id,followers,followers===null?null:observedAt,observedAt,posts.length));
   await db.batch(statements);
   out.push({account_id:account.id,status:'succeeded',posts:posts.length,reason:followers===null?'Followers not reported':null});
  }catch(e){
   const reason=e instanceof Error?e.message:'OneUp request failed';
   await db.prepare(`INSERT INTO ugc_accounts (account_id,last_run_at,last_status,last_error) VALUES (?,?,'failed',?) ON CONFLICT(account_id) DO UPDATE SET last_run_at=excluded.last_run_at,last_status='failed',last_error=excluded.last_error`).bind(account.id,observedAt,reason).run();
   out.push({account_id:account.id,status:'failed',posts:0,reason});
  }
 }
 return {ran:true,accounts:out,error:null};
}

/** Everything the UGC page renders: the registry joined with what the last syncs stored. */
export async function readUgc(db:D1Database,now=new Date()):Promise<UgcPayload>{
 // A retainer cycle counts every delivery since its contract start, so read back that far
 // even when it is older than the page's 30 days; OneUp itself only returns the last 30 days per read.
 const starts=Object.values(payTermsByClient).map(t=>t.retainer_cycle?.start).filter((s):s is string=>!!s).map(s=>Date.parse(s+'T00:00:00Z'));
 const since=new Date(Math.min(now.getTime()-UGC_WINDOW_DAYS*86400000,...starts)).toISOString();
 const [posts,states,payments]=await Promise.all([
  // Posts a logged payment lists are read too, however old, so the payment can be valued against them.
  db.prepare(`SELECT * FROM ugc_posts WHERE published_at>=? OR id IN (SELECT value FROM ugc_payments, json_each(ugc_payments.post_ids)) ORDER BY published_at DESC`).bind(since).all<UgcPost>(),
  db.prepare('SELECT * FROM ugc_accounts').all<UgcAccountState&{account_id:string}>(),
  listPayments(db)
 ]);
 const names=new Map(ugcClients.map(c=>[c.id,c.name]));
 return {window_days:UGC_WINDOW_DAYS,error:null,clients:ugcClients,payments,accounts:ugcAccounts.map(a=>{const s=states.results.find(r=>r.account_id===a.id);return {...a,clientName:names.get(a.client)??a.client,connected:!!a.oneup_id,
  state:s?{followers:s.followers,followers_observed_at:s.followers_observed_at,last_run_at:s.last_run_at,last_status:s.last_status,last_error:s.last_error,posts_count:s.posts_count,source:s.source??null}:null,
  posts:posts.results.filter(p=>p.account_id===a.id)};})};
}

/** Every logged payment, newest first. */
export async function listPayments(db:D1Database):Promise<UgcPayment[]>{
 const {results}=await db.prepare('SELECT * FROM ugc_payments ORDER BY paid_on DESC, created_at DESC').all<Omit<UgcPayment,'post_ids'>&{post_ids:string}>();
 return results.map(r=>{let ids:unknown=[];try{ids=JSON.parse(r.post_ids);}catch{}return {...r,amount_cad:r.amount_cad??null,note:r.note??null,post_ids:Array.isArray(ids)?ids.filter((x):x is string=>typeof x==='string'):[]};});
}
export type PaymentInput={client:string;paid_on:string;amount_usd:number;amount_cad?:number|null;note?:string|null;post_ids?:string[]};
/** Log money received. The client must be in the registry; post ids are kept only if they are stored UGC posts. */
export async function logPayment(db:D1Database,input:PaymentInput,now=new Date()):Promise<UgcPayment>{
 if(!ugcClients.some(c=>c.id===input.client))throw new Error('Unknown client: '+input.client);
 const ids=[...new Set(input.post_ids??[])];
 const known=ids.length?(await db.prepare(`SELECT id FROM ugc_posts WHERE id IN (${ids.map(()=>'?').join(',')})`).bind(...ids).all<{id:string}>()).results.map(r=>r.id):[];
 const row:UgcPayment={id:crypto.randomUUID(),client:input.client,paid_on:input.paid_on,amount_usd:Math.round(input.amount_usd*100)/100,amount_cad:input.amount_cad==null?null:Math.round(input.amount_cad*100)/100,note:input.note?.trim()||null,post_ids:known,created_at:now.toISOString()};
 await db.prepare('INSERT INTO ugc_payments (id,client,paid_on,amount_usd,amount_cad,note,post_ids,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(row.id,row.client,row.paid_on,row.amount_usd,row.amount_cad,row.note,JSON.stringify(row.post_ids),row.created_at).run();
 return row;
}
export async function deletePayment(db:D1Database,id:string):Promise<boolean>{
 const r=await db.prepare('DELETE FROM ugc_payments WHERE id=?').bind(id).run();
 return (r.meta?.changes??0)>0;
}

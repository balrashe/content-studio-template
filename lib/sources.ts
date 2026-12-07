import {competitorAccount,isRetired,mergeAccounts,sourceRole,type Account,type Source,type SourceRole,type Platform} from './model';
import {configFor} from './source-config';
import {listCompetitors} from './competitors';
import {bulk} from './bulk';

/**
 * Competitors added through the dashboard, read back as accounts.
 *
 * Every path that resolves an `account_id` needs these, or a post collected for a newly added
 * competitor is rejected as an unknown account and the addition looks like it silently failed.
 */
export async function dynamicAccounts(db:D1Database):Promise<Account[]>{
 return (await listCompetitors(db)).map(r=>competitorAccount(r.creator,r.handle,r.platform,r.tier,r.url));
}
/** The reviewed roster in lib/model.ts plus the runtime additions. */
export const rosterFor=async(db:D1Database)=>mergeAccounts(await dynamicAccounts(db));

type Row={id:string;handle:string;platform:string;url:string|null;enabled:number;source_role:string;source_type:string;config_enabled:number;last_tested_at:string|null;last_error:string|null;last_run_at:string|null;last_run_status:string|null;created_at:string;updated_at:string};
export const toSource=(r:Row):Source=>({id:r.id,handle:r.handle,platform:r.platform as Platform,url:r.url,enabled:r.enabled===1,source_role:r.source_role as SourceRole,source_type:r.source_type as Source['source_type'],config_enabled:r.config_enabled===1,last_tested_at:r.last_tested_at,last_error:r.last_error,last_run_at:r.last_run_at,last_run_status:r.last_run_status,created_at:r.created_at,updated_at:r.updated_at});

/**
 * Idempotent seed and reconcile.
 *
 * `config/sources.json` decides which accounts collect and how; `lib/model.ts` decides the
 * editorial role (own / competitor / idea_only). New rows take config's enabled flag. On an
 * existing row, identity columns are refreshed from config, but `enabled` is only pulled
 * forward when it still equals the last config value we recorded — so an operator's toggle in
 * the dashboard survives every later reconcile, while an untouched row keeps tracking config. A row already in step is
 * left alone, so a read that seeds (GET /api/sources, /api/data) does not rewrite `updated_at` on every call.
 */
export async function seedSources(db:D1Database){
 const now=new Date().toISOString();
 // A registry row carries its own enable state and collector type, so it stands in for the
 // config entry the same way a file entry does. Projecting both into one table is what lets the
 // dashboard, the sync and the ingest path stay unaware of which half an account came from.
 const registry=new Map((await listCompetitors(db)).map(r=>[r.account_id,r]));
 const rows=mergeAccounts([...registry.values()].map(r=>competitorAccount(r.creator,r.handle,r.platform,r.tier,r.url))).map(a=>{
  const cfg=configFor(a.id);
  const added=registry.get(a.id);
  const handle=cfg?.handle??added?.handle??a.handle;
  const type=cfg?.type??added?.source_type??'apify';
  const configEnabled=(cfg?cfg.enabled:added?added.enabled===1:false)?1:0;
  const role:SourceRole=sourceRole(a);
  return [a.id,handle,a.platform,a.url,configEnabled,role,type,configEnabled,now,now];
 });
 await bulk(db,'sources',['id','handle','platform','url','enabled','source_role','source_type','config_enabled','created_at','updated_at'],rows,`ON CONFLICT(id) DO UPDATE SET
      handle=excluded.handle,
      platform=excluded.platform,
      url=excluded.url,
      source_role=excluded.source_role,
      source_type=excluded.source_type,
      enabled=CASE WHEN sources.enabled=sources.config_enabled THEN excluded.config_enabled ELSE sources.enabled END,
      config_enabled=excluded.config_enabled,
      updated_at=excluded.updated_at
    WHERE sources.handle IS NOT excluded.handle OR sources.platform IS NOT excluded.platform OR sources.url IS NOT excluded.url
      OR sources.source_role IS NOT excluded.source_role OR sources.source_type IS NOT excluded.source_type
      OR sources.config_enabled IS NOT excluded.config_enabled
      OR sources.enabled IS NOT CASE WHEN sources.enabled=sources.config_enabled THEN excluded.config_enabled ELSE sources.enabled END`).run();
}

/** Seed then read every source, own accounts first, then by platform and handle. */
export async function listSources(db:D1Database):Promise<Source[]>{
 await seedSources(db);
 const {results}=await db.prepare("SELECT * FROM sources ORDER BY CASE source_role WHEN 'own' THEN 0 WHEN 'competitor' THEN 1 ELSE 2 END, platform, handle").all<Row>();
 // A creator taken off the watchlist keeps its rows (nothing is deleted) but is not listed as a source.
 return results.map(toSource).filter(s=>!isRetired(s.id.replace(/-(Instagram|TikTok|YouTube|Facebook)$/,'')));
}

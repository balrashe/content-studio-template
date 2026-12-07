import configJson from '../config/sources.json';
import {dedupeByAccount, type SourceConfig} from './normalize';
import {listCompetitors, toSourceConfig} from './competitors';

/**
 * `config/sources.json` is owned by the collector and is the authority on which accounts
 * collect, which Apify task each one reads, and how its fields map. This module only reads it.
 */
export const rawSourceConfigs=(configJson as {sources:SourceConfig[]}).sources;
export const sourceConfigs=dedupeByAccount(rawSourceConfigs);
export const configFor=(accountId:string)=>sourceConfigs.find(s=>s.account_id===accountId);

/**
 * Every source the collector should read: the file, plus the competitors added at runtime.
 *
 * A registry row is a config entry that has not been promoted into the file yet. It inherits its
 * field map from a sibling in the file, so both halves are shaped by the same authority. The file
 * always wins a collision, because a promoted entry is the one a human reviewed.
 */
export async function allSourceConfigs(db:D1Database):Promise<SourceConfig[]>{
 const dynamic=(await listCompetitors(db)).map(toSourceConfig).filter((s):s is SourceConfig=>!!s);
 const known=new Set(sourceConfigs.map(s=>s.account_id));
 return [...sourceConfigs,...dynamic.filter(s=>!known.has(s.account_id))];
}

/**
 * Resolve a source's Apify task id from Worker env, trying the shared task first, then the
 * dedicated key, then the legacy name the collector still honours.
 */
export function taskIdFor(source:SourceConfig,env:Record<string,string|undefined>):{key:string;id:string}|null{
 for(const key of [source.shared_task_env,source.task_env,source.task_env_legacy]){
  if(!key)continue;const id=env[key];
  if(id&&String(id).trim())return {key,id:String(id).trim()};
 }
 return null;
}

/** Fallback dataset id, used when a task has no successful run yet. */
export function datasetIdFor(source:SourceConfig,env:Record<string,string|undefined>):string|null{
 for(const key of [source.dataset_env,source.dataset_env_legacy]){
  if(!key)continue;const id=env[key];
  if(id&&String(id).trim())return String(id).trim();
 }
 return null;
}

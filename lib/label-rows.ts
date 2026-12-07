import {isRetired,type Post} from './model.ts';
import {hasText,inputHash,isCurrent,LABEL_VERSION} from './jev.ts';

/**
 * The few fields the hourly Jev labeller and the weekly decode snapshot read, projected by D1.
 *
 * A post's payload carries the actor's whole raw row, so parsing every payload in the Worker once
 * per step was most of an idle cron tick's CPU (error 1102). D1 walks the JSON instead and the
 * Worker gets small rows. Every field comes from the payload, not from the indexed columns, so the
 * label hash computed here sees exactly what inputHash sees on a parsed post: changing that would
 * mark every label stale and re-bill it.
 */
export type LabelRow=Pick<Post,'id'|'example'|'platform'|'published_at'|'creator'|'own'|'sponsored'|'views'|'views_vs_floor'|'theme_tags'|'transcript'|'duration'>&{
 /** Only the caption keys captionOf reads; a non-text value reads as absent, as it does there. */
 raw:Record<string,string|null>;
 jev:{v:number;hash:string;creative:string|null;creative_confidence:number|null;niche_fit:number|null}|null;
 /** The stored label was asked under this version about this exact text. Hashed once per read, not once per step. */
 current:boolean;
 /** Jev can read it: not an example, and it has a caption or transcript. */
 readable:boolean};

const CAPTION_KEYS=['caption','text','description','title'] as const;
const text=(key:string)=>`CASE WHEN json_type(payload,'$.raw.${key}')='text' THEN json_extract(payload,'$.raw.${key}') END AS raw_${key}`;
export const LABEL_ROWS_SQL='SELECT id,'+[
 "json_extract(payload,'$.example') AS example","json_extract(payload,'$.platform') AS platform","json_extract(payload,'$.published_at') AS published_at",
 "json_extract(payload,'$.creator') AS creator","json_extract(payload,'$.own') AS own","json_extract(payload,'$.sponsored') AS sponsored",
 "json_extract(payload,'$.views') AS views","json_extract(payload,'$.views_vs_floor') AS views_vs_floor",
 "json_extract(payload,'$.theme_tags') AS theme_tags","json_extract(payload,'$.transcript') AS transcript","json_extract(payload,'$.duration') AS duration",
 ...CAPTION_KEYS.map(text),
 "json_type(payload,'$.jev') AS jev_type","json_extract(payload,'$.jev.v') AS jev_v","json_extract(payload,'$.jev.hash') AS jev_hash",
 "json_extract(payload,'$.jev.creative') AS jev_creative","json_extract(payload,'$.jev.creative_confidence') AS jev_creative_confidence","json_extract(payload,'$.jev.niche_fit') AS jev_niche_fit"
].join(',')+' FROM posts';

type Column=Record<string,unknown>;
const num=(v:unknown)=>typeof v==='number'?v:null;
const str=(v:unknown)=>typeof v==='string'?v:null;
const tags=(v:unknown):string[]=>{if(typeof v!=='string')return [];try{const a=JSON.parse(v);return Array.isArray(a)?a:[];}catch{return [];}};

export function toLabelRow(r:Column):LabelRow{
 const row={
  id:String(r.id),example:!!r.example,platform:r.platform as Post['platform'],published_at:String(r.published_at??''),creator:String(r.creator??''),
  own:!!r.own,sponsored:!!r.sponsored,views:num(r.views),views_vs_floor:num(r.views_vs_floor),theme_tags:tags(r.theme_tags),transcript:str(r.transcript),duration:num(r.duration),
  raw:Object.fromEntries(CAPTION_KEYS.map(k=>[k,str(r['raw_'+k])])),
  jev:r.jev_type==='object'?{v:Number(r.jev_v),hash:String(r.jev_hash??''),creative:str(r.jev_creative),creative_confidence:num(r.jev_creative_confidence),niche_fit:num(r.jev_niche_fit)}:null,
  current:false,readable:false
 };
 row.readable=!row.example&&hasText(row);
 row.current=isCurrent(row.jev,LABEL_VERSION,inputHash(row));
 return row;
}

export async function readLabelRows(db:D1Database):Promise<LabelRow[]>{
 const {results}=await db.prepare(LABEL_ROWS_SQL).all<Column>();
 // A creator taken off the watchlist is not asked about again: the labeller would spend Jev calls on posts nothing shows.
 return results.map(toLabelRow).filter(r=>!isRetired(r.creator));
}

/**
 * One read per cron tick, shared by every step that needs it and only made when one does. Steps
 * that write a label update the shared rows in place, so a later step sees the new label without
 * reading again. Anything that rewrites posts wholesale (the sync, OneUp) runs before the first call.
 */
export function labelRowsOnce(db:D1Database):()=>Promise<LabelRow[]>{
 let rows:Promise<LabelRow[]>|null=null;
 return ()=>rows??=readLabelRows(db);
}

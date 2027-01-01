/**
 * The Worker side of a thumbnail: find the stored picture URL for a video id, and fetch the bytes safely.
 * Nothing here spends money (it is a plain GET on an image CDN) and nothing starts a scrape.
 */
import {allowedThumbUrl,thumbExpired} from './thumb-url.ts';

/** The biggest picture the route will relay. Real covers are 5 to 150 KB; this only stops a hostile or broken response. */
export const MAX_THUMB_BYTES=2*1024*1024;
/** Only raster formats. SVG is refused on purpose: it can carry script, and no platform serves a cover as SVG. */
export const THUMB_TYPES=['image/jpeg','image/png','image/webp','image/gif','image/avif'] as const;
const FETCH_TIMEOUT_MS=8000;
const BROWSER_UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';

type Db=Pick<D1Database,'prepare'>;
const text=(v:unknown)=>typeof v==='string'&&v?v:null;
/** A missing table (a database without that migration) is "no picture", never an error page. */
const first=async(db:Db,sql:string,id:string)=>{try{return text((await db.prepare(sql).bind(id).first<{u:unknown}>())?.u);}catch{return null;}};

/** Same five keys, same order, as lib/posts-read.ts and lib/thumb-url.ts thumbnailOfRaw. */
export const POST_THUMB_SQL="COALESCE(NULLIF(json_extract(payload,'$.raw.thumbnailUrl'),''),NULLIF(json_extract(payload,'$.raw.video.cover'),''),NULLIF(json_extract(payload,'$.raw.video.thumbnail'),''),NULLIF(json_extract(payload,'$.raw.videoMeta.coverUrl'),''),NULLIF(json_extract(payload,'$.raw.image.url'),''))";
const POST_SQL=`SELECT ${POST_THUMB_SQL} AS u FROM posts WHERE id=?`;
const FOUND_SQL=`SELECT COALESCE(NULLIF(json_extract(payload,'$.videoMeta.coverUrl'),''),NULLIF(json_extract(payload,'$.videoMeta.originalCoverUrl'),''),NULLIF(json_extract(payload,'$.video.cover'),''),NULLIF(json_extract(payload,'$.displayUrl'),'')) AS u FROM discovered_posts WHERE id=?`;
const UGC_SQL='SELECT thumbnail AS u FROM ugc_posts WHERE id=?';

/**
 * The stored picture URL for a video id, or null. The id spaces the pages use: a stored post's own id, `discovered:<id>` (Hot now),
 * `outside:<id>` (Decode's outside videos; the discovered id behind it) and a UGC client's post id. The browser never sends a
 * URL, so the route cannot be pointed at an address of the caller's choosing.
 */
export async function storedThumbUrl(db:Db,id:string):Promise<string|null>{
 const bare=id.replace(/^(?:discovered|outside):/,'');
 return await first(db,POST_SQL,id)??(bare!==id?await first(db,POST_SQL,bare):null)??await first(db,FOUND_SQL,bare)??await first(db,UGC_SQL,bare);
}

/**
 * The public page of an Instagram post or reel, from the stored post link. Only this shape is ever requested for a page, and it is read from
 * the database, never from the caller, so the route still cannot be pointed at an address of the caller's choosing.
 */
const IG_PAGE=/^https:\/\/www\.instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/[\w-]+\/?(?:\?[^#\s]*)?$/;
export const instagramPageUrl=(value:unknown):string|null=>typeof value==='string'&&IG_PAGE.test(value)?value:null;
const PAGE_SQL=['SELECT url AS u FROM posts WHERE id=?','SELECT url AS u FROM discovered_posts WHERE id=?','SELECT url AS u FROM ugc_posts WHERE id=?'];
/** The public Instagram page behind a video id (the same id spaces as storedThumbUrl), or null for any other platform or an unreadable link. */
export async function storedPageUrl(db:Db,id:string):Promise<string|null>{
 const bare=id.replace(/^(?:discovered|outside):/,'');
 for(const [i,sql] of PAGE_SQL.entries()){
  const hit=instagramPageUrl(await first(db,sql,i===0?id:bare))??(i===0&&bare!==id?instagramPageUrl(await first(db,sql,bare)):null);
  if(hit)return hit;
 }
 return null;
}

/** How much of a page is read looking for the picture: the meta tag sits in the head, a few KB in, and the whole page is over 600 KB. */
const PAGE_READ_BYTES=300000;
const META_IMAGE=[/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i,/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/i];
/**
 * A fresh picture link read from a post's own public page (its `og:image`), for when the stored signed link has died. Instagram signs
 * its links for about four days (`oe`, measured 4.4 days on the owner's copy), so a competitor reel older than that has only a dead link
 * stored; the page hands out a new one, free. It is used only when the stored link is dead, never to replace a good one.
 *
 * Fails closed: anything that is not clearly the post's own cover is null and the caller answers as it did before (a placeholder). That
 * covers a login wall or a block (no tag, or a non-200), and the one lookalike a wall can serve, Instagram's own logo, which is a static
 * asset path and not a `/v/` media path. Nothing is followed (a redirect is a failure) and the link must still pass the host allow-list.
 * Whether Instagram answers a Cloudflare address the way it answers a home connection cannot be known from here.
 */
export async function pageCoverUrl(pageUrl:string,fetcher:typeof fetch=fetch,now:number=Date.now()):Promise<string|null>{
 if(!instagramPageUrl(pageUrl))return null;
 try{
  const res=await fetcher(pageUrl,{redirect:'manual',signal:AbortSignal.timeout(FETCH_TIMEOUT_MS),headers:{'User-Agent':BROWSER_UA,Accept:'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8','Accept-Language':'en-US,en;q=0.9'}});
  if(res.status!==200||!res.body){void res.body?.cancel();return null;}
  const reader=res.body.getReader(),decoder=new TextDecoder();let html='',read=0;
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   read+=value.byteLength;html+=decoder.decode(value,{stream:true});
   const found=META_IMAGE.map(re=>re.exec(html)?.[1]).find(Boolean);
   if(found){void reader.cancel();return coverFromMeta(found,now);}
   if(read>=PAGE_READ_BYTES){void reader.cancel();break;}
  }
  return null;
 }catch{return null;}
}
function coverFromMeta(raw:string,now:number):string|null{
 const link=raw.replaceAll('&amp;','&');
 if(!allowedThumbUrl(link)||thumbExpired(link,now))return null;
 const u=new URL(link);
 return u.pathname.startsWith('/v/')&&!/^static\./.test(u.hostname)?link:null;
}

export type ThumbImage={bytes:Uint8Array<ArrayBuffer>;type:string};
export type ThumbFailure={ok:false;status:404|502;code:'no_thumbnail'|'not_allowed'|'expired'|'upstream_failed'|'not_an_image'|'too_large'|'busy';error:string};

/**
 * Fetch one picture the way a browser would load it from the page: a Worker fetch sends no cookies and no Referer (Instagram and TikTok refuse some
 * referrers), a normal Accept header. A redirect is never followed, so an allowed host cannot send the Worker somewhere else.
 * The size cap is enforced while reading, not only from Content-Length, which a server can leave out or get wrong.
 */
export async function fetchThumb(url:string,fetcher:typeof fetch=fetch,now:number=Date.now()):Promise<({ok:true}&ThumbImage)|ThumbFailure>{
 if(!allowedThumbUrl(url))return {ok:false,status:404,code:'not_allowed',error:'This video has no picture the dashboard may load.'};
 if(thumbExpired(url,now))return {ok:false,status:404,code:'expired',error:'The stored picture link has expired. It is replaced by the next sync that brings a fresh one.'};
 let res:Response;
 try{
  res=await fetcher(url,{redirect:'manual',signal:AbortSignal.timeout(FETCH_TIMEOUT_MS),headers:{'User-Agent':BROWSER_UA,Accept:'image/avif,image/webp,image/apng,image/*,*/*;q=0.8','Accept-Language':'en-US,en;q=0.9'}});
 }catch{return {ok:false,status:502,code:'upstream_failed',error:'The picture could not be fetched.'};}
 // 403 and 410 are how the CDNs say "signature expired"; either way the link is dead.
 if(res.status!==200){void res.body?.cancel();return {ok:false,status:res.status===403||res.status===404||res.status===410?404:502,code:res.status===403||res.status===410?'expired':'upstream_failed',error:res.status===403||res.status===410?'The stored picture link no longer works.':'The picture could not be fetched.'};}
 const type=(res.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
 if(!(THUMB_TYPES as readonly string[]).includes(type)){void res.body?.cancel();return {ok:false,status:502,code:'not_an_image',error:'The link did not return a picture.'};}
 const declared=Number(res.headers.get('content-length'));
 if(Number.isFinite(declared)&&declared>MAX_THUMB_BYTES){void res.body?.cancel();return {ok:false,status:502,code:'too_large',error:'The picture is larger than the dashboard will relay.'};}
 const reader=res.body?.getReader();
 if(!reader)return {ok:false,status:502,code:'upstream_failed',error:'The picture could not be fetched.'};
 const chunks:Uint8Array[]=[];let total=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   total+=value.byteLength;
   if(total>MAX_THUMB_BYTES){void reader.cancel();return {ok:false,status:502,code:'too_large',error:'The picture is larger than the dashboard will relay.'};}
   chunks.push(value);
  }
 }catch{return {ok:false,status:502,code:'upstream_failed',error:'The picture could not be fetched.'};}
 if(total===0)return {ok:false,status:502,code:'upstream_failed',error:'The picture could not be fetched.'};
 const bytes=new Uint8Array(total);let at=0;for(const c of chunks){bytes.set(c,at);at+=c.byteLength;}
 return {ok:true,bytes,type};
}

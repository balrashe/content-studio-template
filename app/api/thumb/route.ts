import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {apiError,serve} from '@/lib/api';
import {fetchThumb,pageCoverUrl,storedPageUrl,storedThumbUrl,type ThumbFailure,type ThumbImage} from '@/lib/thumb-fetch';

/**
 * One video's picture, same origin, by post id. The stored link is a signed Instagram, TikTok or Facebook CDN address that
 * a browser cannot always load (it expires within days and some CDNs refuse a foreign Referer), so the page asks here and
 * the Worker fetches it with no Referer and no cookies.
 *
 * The only input is `id`. There is no URL parameter on purpose: the address is read from this app's own database, so the
 * route cannot be used to fetch an arbitrary address (an open proxy), and any other query parameter is a 400. The host must
 * also be one of the platforms' image CDNs (lib/thumb-url.ts). Owner only, free, read-only, never starts a scrape.
 *
 * Kept at the edge in the Cloudflare Cache API, keyed by id: a picture fetched while its link was still good keeps answering
 * after the link dies, until the edge evicts it. That is best effort, not storage; a permanent copy needs a bucket (see
 * ARCHITECTURE.md, "Thumbnails").
 *
 * An Instagram post whose stored link has died (they are signed for about four days) is given one more try: the post's own public page
 * hands out a fresh link (lib/thumb-fetch.ts pageCoverUrl), free. A failed try is remembered for an hour so a page of dead links does not
 * ask Instagram again on every render, and at most three tries run at once.
 */
const BROWSER_CACHE='private, max-age=604800';
const EDGE_CACHE='public, max-age=2592000';
/** A "no picture" answer (404) is remembered briefly so a page of placeholders does not ask again on every render; a failed fetch (502) is not. */
const MISS_CACHE={'Cache-Control':'private, max-age=600'};
/** How long a failed page lookup is remembered, and how many may run at once in one Worker instance. */
const REFRESH_MISS_SECONDS=3600,REFRESH_PARALLEL=3;
let refreshing=0;
const refreshMisses=new Map<string,number>();
const IMAGE_HEADERS={'Content-Security-Policy':"default-src 'none'",'Cross-Origin-Resource-Policy':'same-origin'};

type Cached=Pick<Cache,'match'|'put'>|null;
/** The picture from the post's public page, or null when there is nothing to try, a recent try failed, or this instance is already busy with enough of them. */
async function refreshFromPage(db:typeof env.DB,id:string,cache:Cached,origin:string):Promise<({ok:true}&ThumbImage)|ThumbFailure|null>{
 const page=await storedPageUrl(db,id);
 if(!page)return null;
 const missKey=new Request(new URL('/__thumb-miss/'+encodeURIComponent(id),origin).toString());
 const now=Date.now(),seen=refreshMisses.get(id);
 if(seen!==undefined&&now-seen<REFRESH_MISS_SECONDS*1000)return null;
 if(await cache?.match(missKey).catch(()=>undefined))return null;
 if(refreshing>=REFRESH_PARALLEL)return {ok:false,status:502,code:'busy',error:'Other pictures are being refreshed. Try again in a moment.'};
 refreshing++;
 try{
  const link=await pageCoverUrl(page);
  const got=link?await fetchThumb(link):null;
  if(got?.ok)return got;
  if(refreshMisses.size>500)refreshMisses.clear();
  refreshMisses.set(id,now);
  await cache?.put(missKey,new Response('',{headers:{'Cache-Control':'public, max-age='+REFRESH_MISS_SECONDS}})).catch(()=>undefined);
  return null;
 }finally{refreshing--;}
}

export async function GET(req:Request){return serve('/api/thumb',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const url=new URL(req.url),params=[...url.searchParams.keys()];
 const id=url.searchParams.get('id');
 if(params.some(k=>k!=='id')||url.searchParams.getAll('id').length>1)return apiError(400,'invalid_request','Only an id is accepted.');
 if(!id||id.length>200)return apiError(400,'invalid_request',id?'That post ID is too long.':'A post ID is required.');

 // The edge copy first: it answers even when the stored link has since expired.
 const cache=typeof caches==='undefined'?null:(caches as unknown as {default?:Cache}).default??null;
 const key=new Request(new URL('/__thumb/'+encodeURIComponent(id),url.origin).toString());
 const hit=await cache?.match(key).catch(()=>undefined);
 if(hit)return new Response(hit.body,{headers:{'Content-Type':hit.headers.get('content-type')??'image/jpeg','Cache-Control':BROWSER_CACHE,...IMAGE_HEADERS}});

 const stored=await storedThumbUrl(env.DB,id);
 if(!stored)return apiError(404,'no_thumbnail','No picture is stored for this video.',undefined,MISS_CACHE);
 let got=await fetchThumb(stored);
 // Only a link that is dead is retried from the page: a refused host or a size cap would fail the same way on a fresh link.
 if(!got.ok&&got.code==='expired'){const again=await refreshFromPage(env.DB,id,cache,url.origin);if(again)got=again;}
 if(!got.ok)return apiError(got.status,got.code,got.error,undefined,got.status===404?MISS_CACHE:undefined);

 // The edge copy carries its own public lifetime so it is stored; the browser is told the private one.
 if(cache)await cache.put(key,new Response(got.bytes,{headers:{'Content-Type':got.type,'Cache-Control':EDGE_CACHE}})).catch(()=>undefined);
 return new Response(got.bytes,{headers:{'Content-Type':got.type,'Cache-Control':BROWSER_CACHE,...IMAGE_HEADERS}});
},{missing:'Pictures are unavailable. Check the private database migrations.'});}

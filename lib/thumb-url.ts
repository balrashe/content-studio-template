/**
 * Where a video's picture comes from, as pure functions the browser and the Worker share (no I/O, no Cloudflare imports).
 *
 * Why this exists: the collectors store the picture as a URL, and for Instagram, Facebook and TikTok that URL is signed and
 * dies within days (Instagram answers "URL signature expired", TikTok's CDN answers Access Denied), so a bare <img src> shows
 * a broken image. The browser therefore never loads a stored URL itself. It asks the same-origin route `/api/thumb` by post id
 * (app/api/thumb/route.ts), and the Worker reads the URL from its own database. A YouTube picture needs no stored URL at all:
 * it is a function of the video id.
 */

/** The picture URL keys a stored post carries, in the order the list reader prefers them (lib/posts-read.ts shows the same first one). */
export function thumbnailOfRaw(raw:unknown):string|null{
 const rec=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
 const r=rec(raw);
 for(const v of [r.thumbnailUrl,rec(r.video).cover,rec(r.video).thumbnail,rec(r.videoMeta).coverUrl,rec(r.image).url])if(typeof v==='string'&&v)return v;
 return null;
}

/**
 * The only hosts the thumbnail route will fetch from (the exact name or any subdomain). The URL comes out of the database,
 * which scraped data fills, so the route still refuses anything that is not one of the video platforms' own image CDNs.
 */
export const THUMB_HOSTS=['cdninstagram.com','fbcdn.net','tiktokcdn.com','tiktokcdn-us.com','tiktokcdn-eu.com','ytimg.com','oneupapp.io'] as const;

export function allowedThumbUrl(value:string):boolean{
 try{
  const u=new URL(value);
  return u.protocol==='https:'&&!u.username&&!u.password&&(u.port===''||u.port==='443')&&THUMB_HOSTS.some(h=>u.hostname===h||u.hostname.endsWith('.'+h));
 }catch{return false;}
}

/**
 * When a signed URL stops working, in epoch milliseconds, or null when the URL carries no expiry (OneUp's and YouTube's
 * do not). Instagram and Facebook put it in `oe` as hex seconds, TikTok in `x-expires` as decimal seconds.
 */
export function thumbExpiry(value:string):number|null{
 const oe=/[?&]oe=([0-9a-fA-F]{6,12})(?:&|$)/.exec(value),tt=/[?&]x-expires=(\d{9,11})(?:&|$)/.exec(value);
 const seconds=oe?parseInt(oe[1],16):tt?Number(tt[1]):null;
 return seconds!==null&&Number.isFinite(seconds)?seconds*1000:null;
}

/** True only when the URL says it has already expired; no expiry in it means "unknown", which is not expired. */
export const thumbExpired=(value:string,now:number=Date.now())=>{const at=thumbExpiry(value);return at!==null&&at<=now;};

const VIDEO_ID=/^[\w-]{11}$/;
/** A YouTube video id from a stored post id (`youtube:<id>`, `outside:youtube:<id>`) or its link (Shorts, watch, youtu.be). */
export function youtubeVideoId(id:string,url?:string|null):string|null{
 const fromId=/(?:^|:)youtube:([\w-]{11})$/.exec(id)?.[1];
 if(fromId)return fromId;
 if(!url)return null;
 try{
  const u=new URL(url);
  const host=u.hostname.replace(/^www\./,'').replace(/^m\./,'');
  const candidate=host==='youtu.be'?u.pathname.slice(1):host==='youtube.com'?(u.pathname.startsWith('/shorts/')?u.pathname.slice(8):u.searchParams.get('v')??''):'';
  const clean=candidate.split('/')[0];
  return VIDEO_ID.test(clean)?clean:null;
 }catch{return null;}
}

/**
 * The image addresses to try for one video, best first; an empty list means "show the placeholder, ask for nothing".
 * - YouTube: the vertical Shorts frame (`oar2`, 1080 x 1920; 101 of the owner's 105 Shorts have it, the rest answer 404), then `maxresdefault`
 *   (1280 x 720 with the video pillar-boxed in the middle, so the 9:16 crop still has 405 x 720 real pixels; the 4 Shorts without `oar2` all have it), then
 *   `hqdefault` (480 x 360, a 202 x 360 crop; exists for every video, so it stays last: components/content-workspace/decode.tsx reads the last address).
 * - Anything else with a stored picture: the same-origin route, by id. The id is the only thing sent; the Worker looks up the URL.
 * - No stored picture: nothing, so a video that never had one does not cost a request.
 */
export function thumbSources(o:{id:string;src?:string|null;platform?:string|null;url?:string|null}):string[]{
 if(o.platform==='YouTube'||/(?:^|:)youtube:/.test(o.id)){
  const vid=youtubeVideoId(o.id,o.url);
  if(vid)return [`https://i.ytimg.com/vi/${vid}/oar2.jpg`,`https://i.ytimg.com/vi/${vid}/maxresdefault.jpg`,`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`];
 }
 return o.src?['/api/thumb?id='+encodeURIComponent(o.id)]:[];
}

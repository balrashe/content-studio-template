import type {ContentPost,CreatorSummary,Platform,Snapshot,WorkspaceData} from './model';
import {median,priorBaselines,ratio} from '../metrics.ts';
import {inZoneWindow,zoneDay,windowStartDay} from '../window.ts';
export {median,ratio};
/**
 * The account a post is measured within. Live posts carry the stored account id, the same key the server groups on; the
 * handoff fixture has none, so it falls back to creator, platform and side, which is what an account id encodes.
 */
const accountOf=(p:ContentPost)=>p.accountId??`${p.creator}|${p.platform}|${p.own}`;
const inputOf=(p:ContentPost)=>({id:p.id,account:accountOf(p),ts:Date.parse(p.publishedAt),views:p.views,sponsored:p.sponsored});
/**
 * The prior median (lib/metrics.ts): competitors against their own 12 prior posts, exactly as the server's compute(), and the
 * owner's posts against your own 12 prior posts on that platform. For own posts this is the trend ("vs your baseline"), not
 * the floor verdict the Research tab and is_outlier use.
 */
export function priorBaseline(post:ContentPost,all:ContentPost[]):number|null{
 const list=all.includes(post)?all:[...all,post];
 return priorBaselines(list,inputOf)[list.indexOf(post)].median;
}
/**
 * Derived once per loaded post list and clock. selectWorkspace() runs on every filter change, and rebuilding every baseline
 * there made each click redo the whole table; a save or a queue change keeps the same posts array and reuses the result.
 */
const derived=new WeakMap<ContentPost[],{now:string;mode:WorkspaceData['mode'];posts:ContentPost[]}>();
export function derivePosts(data:WorkspaceData):ContentPost[]{
 const hit=derived.get(data.posts);if(hit&&hit.now===data.now&&hit.mode===data.mode)return hit.posts;
 const priors=priorBaselines(data.posts,inputOf);
 const posts=data.posts.map((p,i)=>{
 const ageHours=(Date.parse(data.now)-Date.parse(p.publishedAt))/3600000;
 const baseline=data.mode==='fixture'&&p.fixtureBaseline!==undefined?p.fixtureBaseline:priors[i].median;
 let multiple=p.sponsored?null:ratio(p.views,baseline);
 if(data.mode==='fixture'&&!p.sponsored&&p.fixtureMultiple!==undefined)multiple=p.fixtureMultiple;
 const bucket:ContentPost['bucket']=p.sponsored?'set-aside':p.views===null?'no-count':!Number.isFinite(ageHours)||ageHours<0?'no-baseline':ageHours<48?'too-early':multiple===null?'no-baseline':multiple<1?'below':'above';
 return {...p,baseline,multiple,ageHours,bucket};
 });
 derived.set(data.posts,{now:data.now,mode:data.mode,posts});
 return posts;
}
/** The studio time calendar day of a timestamp (lib/window.ts). */
export const day=(at:string)=>zoneDay(at);
export function inWindow(post:Pick<ContentPost,'publishedAt'>,days:number,now:string):boolean{return inZoneWindow(post.publishedAt,days,now);}
export function rankCreators(posts:ContentPost[]):CreatorSummary[]{
 const groups=new Map<string,ContentPost[]>();for(const p of posts){const key=p.creator+'|'+p.own;groups.set(key,[...(groups.get(key)??[]),p]);}
 const rows=[...groups.values()].map(rows=>{const measured=rows.filter(p=>!p.sponsored&&p.views!==null&&Number.isFinite(p.views)&&p.views>=0);return {creator:rows[0].creator,own:rows[0].own,platforms:[...new Set(rows.map(p=>p.platform))],median:median(measured.map(p=>p.views)),measured:measured.length,volume:rows.length,rank:null} as CreatorSummary;});
 rows.sort((a,b)=>Number(b.measured>=5)-Number(a.measured>=5)||(b.median??-1)-(a.median??-1)||a.creator.localeCompare(b.creator));let rank=0;return rows.map(r=>({...r,rank:r.measured>=5&&r.median!==null?++rank:null}));
}
/**
 * One day of the daily-gains series for a single platform. The all-platform `averaged` share must not stay on it: it can
 * exceed this platform's own gain, which made the Views gained card print a negative measured figure.
 */
export function onePlatform(s:Snapshot,platform:Platform):Snapshot{
 const averaged=s.averagedPlatforms?.[platform];
 return {...s,value:s.platforms?.[platform]??null,averaged,averagedFrom:averaged?s.averagedFrom:undefined,averagedThrough:averaged?s.averagedThrough:undefined};
}
export const lift=(post:ContentPost)=>post.sponsored?null:post.multiple;
/**
 * Watched creators with no post collected on any platform yet: a source added since its last scheduled scrape (example_creator_three and
 * example_creator_three, tier 2, read by the Sunday task). They are listed with that reason, not left out of the Creator list and the
 * Leaderboard as if they were not watched. Live data only; the sample preview has no sources.
 */
export const NOT_COLLECTED='No posts collected yet. A new source fills in after its next scheduled scrape.';
export function notCollected(data:Pick<WorkspaceData,'accounts'|'posts'|'mode'>):CreatorSummary[]{
 if(data.mode==='fixture')return [];
 const waiting=new Map<string,Platform[]>();
 for(const a of data.accounts??[])if(a.role!=='own'&&!data.posts.some(p=>!p.own&&p.creator===a.creator))waiting.set(a.creator,[...new Set([...waiting.get(a.creator)??[],a.platform])]);
 return [...waiting].sort(([a],[b])=>a.localeCompare(b)).map(([creator,platforms])=>({creator,own:false,platforms,median:null,measured:0,volume:0,rank:null}));
}
export function selectWorkspace(data:WorkspaceData,section:string,days:number,platform:string):{data:WorkspaceData;posts:ContentPost[]}{
 const today=day(data.now),fromKey=windowStartDay(days,data.now);
 const derived=derivePosts(data).map(p=>{if(!p.dailyGains)return p;const known=p.dailyGains.filter(s=>s.date>=fromKey&&s.date<=today&&s.value!==null);return {...p,gain:known.length?known.reduce((a,s)=>a+s.value!,0):null,gainAveraged:known.reduce((a,s)=>a+(s.averaged??0),0)};});
 const posts=derived.filter(p=>(platform==='All platforms'||p.platform===platform)&&inWindow(p,days,data.now));
 // The handoff supplies creator aggregates without the underlying 128+ records. Only use
 // these for their stated all-platform 30-day scope; narrower queries derive actual rows.
 const creators=section==='competitors'?data.creators:section==='overview'?(data.mode==='fixture'?data.creators:rankCreators(derived.filter(p=>inWindow(p,30,data.now)))):data.mode==='fixture'&&platform==='All platforms'&&days===30?data.creators:rankCreators(posts);
 const snapshots=data.snapshots.filter(s=>s.date.slice(0,10)>=fromKey&&s.date.slice(0,10)<=today).map(s=>platform==='All platforms'?s:onePlatform(s,platform as Platform));
 const queue=data.mode==='fixture'?data.queue:data.queue.map(q=>({...q,lift:derived.find(p=>p.id===q.postId)?.multiple??null}));
 return {data:{...data,posts:derived,creators,snapshots,queue},posts};
}

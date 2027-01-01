'use client';
import {useEffect,useLayoutEffect,useMemo,useState} from 'react';
import {usePathname,useSearchParams} from 'next/navigation';
import Link from 'next/link';
import type {ContentPost,QueueStatus,WorkspaceData,WorkspaceProvider} from '@/lib/content-workspace/model';
import {getProvider} from '@/lib/content-workspace/provider';
import {selectWorkspace} from '@/lib/content-workspace/metrics';
import {Shell,WindowControl,PlatformControl} from './shell';
import {channelSections,resolveRoute} from '@/lib/content-workspace/routes';
import {Card,Notice,Skeleton,ToastRegion,useToast} from './ui';
import {failureText} from '@/lib/client-api';
import {MyContent,Competitors,Leaderboard} from './tables';
import {Overview,Underperformers} from './panels';
import {Ideas} from './ideas';
import {UgcAccounts} from './ugc';
import {Wins} from './wins';
import {Decode} from './decode';
import {HotNow} from './hot';
import {NewFormats} from './formats';
import {PostDrawer} from './post-drawer';
import {ScrapeDialog} from './scrape-dialog';
import {LinkLookup} from './link-lookup';
import {GlobalSearch} from './search';
import {plainKeys} from '@/lib/content-workspace/copy';
import {Sources} from './sources';
import {CreatorPage} from './creator';
import {findCreator} from '@/lib/content-workspace/creator';
import {IDEA_WINDOWS} from '@/lib/content-workspace/ideas';
import TrialsPanel,{trialPosts} from '@/components/trials-panel';
const defaults:Record<string,number>={overview:14,posts:14,competitors:7,leaderboard:30,wins:30,decode:30,ugc:30,underperformers:30,ideas:30};
/** What the shell draws before the data arrives. Stamped with the real clock, so the header date is today while loading. */
const emptyData=(now:string):WorkspaceData=>({mode:'live',now,posts:[],creators:[],queue:[],snapshots:[],channels:[],freshness:{lastArrival:null,nextCollection:null,collecting:0,attention:0,off:0}});
export default function ContentWorkspace(){const path=usePathname()||'/';const query=useSearchParams();return <WorkspaceRoute path={path} fixture={query.get('fixture')==='handoff'}/>;}
function Preview(){return <main className="cw-main"><h1>Not available in the sample preview</h1><p className="cw-preview-note" role="note">This screen uses your live data. No live controls are loaded in preview mode.</p><Link className="cw-button" href="/?fixture=handoff">Return to the sample preview</Link></main>;}
export function WorkspaceRoute({path,fixture}:{path:string;fixture:boolean}){
 // The address is read by one function, shared with the server page that answers 404 for the ones the workspace has no page for.
 const {section,creator}=resolveRoute(path);
 if(fixture&&(section==='sources'||section==='trials'))return <Preview/>;
 // Changing data mode must discard the previous provider before any action can run.
 return <PaperWorkspace key={fixture?'fixture':'live'} section={section} fixture={fixture} creator={creator} path={path}/>;
}
/** The workspace inside its toast region, so every page, the drawer and the dialogs confirm writes the same way. */
function PaperWorkspace(props:{section:string;fixture:boolean;creator:string|null;path:string}){return <ToastRegion><Workspace {...props}/></ToastRegion>;}
/** Windows remembered for this tab, read once: invalid or foreign keys fall back to the page's default. */
function savedWindows():Record<string,number>{try{const saved=JSON.parse(sessionStorage.getItem('cw-windows-v1')||'null');if(saved&&typeof saved==='object')return {...defaults,...Object.fromEntries(Object.entries(saved).filter(([key,val])=>key in defaults&&[1,7,14,30,90].includes(Number(val))).map(([key,val])=>[key,Number(val)]))};}catch{/* storage refused: defaults */}return defaults;}
function Workspace({section,fixture,creator,path}:{section:string;fixture:boolean;creator:string|null;path:string}){const [data,setData]=useState<WorkspaceData|null>(null),[provider,setProvider]=useState<WorkspaceProvider|null>(null),[error,setError]=useState<string|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[detail,setDetail]=useState<ContentPost|null>(null),[platform,setPlatform]=useState('All platforms'),[windows,setWindows]=useState(defaults),[scraping,setScraping]=useState(false);
 const toast=useToast();
 // Read after mount, not during render: sessionStorage does not exist on the server render. A layout effect, so the saved
 // window is in place before the first paint after hydration; until it has been read no window is shown as pressed, where
 // the page default used to show pressed for about 140 ms before the saved one replaced it.
 const [windowsRead,setWindowsRead]=useState(false);
 // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-time read of browser storage, which the server render cannot do
 useLayoutEffect(()=>{setWindows(savedWindows());setWindowsRead(true);},[]);
 useEffect(()=>{const controller=new AbortController();let active=true;getProvider(fixture).then(async p=>{const next=await p.load(controller.signal);if(active){setProvider(p);setData(next);}}).catch(e=>{if(active)setError(failureText(e,'The workspace could not be loaded.'));}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;controller.abort();};},[fixture]);
 // Ideas reads the remake run, which accepts only its own windows; anything else stored for it falls back to 30 days.
 const days=section==='ideas'&&!(IDEA_WINDOWS as readonly number[]).includes(windows.ideas)?30:windows[section]??30;
 // A client navigation keeps this component, so a drawer left open would sit over the next page.
 const place=section+"|"+creator,[openOn,setOpenOn]=useState(place);
 if(openOn!==place){setOpenOn(place);setDetail(null);}
 // The creator in a /competitors/<creator> address, matched without case against the watchlist's own names.
 // undefined: no creator asked for; null: asked for one the data does not have, which is a not-found.
 const focus=creator===null?undefined:data?findCreator(data.posts,data.accounts,creator):undefined;
 // An unknown creator is a not-found page: the heading and controls say so, not just the body.
 const shown=focus===null?'not-found':section;
 const [blank]=useState(()=>emptyData(new Date().toISOString()));
 // The sidebar's channel buttons filter only the pages that read the loaded posts; elsewhere the filter is off, not just ignored by the page.
 const filtersByChannel=channelSections.includes(section),channel=filtersByChannel?platform:'All platforms';
 const selected=useMemo(()=>selectWorkspace(data??blank,section,days,channel),[data,blank,section,days,channel]);
 function changeWindow(next:number){const value={...windows,[section]:next};setWindows(value);try{sessionStorage.setItem('cw-windows-v1',JSON.stringify(value));}catch{}}
 // A settings change (source toggle, new competitor, import) changes what /api/data returns, so re-read it.
 async function reload(){if(!provider||fixture)return;try{setData(await provider.load());}catch(e){setError(failureText(e,'The workspace could not be reloaded.'));}}
 // Refresh sits at the top of Overview, so its failure shows in the page notice just under it; a success is a toast.
 async function sync(){if(!provider||busy)return;setBusy(true);setError(null);try{await provider.sync();if(!fixture)setData(await provider.load());toast(fixture?'Sample preview: no live sync was run.':'Refreshed from finished scrapes. Nothing was charged.');}catch(e){setError(failureText(e,'The refresh failed.'));}finally{setBusy(false);}}
 // Film-list writes throw back to the control that made them, so the message shows where the click was; success is a toast.
 const filmToast=(status:QueueStatus)=>toast(status==='Saved'?'Saved to your film list.':status==='Removed'?'Removed from your film list.':`Marked ${status.toLowerCase()} on your film list.`);
 async function save(post:ContentPost){if(!provider||busy||post.queueBlockedReason)return;setBusy(true);try{await provider.save(post,'Saved');setData(current=>current?{...current,queue:[...current.queue.filter(q=>q.postId!==post.id),{id:post.id,postId:post.id,hook:post.hook,creator:post.creator,lift:post.multiple,status:'Saved'}]}:current);filmToast('Saved');}finally{setBusy(false);}}
 async function queueStatus(id:string,status:QueueStatus){if(!data||!provider||busy)return;const item=data.queue.find(q=>q.id===id);if(!item)return;setBusy(true);try{if(!fixture){const post=data.posts.find(p=>p.id===item.postId)??data.lookups?.find(p=>p.id===item.postId);if(!post)throw new Error('The original post is not in the loaded data, so its film-list status was not changed. Reload the page and try again.');await provider.save(post,status);}setData(current=>current?{...current,queue:current.queue.map(q=>q.id===id?{...q,status}:q)}:current);filmToast(status);}finally{setBusy(false);}}
 async function setFilm(post:ContentPost,status:QueueStatus){if(!provider)return;await provider.save(post,status);setData(current=>{if(!current)return current;const rest=current.queue.filter(q=>q.postId!==post.id);const prior=current.queue.find(q=>q.postId===post.id);return {...current,queue:[...rest,{id:post.id,postId:post.id,hook:post.hook,creator:post.creator,lift:prior?.lift??post.multiple,status}]};});filmToast(status);}
 // A saved review replaces the row everywhere it is held, so the list behind the drawer and the Ideas
 // candidates reflect it without a reload. Baselines are left as they were; the review does not move them.
 function reviewed(post:ContentPost){setData(current=>current?{...current,posts:current.posts.map(p=>p.id===post.id?{...p,...post}:p),lookups:current.lookups?.map(p=>p.id===post.id?{...p,...post}:p)}:current);setDetail(post);}
 // A looked-up post opens straight in the drawer and joins `lookups`, never `posts`, so it can be saved
 // to the film list without entering any metric.
 function found(post:ContentPost){setData(current=>current?{...current,lookups:[post,...(current.lookups??[]).filter(p=>p.id!==post.id)]}:current);setDetail(post);}
 // A search hit opens in the drawer from the loaded rows, which carry the baseline and the film-list state the drawer reads.
 function openById(id:string){const post=selected.data.posts.find(p=>p.id===id)??data?.lookups?.find(p=>p.id===id);if(post)setDetail(post);return !!post;}
 const props={...selected,days,platform:channel,onPlatform:setPlatform,onOpen:setDetail,onSave:save,onQueueStatus:queueStatus,onSync:sync,onScrape:fixture?undefined:()=>setScraping(true),busy};
 return <><Shell section={shown} title={focus===null?undefined:focus??creator??undefined} heading={creator!==null&&focus!==null?['CREATOR',"Every tracked post from one creator, each measured against that creator's own usual."]:undefined} data={data??blank} fixture={fixture} onSync={fixture||!provider?undefined:()=>void sync()} syncing={busy} topbar={fixture?null:close=><><GlobalSearch onOpenPost={id=>{const opened=openById(id);if(opened)close();return opened;}} fixture={fixture}/>{provider?.lookup&&<LinkLookup lookup={provider.lookup} onFound={post=>{found(post);close();}}/>}</>} controls={<>{!['ideas','ugc','hot','formats','sources','trials','not-found'].includes(shown)&&<WindowControl days={days>30?30:days} onChange={changeWindow} pending={!windowsRead}/>}{shown==='ideas'&&<WindowControl days={days} onChange={changeWindow} options={IDEA_WINDOWS} pending={!windowsRead}/>}{['overview','competitors','leaderboard','wins','decode','underperformers'].includes(section)&&creator===null&&<PlatformControl value={platform} onChange={setPlatform}/>}</>}>
 {fixture&&<div className="cw-preview-note" role="note">Sample preview · sample data, not your live analytics</div>}
 {data?.syncError&&<Notice kind="info">Last sync: {plainKeys(data.syncError)} Refresh on Overview re-reads the finished scrapes for free.</Notice>}{error&&<Notice onRetry={data?()=>void reload():()=>location.reload()} onDismiss={()=>setError(null)}>{error}</Notice>}
 {section==='ugc'?<UgcAccounts fixture={fixture}/>:section==='hot'?<HotNow fixture={fixture}/>:section==='formats'?<NewFormats fixture={fixture}/>:section==='sources'?<Sources posts={data?.posts??[]} loading={loading} onChanged={()=>void reload()}/>:section==='trials'?<TrialsPanel posts={trialPosts(data?.posts??[])} loading={loading}/>:loading?<Skeleton/>:data?<>{section==='overview'&&<Overview {...props}/>} {section==='posts'&&<MyContent {...props}/>} {section==='competitors'&&(creator===null?<Competitors {...props}/>:focus?<CreatorPage creator={focus} posts={selected.data.posts} accounts={data.accounts} days={days} now={data.now} fixture={fixture} onOpen={setDetail}/>:<NotFound path={path} fixture={fixture}/>)} {section==='not-found'&&<NotFound path={path} fixture={fixture}/>} {section==='leaderboard'&&<Leaderboard {...props}/>} {section==='wins'&&<Wins {...props}/>} {section==='decode'&&<Decode {...props}/>} {section==='underperformers'&&<Underperformers {...props}/>} {section==='ideas'&&<Ideas {...props}/>}</>:null}
 {!fixture&&<ScrapeDialog open={scraping} onClose={()=>setScraping(false)} onFinished={async()=>{if(provider)setData(await provider.load());}}/>}</Shell><PostDrawer post={detail} mode={fixture?'fixture':'live'} remakeDays={(IDEA_WINDOWS as readonly number[]).includes(windows.ideas)?windows.ideas:30} onClose={()=>setDetail(null)} onReviewed={fixture?undefined:reviewed} film={fixture||!detail?undefined:{status:data?.queue.find(q=>q.postId===detail.id)?.status??null,onSet:setFilm}}/></>;
}

/** An address the workspace has no page for. Inside the shell, so the sidebar is still the way out. */
export function NotFound({path,fixture}:{path:string;fixture:boolean}){return <Card className="cw-not-found"><p>Nothing lives at <code>{path}</code>. It may be an old link{path.startsWith('/competitors/')?', or a creator who is not on the watchlist':''}.</p><Link className="cw-button cw-primary" href={fixture?'/?fixture=handoff':'/'}>Back to Overview</Link></Card>;}

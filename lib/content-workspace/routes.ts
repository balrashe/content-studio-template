/**
 * Every address the workspace answers, in one place the server page and the client shell both read. The shell adds an icon
 * to each row (components/content-workspace/shell.tsx); nothing else about a route is defined twice.
 */
export const ownPaths=[['overview','Overview','/'],['posts','My content','/posts'],['hot','Hot now','/hot'],['competitors','Competitors','/competitors'],['leaderboard','Leaderboard','/leaderboard'],['wins','What wins','/wins'],['decode','Decode','/decode'],['formats','Format radar','/formats'],['underperformers','Underperformers','/underperformers'],['ideas','Ideas','/ideas']] as const;
export const ugcPaths=[['ugc','UGC overview','/ugc']] as const;
/** Pages kept out of the main list: trial reels and settings are visited, not browsed. Both are Studio mode. */
export const utilityPaths=[['trials','Trial reels','/trials'],['sources','Settings & sources','/sources']] as const;
/** Every section the workspace can draw. Anything else is the not-found view. */
export const knownSections:string[]=[...ownPaths,...ugcPaths,...utilityPaths].map(r=>r[0]);
/** Retired addresses land on the page that replaced them: the theme radar is What wins, head to head is the Leaderboard. */
export const retired:Record<string,string>={remakes:'ideas',hooks:'wins',themes:'wins',compare:'leaderboard'};
/**
 * The sections the sidebar's channel buttons filter. The rest read their own data (Ideas judges a run on the server, Hot now
 * and New formats read collected stories, Sources and Trial reels are settings), so a channel pressed there would change
 * nothing; the buttons are switched off on them and the filter is not applied.
 */
export const channelSections:string[]=['overview','posts','competitors','leaderboard','wins','decode','underperformers'];

const decode=(v:string)=>{try{return decodeURIComponent(v);}catch{return null;}};
/**
 * What an address is: a section (`not-found` when the workspace has none), the creator whose page `/competitors/<creator>`
 * asks for, and where a retired address now lives.
 */
export function resolveRoute(path:string):{section:string;creator:string|null;redirect:string|null}{
 const parts=path.split('/').filter(Boolean),raw=parts[0]||'overview',target=retired[raw]??raw;
 const creator=target==='competitors'&&parts.length===2?decode(parts[1]):null;
 const section=!knownSections.includes(target)||(parts.length>1&&!creator)?'not-found':target;
 return {section,creator,redirect:retired[raw]&&section!=='not-found'?'/'+target:null};
}

/** The browser tab's title: the page first, so tabs, history and a screen reader tell the pages apart. */
export const documentTitle=(page:string)=>`${page} | Content Studio`;

/**
 * Production formats: HOW a short video is made, as opposed to what it says. A person talking to camera, a person over a
 * screen recording, green screen over an article, a split screen, an acted skit, a voice over b-roll, and so on. The owner
 * means exactly this by "format", and some of them (split screen, skits) the owner does not make and does not want
 * the radar to list. Pure on purpose: the page, the Worker and the tests all read the same words.
 *
 * This is the fourth word list in the app, and it is not the same as the other three: the radar's hook | structure |
 * delivery key (lib/new-formats-rank.ts), the watchlist's `jev.visual` and `jev.structure` (lib/jev.ts), and the named
 * formulas (lib/creative-formats.ts). A formula says WHICH recognisable script a video copies; a production format says
 * how it was filmed. The page shows both and never pretends one is the other.
 */
export const PRODUCTION_FORMATS=[
 {id:'talking_to_camera',label:'talking to camera',meaning:'A person talks straight to the camera and nothing else carries the video'},
 {id:'screen_recording',label:'over a screen recording',meaning:'A voice, or the person on a small camera, talks over a screen recording: an app, a website or a code editor'},
 {id:'green_screen',label:'green screen over a post',meaning:'A person talks in front of an article, post, screenshot or clip shown behind them'},
 {id:'split_screen',label:'split screen',meaning:'The frame is split into two parts: the person on one half and other footage, a game or another clip on the other half'},
 {id:'skit',label:'skit or acted scene',meaning:'An acted scene: people playing characters or acting out a situation'},
 {id:'voiceover_broll',label:'voice over b-roll',meaning:'A voice over stock footage, clips or b-roll with nobody on camera'},
 {id:'text_on_screen',label:'text on screen with music',meaning:'Words on screen over music or footage, with nobody speaking'},
 {id:'podcast_clip',label:'podcast or interview clip',meaning:'A clip of a podcast or a long interview: two or more people in a studio or on a call'},
 {id:'street_interview',label:'street interview',meaning:'Someone asks strangers questions in public, microphone in hand'},
 {id:'slideshow',label:'slideshow',meaning:'A sequence of still images or slides'},
 {id:'other',label:'another way of making it',meaning:'Made in a way none of the others describe'},
 {id:'cannot_tell',label:'cannot tell',meaning:'The inputs do not show how the video is made'}
] as const;
export type ProductionFormat=typeof PRODUCTION_FORMATS[number]['id'];
export const PRODUCTION_IDS:string[]=PRODUCTION_FORMATS.map(f=>f.id);
export const productionLabel=(id:string|null|undefined)=>PRODUCTION_FORMATS.find(f=>f.id===id)?.label??'not judged yet';
/** The ids the owner may list as unwanted: every real format, never "cannot tell". */
export const excludable=(id:string)=>PRODUCTION_IDS.includes(id)&&id!=='cannot_tell';

/** A production answer as the gate reads it: the format and the probability Jev gave it. Below the confidence cut it is already "cannot_tell". */
export type ProductionPick={format:ProductionFormat;confidence:number};

/**
 * "split screen, skit or acted scene": the unwanted list in words. Unknown ids in the settings file are dropped here,
 * so a typo can never hide every reel; `ignored` lists them so the page can say so.
 */
export function excludedFormats(raw:unknown):{ids:string[];ignored:string[]}{
 const list=Array.isArray(raw)?raw.filter((x):x is string=>typeof x==='string').map(x=>x.trim()).filter(Boolean):[];
 return {ids:[...new Set(list.filter(excludable))],ignored:[...new Set(list.filter(x=>!excludable(x)))]};
}

/** Kept reels grouped for the page: how many of each production format, and each Decode formula with its reels. */
export type FormatGroups<T>={production:{id:string;label:string;count:number}[];formulas:{key:string;label:string;reels:T[];accounts:number;production:{id:string;label:string;count:number}[]}[]};
type Grouped={channel_id:string;production:{format:string}|null;formula:{id:string;label:string}|null};
const tally=(ids:string[])=>{const m=new Map<string,number>();for(const id of ids)m.set(id,(m.get(id)??0)+1);return [...m].map(([id,count])=>({id,label:id==='not_judged'?'not judged yet':productionLabel(id),count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label));};
/** `none` and an unlabelled reel are one group, named as what it is: no Decode formula. Order: the formulas with the most accounts first. */
export function groupFormats<T extends Grouped>(reels:T[],noFormatLabel:string,unlabelledLabel:string):FormatGroups<T>{
 const by=new Map<string,{label:string;reels:T[]}>();
 for(const r of reels){const key=r.formula?r.formula.id:'unlabelled',label=r.formula?(r.formula.id==='none'?noFormatLabel:r.formula.label):unlabelledLabel;const g=by.get(key)??{label,reels:[]};g.reels.push(r);by.set(key,g);}
 const idOf=(r:Grouped)=>r.production?.format??'not_judged';
 return {production:tally(reels.map(idOf)),
  formulas:[...by].map(([key,g])=>({key,label:g.label,reels:g.reels,accounts:new Set(g.reels.map(r=>r.channel_id)).size,production:tally(g.reels.map(idOf))}))
   .sort((a,b)=>{const rank=(k:string)=>k==='none'?2:k==='unlabelled'?3:1;return rank(a.key)-rank(b.key)||b.accounts-a.accounts||b.reels.length-a.reels.length;})};
}

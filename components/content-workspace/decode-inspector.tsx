'use client';
import type {ContentPost,ScreenProps} from '@/lib/content-workspace/model';
import {isNew,topicKeyOf,topicName,MIN_CREATIVE_CONFIDENCE,type DecodeTopic} from '@/lib/content-workspace/decode';
import {creativeLabel} from '@/lib/creative-formats';
import {withDetail} from '@/lib/content-workspace/provider';
import {plainKeys} from '@/lib/content-workspace/copy';
import {ago,compact,dayYear,percent,ratio} from '@/lib/format';
import {Dot,Hook,Notice,RowThumb,platformNames} from './ui';
import {CreatorLink} from './creator-link';
import {NicheMark} from './niche-feedback';
import {ClampText} from './clamp-text';
import {usePostDetail} from './remake';
import {chipOf,type CoverView} from '@/lib/cover-view';
import {coverOf,DROPS,HOOKS,transcribable,type NicheTools,type OutsideActions} from './decode-shortlist';

/**
 * The Inspector: the one video the page is looking at, with its detail and the things the owner can do to it. Pressing a card, a dot on
 * the picture or a format picks the video; nothing here runs until a button is pressed, and the one button that spends carries its price.
 * Wide: a sticky glass column beside the list. Under 1020px it is a drawer from the bottom that opens on a pick (decode.css).
 */
export function DecodeInspector({post,now,fixture,live,acts,niche,topic,covers,open,onClose,onOpen}:{covers?:Record<string,CoverView>;post:ContentPost|null;now:string;fixture:boolean;live:boolean;acts:OutsideActions;niche?:NicheTools;topic:DecodeTopic;open:boolean;onClose:()=>void;onOpen:ScreenProps['onOpen']}){
 return <aside className="dc-inspector" aria-label="Inspector" data-open={open}>
  <div className="dc-ins-head"><span className="dc-ins-label">INSPECTOR</span><button type="button" className="cw-button cw-small dc-ins-close" onClick={onClose}>Close</button></div>
  {post?<InspectorBody key={post.id} post={post} now={now} fixture={fixture} live={live} acts={acts} niche={niche} topic={topic} cover={chipOf(coverOf(covers,post))} onOpen={onOpen}/>:<p className="dc-ins-empty">Pick a video to see it here.</p>}
 </aside>;
}

export function InspectorBody({post,now,fixture,live,acts,niche,topic,cover=null,onOpen}:{cover?:string|null;post:ContentPost;now:string;fixture:boolean;live:boolean;acts:OutsideActions;niche?:NicheTools;topic:DecodeTopic;onOpen:ScreenProps['onOpen']}){
 // The listed row carries no script; this reads the one post's (lib/posts-read.ts) and shows the caption meanwhile.
 const detail=usePostDetail(post,fixture?'fixture':'live'),p=detail.post?withDetail(post,detail.post):post;
 const d=p.deep,conf=p.creativeConfidence??0,script=p.transcript.map(b=>b.text).join(' ').slice(0,700),usual=p.outside?null:p.multiple;
 const canBuy=live&&acts.canBuy,unsure=d?.screen.verdict==='unsure';
 return <div className="dc-ins-body">
  <span className="cw-eyebrow">{p.own?'YOUR VIDEO':p.outside?'OUTSIDE VIDEO · '+p.outside.foundBy.toUpperCase():'ON YOUR WATCHLIST'}{isNew(p.firstSeenAt,now)&&<span className="dc-new"> NEW · first seen {ago(p.firstSeenAt!,now)}</span>}</span>
  <div className="dc-who"><RowThumb id={p.id} src={p.thumbnail} platform={p.platform} url={p.url} alt={p.hook||p.creator} className="dc-thumb"/><div><b>{p.outside?p.creator:<CreatorLink creator={p.creator} own={p.own} fixture={fixture}/>}</b><span><Dot platform={p.platform}/>{platformNames[p.platform]} · {dayYear(p.publishedAt)}</span></div></div>
  <div><span className="cw-eyebrow">OPENING HOOK</span><p className="dc-hook"><ClampText lines={3}><Hook post={p}/></ClampText></p></div>
  <div className="dc-stats"><div><span className="cw-eyebrow">VIEWS</span><b>{compact(p.views)}</b></div><div><span className="cw-eyebrow">VS USUAL</span><b className={usual!==null&&usual>=1?'dc-up':undefined}>{p.outside?'no usual':ratio(usual)}</b></div><div><span className="cw-eyebrow">LIKES</span><b>{compact(p.likes)}</b></div><div><span className="cw-eyebrow">FORMAT</span><b>{p.creative?creativeLabel(p.creative):'not labelled'}</b></div></div>
  <div className="dc-pills">{cover&&<span className="dc-pill dc-cover-pill">{cover}</span>}{p.creative?<span className="dc-pill">Jev {conf>=.7?'sure':conf>=MIN_CREATIVE_CONFIDENCE?'fairly sure':'unsure, not ranked'} · {Math.round(conf*100)}%</span>:<span className="dc-pill">Not labelled by Jev yet, so not in any format</span>}{(p.commentGate??0)>=.5&&<span className="dc-pill">comment-keyword gate</span>}{unsure&&<span className="dc-pill dc-pill-watch">{`not sure: ${d!.screen.reasons.join(', ')}`}</span>}</div>
  {(p.wide||topic==='any')&&<div className="dc-pills">{p.wide?<><span className="dc-pill">{topicName(topicKeyOf(p))}</span><span className="dc-pill" title="How well this video's format and hook could be remade as a video about AI tools, building with AI or security by one person talking to the camera. Jev's guess from the caption.">{`remake fit ${percent(p.wide.remake_fit)}`}</span></>:<><span className="dc-pill">no topic label yet</span><span className="dc-pill">remake fit unknown</span></>}</div>}
  {d&&<p className="dc-ins-line">{HOOKS[d.hook_type]??d.hook_type} · {d.dropoff_risk&&d.dropoff_risk!=='cannot_tell'?DROPS[d.dropoff_risk]??d.dropoff_risk:'Drop-off: needs a transcript'}</p>}
  <div><span className="cw-eyebrow">{script?'SPOKEN SCRIPT':detail.loading?'CAPTION · READING THE SCRIPT':'CAPTION · NO TRANSCRIPT YET'}</span><p className="dc-script"><ClampText lines={5}>{script||p.caption||'Nothing collected.'}</ClampText></p></div>
  {acts.error&&<Notice onDismiss={()=>acts.setError(null)}>{plainKeys(acts.error)}</Notice>}
  <div className="dc-ins-actions">
   {p.outside&&canBuy&&transcribable(p)&&<button type="button" className="cw-button cw-primary cw-small dc-buy" disabled={!!acts.busy} onClick={()=>void acts.transcribe(p)} title="Buys this video's script through the link lookup, about half a cent. A video already looked up is free.">{acts.busy==='t:'+p.id?'Buying…':'Transcribe · about ½¢'}</button>}
   {p.url&&<a className="cw-button cw-small" href={p.url} target="_blank" rel="noopener noreferrer">Watch ↗</a>}
   {!p.outside&&<button type="button" className="cw-button cw-small" onClick={()=>onOpen(p)}>Open full details</button>}
   {p.outside&&canBuy&&<button type="button" className="cw-button cw-small" aria-label="Remove this creator from the outside feed" disabled={!!acts.busy} onClick={()=>void acts.creatorAction('remove',p.platform,p.creator)} title="Take this creator out of the outside feed">Remove</button>}
  </div>
  {niche&&<div className="dc-ins-niche"><NicheMark subject={niche.subjectOf(p)} book={niche.book} actions={niche.actions} variant="compact"/></div>}
 </div>;
}

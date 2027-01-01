'use client';
import {useState,type MouseEvent,type ReactNode} from 'react';
import {ExternalLink,Eye} from 'lucide-react';
import type {ContentPost,ScreenProps} from '@/lib/content-workspace/model';
import {failureText} from '@/lib/client-api';
import {useToast} from './ui';

/** A press on a post row's empty space or text opens the post; a press on one of its own buttons, links or fields does only what that control does. */
export const rowClick=(open:()=>void)=>(e:MouseEvent<HTMLElement>)=>{if(!(e.target as HTMLElement).closest('a,button,select,input,textarea,summary'))open();};
const ICON={size:16,strokeWidth:1.9,'aria-hidden':true} as const;

/**
 * The hover options of a post row or card: Watch (the post's own URL, a new tab) and Details (the page's existing drawer or Inspector),
 * plus any further buttons the surface already has a handler for. Shown on hover and on keyboard focus, and always on a touch screen
 * (polish.css). Icon buttons with a name and a tooltip, because this owner wants fewer words. A press stops here, so a card that is
 * itself clickable does not also fire.
 */
export function QuickActions({url,label,onDetails,children}:{url?:string|null;label:string;onDetails?:()=>void;children?:ReactNode}){
 const name=label.trim().slice(0,60)||'this post';
 return <span className="cw-qa" role="group" aria-label={'Quick actions for '+name} onClick={e=>e.stopPropagation()}>
  {url&&<a className="cw-qa-btn" href={url} target="_blank" rel="noopener noreferrer" aria-label={'Watch '+name+' (opens a new tab)'} title="Watch"><ExternalLink {...ICON}/></a>}
  {onDetails&&<button type="button" className="cw-qa-btn" onClick={onDetails} aria-label={'Details for '+name} title="Details"><Eye {...ICON}/></button>}
  {children}
 </span>;
}

/**
 * The bookmark: saves the post to the film list, or takes it off again. The write is the page's own (onSave and onQueueStatus), so a
 * failure is said beside the control that made it, not swallowed. A post the list cannot take says why on the button. `compact` is the
 * quick-action form (an icon in a row); its failure is a toast, since a row has no room for a line of text.
 */
export function FilmSave({post,data,onSave,onQueueStatus,busy,compact=false}:{post:ContentPost;data:ScreenProps['data'];onSave:ScreenProps['onSave'];onQueueStatus:ScreenProps['onQueueStatus'];busy:boolean;compact?:boolean}){
 const [error,setError]=useState<string|null>(null),toast=useToast(),entry=data.queue.find(q=>q.postId===post.id&&q.status!=='Removed'),blocked=!entry&&post.queueBlockedReason;
 async function toggle(){setError(null);try{if(entry)await onQueueStatus(entry.id,'Removed');else await onSave(post);}catch(e){const text=failureText(e,'The film list was not changed.');if(compact)toast(text);else setError(text);}}
 return <><button type="button" className={compact?'cw-qa-btn':'cw-button cw-iconbtn'} aria-pressed={!!entry} aria-label={entry?'Remove from film list':'Save to film list'} title={blocked||(entry?'Remove from film list':'Save to film list')} disabled={busy||!!blocked} onClick={()=>void toggle()}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill={entry?'currentColor':'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M6 4h12v17l-6-4-6 4z"/></svg></button>{error&&<span className="cw-vmeta" role="alert">{error}</span>}</>;
}

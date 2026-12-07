'use client';
import type {ReactNode} from 'react';
import Link from 'next/link';

/** A creator's page. The owner has none of your own: your name leads to My content. */
export const creatorHref=(creator:string,own=false,fixture=false)=>(own?'/posts':'/competitors/'+encodeURIComponent(creator))+(fixture?'?fixture=handoff':'');
/** A creator's name as a link to their page, used wherever a competitor is named outside a button. */
export function CreatorLink({creator,own=false,fixture=false,className='',children}:{creator:string;own?:boolean;fixture?:boolean;className?:string;children?:ReactNode}){
 return <Link className={'cw-creator-link '+className} href={creatorHref(creator,own,fixture)} title={own?'Your posts':`${creator}: their page`}>{children??creator}</Link>;
}

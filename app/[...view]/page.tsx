import {env} from 'cloudflare:workers';
import {notFound,redirect} from 'next/navigation';
import ContentWorkspace from '@/components/content-workspace';
import {EarlyData} from '@/components/early-data';
import {resolveRoute} from '@/lib/content-workspace/routes';
import {creatorIsKnown} from '@/lib/creator-known';

// An address the workspace has no page for answers HTTP 404, not a 200 that draws a not-found screen, and a retired one is a
// redirect to the page that replaced it, so the address bar and the history say where the owner is. A creator's page
// (/competitors/<name>) is checked against the watched creators here (lib/creator-known.ts), so an unknown name is a 404
// too. The sample preview (?fixture=handoff) has its own creators that no table knows, and a database that cannot be read
// decides nothing, so both are still judged in the browser once the data is loaded.
export default async function Page({params,searchParams}:{params:Promise<{view:string[]}>;searchParams?:Promise<Record<string,string|string[]|undefined>>}){
 const {section,creator,redirect:to}=resolveRoute('/'+(await params).view.join('/'));
 if(to)redirect(to);
 if(section==='not-found')notFound();
 if(creator!==null&&(await searchParams)?.fixture!=='handoff'&&await creatorIsKnown((env as unknown as {DB?:D1Database}).DB,creator)===false)notFound();
 return <><EarlyData/><ContentWorkspace/></>;
}

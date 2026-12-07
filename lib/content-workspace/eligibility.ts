import {type Post,type Source} from '../model';
import {isResearchOnly} from '../research-only';
/** Mirror the existing queue admission contract; the API remains authoritative. */
export function queueBlockedReason(post:Post,sources:Source[]):string|null{
 const source=sources.find(s=>s.id===post.account_id);
 // The page also honours the sponsored verdict ingest stored on the post, as it did before the rule was shared; the API
 // reads the raw record only. Ingest derives both from the same record, so they agree on every collected post.
 if(isResearchOnly(post,source?.source_role)||post.sponsored)return 'Research only: this is not an organic competitor remake candidate.';
 return null;
}

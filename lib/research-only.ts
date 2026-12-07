import {accounts,type Post} from './model.ts';
import {isSponsored} from './sponsored.ts';

/**
 * Which posts are research material and never something to film. One rule, read by the film-list
 * write (lib/queue-save.ts), the dashboard's save button (lib/content-workspace/eligibility.ts) and
 * the remake run (lib/remake.ts, which the agent brief reads), so a source cannot be refused by one
 * and recommended by another.
 *
 * Idea-only: a creator the owner studies for ideas but has said not to copy (the idea-only creator). The flag
 * lives on the account in lib/model.ts and is projected into sources.source_role by
 * lib/sources.ts; either one is enough, so a caller without the sources table still gets it right.
 */
export const isIdeaOnly=(accountId:string,sourceRole?:string|null)=>sourceRole==='idea_only'||!!accounts.find(a=>a.id===accountId)?.ideaOnly;

/**
 * Research-only: your own post, an idea-only source, or a paid partnership read from the raw
 * source record. Reach that was bought says nothing about the hook, and your own posts are not
 * competitor evidence.
 */
export const isResearchOnly=(post:Pick<Post,'own'|'account_id'|'raw'>,sourceRole?:string|null)=>post.own||isIdeaOnly(post.account_id,sourceRole)||isSponsored(post.raw);

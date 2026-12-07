import {z} from 'zod';
export const formatClass=z.enum(['talking head','screen','list','comment-gate','ranking','carousel','other','missing']);
export const postInput=z.object({id:z.string().min(1).max(200),account_id:z.string(),published_at:z.string().datetime(),observed_at:z.string().datetime(),url:z.string().url(),views:z.number().int().nonnegative().nullable(),likes:z.number().int().nonnegative().nullable(),comments:z.number().int().nonnegative().nullable(),saves:z.number().int().nonnegative().nullable(),hook:z.string().max(1500).nullable(),hook_source:z.enum(['caption','manual','transcript']).nullable().default(null),format_class:formatClass,cta_type:z.string().max(100).nullable(),cta_keyword:z.string().max(100).nullable(),theme:z.string().max(150).nullable(),theme_tags:z.array(z.string().max(60)).max(20).default([]),human_reviewed:z.boolean().default(false),duration:z.number().nonnegative().nullable(),on_screen:z.string().max(2000).nullable(),beats:z.array(z.string().max(500)).max(30),why:z.string().max(2000).nullable(),missing_reason:z.string().max(2000).nullable(),raw:z.unknown()});
export const importInput=z.object({posts:z.array(postInput).max(500),runs:z.array(z.object({account_id:z.string(),status:z.enum(['succeeded','failed','missing','stale']),reason:z.string().nullable(),posts_count:z.number().int().nonnegative()})).max(100).default([])});
// Manual review payload for PATCH /api/posts/[id]. Every field is optional; only what is sent is changed.
export const reviewInput=z.object({expected_version:z.number().int().nonnegative(),hook:z.string().max(1500).nullable().optional(),format_class:formatClass.optional(),cta_type:z.enum(['keyword_comment','any_comment','link_in_bio','none']).nullable().optional(),cta_keyword:z.string().max(100).nullable().optional(),theme_tags:z.array(z.string().max(60)).max(20).optional(),theme:z.string().max(150).nullable().optional(),beats:z.array(z.string().max(500)).max(30).optional(),why:z.string().max(2000).nullable().optional(),on_screen:z.string().max(2000).nullable().optional()}).refine(v=>Object.keys(v).length>1,{message:'Send at least one field to update'});
export const sourceInput=z.object({id:z.string().min(1).max(200),enabled:z.boolean().optional(),action:z.enum(['test']).optional()}).refine(v=>v.enabled!==undefined||v.action!==undefined,{message:'Send either enabled or action'});
// POST /api/transcribe. Three modes, most specific first.
//   {"mode":"backlog"}  every post still missing a script, oldest first, chunked and resumable.
//   {"post_id":"..."}   that one post, on your explicit request, outlier or not.
//   {} or {"limit":n}   the nightly outlier-ranked batch, unchanged.
// `limit` means "posts this call may buy" in backlog mode and "narrow the nightly run" in batch
// mode, so its ceiling differs; lib/transcripts.ts clamps both. Every field must be declared here
// or zod strips it and a single-post click silently starts a whole batch.
export const transcribeInput=z.object({mode:z.enum(['backlog']).optional(),limit:z.number().int().positive().max(700).optional(),chunk:z.number().int().positive().max(50).optional(),post_id:z.string().min(1).max(200).optional()}).default({});
// POST /api/competitors adds a competitor; PATCH toggles one. `profile` is whatever a person
// pasted, messy on purpose: lib/competitors.ts is what turns it into a bare handle, so this schema
// only guards length and shape. Rejecting a bad profile here would lose the readable reason.
export const platformName=z.enum(['Instagram','TikTok','YouTube','Facebook']);
export const competitorInput=z.object({profile:z.string().min(1).max(500),platform:platformName,tier:z.number().int().min(1).max(3).default(2),add_to_task:z.boolean().default(true)});
// `in_task:false` drops the profile from the shared Apify task input. It never deletes a post:
// posts already collected stay, and the account simply stops gaining new ones.
export const competitorUpdateInput=z.object({account_id:z.string().min(1).max(200),enabled:z.boolean().optional(),in_task:z.boolean().optional()}).refine(v=>v.enabled!==undefined||v.in_task!==undefined,{message:'Send enabled, in_task, or both'});
// Manual trial reel entry. A trial reel cannot be scraped, so these rows are typed by a human and
// arrive one field at a time as the numbers climb. Every metric is therefore nullable and stays
// null: zod must never coerce an omitted field into 0, which is why each one is declared
// `.nullable()` with a null default rather than given a numeric fallback.
const trialMetric=z.number().int().nonnegative().max(1_000_000_000).nullable();
const trialPlatform=z.enum(['Instagram','TikTok']);
export const trialInput=z.object({platform:trialPlatform.default('Instagram'),reel:z.string().max(500).nullable().default(null),published_at:z.string().min(8).max(40),views:trialMetric.default(null),likes:trialMetric.default(null),comments:trialMetric.default(null),shares:trialMetric.default(null),saves:trialMetric.default(null),hook:z.string().max(1500).nullable().default(null),theme:z.string().max(150).nullable().default(null),format_class:formatClass.nullable().default(null),note:z.string().max(2000).nullable().default(null)}).refine(v=>[v.views,v.likes,v.comments,v.shares,v.saves].some(x=>typeof x==='number'),{message:'Enter at least one metric. A trial with no numbers records nothing, and an empty field is kept unknown rather than saved as zero.'});
// PATCH sends only what changed, because the owner checks back as the views climb and re-sending
// the whole row would overwrite a field they never looked at. `linked_post_id` is the explicit
// "this trial was published to the grid and became that post" action; it is never inferred.
export const trialUpdateInput=z.object({id:z.string().min(1).max(200),platform:trialPlatform.optional(),reel:z.string().max(500).nullable().optional(),published_at:z.string().min(8).max(40).optional(),views:trialMetric.optional(),likes:trialMetric.optional(),comments:trialMetric.optional(),shares:trialMetric.optional(),saves:trialMetric.optional(),hook:z.string().max(1500).nullable().optional(),theme:z.string().max(150).nullable().optional(),format_class:formatClass.nullable().optional(),note:z.string().max(2000).nullable().optional(),linked_post_id:z.string().max(200).nullable().optional()}).refine(v=>Object.keys(v).length>1,{message:'Send at least one field to update'});

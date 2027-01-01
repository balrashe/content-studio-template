import {sqliteTable,text,integer,real,index,primaryKey} from 'drizzle-orm/sqlite-core';
export const creators=sqliteTable('creators',{id:text('id').primaryKey(),ideaOnly:integer('idea_only').notNull().default(0)});
export const platformAccounts=sqliteTable('accounts',{id:text('id').primaryKey(),creator:text('creator').notNull(),handle:text('handle').notNull(),platform:text('platform').notNull(),tier:integer('tier').notNull(),own:integer('own').notNull().default(0),url:text('url')});
export const sources=sqliteTable('sources',{id:text('id').primaryKey(),handle:text('handle').notNull(),platform:text('platform').notNull(),url:text('url'),enabled:integer('enabled').notNull().default(0),sourceRole:text('source_role').notNull().default('competitor'),sourceType:text('source_type').notNull().default('apify'),configEnabled:integer('config_enabled').notNull().default(0),lastTestedAt:text('last_tested_at'),lastError:text('last_error'),lastRunAt:text('last_run_at'),lastRunStatus:text('last_run_status'),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()});
export const posts=sqliteTable('posts',{id:text('id').primaryKey(),accountId:text('account_id').notNull(),publishedAt:text('published_at').notNull(),url:text('url').notNull(),formatClass:text('format_class').notNull(),hook:text('hook'),hookSource:text('hook_source'),humanReviewed:integer('human_reviewed').notNull().default(0),ctaType:text('cta_type'),ctaKeyword:text('cta_keyword'),theme:text('theme'),transcript:text('transcript'),transcriptSource:text('transcript_source'),viewsVsFloor:real('views_vs_floor'),isOutlier:integer('is_outlier'),sponsored:integer('sponsored').notNull().default(0),sponsoredReason:text('sponsored_reason'),payload:text('payload').notNull()},t=>[index('posts_account_published').on(t.accountId,t.publishedAt),index('posts_published').on(t.publishedAt),index('posts_url').on(t.url)]);
export const snapshots=sqliteTable('metric_snapshots',{id:text('id').primaryKey(),postId:text('post_id').notNull(),observedAt:text('observed_at').notNull(),views:integer('views'),likes:integer('likes'),comments:integer('comments'),saves:integer('saves'),raw:text('raw').notNull()},t=>[index('snapshots_observed').on(t.observedAt),index('snapshots_post_observed').on(t.postId,t.observedAt)]);
export const themes=sqliteTable('themes',{id:text('id').primaryKey(),label:text('label').notNull()});
export const queue=sqliteTable('remake_queue',{postId:text('post_id').primaryKey(),status:text('status').notNull(),updatedAt:text('updated_at').notNull()});
export const runs=sqliteTable('scrape_runs',{id:text('id').primaryKey(),accountId:text('account_id').notNull(),status:text('status').notNull(),reason:text('reason'),startedAt:text('started_at').notNull(),postsCount:integer('posts_count').notNull().default(0)},t=>[
 // The dashboard reads the newest 100 runs on every load (app/api/data/route.ts); without this it scanned and sorted every row.
 index('scrape_runs_started').on(t.startedAt)]);
export const dailyJobs=sqliteTable('daily_jobs',{id:text('id').primaryKey(),status:text('status').notNull(),startedAt:text('started_at').notNull(),finishedAt:text('finished_at'),detail:text('detail')});
export const brainDocuments=sqliteTable('brain_documents',{id:text('id').primaryKey(),title:text('title').notNull(),content:text('content').notNull(),origin:text('origin').notNull(),referenceAt:text('reference_at').notNull(),importedAt:text('imported_at').notNull()});
// Competitors added through the dashboard form. The Worker cannot write config/sources.json, so
// this table is the runtime half of that file: `field_map` is copied from a sibling entry there,
// and lib/sources.ts projects each row into the same `sources` table the static accounts use.
export const competitors=sqliteTable('competitors',{accountId:text('account_id').primaryKey(),creator:text('creator').notNull(),handle:text('handle').notNull(),platform:text('platform').notNull(),tier:integer('tier').notNull().default(2),url:text('url'),sourceType:text('source_type').notNull().default('apify'),sharedTaskEnv:text('shared_task_env'),requireVideo:integer('require_video').notNull().default(0),fieldMap:text('field_map').notNull(),inheritedFrom:text('inherited_from'),enabled:integer('enabled').notNull().default(1),inTask:integer('in_task').notNull().default(0),taskMaxItems:integer('task_max_items'),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()},t=>[index('competitors_platform').on(t.platform)]);
// Handles that appeared in a shared task's dataset but match no account we watch. A shared task
// scrapes whatever its start-URL list holds, so a profile added to the task in Apify but never
// added here would otherwise have its rows dropped by the owner-handle check and vanish silently.
export const unrecognisedHandles=sqliteTable('unrecognised_handles',{id:text('id').primaryKey(),handle:text('handle').notNull(),platform:text('platform').notNull(),taskEnv:text('task_env'),postsCount:integer('posts_count').notNull().default(0),firstSeenAt:text('first_seen_at').notNull(),lastSeenAt:text('last_seen_at').notNull()});
// Posts found by searching the niche by hashtag and keyword rather than by profile. Deliberately
// NOT `posts`: a discovered row comes from an account with no recorded history here, so it has no
// baseline, and mixing it into `posts` would drag the leaderboard, the per-account medians and the
// outlier maths onto rows that cannot support them. Joinable by handle when a discovery is
// promoted to a watched competitor, and written by lib/outside-posts.ts (Decode outside videos, read by Hot now).
export const discoveredPosts=sqliteTable('discovered_posts',{id:text('id').primaryKey(),platform:text('platform').notNull(),handle:text('handle').notNull(),authorName:text('author_name'),authorId:text('author_id'),authorFollowers:integer('author_followers'),url:text('url').notNull(),publishedAt:text('published_at').notNull(),firstSeenAt:text('first_seen_at').notNull(),lastSeenAt:text('last_seen_at').notNull(),observedAt:text('observed_at').notNull(),views:integer('views'),likes:integer('likes'),comments:integer('comments'),saves:integer('saves'),shares:integer('shares'),duration:real('duration'),caption:text('caption'),hashtags:text('hashtags').notNull().default('[]'),theme:text('theme'),themeId:text('theme_id'),sponsored:integer('sponsored').notNull().default(0),sponsoredReason:text('sponsored_reason'),searchTerm:text('search_term').notNull(),searchKind:text('search_kind').notNull(),actor:text('actor').notNull(),runId:text('run_id'),missingReason:text('missing_reason'),payload:text('payload').notNull()},t=>[index('discovered_views').on(t.views),index('discovered_platform_handle').on(t.platform,t.handle),index('discovered_published').on(t.publishedAt)]);
// Trial reels the owner typed in by hand. Instagram shows a trial reel only to accounts that do
// NOT follow you and keeps it off the public profile grid until the creator chooses to share it,
// so no profile scraper can see one: the apidojo Instagram actor returns 21 fields and not one of
// them touches trials, audience type, reach or follower breakdown. Manual entry is the only honest
// route, which is why this is the one table in the schema a human writes directly.
//
// Deliberately NOT `posts`, and the separation is the whole point rather than a convenience. A
// trial's views come from a cold, non-following audience; a normal post's come from a warm one
// that already chose to follow. Filed together the two would share a median, a multiple, a
// leaderboard row, an outlier verdict and the hooks statistics, and every one of those numbers
// would then be an average of two different questions. `linked_post_id` is set only by an explicit
// owner action, after a trial is published to the grid and the scraper collects it as a normal
// post; it exists so the two rows can be shown side by side without either being counted twice.
//
// Every metric is nullable and `missing_reason` names the ones that are null. Null is not zero: a
// trial is checked back on as its numbers climb, so "not entered yet" is its normal state.
export const trials=sqliteTable('trials',{id:text('id').primaryKey(),platform:text('platform').notNull().default('Instagram'),reelRef:text('reel_ref'),reelUrl:text('reel_url'),publishedAt:text('published_at').notNull(),views:integer('views'),likes:integer('likes'),comments:integer('comments'),shares:integer('shares'),saves:integer('saves'),hook:text('hook'),theme:text('theme'),formatClass:text('format_class'),note:text('note'),missingReason:text('missing_reason'),linkedPostId:text('linked_post_id'),linkedAt:text('linked_at'),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()},t=>[index('trials_views').on(t.views),index('trials_published').on(t.publishedAt)]);
// One row per pasted video link, keyed by Instagram shortcode or TikTok video id (`ig:` / `tt:`), so
// the same link is only ever paid for once. `payload` is a Post kept apart from `posts` on purpose:
// a looked-up video is research, not part of any creator's baseline or your metrics.
export const linkLookups=sqliteTable('link_lookups',{id:text('id').primaryKey(),url:text('url').notNull(),platform:text('platform').notNull(),status:text('status').notNull(),postId:text('post_id'),payload:text('payload'),detail:text('detail'),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()},t=>[index('link_lookups_post').on(t.postId)]);
// UGC client accounts (config/ugc-accounts.json), read from OneUp. Kept in their own tables on
// purpose: they are your client work, not the your_handle brand, so nothing that builds the
// overview, a baseline or an outlier verdict ever reads them.
export const ugcPosts=sqliteTable('ugc_posts',{id:text('id').primaryKey(),accountId:text('account_id').notNull(),publishedAt:text('published_at').notNull(),url:text('url').notNull(),caption:text('caption'),thumbnail:text('thumbnail'),views:integer('views'),likes:integer('likes'),comments:integer('comments'),shares:integer('shares'),saves:integer('saves'),observedAt:text('observed_at').notNull(),missingReason:text('missing_reason'),viewsObservedAt:text('views_observed_at'),viewsSource:text('views_source')},t=>[index('ugc_posts_account_published').on(t.accountId,t.publishedAt)]);
export const ugcAccounts=sqliteTable('ugc_accounts',{accountId:text('account_id').primaryKey(),followers:integer('followers'),followersObservedAt:text('followers_observed_at'),lastRunAt:text('last_run_at'),lastStatus:text('last_status'),lastError:text('last_error'),postsCount:integer('posts_count').notNull().default(0),source:text('source')});
// Money the owner has received from UGC clients, logged by hand on the UGC page. `post_ids` is a JSON
// list of ugc_posts ids the payment covers, so those posts can show as paid rather than only qualifying.
export const ugcPayments=sqliteTable('ugc_payments',{id:text('id').primaryKey(),client:text('client').notNull(),paidOn:text('paid_on').notNull(),amountUsd:real('amount_usd').notNull(),amountCad:real('amount_cad'),note:text('note'),postIds:text('post_ids').notNull().default('[]'),createdAt:text('created_at').notNull()},t=>[index('ugc_payments_client_paid').on(t.client,t.paidOn)]);
// Hot now: stories from free sources (lib/hot-now.ts). `payload` is the latest read of the item, `jev`
// the cached Jev answer keyed by a hash of what was sent, so a climbing score is never asked twice.
export const hotItems=sqliteTable('hot_items',{id:text('id').primaryKey(),source:text('source').notNull(),publishedAt:text('published_at').notNull(),firstSeenAt:text('first_seen_at').notNull(),fetchedAt:text('fetched_at').notNull(),velocity:real('velocity'),payload:text('payload').notNull(),jev:text('jev')},t=>[index('hot_items_published').on(t.publishedAt),index('hot_items_fetched').on(t.fetchedAt)]);
// Decode: Jev's creative label for a video from outside the watchlist (a hot_items YouTube row or a
// discovered_posts row), keyed by that row's id. Kept apart so neither source table changes shape.
export const outsideLabels=sqliteTable('outside_labels',{id:text('id').primaryKey(),hash:text('hash').notNull(),label:text('label').notNull(),labeledAt:text('labeled_at').notNull()});
// Your niche verdicts (lib/niche-store.ts): "in my niche" or "not my niche", for a whole creator or for one video.
// Written only by your action on POST /api/decode and never by an import, a sweep or a label run, so Jev can never
// overwrite them. `id` is `c:<platform>|<handle>` for a creator and `v:<video id>` for one video. `jev_prob` is Jev's niche
// probability as the owner saw it when the owner decided (null: Jev had not been asked yet, which is unknown, never 0), kept so
// "how often Jev agreed with you" is measured on what Jev said before it learned from this verdict. `caption` is a short
// excerpt used only as an example in the niche question.
export const nicheVerdicts=sqliteTable('niche_verdicts',{id:text('id').primaryKey(),scope:text('scope').notNull(),platform:text('platform'),handle:text('handle'),videoId:text('video_id'),verdict:text('verdict').notNull(),jevProb:real('jev_prob'),caption:text('caption'),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()},t=>[index('niche_verdicts_updated').on(t.updatedAt)]);
// Decode: what a discovered video's cover picture looks like, from Jev (lib/jev-cover.ts), one row per outside video id and label
// version. Its own table and version so editing the cover questions never re-bills a text label. Probabilities are stored beside the
// picks (`format_probs`, `clarity_probs` are JSON). A row with `missing_reason` and null answers records why a cover was not asked
// (size outside 280..1568 px, not PNG/JPEG, link expired); null is unknown, never a guess. `src` is the cover link without its query,
// so a missing row is tried again only when the video's cover link changes. `cost_usd` and `input_tokens` are null when unreported.
export const coverLabels=sqliteTable('cover_labels',{postId:text('post_id').notNull(),labelVersion:integer('label_version').notNull(),src:text('src'),format:text('format'),formatProbs:text('format_probs'),hasFace:real('has_face'),hasHookText:real('has_hook_text'),clarity:real('clarity'),clarityProbs:text('clarity_probs'),faceBox:text('face_box'),faceBoxConfidence:real('face_box_confidence'),missingReason:text('missing_reason'),model:text('model'),inputTokens:integer('input_tokens'),costUsd:real('cost_usd'),labeledAt:text('labeled_at').notNull()},t=>[primaryKey({columns:[t.labelVersion,t.postId]})]);

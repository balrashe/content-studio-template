# ARCHITECTURE.md

How Content Studio is put together, and why. Read `AGENTS.md` first for the working rules. This file links to code rather than copying it; when the two disagree, the code wins and
this file is stale.

Note: this file does not yet describe the newest additions: cover pictures (`/api/thumb`, `lib/thumb-*.ts`), cover labels (`lib/jev-cover.ts`, switch `JEV_COVERS_ENABLED`) and wide discovery (`lib/wide-rotation.ts`, `lib/jev-wide.ts`, switch `WIDE_DISCOVERY_ENABLED`). Both switches ship off.

## 1. System overview

A single-user content intelligence app on Cloudflare Workers (Vinext, React 19, Vite 8) with D1 (SQLite)
through Drizzle. One Worker (`worker/index.ts`) does three jobs: it checks who is calling, serves the
static assets and the Vinext app, and runs an hourly cron. There is no other server, queue or cache.

| Piece | Where | What it does |
| --- | --- | --- |
| Worker entry | `worker/index.ts` | Access check once per request, security headers, static assets, the app, the `scheduled` cron handler |
| Pages | `app/[...view]/page.tsx`, `components/content-workspace/` | One paper workspace renders every route; no other shell exists |
| API routes | `app/api/**/route.ts` | 26 route files, listed in section 6 |
| Logic | `lib/` | All behaviour; no logic lives in routes beyond validation and auth |
| View models | `lib/content-workspace/` | Turn stored posts into what the pages draw; also run in the browser |
| Data | `db/schema.ts`, `drizzle/` | 21 tables, migrations 0000 to 0018 |
| Config | `config/*.json`, `wrangler.jsonc` | Field maps, UGC pay terms, Hot now and Decode settings, Worker vars and cron |
| Agent clients | `mcp/`, `sdk/python/` | Stdio MCP, CLI and Python client built from `mcp/src/agent-tools.json` |

The app targets Workers and cannot run on Vercel. Deploys are a local `npm run deploy`, not a git push.
Local development runs the same Worker on Miniflare with a local D1 file (`npm run dev`).

## 2. Data flow: Apify task to D1 to page

```
Apify saved tasks (Apify's own schedules)        paid, run by Apify, never started by the sync
   -> Apify datasets (raw rows)
   -> POST /api/sync or the cron:  lib/sync.ts    reads the last SUCCEEDED run of each task, free
   -> lib/normalize.ts                            one normalizer, field maps from config/sources.json
   -> lib/validation.ts (zod)                     reject bad rows with a reason
   -> lib/ingest.ts                               derive, merge, write in chunks of 50 rows
   -> D1: posts, metric_snapshots, accounts, scrape_runs, sources, daily_jobs
   -> lib/posts-read.ts                           narrow reads
   -> lib/model.ts compute()                      baselines, multiples, outlier flags
   -> GET /api/data and the other read routes
   -> components/content-workspace/               the pages
```

- **Collection.** Apify schedules refresh the saved tasks each morning (own accounts around 08:20 studio time,
  competitors around 08:30, tier 2 on Sundays; these times live in Apify, not in this repo). The Worker rewrites
  each task's date window and per-profile cap at 07:45 studio time (`refreshWindow` in `lib/automation.ts`).
- **Sync.** `syncApify` reads each enabled Apify source's task, takes its last succeeded run, and downloads that run's
  dataset (up to 500 rows). Sources that share a task fetch the dataset once and split rows by handle. Each task
  remembers the run it last ingested (`sync:run:<task>` in `daily_jobs`, written only after the rows commit), so a run
  already seen is neither downloaded nor merged again. `POST /api/sync` forces a full re-read unless `{"force":false}`.
  A run older than 48 hours is marked stale; a `_WEEKLY` task is allowed 8 days. Incoming posts older than
  `SYNC_WINDOW_DAYS` (90) are dropped; stored history is never deleted.
- **Normalize.** `config/sources.json` is the only field-mapping source and `lib/normalize.ts` the only normalizer. A
  row whose owner handle does not match its source is rejected, which stops one creator's posts being filed under
  another. A handle no source claims is recorded in `unrecognised_handles` (`lib/competitors.ts`).
- **Ingest.** `lib/ingest.ts` applies the caption heuristics (`lib/heuristics.ts`), the theme taxonomy
  (`lib/themes.ts`), the sponsorship signal (`lib/sponsored.ts`), beats cut from a stored transcript
  (`lib/beats.ts`) and any stored Jev labels, then writes with compare-and-swap on the payload so a concurrent
  review or newer write wins. A bad row or an unknown-account run is left out with its reason (`rejected`, the
  `sync:health` row) rather than failing the batch. Rows that repeat the stored snapshot are skipped when asked.
  Ingest reads only the stored rows the batch touches (`readPayloads`, by id) plus, for each competitor post, exactly the
  12 prior posts `compute()` reads for its baseline (bare tier), with the batch's values laid over the index first, so
  every number equals a whole-library compute without reading the library. A video's `duration` is never replaced by
  null. A `metric_snapshots` row is written only when it adds a point: a post's first, a changed metric or metric source,
  or a new studio time day since its last row (the charts read a day without a row as unmeasured, so one row a day is kept).
- **Read.** Pages read through `lib/posts-read.ts` (section 7). `compute()` in `lib/model.ts` adds the baseline,
  multiple and outlier flag at read time (section 8).
- **Render.** The browser fetches `/api/data` once per load, adapts the listed posts (`lib/content-workspace/provider.ts`)
  and computes the per-creator usual once per load. The list carries no script, cues, beats or review fields; the drawer,
  the review form and the Decode panel read one post's detail from `GET /api/posts/:id` when they open it
  (`usePostDetail` in `components/content-workspace/remake.tsx`) and lay it over the row (`withDetail`). Pages fetch
  their own read routes for the rest.

## 3. The hourly cron tick

`triggers.crons` is `45 * * * *` (UTC, so :45 every hour). Cloudflare crons cannot express a studio time, so
`scheduledCollection` in `lib/automation.ts` reads the real studio time hour and gates each daily step on it; the
schedule therefore holds across daylight saving. One tick, in order:

1. **07:xx only:** rewrite every saved task's date window and caps (`refreshWindow`); the outcome is the
   `window:<day>` row. One bad task does not stop the others.
2. **04:xx only:** prune old `daily_jobs` rows (`window:`, `apify:frozen:`, `oneup:`, `ugc:` older than 30 days) and
   `scrape_runs` rows older than 90 days (`pruneJobs`; the page reads only the newest 100, through the
   `scrape_runs_started` index from migration 0019, which is not yet applied remotely).
3. **Apify sync** (`syncApify`, 90 s budget). Unchanged runs are skipped; if nothing merged, compute and the
   library read are skipped too.
4. **OneUp** (`syncOneUp`, `syncUgc`), at most once per 8-hour studio time slot each, only with `ONEUP_API_KEY`. Free.
   `syncOneUp` reads the id and url of every own post, then the raw record only of the posts OneUp returned.
   Then the **paid-flag recheck** (`recheckSponsorship` in `lib/ingest.ts`): when `SPONSOR_VERSION` in `lib/sponsored.ts`
   differs from the `sponsor:version` row, the paid-partnership rules are applied again to every stored post from the raw
   keys they read, 200 rows a statement, and only changed rows are rewritten (flag, reason and the stored hold sentence).
   Free; one small read a tick once current. Bump the version whenever the rules change.
5. **Label rows**: the posts as the labellers see them are read once per tick, by the first step that needs them
   (`lib/label-rows.ts`, a JSON projection, not whole payloads).
6. **Jev post labels** (`lib/jev-labels.ts`): up to 40 posts a tick whose caption or transcript changed or whose
   question version is old. Records `jev:health`. Never throws.
7. **Hot now** (`lib/hot-now.ts`): free feeds (Hacker News, a Reddit multireddit, Google News searches, new GitHub
   repos), Jev scores each item once, at most 60 a run: this run's items first, and stored items that never got a
   score are guaranteed a quarter of the cap while any wait (`STORED_SHARE`). The read lists one story found by several
   sources once (`mergeStories`: same link or nearly the same headline). "Blowing up" uses the shared prior-median
   multiple (`lib/metrics.ts`), not a pace ratio. Records `hot:health`. The page lists a story with no current score (never
   scored, text changed, or scored under an older `HOT_VERSION`) after the good fits, marked and ranked by momentum
   alone, so a question change never empties the tab; every ranking is multiplied by a freshness factor that halves
   every three days. The read ranks in n log n (a sorted velocity list per source for heat, and a word index for the
   story merge) with the same output as the earlier n x n code: a large story set cost far more CPU before.
   `GET /api/agent/hot` and the MCP `hot_now` tool read only what they send: the top `?limit=` stories (1 to 30,
   default 10, a 400 otherwise), the blowing-up and viral lists, and none of the tab's run health or quota state
   (`readAgentHot` in `lib/agent-api.ts`; the payload and the CPU cost both shrink by an order of magnitude on a large
   library). `/api/hot` itself is unchanged for the page.
8. **YouTube Shorts search** (`lib/youtube-search.ts`): free quota, every 4 hours, capped at 2,500 units a studio time
   day; needs `YOUTUBE_API_KEY`. Records `youtube:health`.
9. **Decode outside** (`decodeOutsideTick`): Jev labels outside videos inside what step 6 left of its cap (step 6
   leaves up to 15 of its 40 calls free while outside videos wait, and up to 8 while competitor posts wait for a deep
   label (`deep.posts_reserved_per_run`), both through `outsideReserve`; the outside labeller leaves the deep share unspent;
   the tick's total stays 40). Outside
   videos are the Hot now Shorts at 100k+ views, the TikTok hashtag results and the Format radar's stored Reels and
   Shorts (read free, ids `radar:<video id>`). Then the
   paid TikTok hashtag search if `DECODE_TIKTOK_ENABLED` is "1", `APP_ENV` is "production" (`cronMayBuy`), not frozen, due (every other day, 10:00) and the
   daily claim is free. Then the paid **Instagram keyword sweep** (`runFinder` in `lib/decode-finder.ts`) if
   `DECODE_FINDER_ENABLED` is "1", `APP_ENV` is "production", not frozen, due (every third day, 12:00) and the daily
   claim is free; its rows are outside videos too. Each outside call also asks the **deep questions**
   (`lib/jev-deep.ts`: a screen plus hook type, drop-off risk, relevance; rows `deep:<id>`), and competitor
   posts of the last 30 days get the same questions from the share held for them plus what is left of the tick's 40 Jev
   calls, at most 20. Drop-off risk is asked only for a video with a transcript; without one the label stores null with
   `dropoff_missing` and the page says "needs a transcript". Remake fit is no longer asked or shown (it averaged 0.75 on
   off-topic videos); labels written before keep their stored value. The
   budget is 170 s instead of 120 s while `DECODE_FINDER_ENABLED` is "1". Then **Jev remake questions** (`remakeAndRecord`), which return before reading anything
   unless `JEV_REMAKE_ENABLED` is "1". The outside pass and the remake step share one 120 s budget.
   Then **New formats** (`formatsTick`, section 13): a sweep on its due studio time hour, else a few labels a tick while
   per-sweep caps remain; otherwise one health read. The sweep's Instagram half is paid and runs only when
   `FORMATS_INSTAGRAM_ENABLED` is "1" (section 5); the tick then gets 170 s instead of 90 s. Never throws.
10. The Apify error, if any, is thrown here, so a broken Apify key never stops steps 4 to 9.
11. If paid runs are frozen, note it once a day (`apify:frozen:<day>`).
12. **From 10:xx:** weekly Decode snapshot, written by the first tick of a new ISO week and a no-op after
    (it checks this week's ids before reading).
13. **From 08:xx, only if `TRANSCRIPTS_ENABLED` is "1" and not frozen:** automatic transcripts for new posts in the
    last 7 days, under the daily claim. The claim is checked before any post is read.

**What an idle tick skips.** Most hours nothing new has arrived: the sync finds every run already ingested (no
dataset download, no merge, no compute, no library read), OneUp is inside its slot, Hot now and YouTube gate
themselves, the labellers find no stale posts, the weekly decode and transcript claims short-circuit, and the remake
step returns at once while off. A lane simulation measured 37 to 19 statements and 3 to 0 full payload scans on 300
posts; real Worker CPU was not measured. A failure of the whole tick marks the Apify sources failed in `sources`
(`worker/index.ts`); the free steps record their own health rows and never throw.

## 4. Data model

Schema in `db/schema.ts`, migrations in `drizzle/` (0000 to 0018; 0017 adds read indexes, 0018 the owner's niche verdicts). 21 tables.

| Table | Holds | Status |
| --- | --- | --- |
| `accounts` | one row per creator and platform: handle, tier, own flag, URL | written by ingest |
| `sources` | per-source enable state, last run status and error | written by sync, `/api/sources`, the cron |
| `posts` | identity, editorial fields, mirrored values, the latest payload (JSON) | written by ingest, labellers, transcripts, the review route |
| `metric_snapshots` | append-only observed metrics; `raw` keeps only `{"metric_source":...}` since W3b | written by ingest |
| `scrape_runs` | per-account run status, reason, observation time, post count | written by ingest and `/api/competitors` |
| `remake_queue` | the film list: saved, filming, published, removed | written by `lib/queue-save.ts` |
| `daily_jobs` | claims, spend ledgers, health rows, run memory, weekly decode snapshots (see below) | everything |
| `competitors` | competitors added from the dashboard | `/api/competitors` |
| `unrecognised_handles` | handles a shared task returned that no source claims | `lib/competitors.ts` |
| `discovered_posts` | outside videos for Decode and Hot now | `lib/outside-posts.ts` |
| `outside_labels` | Jev labels for outside videos, remake labels (`remake:<id>`) and deep labels for outside videos and competitor posts (`deep:<id>`) | decode-outside, jev-remake, jev-deep |
| `hot_items` | Hot now stories and their Jev scores | `lib/hot-now.ts` |
| `niche_verdicts` | the owner's "in my niche" / "not my niche" for a creator or one video (section 14) | `POST /api/decode` only |
| `link_lookups` | cached pasted-link lookups, by `ig:<shortcode>` or `tt:<video id>` | `lib/link-lookup.ts` |
| `trials` | manually entered trial reels; never feeds posts or baselines | `/api/trials` |
| `ugc_posts`, `ugc_accounts`, `ugc_payments` | UGC client accounts, posts and logged payments | `lib/ugc.ts` |
| `brain_documents` | private reference notes read by the research route | read-only; nothing in the repo writes it (legacy) |
| `creators`, `themes` | old identity and theme tables | write-free (legacy) |

`daily_jobs` rows by id prefix: `window:`, `apify:frozen:`, `oneup:`, `ugc:` (free work, pruned at 30 days);
`apify:cycle:` (the budget ledger), `transcripts:`, `youtube:units:`, `decode-outside:tiktok:`, `decode-finder:sweep:`, `collect:`
(spend ledgers and claims, never pruned); `discovery:` (ledger of the removed feature, unread); `decode:week:`
(weekly snapshots); `sync:run:` and `sync:health`; and the single-row `jev:health`, `jev:failures:<kind>`,
`hot:health`, `youtube:health`, `jev:remake:health`.

## 5. Spending: every path that can cost money

The sync, every read route and every page are free. These paths can spend, and each has a gate.

| Path | Who may start it | Gate | Ceiling |
| --- | --- | --- | --- |
| Apify scheduled scrapes | Apify's schedules, not this app | Apify's own schedule and task caps; the Worker only narrows each task's window and caps | small: a handful of dollars a month for a few accounts (check Apify's own pricing) |
| `POST /api/scrape` (`lib/collect.ts`) | owner only | the owner confirms the quoted total; refused if the price changed or the cycle budget is short; skips only the freeze | run max and cycle budget below |
| `POST /api/transcribe`, one post | owner only | `reservePaidRun` (freeze, cycle budget); on-demand ledger of 25 posts a day; `TRANSCRIPTS_ENABLED` does not apply | `APIFY_RUN_MAX_USD` |
| `POST /api/transcribe`, batch and backlog | owner only | `TRANSCRIPTS_ENABLED` must be "1"; one claim a day; same ledger | 25 videos |
| Cron automatic transcripts | the cron | `TRANSCRIPTS_ENABLED` "1", not frozen, one claim a day (`transcripts:<day>`) | 25 videos |
| `POST /api/lookup` (`lib/link-lookup.ts`) | owner only | a library match or a cached lookup is free; otherwise the shared 25 a day ledger and `reservePaidRun` | about half a cent a link |
| Cron Decode outside TikTok (`lib/decode-outside.ts`) | the cron | `DECODE_TIKTOK_ENABLED` exactly "1", `APP_ENV` "production" (`cronMayBuy`), not frozen, every other day, one claim a day, `reservePaidRun` | 3 hashtags x 10 results, about $0.06 a run |
| Decode Instagram keyword sweep (`runFinder` in `lib/decode-finder.ts`) | the cron; the owner through `POST /api/decode` `{action:"sweep"}` | `DECODE_FINDER_ENABLED` exactly "1" (ships "0"); `APIFY_TOKEN`; cron only: `APP_ENV` "production", not frozen, every third day at 12:00, one claim a day (`decode-finder:sweep:<day>`); owner only: the confirmed quote and the sweep lock (`decode-finder:lock`); the keywords are split into runs that each fit the per-run ceiling, and each run is reserved with `reservePaidRun` under scope `decode_finder` (cap $6 a month) | 8 keywords x 30 reels, three runs, $0.552 a sweep at worst |
| New formats Instagram sweep (`sweepInstagram` in `lib/formats-instagram.ts`) | the cron; the owner through `POST /api/formats` | `FORMATS_INSTAGRAM_ENABLED` exactly "1" (ships "0"); `APIFY_TOKEN`; before each of the two actor runs: the New formats per-sweep cap, then `reservePaidRun` with scope `formats_ig`, which checks the freeze, per-run ceiling, cycle budget and the New formats monthly cap in one statement (unreadable total refuses); captions not in an allowed language and reels Jev's format gate left out (skit, AI-generated, not for an English audience, not a talking video) are never sent to the account run; the cron needs the day's claim, obeys the freeze, and buys only on the deployed Worker (`cronMayBuy` in `lib/new-formats.ts`: `APP_ENV` exactly "production", which the local dev server never sets, so a local scheduled tick cannot buy a sweep even with the switch on in `.dev.vars`); the button needs the quoted price sent back (`instagram_max_usd`) or it sweeps YouTube only | $0.429 a default sweep at worst ($0.207 hashtag run + $0.222 account run), each run's `maxTotalChargeUsd` set to its own worst case; $0.50 a sweep and $4.50 a billing cycle in `config/new-formats.json` (file cannot pass $1.00 and $5.00) |
| Claude Haiku (Anthropic, not Apify) | the cron; `POST /api/formats` | `ANTHROPIC_API_KEY` set (optional: the radar runs on Jev alone without it); per-call timeout 30 s; `haiku_cap_per_sweep` (20) and `haiku_per_tick` (8) in `config/new-formats.json`; hash-cached | about $0.0005 to $0.0006 a call (list price, not measured); about 20 calls every 3 days |
| Jev calls (TypeSafe, not Apify) | the cron; `POST /api/hot`; `POST /api/formats` | `TYPESAFE_API_KEY` set; per-call timeout 20 s; labeller 40, Hot now 60, outside 20, remake 10 a run; New formats 30 a pass and 90 a sweep (`config/new-formats.json`); remake needs `JEV_REMAKE_ENABLED` "1" | fractions of a cent a call (about $0.00002); a format radar call asks 8 questions and may carry a reel cover, so it is estimated at about $0.0001 text-only and up to about $0.0005 with an image (not measured; image tokens are billed as input), at most about $0.02 to $0.03 a sweep; not gated by the freeze or the Apify budget |

`lib/apify-budget.ts` is the one guard for every Apify start made by the app: an optional freeze
(`APIFY_PAID_FREEZE_UNTIL`), then a per-billing-cycle budget (`APIFY_CYCLE_BUDGET_USD`, default $10.00, clamped to $10.00; the cycle follows your Apify billing cycle) and a per-run ceiling (`APIFY_RUN_MAX_USD`, clamped to $0.50). A request above the ceiling is
refused, not shrunk. Claims and ledgers in `daily_jobs` (`lib/daily-jobs.ts`) are never refunded: a request that
timed out may still have charged credit. Every actor start goes through `runActorForRows` in `lib/apify.ts` with a
charge ceiling from `chargeFor`. A dead Apify key is reported once, plainly, by `lib/apify-key.ts`.
A path may also carry its own sub-budget inside the cycle (`scope` on `reservePaidRun`): the sub-total is a field on
the same cycle row (`<scope>_usd`), and one upsert checks and adds to both, so a refusal by either cap leaves nothing
reserved on the other. The New formats Instagram sweep is the one user (`formats_ig_usd`, cap $4.50 a month, which is
also $4.50 of the shared `APIFY_CYCLE_BUDGET_USD`). An older version kept that total on its own row,
`formats:ig:spend:<cycle start>`; for the cycle in progress when it moved, the old row's total seeds the field, and that
read can be deleted once that cycle ends. Both totals count reservations, not bills: a sweep that returns fewer reels than
it asked for still holds its full reservation until the cycle turns.
Free quota paths: OneUp (plan), YouTube Data API (capped at 2,500 of 10,000 units a day; Hot now and New formats share
one client and one `youtube:units:<day>` ledger in `lib/youtube-search.ts`, every request added atomically), the Hot
now feeds.

## 6. Routes

27 route files under `app/api/`. **Owner** means a verified owner Access JWT (and, for non-GET, a same-origin
request). **Ingest** means the bearer `INGEST_TOKEN`, accepted only for POST on the two free paths. **Agent**
means the agent door (section 7).

| Path | Methods | Who | Purpose |
| --- | --- | --- | --- |
| `/api/data` | GET | owner | every post as the lists render it (`listPost`, packed by `packList`: no script, beats or review fields), Jev status, queue, runs, sources |
| `/api/sync` | POST | owner, ingest | read finished Apify runs into D1; free; a body that is not JSON is a 400 |
| `/api/import` | POST | owner, ingest | accept a JSON batch of posts (max 500 and 2 MB); bad rows returned in `rejected` |
| `/api/sources` | GET, POST | owner | list, enable, disable, test a source |
| `/api/competitors` | GET, POST, PATCH | owner | the dashboard-added competitor registry; edits a saved Apify task's input, starts no actor |
| `/api/posts/[id]` | GET, PATCH | owner | GET: one post's detail (script, cues, beats, review fields, raw) for the drawer, review form and Decode panel; PATCH: human review of hook, format, CTA, theme, beats (review version compare-and-swap) |
| `/api/queue` | POST | owner | film list status |
| `/api/remake` | GET | owner | remake research for one post or the window's run; free |
| `/api/research` | GET | owner | related notes and own posts by shared words; no AI |
| `/api/search` | GET | owner | workspace search over posts; free; ingest token refused; a pasted post link is looked up by url or id; a word too long for D1's 50-byte LIKE pattern is matched with instr() |
| `/api/hot` | GET, POST | owner | Hot now read; POST refreshes the feeds and the YouTube search |
| `/api/formats` | GET, POST | owner | New formats read; POST sweeps now (free YouTube quota, capped labels, and the paid Instagram half only with a confirmed `instagram_max_usd`), dismisses or adds to the film list |
| `/api/decode` | GET, POST | owner | Decode data; POST saves this week's snapshots, runs the owner's Sweep, removes or restores a creator, and records the niche verdicts and cut (`niche_mark`, `niche_clear`, `niche_cut`); free except Sweep |
| `/api/ugc` | GET, POST, DELETE | owner | UGC accounts, pay estimates, logged payments; POST with no body refreshes, a body that is not a known action is a 400 |
| `/api/trials` | GET, POST, PATCH, DELETE | owner | manual trial reels |
| `/api/apify-usage` | GET | owner | Apify account usage and key health; free |
| `/api/scrape` | GET, POST | owner | quote and start an owner-confirmed scrape; paid |
| `/api/transcribe` | POST | owner | buy transcripts; paid |
| `/api/lookup` | POST | owner | look up a pasted Instagram or TikTok link; may be paid |
| `/api/agent/brief`, `audit`, `decode`, `hot`, `own`, `competitors` | GET | agent | read-only agent views |
| `/api/agent/queue` | GET, POST | agent | read the film list; POST writes one row when `AGENT_WRITE_ENABLED` is "1" |
| `/api/agent/mcp` | POST, GET, DELETE | agent | stateless remote MCP (JSON-RPC) |

## 7. Auth, request logging and errors

**Doors** (`lib/auth.ts`, chosen on a normalized path: decoded repeatedly, case-folded, dot segments and doubled
slashes resolved, so no encoded form of `/api/agent` can fall through to the owner door):
- **Owner door.** A Cloudflare Access JWT (RS256, issuer, audience, expiry) whose email equals `OWNER_EMAIL`. For any
  non-GET the `Origin` header must equal the request origin (CSRF check, never proof of identity). Local development
  skips Access only when `APP_ENV` is "development" and the host is loopback. Missing config fails closed (503).
- **Ingest door.** Bearer `INGEST_TOKEN`, compared in constant time, POST only, only `/api/import` and `/api/sync`.
  `/api/transcribe`, `/api/scrape` and `/api/lookup` are deliberately not on that list: a bearer token never spends.
- **Agent door.** Only `/api/agent/*`, never the owner or ingest logic and no development bypass. Two independent
  secrets are required: an Access service-token JWT for the one client id in `AGENT_CLIENT_ID` (its audience is
  `AGENT_ACCESS_AUD`) and the app key `AGENT_API_KEY` in `x-studio-agent-key`. Every agent route is then rate limited
  to 60 a minute (`AGENT_RL` binding, `lib/agent-guard.ts`), failing closed with 503, and writes need
  `AGENT_WRITE_ENABLED` exactly "1". An owner JWT can never satisfy the agent door. Setup and rotation: `docs/MCP.md`.

**Verify once.** The Worker verifies the request, then runs the app inside an `AsyncLocalStorage` context holding
the exact decision inputs (method, URL, token, bearer, Origin). A route's own `authorize()` call is answered from it
only when its request carries the same inputs; any mismatch, or a call from a test or another entry point, runs the
full check. Routes keep calling `authorize()` as defence in depth. The request log shows `auth_checks` (1 when reused).

**Errors and logs** (`lib/api.ts`). Every owner route wraps its handler in `serve()`. Every error body is
`{error, code}` plus route-specific fields callers already read; `error` is the sentence a page shows and `code` is
stable. An unexpected throw becomes a logged generic 500 with no SQL, stack or upstream text. A missing table or
column is a 503 with a migration sentence, apart from real faults. One JSON line per request goes to `wrangler tail`:
route, method, status, duration, outcome, error class and a scrubbed message; never a body, header, token, email,
transcript or caption (`scrub` strips bearers, query tokens, JWTs and email addresses). Swallowed reads log through
`fallback()`. Two refusals deliberately stay as bodies the UI reads: transcribe and lookup answer 200 with a reason,
and a refused scrape is 409 with `requote`. A query value from an allow-list (`?days=`, the agent `?limit=`) goes through
`choiceParam`: absent is the default, anything else off the list is a 400 `invalid_request`, never silently replaced.
The Worker passes every answer through `finalShape`: under `/api/` an unknown path (404) or method (405) that the
framework answered with a page or an empty body becomes the JSON error, and a page address refused as badly encoded
(`bad_path`) gets a short not-found page. A sentence a person reads never names a source file.

## 8. The read layer, metrics and baselines

**Read layer** (`lib/posts-read.ts`). Every post payload is about 7 KB, two thirds of it the raw source record. A
whole-table read parsed all of them per request and tripped Cloudflare error 1102 (Worker over its CPU or memory
limit), which is how the agent routes failed in production. The layer reads a payload-free index first,
decides which rows a view needs, and fetches only those at the smallest tier that carries what the view reads:
`bare` (scalars a baseline needs), `caption` (raw cut to four caption keys), `list` (raw cut in SQL to the keys the
lists read, transcripts and labels kept) and `full`. It adds exactly the earlier rows `compute()` would have used for
a competitor baseline, so every number equals computing over the whole table. Only `id`, `account_id`,
`published_at` and `url` are trusted for SQL filtering; mirrored `is_outlier` and `views_vs_floor` can lag and are
always recomputed from the payload. Indexes are in migration 0017. `/api/data` still reads
and computes every post at the list tier; do not add another whole-table read. What it sends is `listPost`: only what the
lists, charts and filters render, with the opening line, the one caption and "is Jev's label current" worked out on the
server (a stale label is sent as null), so no transcript, cue, beat, review field or other `raw` key travels (a large reduction in payload size; captions for the filter box and thumbnails are most of what is left). One
post's detail is `browserPost` from `GET /api/posts/:id`: one thumbnail value instead of five raw keys, Jev's label
without its date and model, transcript cues without `end`, and no computed baseline fields.

`/api/data` sends that list packed (`packList`, `unpackList` in the browser): each distinct `missing_reason` sentence once in a
`reasons` table with the posts holding an index, and a post older than 35 days (`LIST_FULL_DAYS`) carries no thumbnail and
only the first 200 characters of its caption (`TRIMMED_CAPTION_CHARS`), since no page lists one that old and the drawer
reads both from `GET /api/posts/:id`. Every number stays; a null stays null. The local list went from 3,982,527 to
2,554,937 bytes (gzip 913,742 to 486,554). The request itself starts from an inline script as the HTML is parsed
(`lib/early-data.ts`, `components/early-data.tsx`), which the page takes over when the answer is under 30 s old and
replaces by its own request otherwise; the sample preview (`?fixture=`) never starts it.

A post's format carries who chose it, for the small tag beside it (`formatByOf` in `lib/jev.ts`, `format_by` on the list
row, `formatSource` on the page post): "Jev" when a current label's confident answer is the stored format, "you set it"
for a reviewed post, otherwise "keyword rule"; none for a carousel or a missing format. It is read from the stored post,
so older posts are tagged too. Only the post lists show it; the aggregated format tables do not split by source.

**Metrics** (`lib/metrics.ts`, imports nothing, so the browser and Node tests share it). One `median` (null and
non-finite dropped, zero and negatives kept) and one `priorBaselines`: the median views of the account's 12 newest
earlier measured, unpaid posts; fewer than 12 gives null, never a smaller median. `lib/model.ts` `compute()` is the
verdict: a competitor post against that prior median, an own post against the supplied platform floor (Instagram 1,200
views, TikTok 400 plays; YouTube and Facebook none), outlier at 3x or, for own posts, 50,000 views; a paid
partnership is measured but its outlier flag is null. The owner's "vs your usual" trend uses your own prior median
instead, which is a different question and is labelled apart. `lib/window.ts` holds the studio time day, hour, weekday
and window helpers every module uses, plus `SYNC_WINDOW_DAYS`.

## 9. Jev

Jev is TypeSafe's System One model (`lib/jev.ts`). It never decides what to spend or what is a keeper; it labels.
- **Asked:** per post, `theme`, `visual`, `structure`, `creative` (11 repeated formulas), `comment_gate` and
  `niche_fit`, from the caption and transcript (a placeholder caption such as OneUp's "No description" counts as none, and the
  title is read instead: `captionOf` in `lib/heuristics.ts`); per Hot now item, niche and short-video fit; per outside video the
  same post questions; per New formats video the format radar set (`FORMATS_QUESTIONS` in `lib/new-formats-store.ts`,
  section 13). The question ids are ours and the taxonomy is ours; the model only picks.
- **Images.** `askJev` can attach images (`assets`, base64 png or jpeg, with TypeSafe's `TypeSafe-Danger-Zone-Images`
  header). TypeSafe marks images experimental. Only the format radar uses it, for Instagram covers at sweep time.
- **Cache by input hash.** A label is stored with a hash of exactly what was sent and `LABEL_VERSION`; a post is asked
  again only when its caption or transcript changes or the version is bumped (`isCurrent`). Confidence under 0.6
  keeps the rule-based label. A human review beats both.
- **Failure memory** (`daily_jobs` `jev:failures:posts|hot|outside|remake`, keyed by input hash): an answer failure
  backs off 6 h then 24 h and is given up after 3; a transient failure backs off 1, 2, 4, then 6 h and never gives up.
  A refused key (401/403) is configuration, not the item: the pool starts nothing after the first refusal, the items
  never asked are not recorded, and the message is one plain sentence without TypeSafe's body.
  Given-up counts appear in run results and the Overview label line. A compare-and-swap loss is re-applied to the
  fresh payload when the hash is unchanged.
- **Cost.** About $0.04 per million input tokens; every call has a 20 s timeout. Missing usage is recorded as unknown,
  and totals read "at least $X" rather than $0.
- **Remake questions** (`lib/jev-remake.ts`): hook mechanic, drop-off risk, remake fit and founder relevance, asked
  only of remake candidates (competitor outliers, organic, with a transcript, last 30 days), at most 10 a tick, stored
  as `outside_labels` rows `remake:<id>` with their own `REMAKE_LABEL_VERSION`. Off unless `JEV_REMAKE_ENABLED` is "1".
  `/api/remake` reads the labels only while the flag is on. `estimateRemake()` prices a switch-on without a request.
  The question wording has never been asked of the real model.

## 10. Agent API, MCP and SDK

The agent door serves eight read routes and one write (section 6). `lib/agent-api.ts` and `lib/agent-brief.ts` build
the answers from narrow reads. **One tool table**, `mcp/src/agent-tools.json`, defines every tool, parameter, allowed
value and default for the remote MCP (`lib/agent-mcp.ts`, which imports it), the stdio MCP and CLI (`mcp/`) and the
Python SDK (`sdk/python/`, which carries a generated copy). Clients reject a value the routes would silently replace
(for example `days=21`); the routes now refuse such a value with a 400 as well. Edit the table, then run `node mcp/scripts/sync-agent-tools.mjs`;
`tests/agent-tools-parity.test.mjs` fails when the surfaces or the table in `docs/MCP.md` disagree with the routes.
The routes keep their own allow-lists, guarded by that test. What to film (`what_should_i_record_today`) returns at
most 4 keepers and never an own post, an idea-only creator (`lib/research-only.ts`) or a paid partnership.

## 11. Invariants

Product rules. Do not weaken them; a test or a decision in the plan pins most of them.

1. **Null is not zero.** A missing metric stays null with a `missing_reason`; omitted or rejected rows never count as
   zero-performing posts. Unknown cost is null, not $0.
2. **A caption is not a spoken hook.** Caption text is marked `hook_source='caption'` and is a guess; a transcript or
   a human review outranks it permanently. Beats are quoted from the script, never summarised.
3. **Human edits win.** After `human_reviewed`, no import, label or transcript overwrites reviewed fields.
4. **Competitor baselines are per creator.** Prior 12 unpaid posts on the same platform; no global substitute.
5. **Own verdicts use the supplied floor.** Never a computed one; YouTube and Facebook have none.
6. **A paid partnership is never judged.** Outlier null, excluded from baselines and from keepers.
7. **Research-only sources are never keepers.** Own posts, idea-only creators (the idea-only creator) and paid partnerships, decided in
   `lib/research-only.ts` and used by the film-list save, the eligibility check, the remake run and the agent brief.
8. **A bearer token never spends.** `INGEST_TOKEN` reaches only `/api/import` and `/api/sync`.
9. **The sync never starts an actor.** Spend happens only on the paths in section 5, each behind its gate.
10. **Every Apify start goes through the guard** (`lib/apify-budget.ts`) and has a charge ceiling.
11. **Older snapshots never replace newer metrics**; a stale write loses the compare-and-swap.
12. **Looked-up links, trial reels and UGC data never enter your own-account baselines.**
13. **No secret in git, logs or error bodies.** Names only in docs and `.env.example`.
14. **Whole-table reads are not allowed** in request paths; use `lib/posts-read.ts`.
15. **All "today" and "this week" are America/New_York** (`STUDIO_TZ` in `lib/settings.ts`).

## 12. Known failure modes

Learned in production.

- **Cloudflare 1102 (CPU or memory limit)** came from whole-table reads; see section 8. Agent clients show it
  honestly and retry reads twice.
- **Subrequest limit.** The hourly tick shares one Worker invocation across the Apify sync, OneUp, Jev, Hot now and
  YouTube, which is why Jev is capped at 40 calls an hour for posts and outside videos together (posts leave outside videos up
  to 15 of them while any wait, otherwise outside labels take what is left), and feeds are
  combined into few requests. Do not raise those caps casually. For a large Jev backlog run `scripts/jev-label.mjs`
  against a local D1 file instead.
- **`D1_ERROR: string or blob too big`.** One giant write once broke all collection. Ingest chunks at 50 rows.
- **Missing rows for an account.** A shared run that returns exactly its item cap starves the creators reached last;
  a TikTok profile with no videos in the window returns an author-only row, which is a healthy quiet day
  (`profileOnly` in `lib/sync.ts`); a handle with no source lands in `unrecognised_handles`; a missing
  `APIFY_TASK_*` secret drops that platform silently (`npm run deploy:secrets` derives the list from
  `config/sources.json`); switched-off Apify schedules leave the hourly sync re-reading old runs.
- **Null Instagram play counts.** Instagram hides them from the scraper for many accounts. The field map tries four
  names and, if all are null, views stay null with a `missing_reason`. OneUp supplies the owner's own Instagram views.
- **Scrape button does nothing.** Tracker blocklists dropped POSTs to `/api/collect`, which is why it is
  `/api/scrape`. An expired Access session also fails silently; reload and sign in.
- **Decode or What wins empty.** Read the notice on the page: no `TYPESAFE_API_KEY`, low Jev coverage, or formats
  under 5 labelled videos. Pick 30 days for more data.

## 13. New formats (the format radar)

A keyword sweep that finds short videos in your niche outside your watchlist and names the format each one uses. The YouTube half
is free (Data API, shared daily unit ledger with Hot now). The Instagram half is paid and ships off
(`FORMATS_INSTAGRAM_ENABLED`). Settings live in `config/new-formats.json`; code in `lib/new-formats*.ts` and
`lib/formats-instagram.ts`. Jev answers format questions and, when `ANTHROPIC_API_KEY` is set, Claude Haiku describes the
format in words. Every call is capped per sweep in the config file.

## 14. Niche feedback

You can mark a video as in or out of your niche from the pages. The marks are stored (`lib/niche-store.ts`,
`lib/niche-feedback.ts`) and sent to Jev as extra context so its niche-fit answers move toward your taste. It spends nothing
extra: it rides on the existing Jev calls.

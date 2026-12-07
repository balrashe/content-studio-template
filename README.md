# Content Studio

A single-user content intelligence dashboard. It collects your own short-form posts and a watchlist
of competitor accounts from Instagram, TikTok, YouTube and Facebook, then shows you which posts
are outliers, which themes and formats are working, and which videos are worth remaking.

It runs on Cloudflare Workers with a D1 (SQLite) database. Collection is done by Apify saved tasks
that you create in your own Apify account. The app only reads their results, so a normal sync
costs nothing. Everything that can cost money is behind a switch that ships turned off.

You get: a dashboard for your own numbers, a competitor outlier board, themes, a Hot now board,
a Decode tab for videos outside your watchlist, a format radar, remake candidates with a script
map and teleprompter skeleton, a film list, UGC client payout estimates, and an agent door (MCP
server, command line tool and Python SDK) so Claude Code or Codex can read all of it.

Everything in the repo is example data. The accounts `your_handle` and `example_creator_one` to
`example_creator_four` are fake. Replace them with your own (see below).

**New here? Follow [START-HERE.md](START-HERE.md), a step-by-step checklist from download to a private hosted dashboard.**

## Quick start (about 10 minutes, no accounts needed)

You need Node 22.18 or newer and git. This runs the app on your own machine with an empty database.

```bash
npm ci                      # install dependencies
cp .dev.vars.example .dev.vars
npm run db:init             # create the local database and apply migrations
npm run dev                 # open http://localhost:5173
```

The page loads empty. It tells you what is missing instead of failing. To fill it you need an
Apify token and saved tasks: follow [docs/SETUP.md](docs/SETUP.md).

Check the project at any time:

```bash
npm run check               # TypeScript
npm run test:logic          # every test that needs no build
npm run build               # full verified build
```

If you use Claude Code or Codex, open this folder and paste a prompt from [PROMPTS.md](PROMPTS.md).
The first one walks the agent through the whole setup for you.

## Environment variables

Copy `.dev.vars.example` to `.dev.vars` for local use, and copy it to `.env.local` as well: the helper scripts
(`npm run deploy:secrets`, `npm run sync:hosted`) read `.env.local`, the local Worker reads `.dev.vars`, and both use the same
`NAME=value` format. Both files are gitignored. For the deployed Worker, secrets are pushed
with `npm run deploy:secrets` and plain settings live in `wrangler.jsonc` under `vars`.
Every name is in `.dev.vars.example` with a one-line explanation. The ones you will meet first:

| Name | Needed for | Where it goes |
| --- | --- | --- |
| `APIFY_TOKEN` | every sync | secret |
| `INGEST_TOKEN` | machine calls to `/api/sync` and `/api/import` (you invent it) | secret |
| `APIFY_TASK_IG_OWN`, `_TT_OWN`, `_YT_OWN`, `_FB_OWN` | your own accounts, one saved task per platform | secret |
| `APIFY_TASK_IG_COMPETITORS`, `_TT_COMPETITORS` (and `_WEEKLY`) | the competitor watchlist | secret |
| `OWNER_EMAIL`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | sign-in with Cloudflare Access on the deployed Worker | `wrangler.jsonc` vars |
| `TYPESAFE_API_KEY` | optional Jev labels (format, theme, niche fit) | secret |
| `ONEUP_API_KEY` | optional OneUp analytics for your own and UGC client accounts | secret |
| `YOUTUBE_API_KEY` | optional, free: Hot now, Decode and New formats YouTube search | secret |
| `ANTHROPIC_API_KEY` | optional: written descriptions of new formats | secret |
| `AGENT_API_KEY` | optional: the agent door for Claude Code or Codex | secret |
| `STUDIO_URL` | the address of your deployed Worker, for scripts and the agent tools | `.env.local` |

A blank optional variable just switches that feature off.

## Add your accounts and competitors

Three places have to agree, and one test (`tests/scrape-window.test.mjs`) fails if they do not.

1. `lib/model.ts`: the `accounts` list. Your accounts first (tier 0), then competitors. Tier 1 is
   scraped daily, tier 2 only in the weekly pass. Mark a creator you want to study but never remake
   as idea-only (the last argument).
2. `config/sources.json`: one entry per account and platform, with the field map for that platform's
   scraper output. Copy an existing entry and change the handle.
3. Your saved Apify task: put the profile URL in the task input. The dashboard's Competitors page can
   add and remove profiles in a saved task for you without redeploying.

Change `xWatch` in `lib/model.ts` for the research-only list of X accounts. List creators you stopped
following in `retiredCreators` and their stored posts disappear from every list.

Then run `npm run check` and `npm run test:logic`. Step by step with the exact Apify inputs:
[docs/SETUP.md](docs/SETUP.md).

## Time zone

"Today", "the last 7 days" and every daily job are computed in one zone. The default is
`America/New_York`. Change `STUDIO_TZ` in `lib/window.ts` to your own IANA zone, for example
`Europe/London`, then run `npm run test:logic`.

## Niche defaults

The app ships tuned for a creator who covers AI tools, vibe coding and cybersecurity. These are
defaults, not rules. Where they live:

- `lib/themes.ts`: the theme taxonomy, hashtags and keywords that decide a post's topic.
- `lib/jev.ts`, `lib/jev-*.ts`: the labelling questions sent to TypeSafe Jev (format, hook, niche fit).
- `lib/theme-fit.ts`, `lib/format-describe.ts`, `lib/hot-now.ts`, `lib/new-formats-store.ts`: wording and
  scoring that assume the same niche.
- `config/hot-now.json`, `config/new-formats.json`, `config/decode-outside.json`: the keywords,
  hashtags and subreddits the Hot now, New formats and Decode searches use.
- `config/ugc-accounts.json`, `config/ugc-pay.json`, `config/ugc-post-overrides.json`: UGC client
  accounts and their pay terms. Ships with four fake clients (Client A to D). Delete what you do not use.

PROMPTS.md has a prompt for changing the niche safely.

## Paid switches

Every switch ships off ("0") in `wrangler.jsonc`. A switch is on only when its value is exactly
`"1"`. The sync, every page and every read route are free. These are the paths that can spend:

| Switch | What it turns on | What it can cost |
| --- | --- | --- |
| `TRANSCRIPTS_ENABLED` | daily automatic transcripts of outlier videos (Apify) | up to 25 videos a day, each run held under the per-run ceiling |
| `DECODE_TIKTOK_ENABLED` | Decode: paid TikTok hashtag search every other day | about $0.06 a run |
| `DECODE_FINDER_ENABLED` | Decode: Instagram keyword sweep every third day | up to about $0.55 a sweep |
| `FORMATS_INSTAGRAM_ENABLED` | New formats: Instagram sweep every third day | capped per sweep and per month |
| `JEV_REMAKE_ENABLED` | remake questions on competitor outliers (TypeSafe) | fractions of a cent a call |
| `AGENT_WRITE_ENABLED` | lets the agent add to the film list (no money, a write) | none |

Behind them sits one spend guard, `lib/apify-budget.ts`: a freeze (`APIFY_PAID_FREEZE_UNTIL`), a
per-billing-cycle budget (`APIFY_CYCLE_BUDGET_USD`, never above $10.00) and a per-run ceiling
(`APIFY_RUN_MAX_USD`, never above $0.50). A request over a ceiling is refused, not shrunk. Owner-only
buttons in the dashboard (scrape, transcribe, look up a link) show a quote and ask you to confirm
before anything starts. Paid cron steps only run on the deployed Worker, never on your laptop.
`ARCHITECTURE.md` section 5 lists every path with its gate and ceiling.

Leave all of them off until the free parts work. Turn one on only after reading its row above, and
set `APIFY_CYCLE_BUDGET_USD` low first.

## Deploy to your own Cloudflare account

Short version, full steps in [docs/SETUP.md](docs/SETUP.md):

1. Create a D1 database and put its id in `wrangler.jsonc` (`d1_databases[0].database_id`).
2. Create the Cloudflare Access application for your Worker's address first (it needs only the Worker name and your
   workers.dev subdomain, not a live Worker), then put the team domain, the application AUD tag and your email in
   `wrangler.jsonc` `vars`. The deploy refuses to run while they are blank, so the dashboard is never public by
   accident. The order is explained in `docs/SETUP.md` part 6.
3. `git init` and commit (the deploy preflight checks which files git tracks).
4. `npm run deploy:secrets`, then apply remote migrations, then `npm run deploy`.

You approve each of these yourself. Nothing in this repo deploys on its own.

## Connect Claude Code or Codex

The `mcp/` folder is a small read-only MCP server and command line tool (`studio`), and `sdk/python/`
is a Python client. Setup is in [docs/MCP.md](docs/MCP.md) and the last section of
[docs/SETUP.md](docs/SETUP.md).

## Layout

| Folder | What is in it |
| --- | --- |
| `app/`, `components/` | the pages and the UI |
| `lib/` | the logic: collection, normalizing, metrics, ranking, labelling, spend guard |
| `worker/` | the Cloudflare Worker entry and the hourly cron |
| `config/` | accounts, field maps and search keywords, all editable |
| `db/`, `drizzle/` | schema and migrations |
| `mcp/`, `sdk/python/` | agent tools |
| `tests/` | tests; every account, caption, id and number in the fixtures is invented |
| `docs/` | setup, MCP and the remake spec |

## License

MIT. See [LICENSE](LICENSE). The accounts, captions, ids and numbers in the tests and config are invented examples; public product and actor names (Claude, OneUp, Apify actors) appear because the code works with them.

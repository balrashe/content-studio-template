# Setup guide

Everything you need to take Content Studio from a fresh download to a deployed dashboard that
collects your accounts and a competitor watchlist. Each part says whether it costs money.
Do them in order. Parts 1 and 2 need no accounts at all.

Nothing here spends money until you create Apify tasks and turn a paid switch on. Collection by
saved Apify tasks is billed by Apify on its own schedule, to your Apify account.

## 1. Run it locally with an empty database (free)

Requirements: Node 22.18 or newer, git. Every command below works in Windows PowerShell and in a Mac or Linux terminal; where they differ, both are shown.

```bash
npm ci
```

Make your two settings files (`.dev.vars` for the local Worker, `.env.local` for the helper scripts):

```powershell
# Windows PowerShell
Copy-Item .dev.vars.example .dev.vars
Copy-Item .dev.vars.example .env.local
```

```bash
# Mac or Linux
cp .dev.vars.example .dev.vars
cp .dev.vars.example .env.local
```

```bash
npm run db:init
npm run dev          # http://localhost:5173
```

The dashboard loads with no data and says which setting is missing. Local data lives in
`.wrangler/state/v3/d1`. To start over, stop `npm run dev` and run `npm run db:reset`.

Run the checks once to prove your copy is healthy:

```bash
npm run check
npm run test:logic
npm run build
```

## 2. Put in your own accounts and competitors (free)

Edit these, in this order:

1. `lib/roster.ts`, the `accounts` list. Replace `your_handle` with your handle on each platform you
   use and edit the profile URLs. Replace the `example_creator_*` entries with real competitors.
   Tier 1 is scraped daily, tier 2 weekly. `ideaOnly` marks a creator you study but never remake.
2. `config/sources.json`. One entry per account and platform. For your own accounts set
   `handle`, and leave `task_env` and `dataset_env` as they are (they name the variables in part 4).
   For competitors set `handle` and `shared_task_env` to the daily or weekly competitor task.
   Set `enabled` to `false` for a platform you do not use (Facebook ships disabled).
3. `oneup_id` fields in `config/sources.json` are only used if you have a OneUp account. Delete
   the field, or leave it, if you do not use OneUp. The shipped ids are fake.
4. `lib/settings.ts`: `STUDIO_TZ` if you are not on US Eastern time, and `BILLING_CYCLE_DAY`, the day
   your Apify billing cycle starts.
5. `xWatch` in `lib/roster.ts`: X handles shown on the research-only watchlist. They are never
   collected. Replace or empty the list.
6. `config/ugc-accounts.json`, `config/ugc-pay.json`: only if you do UGC client work. They ship empty
   and the UGC screen says so. For the shape of a client and its pay terms, copy from the invented
   examples in `tests/fixtures/example/config`.

Then run these:

```bash
npm run check:roster
npm run check
npm run test:logic
```

`check:roster` lists every account that is in one of the first two files and not the other. The tests
use their own frozen example setup (`tests/fixtures/example`), so your edits do not break them.

Last, clear the example rows out of the local database. Stop `npm run dev` first:

```bash
npm run db:reset
```

## 3. Apify account and token (free to create, collection is billed by Apify)

1. Create an account at https://apify.com and open Console, Settings, Integrations.
2. Copy your API token. Put it in `.dev.vars` and `.env.local` (copy `.dev.vars.example` to both names first) as `APIFY_TOKEN`. Never paste it into
   a chat or commit it.
3. Set a monthly spending limit in Apify (Console, Billing, Limits) before you create schedules.
   This is your hard stop. The app's own spend guard is a second line of defence.

## 4. Create the saved tasks (billed by Apify)

Create one saved task per row below in Apify (Console, Actors, pick the actor, Save as a task), give
each a schedule, and put the task id in the matching variable. A sync reads the last successful run of
each task and starts nothing.

Know what else the app can do with these tasks once your token and task ids are in:

- **Scrape now** starts paid runs, after showing a quote that you confirm.
- The deployed Worker rewrites the date window and item caps inside your saved tasks once a day, at
  07:00 studio time, so schedule the tasks after that (for example 08:20).
- The Competitors page can add and remove profiles in a saved task.
- The paid switches in part 9 start runs of their own. All of them ship off.

| Variable | Actor | Task input | Suggested schedule |
| --- | --- | --- | --- |
| `APIFY_TASK_IG_OWN` | `apidojo/instagram-scraper` | `startUrls`: your profile URL, about 30 items | daily |
| `APIFY_TASK_TT_OWN` | `clockworks/tiktok-profile-scraper` | `profiles`: your handle, `resultsPerPage` about 30 | daily |
| `APIFY_TASK_YT_OWN` | `streamers/youtube-scraper` | your channel Shorts tab URL, about 40 shorts | daily |
| `APIFY_TASK_FB_OWN` | a Facebook posts scraper whose output has `postId`, `pageName`, `time` | your page URL | daily, optional |
| `APIFY_TASK_IG_COMPETITORS` | `apidojo/instagram-scraper` | `startUrls`: every tier 1 competitor profile, `maxItems` about 10 times the number of profiles | daily |
| `APIFY_TASK_IG_COMPETITORS_WEEKLY` | same | tier 2 profiles | weekly |
| `APIFY_TASK_TT_COMPETITORS` | `clockworks/tiktok-profile-scraper` | `profiles`: tier 1 handles | daily |
| `APIFY_TASK_TT_COMPETITORS_WEEKLY` | same | tier 2 handles | weekly |

The task id is the short id in the task's URL in the Apify console. If you do not want the weekly
tier, delete those entries from `config/sources.json` and the tier 2 accounts from `lib/roster.ts`.

If you choose a different actor, the output field names must match the `fields` map for that
platform in `config/sources.json` (for example Instagram `owner.username`, `createdAt`,
`video.playCount`; TikTok `authorMeta.name`, `createTimeISO`, `playCount`; YouTube `channelUsername`,
`date`, `viewCount`). Change the map, not `lib/normalize.ts`, and run `npm run test:logic`.

Each task's cost is set by Apify's own price for that actor and the number of items. Start with a
small `maxItems` and read one run's cost before you schedule it daily.

Put the task ids in `.dev.vars` and `.env.local`. Then, with the local app running, call a sync
(this reads existing runs and costs nothing):

```powershell
# Windows PowerShell
Invoke-RestMethod -Method Post -Uri http://localhost:5173/api/sync -Headers @{Authorization='Bearer YOUR_INGEST_TOKEN'}
```

```bash
# Mac or Linux
curl -s -X POST http://localhost:5173/api/sync -H "authorization: Bearer YOUR_INGEST_TOKEN"
```

`INGEST_TOKEN` is a long random string you make up. This prints one:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Put it in `.dev.vars` and `.env.local`, and restart `npm run dev` after changing `.dev.vars`.

## 5. Cloudflare account and D1 database (free tier is enough)

1. Create a Cloudflare account and sign in with `npx wrangler login`.
2. Create the database:

   ```bash
   npx wrangler d1 create content-studio
   ```

   Copy the `database_id` it prints into `wrangler.jsonc`, `d1_databases[0].database_id`. You may
   also change `name` (the Worker name) and `database_name`. The Worker name becomes part of its
   address, `https://<name>.<your-subdomain>.workers.dev`.
3. `git init`, then commit everything. `npm run deploy` runs a preflight that asks git which
   files are tracked and refuses to deploy if `.dev.vars` or `.env.local` are tracked.

## 6. Protect the dashboard with Cloudflare Access (free for up to 50 users)

The dashboard shows your private analytics, so it must not be public. The deployed Worker checks a
Cloudflare Access login and refuses everyone else. `npm run deploy` refuses to run until these three values are set
in `wrangler.jsonc` `vars`:

| Var | Where to find it |
| --- | --- |
| `OWNER_EMAIL` | the one email address allowed in |
| `ACCESS_TEAM_DOMAIN` | Zero Trust, Settings, Custom Pages: `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | the Application Audience (AUD) tag of the Access application that protects the Worker |

**The order matters, because the AUD tag only exists after the Access application does, and the application needs the
Worker's address.** The address is known before the Worker exists, so do it in this order:

1. Pick the Worker name in `wrangler.jsonc` (`name`, default `content-studio`).
2. Find your account's workers.dev subdomain: Cloudflare dashboard, Workers & Pages, Overview (it is shown on the right;
   if you have never deployed a Worker the dashboard asks you to choose one there). Your Worker's address will be
   `https://<name>.<subdomain>.workers.dev`.
3. Create the Access application for that exact hostname. Access does not check that the host is live yet.
   - By hand: Zero Trust, Access, Applications, Add, Self-hosted. Domain is the address from step 2. Add one policy
     (Action Allow, Include, Emails, your address) and turn on the One-time PIN login method. Save, then copy the
     Application Audience (AUD) tag from the application's overview.
   - By script: create a Cloudflare API token with the three Access permissions listed at the top of
     `scripts/access-setup.mjs`, then run
     `node --env-file=.env.local scripts/access-setup.mjs`, with `CLOUDFLARE_ACCOUNT_ID` and
     `CLOUDFLARE_API_TOKEN` added to `.env.local`. It prints the values to copy. **This script was written from Cloudflare's API documentation and has not been run against a live account
     by the template authors**, so check the result in the Zero Trust dashboard. The by-hand route is the tested one.
4. Put `OWNER_EMAIL`, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` into `wrangler.jsonc` `vars`. Now `npm run deploy` will run.
5. After the first deploy, open the address and confirm you get the Access login page, not the dashboard. If you see
   the dashboard without logging in, stop and fix the Access application before anything else.

If you prefer a different login layer (your own proxy, Tailscale, basic auth in front of the Worker), the check lives
in `lib/auth.ts`. Change it there and keep the rule that no route is reachable without an authenticated owner.

## 7. Secrets and the first deploy (you approve each step)

Put every secret in `.env.local`. That file is made the same way as `.dev.vars` (part 1); fill in the values (both files are gitignored, and the format is the same `NAME=value` lines). Then:

```bash
node scripts/deploy-secrets.mjs --dry-run   # lists the names it would push, sends nothing
npm run deploy:secrets                # pushes them to the Worker with wrangler secret bulk
npx wrangler d1 migrations apply content-studio --remote
npm run deploy                        # preflight, build, wrangler deploy
```

`deploy:secrets` takes its list of names from `config/sources.json`, so a task you add there is
pushed automatically. Values are streamed to Cloudflare and never printed.

After the deploy, open the Worker address, sign in through Access, and trigger a first sync from
the dashboard or with `npm run sync:hosted` (set `STUDIO_URL`, and the machine token pair if the
sync route is behind Access; see the comments in `.dev.vars.example`). The hourly cron then keeps
the data fresh. Check the Apify console: the sync must not have started a run.

To roll back, `npx wrangler rollback`. To remove everything, delete the Worker and the D1
database in the Cloudflare dashboard.

## 8. Optional integrations

| Feature | Variable | What you get | Cost |
| --- | --- | --- | --- |
| Jev labels (TypeSafe) | `TYPESAFE_API_KEY` | format, theme and niche-fit labels on posts. | fractions of a cent a call |
| OneUp analytics | `ONEUP_API_KEY` | analytics for your own and UGC client accounts | your OneUp plan |
| YouTube search | `YOUTUBE_API_KEY` | free YouTube Data API v3 key for Hot now, Decode and New formats. Create a project in Google Cloud Console, enable "YouTube Data API v3" for it (APIs & Services, Library), then create an API key (APIs & Services, Credentials) and restrict it to that API. A key without the API enabled answers 403 and the searches stay off. | free quota (10,000 units a day) |
| Cover labels | `TYPESAFE_API_KEY` and `JEV_COVERS_ENABLED="1"` | a format chip on Decode videos, read from the cover picture | paid per picture |
| Format descriptions | `ANTHROPIC_API_KEY` | written descriptions of new formats | about $0.0005 a call |

Leave a variable blank to keep that feature off. None of them are needed for the core dashboard.

## 9. Paid switches (read before turning anything on)

See the table in `README.md` and `ARCHITECTURE.md` section 5. Order of operations if you decide
to try one: set `APIFY_CYCLE_BUDGET_USD` to a small number (for example 2.00), set the switch to
`"1"` in `wrangler.jsonc` `vars`, deploy, and watch the Apify usage page for a day. Turn it back
to `"0"` to stop. The paid cron steps only run on the deployed Worker, never on `npm run dev`.

## 10. Connect Claude Code or Codex

The agent door lets an AI client read your data (outliers, remake candidates, your numbers) and add to
your film list. It is read-only unless you set `AGENT_WRITE_ENABLED` to `"1"`.

1. Make up `AGENT_API_KEY` (a long random string) and push it as a Worker secret.
2. Create the Access service token for the agent: `node --env-file=.env.local scripts/access-setup.mjs --agent-only`,
   or by hand as described in `docs/MCP.md`. Put the client id in `wrangler.jsonc` as
   `AGENT_CLIENT_ID` and the Access application AUD as `AGENT_ACCESS_AUD`.
3. On the machine that runs the agent, put `STUDIO_URL`, `CF_AGENT_CLIENT_ID`,
   `CF_AGENT_CLIENT_SECRET` and `AGENT_API_KEY` in an env file outside the repo.
4. Register the MCP server:

   ```bash
   claude mcp add content-studio --scope user -- node --env-file=/path/to/envfile /path/to/repo/mcp/bin/studio-mcp.mjs
   ```

   For Codex, add the same command to its MCP configuration.
5. Check it: `node --env-file=/path/to/envfile mcp/bin/studio.mjs doctor`.

`docs/MCP.md` has the full tool list, the command line tool (`studio record`, `studio audit`,
`studio decode`) and the Python SDK.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| The page is empty after a sync | the task has no successful run yet, or the task id variable is blank. Run the task once in Apify. |
| A platform is missing from every sync | its `APIFY_TASK_*` secret was not pushed. Run `node scripts/deploy-secrets.mjs --dry-run` and compare. |
| `npm run deploy` stops with "Deployment blocked" | `OWNER_EMAIL`, `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is blank in `wrangler.jsonc`. |
| A new account never shows up | `lib/roster.ts` and `config/sources.json` disagree. Run `npm run check:roster`. |
| Example accounts still appear after you renamed them | stop `npm run dev` and run `npm run db:reset`. |
| A sync answers 401 naming `INGEST_TOKEN` | the value you sent differs from `.dev.vars`, or `.dev.vars` has it blank. Restart `npm run dev` after editing it. |
| PowerShell says running scripts is disabled when you type `npm` or `npx` | type `npm.cmd` and `npx.cmd`, or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once. |
| Views are null for Instagram | the scraper hid the play count for that account. The app shows unknown, not zero. |

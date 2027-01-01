# Content Studio

A single-user content intelligence dashboard. It collects your own short-form posts and a watchlist
of competitor accounts from Instagram, TikTok, YouTube and Facebook, then shows you which posts
are outliers, which themes and formats are working, and which videos are worth remaking.

It runs on Cloudflare Workers with a D1 (SQLite) database. Collection is done by Apify saved tasks
that you create in your own Apify account. A normal sync only reads their last results, so it costs
nothing. Apify bills the tasks when they run on the schedule you give them. The app can also start
paid runs itself: the Scrape now button, after you confirm a quote, and the paid switches below,
which all ship turned off.

## What is in it

| Page | What it shows |
| --- | --- |
| Overview | your numbers, the daily chart, top posts and competitor breakouts |
| My content, Underperformers | every post of yours, and the ones below your usual |
| Competitors, Leaderboard | outliers against each creator's own usual |
| What wins | themes and hooks that work |
| Hot now | fast-climbing stories and videos from free sources |
| Decode | videos from outside your watchlist, with format, hook and cover labels |
| Format radar | new video formats |
| Ideas, Trial reels | your film list and trial posts |
| UGC | client accounts and payout estimates (separate mode, in the settings menu) |

There is also an agent door (MCP server, command line tool, Python SDK) so Claude Code or Codex can
read all of it.

The app starts empty, and the UGC screen has no clients until you add them. The accounts
`your_handle` and `example_creator_one` to `example_creator_four` are fake. Replace them with your
own.

**New here? Follow [START-HERE.md](START-HERE.md).**

## Quick start (no accounts needed)

You need Node 22.18 or newer and git.

```bash
npm ci
```

```powershell
# Windows PowerShell
Copy-Item .dev.vars.example .dev.vars
```

```bash
# Mac or Linux
cp .dev.vars.example .dev.vars
```

```bash
npm run db:init
npm run dev                         # open http://localhost:5173
```

The page loads empty and says what is missing. To fill it you need an Apify token and saved tasks:
follow [docs/SETUP.md](docs/SETUP.md).

```bash
npm run check          # TypeScript
npm run test:logic     # every test that needs no build
npm run build          # full production build, works in any shell
```

If you use Claude Code or Codex, open this folder and paste a prompt from [PROMPTS.md](PROMPTS.md).

## Keys and settings

Copy `.dev.vars.example` to `.dev.vars` (read by the local Worker) and to `.env.local` (read by the
helper scripts). Both are gitignored. Every name in the example has a one-line explanation, and a
blank optional value switches that feature off. Never commit a real key.

## Add your accounts and competitors

1. `lib/roster.ts`: the `accounts` list. Your accounts first (tier 0), then competitors. Tier 1 is
   scraped daily, tier 2 weekly. The last argument marks a creator you study but never remake.
2. `config/sources.json`: one entry per account and platform, with the field map for its scraper.
3. Your saved Apify task: put the profile URL in the task input. The Competitors page can also add
   and remove profiles in a saved task for you.

`npm run check:roster` says whether the first two agree. After renaming, stop `npm run dev` and run
`npm run db:reset` to clear the example rows from the local database (it never touches the deployed
one). The tests use their own frozen example setup in `tests/fixtures/example`, so your edits do not
break them.

## Time zone

"Today" and every daily job use one zone, `America/New_York` by default. Change `STUDIO_TZ` in
`lib/settings.ts`. Set `BILLING_CYCLE_DAY` there to the day your Apify billing cycle starts.

## Niche defaults

The app ships tuned for a creator who covers AI tools, building with AI and security. Change the
words in `lib/themes.ts`, `lib/jev*.ts`, `lib/hot-now.ts` and `config/hot-now.json`,
`config/new-formats.json`, `config/decode-outside.json`. PROMPTS.md has a prompt for this.

## Paid switches

Every switch ships off (`"0"`) in `wrangler.jsonc`. A switch is on only when its value is exactly
`"1"`.

| Switch | What it turns on | What it can cost |
| --- | --- | --- |
| `TRANSCRIPTS_ENABLED` | daily transcripts of outlier videos (Apify) | up to 25 videos a day, under the per-run ceiling |
| `DECODE_TIKTOK_ENABLED` | Decode: TikTok hashtag search every other day | about $0.06 a run |
| `DECODE_FINDER_ENABLED` | Decode: Instagram sweep every third day | up to about $0.55 a sweep |
| `FORMATS_INSTAGRAM_ENABLED` | Format radar: Instagram sweep every third day | capped per sweep and per month |
| `WIDE_DISCOVERY_ENABLED` | searches also use topic-neutral terms. Buys nothing by itself | Jev labels, fractions of a cent |
| `JEV_COVERS_ENABLED` | reads each video's cover picture to label its format (TypeSafe) | paid per picture |
| `JEV_REMAKE_ENABLED` | remake questions on competitor outliers (TypeSafe) | fractions of a cent a call |
| `AGENT_WRITE_ENABLED` | lets an agent add to the film list | no money, a write |

Adding `TYPESAFE_API_KEY` or `ANTHROPIC_API_KEY` also turns on small paid labelling calls, and the
owner-only buttons (scrape, transcribe, link lookup) can spend after you confirm a quote. Apify
spend is held by `lib/apify-budget.ts`: an optional freeze, a billing-cycle budget (never above $10) and a
per-run ceiling (never above $0.50). Set an Apify spending limit too.

## Deploy

Full steps are in [docs/SETUP.md](docs/SETUP.md). In short: create a D1 database and put its id in
`wrangler.jsonc`, set up Cloudflare Access for your address, fill `OWNER_EMAIL`,
`ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, push secrets, apply migrations, `npm run deploy`. The deploy
refuses to run while the Access values are blank, so the dashboard is not public by accident.

## Agent access

`mcp/` is a small MCP server and command line tool (`studio`), `sdk/python/` a Python client. See
[docs/MCP.md](docs/MCP.md).

## License

MIT. See [LICENSE](LICENSE). Accounts, captions, ids and numbers in the tests and config are invented
examples; public product and actor names appear because the code works with them.

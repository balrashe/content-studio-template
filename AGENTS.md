# AGENTS.md

Read this file first in every session. It applies to every coding agent (Claude Code, Codex, others)
and to every subagent they start.

## 1. What this project is

Content Studio is a single-user content intelligence dashboard. It collects your own short-form
posts and a watchlist of competitor accounts from Instagram, TikTok, YouTube and Facebook, then
surfaces outliers, themes and remake candidates. What a "remake candidate" must contain is defined
in `docs/REMAKE-RESEARCH-SPEC.md`.

Stack: Next.js App Router via Vinext, React 19, Vite 8, Cloudflare Workers, D1 (SQLite), Drizzle.
Node 22.18 or newer. It targets Cloudflare Workers and cannot run on Vercel.

New here? `README.md` has the quick start, `docs/SETUP.md` has the detailed steps, `PROMPTS.md` has
prompts you can paste into an agent, and `ARCHITECTURE.md` explains how the parts fit together.

## 2. Start of a session

```bash
git log --oneline -20     # what changed recently
git status --short        # uncommitted work in progress
```

Then read the part of `ARCHITECTURE.md` that covers the area you are about to change.

## 3. Rules

1. **Verify before you say it is done.** `npm run check`, `npm run test:logic` and `npm run build`
   must pass. Report real output. Never state that something passes without running it.
2. **Never commit secrets.** `.dev.vars` and `.env*` are gitignored and must stay that way. Never
   print a token value into a chat, a log or a document.
3. **Never invent data.** Null means unknown and is different from zero. A caption is not a spoken
   hook. If a metric is missing, record a `missing_reason` instead of guessing.
4. **Money.** Every paid switch in `wrangler.jsonc` ships as "0". Do not turn one on, and do not
   raise a spend ceiling, unless the owner asks you to in this session. `lib/apify-budget.ts`
   is the single guard for Apify spend. Do not bypass it. The sync never starts an Apify actor.
5. **Deploys are the owner's call.** `npm run deploy`, `npm run deploy:secrets` and any remote
   database migration change a live system. Ask first.
6. **Small commits.** One logical change each. Commit subject: imperative, under about 72
   characters, no type prefix, no trailing period.
7. **Log finished work** in `WORKLOG.md` using the format at the top of that file.
8. **Where facts live.** Architecture and spending paths: `ARCHITECTURE.md`. Setup:
   `docs/SETUP.md`. If you learn a durable fact, add it to one of those, not to a new file.

## 4. Commands

```bash
npm i                 # install
npm run dev           # local app at http://localhost:5173 (applies local migrations first)
npm run check         # TypeScript, must pass
npm run test:logic    # every test that needs no build, must pass
npm run build         # full verified build, must pass before "done"
npm run test          # build + every test + MCP tests + Python SDK tests
npm run lint          # ESLint
npm run db:init       # apply D1 migrations locally
npm run db:generate   # after a schema change; must report no changes when drizzle/meta is current
npm run types         # regenerate worker-configuration.d.ts from wrangler.jsonc
```

Local data lives in `.wrangler/state/v3/d1` and survives restarts.

## 5. Where to change things

| You want to change | Edit this | Notes |
| --- | --- | --- |
| Your accounts and competitors | `config/sources.json`, `lib/roster.ts` | see `docs/SETUP.md`, "Add your accounts and competitors" |
| The studio time zone | `STUDIO_TZ` in `lib/settings.ts` | default `America/New_York` |
| Which niche the labels and ranking target | `lib/themes.ts`, `lib/jev*.ts`, `config/*.json` | see the README section "Niche defaults" |
| Paid features | `wrangler.jsonc` `vars` | all ship "0" |

## 6. Architecture in one paragraph

Apify saved tasks scrape each account on Apify's own schedule. The Worker, on an hourly cron and at
`/api/sync`, reads the last succeeded run of each task and merges the rows through one shared ingest
path, so a sync costs nothing. `config/sources.json` is the only field-mapping source of truth and
`lib/normalize.ts` is the only normalizer. Editorial fields a human set are never overwritten by a
later import. Money is spent only on the owner-only paid paths and the flagged cron steps listed in
`ARCHITECTURE.md` section 5, each behind `lib/apify-budget.ts`. Read posts through
`lib/posts-read.ts`, never the whole table.

## 7. House style

- Explain why in comments, not what.
- Match the surrounding style. The code is deliberately dense; do not reformat files you only
  lightly edit.
- No emoji in code, comments, commit messages or docs.

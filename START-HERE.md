# Start here

This is the checklist version of setup. Tick each box in order. Each step links to the full
instructions in [docs/SETUP.md](docs/SETUP.md). Nothing in this repo has anyone's keys or accounts
in it. You bring your own.

**Time:** about 10 minutes to see it run on your laptop, 1–2 hours for the full hosted version.
**Cost:** free to run locally. Apify charges for scraping (set a limit, step 5). Cloudflare's
free plan is enough.

## What you need

- A computer with [Node.js 22.18+](https://nodejs.org) and [git](https://git-scm.com)
- An [Apify](https://apify.com) account (does the scraping)
- A [Cloudflare](https://dash.cloudflare.com/sign-up) account (hosts the app and database)
- Optional: Claude Code or Codex. Open the folder and paste the first prompt from
  [PROMPTS.md](PROMPTS.md), and it walks you through every step below.

## Checklist

### Part A: run it on your laptop (free, no accounts)

- [ ] **1. Get the code.** Download or `git clone` it, then open a
      terminal in the folder.
- [ ] **2. Install and start it.**
      ```bash
      npm ci
      ```
      Make your two settings files. Windows PowerShell:
      ```powershell
      Copy-Item .dev.vars.example .dev.vars
      Copy-Item .dev.vars.example .env.local
      ```
      Mac or Linux:
      ```bash
      cp .dev.vars.example .dev.vars
      cp .dev.vars.example .env.local
      ```
      Then:
      ```bash
      npm run db:init
      npm run dev
      ```
      Open http://localhost:5173. It loads empty and tells you what's missing. That's expected.
- [ ] **3. Check your copy is healthy.** Run `npm run check`, then `npm run test:logic`.

### Part B: make it yours (free)

- [ ] **4. Add your handles and competitors.** Edit `lib/roster.ts` (the `accounts` list) and
      `config/sources.json`. Replace `your_handle` and the `example_creator_*` entries.
      Set your time zone in `lib/settings.ts`. Run `npm run check:roster`: it tells you if the two
      files disagree. Then stop `npm run dev` and run `npm run db:reset`, which empties the local
      database so no rows for the example accounts stay behind. → [SETUP part 2](docs/SETUP.md#2-put-in-your-own-accounts-and-competitors-free)

### Part C: pull real data (Apify, paid per result)

- [ ] **5. Apify token + spending limit.** Copy your token from Apify Console → Settings →
      Integrations into `.dev.vars` and `.env.local` as `APIFY_TOKEN`. **Set a monthly limit in
      Apify Billing first.** → [SETUP part 3](docs/SETUP.md#3-apify-account-and-token-free-to-create-collection-is-billed-by-apify)
- [ ] **6. Create the saved Apify tasks** (one per platform, own + competitors), schedule them,
      and paste each task id into `.dev.vars` / `.env.local`. Make up an `INGEST_TOKEN`
      (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) and put it in both files. → [SETUP part 4](docs/SETUP.md#4-create-the-saved-tasks-billed-by-apify)
- [ ] **7. First sync.** With `npm run dev` running, open a second terminal and run:

      ```powershell
      # Windows PowerShell
      Invoke-RestMethod -Method Post -Uri http://localhost:5173/api/sync -Headers @{Authorization='Bearer YOUR_INGEST_TOKEN'}
      ```
      
      ```bash
      # Mac or Linux
      curl -s -X POST http://localhost:5173/api/sync -H "authorization: Bearer YOUR_INGEST_TOKEN"
      ```

      Refresh the page. Your posts should show up.

### Part D: put it online, private to you (Cloudflare, free tier)

- [ ] **8. Create the database.** `npx wrangler login`, then
      `npx wrangler d1 create content-studio` and paste the `database_id` into `wrangler.jsonc`.
      → [SETUP part 5](docs/SETUP.md#5-cloudflare-account-and-d1-database-free-tier-is-enough)
- [ ] **9. Lock it behind your email (Cloudflare Access).** Do this *before* deploying. Put
      `OWNER_EMAIL`, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.jsonc`. Deploy refuses to
      run until they're set. → [SETUP part 6](docs/SETUP.md#6-protect-the-dashboard-with-cloudflare-access-free-for-up-to-50-users)
- [ ] **10. Commit, push secrets, deploy.**
      ```bash
      git init
      git add -A
      git commit -m "my setup"
      node scripts/deploy-secrets.mjs --dry-run
      npm run deploy:secrets
      npx wrangler d1 migrations apply content-studio --remote
      npm run deploy
      ```
      → [SETUP part 7](docs/SETUP.md#7-secrets-and-the-first-deploy-you-approve-each-step)
- [ ] **11. Check it's private.** Open your Worker URL in a private window. You must see a
      login page, not the dashboard. If you see the dashboard, stop and fix step 9.

### Part E: optional extras

- [ ] **12. Extra data sources.** YouTube search (free key), OneUp, TypeSafe labels, Anthropic
      descriptions. Leave blank to keep them off. → [SETUP part 8](docs/SETUP.md#8-optional-integrations)
- [ ] **13. Paid switches.** All ship **off**. Read [SETUP part 9](docs/SETUP.md#9-paid-switches-read-before-turning-anything-on)
      and set a low `APIFY_CYCLE_BUDGET_USD` before turning any on.
- [ ] **14. Connect Claude Code / Codex** to read your dashboard. → [SETUP part 10](docs/SETUP.md#10-connect-claude-code-or-codex)
- [ ] **15. Change the niche.** It ships tuned for AI / coding / cybersecurity creators. See
      "Niche defaults" in the [README](README.md#niche-defaults).

## Keep your keys safe

- Your keys only go in `.dev.vars`, `.env.local` (both gitignored) and Cloudflare secrets.
- Never commit those files, and never paste a key into a chat or an issue.
- If your fork is public, run `git status` before every push and check neither file is listed.

Stuck? See the troubleshooting table at the bottom of [docs/SETUP.md](docs/SETUP.md#troubleshooting).

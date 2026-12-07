# Prompts for Claude Code and Codex

Open this folder in Claude Code (`claude`) or Codex (`codex`) and paste one of these. Each prompt
tells the agent to read `AGENTS.md` first and to stop and ask before anything that costs money,
changes a live system or needs one of your secrets. Replace the words in CAPITALS.

You never need to paste a token into a chat. When the agent needs a secret, it should tell you which
file and which variable to put it in, and you type it into the file yourself.

## 1. First-time setup

```text
Read AGENTS.md, README.md and docs/SETUP.md first. Set this project up on my machine so it runs
locally with an empty database. Run npm ci, copy .dev.vars.example to .dev.vars, run npm run db:init,
then npm run check, npm run test:logic and npm run build, one at a time, and show me the real
output. Start the dev server and tell me whether the home page loads. Do not create Apify tasks,
do not deploy, do not turn on any paid switch, and do not call any external service. Do not ask me
to paste secrets into this chat. When you finish, list what I still have to do myself (Apify token,
Cloudflare account) in order.
```

## 2. Add my accounts and competitors

```text
Read AGENTS.md and docs/SETUP.md part 2. My handle is MY_HANDLE on PLATFORMS (Instagram, TikTok,
YouTube, Facebook: list the ones I use). My competitors are: LIST OF HANDLES WITH PLATFORM AND
TIER (1 = daily, 2 = weekly). Replace the fake example accounts in lib/model.ts and
config/sources.json, keeping the two files in step, and remove the example_creator entries. Update
every test that pins an example handle so the suite still passes, without weakening any assertion.
Run npm run check and npm run test:logic and show me the real output. Tell me exactly which Apify
task input I must edit by hand for each platform. Do not touch wrangler.jsonc, do not deploy, and do
not start any Apify run.
```

## 3. Change the niche and the labelling questions

```text
Read AGENTS.md and the "Niche defaults" section of README.md. This project is tuned for a creator
who covers AI tools, vibe coding and cybersecurity. My niche is MY_NICHE and my audience is
MY_AUDIENCE. List every file that hard-codes the old niche (lib/themes.ts, lib/jev*.ts,
lib/theme-fit.ts, lib/format-describe.ts, lib/hot-now.ts, config/hot-now.json,
config/new-formats.json, config/decode-outside.json) and propose the change for each before
editing anything. After I approve, change the theme taxonomy, the keywords and hashtags, and the
labelling questions. Keep the output shape of every labelling function the same. Where a test pins a
niche word, update the test to the new word. Run npm run check and npm run test:logic and show the
real output. Do not turn on any paid switch and do not call TypeSafe or Apify.
```

## 4. Restyle the UI

```text
Read AGENTS.md. Restyle the dashboard to MY_STYLE_DESCRIPTION (colours, type, density). Only edit
presentation: the files under app/, components/ and the CSS. Do not change anything under lib/,
config/, db/ or tests/ except a test that asserts a class name or a piece of copy you changed. Keep
tap targets at least 44px and keep text readable in both light and dark. Run npm run check,
npm run test:logic and npm run build, then start npm run dev and tell me which pages you checked.
Show me before and after screenshots if you can take them.
```

## 5. Turn a paid feature on safely

```text
Read AGENTS.md, README.md "Paid switches" and ARCHITECTURE.md section 5. I want to try the paid
feature SWITCH_NAME. Before you change anything, tell me in plain language: what it starts, who can
trigger it, what the worst-case cost of one run and of one month is, and which ceiling in
lib/apify-budget.ts stops it. Then propose the smallest change: set APIFY_CYCLE_BUDGET_USD to
BUDGET_USD and set the switch to "1" in wrangler.jsonc vars. Wait for my yes before you edit the
file. After the edit, run npm run check and npm run test:logic. Do not deploy. Tell me what to watch
on the Apify usage page for the first day and the one-line change that turns it back off.
```

## 6. Deploy to my Cloudflare account

```text
Read AGENTS.md and docs/SETUP.md parts 5 to 7. Walk me through deploying this to my own Cloudflare
account, one step at a time. Before each step, say what it does and whether it changes a live
system, and wait for my yes. Steps: wrangler login, create the D1 database and put its id in
wrangler.jsonc, set OWNER_EMAIL, ACCESS_TEAM_DOMAIN and ACCESS_AUD, git init and commit,
npm run deploy:secrets -- --dry-run, then the real secrets push, then the remote migration, then
npm run deploy. Never print a secret value and never ask me to paste one into this chat; tell me
which file to put it in. Confirm that the dashboard is behind Cloudflare Access before you tell me
it is done. Leave every paid switch at "0".
```

## 7. Something is broken: diagnose it

```text
Read AGENTS.md and ARCHITECTURE.md section 12 (known failure modes). The problem: DESCRIBE WHAT
YOU SEE AND WHEN IT STARTED. Diagnose it before you change anything. Start with git log and git
status, then npm run check and npm run test:logic, and read the Worker's logs if the problem is on
the deployed site. Tell me the most likely cause and the evidence for it, and how you would confirm
it. Do not run a sync, do not start any Apify run, do not deploy and do not change a secret while
diagnosing. When I agree with the diagnosis, fix it with the smallest change, add a test that fails
without the fix, and run npm run check, npm run test:logic and npm run build.
```

## 8. Connect Claude Code and Codex to the agent door

```text
Read AGENTS.md, docs/MCP.md and docs/SETUP.md part 10. I want Claude Code and Codex on my machine to read my Content
Studio data through the read-only agent door. First check what is already in place without changing anything: run
node mcp/bin/studio.mjs doctor and tell me which of STUDIO_URL, CF_AGENT_CLIENT_ID, CF_AGENT_CLIENT_SECRET and
AGENT_API_KEY are missing (names only, never print a value). Then walk me through the steps one at a time and wait for
my yes before each one that changes a live system: setting AGENT_API_KEY as a Worker secret, creating the Access service
token (node scripts/access-setup.mjs --agent-only, or by hand as docs/MCP.md describes), and putting AGENT_CLIENT_ID and
AGENT_ACCESS_AUD into wrangler.jsonc. Put the four credentials in an env file OUTSIDE this repository, for example
~/.config/content-studio.env, and tell me to type the values into it myself. Then register the MCP server for Claude
Code with: claude mcp add content-studio --scope user -- <repo>/mcp/bin/with-env.sh ~/.config/content-studio.env node <repo>/mcp/bin/studio-mcp.mjs
(use the real absolute path of this repo), and show me the equivalent MCP entry for Codex. Finish by running
node mcp/bin/studio.mjs doctor again and one read-only call such as node mcp/bin/studio.mjs record --limit 1, and show me
the real output. Keep AGENT_WRITE_ENABLED at "0". Do not deploy anything without asking.
```

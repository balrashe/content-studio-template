# studio-mcp

Stdio MCP server and CLI for the Content Studio agent API. Node 22+, no dependencies. You need three credentials and the address of your Worker (`STUDIO_URL`).

Set the four values first. Windows PowerShell:

```powershell
$env:STUDIO_URL='https://<your-worker>.<your-subdomain>.workers.dev'
$env:CF_AGENT_CLIENT_ID='...'
$env:CF_AGENT_CLIENT_SECRET='...'
$env:AGENT_API_KEY='...'
```

Mac or Linux:

```bash
export STUDIO_URL=https://<your-worker>.<your-subdomain>.workers.dev
export CF_AGENT_CLIENT_ID=... CF_AGENT_CLIENT_SECRET=... AGENT_API_KEY=...
```

Then:

```bash
node bin/studio.mjs doctor          # env names + one GET, no secrets printed
node bin/studio.mjs record          # what to film next
node bin/studio-mcp.mjs             # MCP server on stdio
npm test                             # offline tests against a local mock
```

Tools: `what_should_i_record_today`, `account_audit`, `decode`, `hot_now`, `own_posts`, `competitors`, `film_list`, `add_to_film_list`. Only the last one writes.
CLI: `record`, `audit`, `decode`, `hot`, `own`, `competitors`, `queue [add <post_id> [status]]`, `doctor`, `--json`, `--help`. `--help` lists every option with its allowed values and defaults.

Every tool, parameter, allowed value and default comes from `src/agent-tools.json`, the same table the Worker's remote MCP and the Python SDK use (the Worker imports it; the Python package carries a copy made by `node scripts/sync-agent-tools.mjs`). The CLI and MCP server reject a value the server would silently replace, for example `--days 21` (allowed: 7, 14, 30, 90 for `record`), and list the allowed values instead of sending it. `status` on `queue add` defaults to `saved`.

Or keep the values in a file and let Node load it, on any system: `node --env-file=/path/to/envfile bin/studio.mjs doctor`.

Setup, the full parameter table, the remote connector and rotation: see `docs/MCP.md`.

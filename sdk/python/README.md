# content_studio (Python SDK + CLI)

Stdlib only, Python 3.9+. Same API, headers, env vars, errors, parameters and defaults as `mcp/` (see `docs/MCP.md`). You need three credentials and the address of your Worker (`STUDIO_URL`).

Put `STUDIO_URL`, `CF_AGENT_CLIENT_ID`, `CF_AGENT_CLIENT_SECRET` and `AGENT_API_KEY` in a file of `KEY=VALUE` lines outside the repo, and point at it. Windows PowerShell:

```powershell
$env:STUDIO_ENV_FILE="$HOME\content-studio.env"
cd sdk/python
python -m content_studio doctor      # names only, no secrets printed
python -m content_studio record --limit 3 --fields id,hook,url
python -c "from content_studio import ContentStudio; print(ContentStudio().brief(limit=3, fields='id,hook'))"
```

Mac or Linux:

```bash
export STUDIO_ENV_FILE=~/content-studio.env
cd sdk/python
python3 -m content_studio doctor
```

After `pip install -e sdk/python` (or `pip install ./sdk/python`) the CLI is also `studio-py` (named so it does not shadow the Node `studio`). Commands match the Node CLI: `record`, `audit`, `decode`, `hot`, `own`, `competitors`, `queue`, `queue add <post_id> [status]`, `doctor`. `python -m content_studio --help` lists every option with its allowed values and defaults. Offline tests, from the repo root: `python -I -m unittest discover -s sdk/python/tests` (`python3` on Mac or Linux).

## Parameters and defaults

They come from `content_studio/tools.json`, a generated copy of the one table in `mcp/src/agent-tools.json` (refresh it with `node mcp/scripts/sync-agent-tools.mjs`; the tests fail when it is stale). The full table is in `docs/MCP.md`. Passing `None` (or leaving a keyword out) means the table's default.

| Method | Parameters (allowed, default) |
| --- | --- |
| `brief` / `record` | `days` 7, 14, 30, 90 (14); `limit` 1 to 4 (4) |
| `audit` | `days` 7, 14, 30, 60, 90 (30); `scope` own, competitors, all (all) |
| `decode` | `days` 7, 14, 30 (7); `limit` 1 to 40 (12); `include_transcripts` (False) |
| `hot` | `limit` 1 to 30 (10) |
| `own` | `days` 7, 14, 30, 90 (30); `limit` 1 to 60 (20) |
| `competitors` | `include_accounts` (False) |
| `queue` | `status` saved, filming, published, removed (all rows) |
| `queue_add` | `post_id` (required); `status` saved, filming, published, removed (saved) |

The routes quietly replace a `days` value they do not recognise (`days=21` would return 14 days of data), so the SDK raises `AgentError` with `code == "usage"` and lists the allowed values instead of sending it. `limit`, `include_transcripts`, `include_accounts` and `status` on reads trim the answer on the client, as the remote MCP does on the Worker; they are never sent to the server.

## Token-saving tips

- Default output is one summary line plus minified JSON, capped at 12000 chars. `--json` / `raw=True` returns the parsed data, still trimmed.
- Ask for less: `limit=` caps the main list of the tools that have it, and also every top-level list of the answer; `fields=` (comma string or list, dotted paths ok) keeps only those keys on each row. Missing keys are dropped, nulls are kept. `audit`, `competitors` and `queue` have no `limit` parameter, but `limit=` still caps their lists.
- Start with `hot` or `record --limit 3`; use `audit --scope own --days 7` before wider windows.
- Use `--env-file` or `STUDIO_ENV_FILE`; the real environment wins over the file. Values are never printed or put in errors.
- Errors are one short line (401, 403, 429 with retry-after, Access redirect, timeout, network); redirects are never followed.
- Cloudflare plain-text bodies (`error code: 1102`) are reported with their code (1102 = the Worker hit its CPU or memory limit, transient) and are not mistaken for the app's own JSON 503 "not configured".
- Reads retry up to 2 times (0.5s, 1.5s backoff) on 1102, 502, 504, timeouts, network errors, and 429 when Retry-After is 5s or less. The one write (`queue add`) is never retried except on a connection error before the request is sent. 400, 401 and 403 are never retried. Tune with `ContentStudio(retries=0)`.

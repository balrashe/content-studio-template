"""Thin urllib client for the Content Studio agent API. Header values are never logged or put in errors."""
import errno
import json
import os
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request

from .format import dumps, render
from .tools import BY_METHOD, SCOPES, pick, shape, validate  # noqa: F401  (SCOPES re-exported)

DEFAULT_URL = "https://your-worker.your-subdomain.workers.dev"
REQUIRED_ENV = ["CF_AGENT_CLIENT_ID", "CF_AGENT_CLIENT_SECRET", "AGENT_API_KEY"]
_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_CF_RE = re.compile(r"^\s*error code:\s*(\d{3,5})\b", re.I)
MAX_RETRY_AFTER = 5  # seconds; a longer Retry-After is reported, not slept through


class AgentError(Exception):
    def __init__(self, message, status=0, code="error", retry_after=None, cf_code=None, transient=False, pre_send=False):
        super().__init__(message)
        self.status = status
        self.code = code
        self.retry_after = retry_after
        self.cf_code = cf_code  # Cloudflare plain-text `error code: NNNN`
        self.transient = transient  # worth retrying (for reads)
        self.pre_send = pre_send  # failed before the request left the machine, so even a write is safe to resend


def cloudflare_code(text, data=None):
    """Cloudflare edge/Worker errors are plain text `error code: 1102`, or JSON with `cloudflare_error`
    and `error_code` when the request asks for application/json. Neither is the app's own `{error}` JSON."""
    if isinstance(data, dict) and data.get("cloudflare_error") is True and data.get("error_code") is not None:
        return str(data["error_code"])
    m = _CF_RE.match(text or "")
    return m.group(1) if m else None


def parse_env_file(path):
    """KEY=VALUE lines only. Skips blanks and comments, accepts `export `, strips matching quotes.
    Errors name the file, never a line or a value."""
    try:
        with open(os.path.expanduser(path), "r", encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    except OSError:
        raise AgentError("Env file could not be read: %s" % path, code="config")
    out = {}
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].lstrip()
        key, sep, val = line.partition("=")
        key = key.strip()
        if not sep or not _KEY_RE.match(key):
            continue
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
            val = val[1:-1]
        else:
            val = re.split(r"\s+#", val, maxsplit=1)[0].rstrip()
        out[key] = val
    return out


def _pick(item, path):
    for part in path.split("."):
        if not isinstance(item, dict) or part not in item:
            return (False, None)
        item = item[part]
    return (True, item)


def trim(data, fields=None, limit=None):
    """Shrink a response before an LLM reads it. `limit` caps every top-level list; `fields` keeps only
    those keys (dotted paths allowed, e.g. "stats.views") on dict rows of those lists. Scalars and
    other keys pass through, so null stays null."""
    if isinstance(fields, str):
        fields = [f.strip() for f in fields.split(",") if f.strip()]
    if limit is not None and (not isinstance(limit, int) or isinstance(limit, bool) or limit < 1):
        raise AgentError("limit must be a positive integer.", code="usage")

    def shrink(rows):
        if limit is not None:
            rows = rows[:limit]
        if not fields:
            return rows
        out = []
        for row in rows:
            if not isinstance(row, dict):
                out.append(row)
                continue
            slim = {}
            for f in fields:
                ok, v = _pick(row, f)
                if ok:
                    slim[f] = v
            out.append(slim)
        return out

    if isinstance(data, list):
        return shrink(data)
    if isinstance(data, dict):
        return {k: (shrink(v) if isinstance(v, list) else v) for k, v in data.items()}
    return data


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # urllib then raises HTTPError for 3xx, so we can inspect it instead of following


class ContentStudio:
    def __init__(self, env=None, env_file=None, timeout=20, base_url=None, strict=True, retries=2, backoff=(0.5, 1.5), sleep=time.sleep):
        """env: optional mapping that overrides os.environ. env_file (or STUDIO_ENV_FILE) fills in
        only what the real environment does not already set. strict=False lets doctor() report missing
        credentials instead of raising. retries/backoff apply to transient failures: reads retry, writes only
        on connection errors before the request is sent."""
        merged = dict(os.environ)
        if env:
            merged.update(env)
        path = env_file or merged.get("STUDIO_ENV_FILE")
        if path:
            for k, v in parse_env_file(path).items():
                if not str(merged.get(k, "")).strip():
                    merged[k] = v
        self.retries = retries
        self.backoff = tuple(backoff) or (0,)
        self._sleep = sleep  # injectable so tests do not wait
        self._env = merged
        missing = self.missing_env()
        self.base = str(base_url or merged.get("STUDIO_URL") or DEFAULT_URL).rstrip("/")
        self.timeout = timeout
        if missing and strict:
            raise AgentError("Missing environment variables: %s. Set them or pass env_file= (see docs/MCP.md)." % ", ".join(missing), code="config")
        if urllib.parse.urlsplit(self.base).scheme not in ("http", "https"):
            raise AgentError("STUDIO_URL must start with http:// or https://.", code="config")
        self._headers = {
            "CF-Access-Client-Id": str(merged.get("CF_AGENT_CLIENT_ID", "")).strip(),
            "CF-Access-Client-Secret": str(merged.get("CF_AGENT_CLIENT_SECRET", "")).strip(),
            "x-studio-agent-key": str(merged.get("AGENT_API_KEY", "")).strip(),
            "accept": "application/json",
            # Cloudflare answers 403 error 1010 (browser_signature_banned) to the default Python-urllib agent.
            "user-agent": "studio-py/0.1",
        }
        self._opener = urllib.request.build_opener(_NoRedirect)

    def missing_env(self):
        """Names (never values) of required env vars that are unset or empty."""
        return [k for k in REQUIRED_ENV if not str(self._env.get(k, "")).strip()]

    # -- transport ---------------------------------------------------------------------------------
    def _request(self, method, path, query=None, body=None):
        """Reads retry transient failures (1102, 502, 504, network, small-Retry-After 429). Writes retry
        only on connection errors before the request is sent, so a row is never added twice."""
        n = 0
        while True:
            try:
                return self._attempt(method, path, query, body)
            except AgentError as e:
                if not e.transient or n >= self.retries or (method != "GET" and not e.pre_send):
                    raise
                wait = self.backoff[min(n, len(self.backoff) - 1)]
                if e.code == "rate_limited" and e.retry_after is not None:
                    try:
                        ra = float(e.retry_after)
                    except ValueError:
                        ra = None
                    if ra is not None:
                        if ra > MAX_RETRY_AFTER:
                            raise
                        wait = max(wait, ra)
                self._sleep(wait)
                n += 1

    def _attempt(self, method, path, query=None, body=None):
        url = "%s/api/agent/%s" % (self.base, path.lstrip("/"))
        q = {k: v for k, v in (query or {}).items() if v is not None and v != ""}
        if q:
            url += "?" + urllib.parse.urlencode(q)
        headers = dict(self._headers)
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = dumps(body).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        host = urllib.parse.urlsplit(url).netloc
        try:
            try:
                res = self._opener.open(req, timeout=self.timeout)
            except urllib.error.HTTPError as e:
                res = e
            with res:
                status = res.status if hasattr(res, "status") else res.code
                hdrs = res.headers
                text = res.read().decode("utf-8", "replace")
        except (socket.timeout, TimeoutError):
            raise AgentError("Request timed out after %gs." % self.timeout, code="timeout", transient=True)
        except urllib.error.URLError as e:
            r = e.reason
            if isinstance(r, (socket.timeout, TimeoutError)):
                raise AgentError("Request timed out after %gs." % self.timeout, code="timeout", transient=True)
            detail = errno.errorcode.get(getattr(r, "errno", None) or 0) or (r.__class__.__name__ if not isinstance(r, str) else "unknown")
            pre = isinstance(r, (ConnectionRefusedError, socket.gaierror))
            raise AgentError("Network error reaching %s: %s." % (host, detail), code="network", transient=True, pre_send=pre)
        except OSError as e:
            raise AgentError("Network error reaching %s: %s." % (host, errno.errorcode.get(e.errno or 0, e.__class__.__name__)), code="network", transient=True)
        return self._interpret(status, hdrs, text)

    @staticmethod
    def _interpret(status, hdrs, text):
        location = hdrs.get("location") or ""
        if status == 401:
            raise AgentError("Unauthorized (401): check the three credentials (CF_AGENT_CLIENT_ID, CF_AGENT_CLIENT_SECRET, AGENT_API_KEY).", status, "unauthorized")
        if 300 <= status < 400 or re.search(r"cloudflareaccess\.com", location, re.I):
            raise AgentError("Cloudflare Access did not accept the service token (redirected to sign-in). Check CF_AGENT_CLIENT_ID and CF_AGENT_CLIENT_SECRET and that the Access policy allows the token.", status, "access")
        if status == 429:
            ra = hdrs.get("retry-after")
            raise AgentError("Rate limited (429).%s" % (" Retry after %ss." % ra if ra else " Wait a minute and retry."), status, "rate_limited", ra, transient=True)
        try:
            data = json.loads(text) if text else None
        except ValueError:
            data = None
        if status >= 500:
            raise ContentStudio._server_error(status, text, data)
        if status == 403:
            cf = cloudflare_code(text, data)
            if cf:
                raise ContentStudio._cloudflare_error(status, cf)
            raise AgentError("Forbidden (403): the request was refused. If this was a write, agent writes may be turned off (AGENT_WRITE_ENABLED); otherwise check the Access service token.", status, "forbidden")
        if not 200 <= status < 300:
            detail = data["error"] if isinstance(data, dict) and isinstance(data.get("error"), str) else re.sub(r"\s+", " ", text[:200])
            raise AgentError("Request failed (%d)%s" % (status, ": " + detail if detail else ""), status, "http")
        if data is None:
            raise AgentError("The API returned a non-JSON response.", status, "bad_response")
        return data

    @staticmethod
    def _cloudflare_error(status, cf):
        if cf == "1102":
            return AgentError("Cloudflare error 1102 (HTTP %d): the Worker exceeded its CPU or memory limit. Usually transient; retry in a moment." % status, status, "worker_limit", cf_code=cf, transient=True)
        return AgentError("Cloudflare error %s (HTTP %d) from the edge, not the app." % (cf, status), status, "cloudflare", cf_code=cf, transient=status in (502, 504))

    @staticmethod
    def _server_error(status, text, data):
        cf = cloudflare_code(text, data)
        if cf:
            return ContentStudio._cloudflare_error(status, cf)
        if status == 503 and isinstance(data, dict) and isinstance(data.get("error"), str):
            return AgentError("Agent access not configured (503): the Worker key is unset or the kill switch is on.", status, "not_configured")
        detail = data["error"] if isinstance(data, dict) and isinstance(data.get("error"), str) else re.sub(r"\s+", " ", text[:200]).strip()
        return AgentError("Server error (%d)%s" % (status, ": " + detail if detail else ""), status, "http", transient=status in (502, 504))

    def _tool(self, method, values, fields=None, limit=None, raw=False):
        """Run one tool from the shared table (tools.json): validate against it, send, shape, trim, render. `limit` here is the
        caller's own cap; it also trims every top-level list, on top of the table's `limit` parameter where the tool has one."""
        tool = BY_METHOD[method]
        try:
            args = validate(tool, values)
        except ValueError as e:
            raise AgentError(str(e), code="usage")
        trim([], None, limit)  # a bad cap is a usage error before anything is sent
        rest = tool["rest"]
        if rest["method"] == "POST":
            data = self._request("POST", rest["path"], body=pick(tool, args, "body"))
        else:
            data = trim(shape(tool, self._request("GET", rest["path"], pick(tool, args, "query")), args), fields, limit)
        return data if raw else render(tool["name"], data)

    # -- endpoints. Each returns compact text; raw=True returns the (trimmed) parsed JSON instead. Defaults and allowed values
    # come from tools.json: None means the table's default. Out-of-range values raise AgentError(code="usage") before any request. ----
    def brief(self, days=None, limit=None, fields=None, raw=False):
        """What to film next: days 7|14|30|90, limit 1-4 keepers (the server's cap)."""
        return self._tool("brief", {"days": days, "limit": limit}, fields, limit, raw)

    record = brief

    def audit(self, days=None, scope=None, fields=None, limit=None, raw=False):
        return self._tool("audit", {"days": days, "scope": scope}, fields, limit, raw)

    def decode(self, days=None, fields=None, limit=None, raw=False, include_transcripts=None):
        return self._tool("decode", {"days": days, "limit": limit, "include_transcripts": include_transcripts}, fields, limit, raw)

    def hot(self, fields=None, limit=None, raw=False):
        return self._tool("hot", {"limit": limit}, fields, limit, raw)

    def own(self, days=None, fields=None, limit=None, raw=False):
        return self._tool("own", {"days": days, "limit": limit}, fields, limit, raw)

    def competitors(self, fields=None, limit=None, raw=False, include_accounts=None):
        return self._tool("competitors", {"include_accounts": include_accounts}, fields, limit, raw)

    def queue(self, fields=None, limit=None, raw=False, status=None):
        return self._tool("queue", {"status": status}, fields, limit, raw)

    def queue_add(self, post_id, status=None, raw=False):
        """Write one film-list row (status defaults to saved). Use a post_id from another call, never a guess."""
        return self._tool("queue_add", {"post_id": post_id, "status": status}, raw=raw)

    def doctor(self):
        """(ok, lines): env var names and one GET. No values are ever printed."""
        lines, ok = [], True
        missing = self.missing_env()
        for k in REQUIRED_ENV:
            bad = k in missing
            ok = ok and not bad
            lines.append("%s  %s %s" % ("FAIL" if bad else "pass", k, "is not set" if bad else "is set"))
        lines.append("info  STUDIO_URL %s" % ("is set" if self._env.get("STUDIO_URL") else "not set, using " + DEFAULT_URL))
        if missing:
            lines.append("FAIL  access check skipped")
            return False, lines
        try:
            self._request("GET", "hot")
            lines.append("pass  GET /api/agent/hot answered 200")
        except AgentError as e:
            ok = False
            lines.append("FAIL  %s" % e)
        return ok, lines

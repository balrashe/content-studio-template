"""Compact rendering, identical in shape to mcp/src/format.mjs: one summary line, then minified JSON."""
import json

from .tools import QUEUE_STATUSES  # noqa: F401  (re-exported; the statuses come from the shared table)

MAX_CHARS = 12000


def dumps(data):
    """Minified JSON: no indent, no spaces, real characters instead of \\u escapes (fewer tokens)."""
    return json.dumps(data, separators=(",", ":"), ensure_ascii=False)


def summarize(name, data):
    """One line that says what came back, without assuming the exact response shape."""
    if isinstance(data, list):
        return "%s: %d items." % (name, len(data))
    if not isinstance(data, dict):
        return "%s: %s" % (name, data)
    parts = ["%d %s" % (len(v), k) for k, v in data.items() if isinstance(v, list)]
    if not parts:
        parts.append("%d fields" % len(data))
    return "%s: %s." % (name, ", ".join(parts[:6]))


def render(name, data, max_chars=MAX_CHARS):
    """Summary line, then compact JSON, capped so one answer cannot flood a context window."""
    body = dumps(data)
    if len(body) > max_chars:
        body = "%s\n[truncated %d chars; narrow days or limit]" % (body[:max_chars], len(body) - max_chars)
    return "%s\n%s" % (summarize(name, data), body)

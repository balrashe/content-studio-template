"""python -m content_studio <command>. Mirrors mcp/src/cli.mjs; compact text by default, --json for raw. Commands, options, allowed values and
defaults all come from the shared tool table (tools.json)."""
import argparse
import sys

from .client import AgentError, ContentStudio, REQUIRED_ENV
from .format import dumps
from .tools import BY_NAME, QUEUE_STATUSES, TABLE, flag_hint, flag_name

READS = [t for t in TABLE["tools"] if t["readOnly"]]
ADD = BY_NAME["add_to_film_list"]
COMMANDS = {t["cli"]["command"]: t for t in READS}


def _defaults(t):
    return ", ".join("%s %s" % (flag_name(k), s["default"]) for k, s in t["params"].items() if s.get("default") not in (None, False))


HELP = """studio - read the Content Studio agent API

Usage: python -m content_studio <command> [options]

Commands
%s
  %-44sSave or move a post (%s; default %s)
  doctor                      Check env var names and one GET (no secrets printed)

Values the server would silently replace (for example --days 21) are rejected here with the allowed values.

Options
  --json            Print raw JSON only (minified)
  --fields a,b.c    Keep only these keys on list rows (dotted paths ok)
  --limit N         Cap rows in every list (also a table option where listed above)
  --env-file PATH   Load KEY=VALUE credentials from a file (or set STUDIO_ENV_FILE)
  --help            Show this help

Env (all required): %s. STUDIO_URL is the address of your own deployed Worker; there is no default.
""" % (
    "\n".join(
        ("  %-12s%-32s%s%s" % (t["cli"]["command"], t["cli"]["summary"], " ".join("[%s]" % flag_hint(k, s) for k, s in t["params"].items()), "  (defaults: %s)" % _defaults(t) if _defaults(t) else "")).rstrip()
        for t in READS
    ),
    "queue add <post_id> [status]",
    ", ".join(QUEUE_STATUSES),
    ADD["params"]["status"]["default"],
    ", ".join(REQUIRED_ENV),
)

TABLE_OPTIONS = sorted({k for t in READS for k in t["params"]})
ALWAYS = {"limit", "fields"}  # the SDK's own list trimming works on every read


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def _parser():
    p = _Parser(prog="content_studio", add_help=False)
    p.add_argument("words", nargs="*")
    p.add_argument("--json", action="store_true")
    p.add_argument("--help", "-h", action="store_true")
    p.add_argument("--fields")
    p.add_argument("--env-file", dest="env_file")
    p.add_argument("--limit", type=int)
    for key in TABLE_OPTIONS:
        spec = next(t["params"][key] for t in READS if key in t["params"])
        if key == "limit":
            continue
        if spec["type"] == "boolean":
            p.add_argument("--" + flag_name(key), dest=key, action="store_const", const=True)
        elif spec["type"] == "integer":
            p.add_argument("--" + flag_name(key), dest=key, type=int)
        else:
            p.add_argument("--" + flag_name(key), dest=key)
    return p


def main(argv=None, env=None, out=None, err=None):
    out = out or (lambda s: print(s))
    err = err or (lambda s: print(s, file=sys.stderr))
    try:
        a = _parser().parse_intermixed_args(sys.argv[1:] if argv is None else argv)
    except ValueError as e:
        err("Bad arguments: %s\n" % e)
        err(HELP)
        return 1
    cmd, more = (a.words[0], a.words[1:]) if a.words else (None, [])
    if a.help or cmd in (None, "help"):
        out(HELP)
        return 0 if (cmd or a.help) else 1
    if cmd not in COMMANDS and cmd != "doctor":
        err("Unknown command: %s\n" % cmd)
        err(HELP)
        return 1

    def show(result):
        # raw=True results are parsed JSON; dump them minified. Text results print as is.
        out(dumps(result) if a.json else result)

    try:
        client = ContentStudio(env=env, env_file=a.env_file, strict=(cmd != "doctor"))
        if cmd == "doctor":
            ok, lines = client.doctor()
            for line in lines:
                out(line)
            return 0 if ok else 1
        kw = {"raw": a.json}
        if cmd == "queue" and more[:1] == ["add"]:
            args = (more[1:3] + [None, None])[:2]
            show(client.queue_add(args[0], args[1], **kw))
            return 0
        tool = COMMANDS[cmd]
        for key in TABLE_OPTIONS:
            if getattr(a, key, None) is not None and key not in tool["params"] and key not in ALWAYS:
                raise AgentError("Unknown option --%s for %s. Options: %s." % (flag_name(key), cmd, ", ".join("--" + flag_name(k) for k in list(tool["params"]) + [x for x in sorted(ALWAYS) if x not in tool["params"]]) + ", --json"), code="usage")
        if a.fields:
            kw["fields"] = a.fields
        for key in list(tool["params"]) + ["limit"]:
            if getattr(a, key, None) is not None:
                kw[key] = getattr(a, key)
        show(getattr(client, tool["python"])(**kw))
        return 0
    except AgentError as e:
        err(str(e))
        return 1
    except Exception as e:  # last resort: never a traceback, never a value
        err("Error: %s" % e.__class__.__name__)
        return 1


if __name__ == "__main__":
    sys.exit(main())

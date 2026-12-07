"""The shared tool table. tools.json is a generated copy of mcp/src/agent-tools.json (node mcp/scripts/sync-agent-tools.mjs), the one
table the Worker's remote MCP, the Node stdio MCP and CLI, and this SDK all read. Parameters, allowed values and defaults live
there; nothing here repeats them. Raises ValueError, which client.py turns into AgentError(code="usage")."""
import json
import os
import re

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools.json"), "r", encoding="utf-8") as _fh:
    TABLE = json.load(_fh)

BY_NAME = {t["name"]: t for t in TABLE["tools"]}
BY_METHOD = {t["python"]: t for t in TABLE["tools"]}
QUEUE_STATUSES = BY_NAME["add_to_film_list"]["params"]["status"]["enum"]
SCOPES = BY_NAME["account_audit"]["params"]["scope"]["enum"]


def flag_name(key):
    return key.replace("_", "-")


def flag_hint(key, spec):
    """`--days 7|14|30|90`, `--limit 1-4`, `--include-transcripts`: one CLI usage fragment from the table."""
    if spec["type"] == "boolean":
        return "--" + flag_name(key)
    return "--%s %s" % (flag_name(key), "|".join(str(x) for x in spec["enum"]) if "enum" in spec else "%s-%s" % (spec["minimum"], spec["maximum"]))


def validate(tool, values):
    """Check values against the table and fill defaults. A value the server would quietly replace (days 21 becomes 14) is an
    error naming the allowed values, so it is never sent. None means "not given". Numeric strings and "true"/"false" are accepted."""
    out = {}
    for key, spec in tool["params"].items():
        v = values.get(key)
        if v is None:
            if key in tool.get("required", []):
                raise ValueError("%s is required." % key)
            if "default" in spec:
                out[key] = spec["default"]
            continue

        kind = spec["type"]
        if kind == "integer":
            if isinstance(v, str) and re.match(r"^-?\d+$", v.strip()):
                v = int(v)
            if isinstance(v, bool) or not isinstance(v, int):
                raise ValueError("%s must be an integer%s." % (key, " and one of: " + ", ".join(map(str, spec["enum"])) if "enum" in spec else " from %s to %s" % (spec["minimum"], spec["maximum"]) if "minimum" in spec else ""))
            if "enum" in spec and v not in spec["enum"]:
                raise ValueError("%s must be one of: %s." % (key, ", ".join(map(str, spec["enum"]))))
            if "minimum" in spec and not spec["minimum"] <= v <= spec["maximum"]:
                raise ValueError("%s must be an integer from %s to %s." % (key, spec["minimum"], spec["maximum"]))
        elif kind == "boolean":
            if v in ("true", "false"):
                v = v == "true"
            if not isinstance(v, bool):
                raise ValueError("%s must be true or false." % key)
        else:
            if not isinstance(v, str) or not v.strip():
                raise ValueError("%s must be a non-empty string." % key)
            v = v.strip()
            if spec.get("maxLength") and len(v) > spec["maxLength"]:
                raise ValueError("%s is too long (max %d)." % (key, spec["maxLength"]))
            if "enum" in spec and v not in spec["enum"]:
                raise ValueError("%s must be one of: %s." % (key, ", ".join(spec["enum"])))
        out[key] = v
    return out


def pick(tool, args, via):
    return {k: args[k] for k, s in tool["params"].items() if s.get("send") == via and k in args}


def shape(tool, data, args):
    """Apply the table's `shape` ops: the same trimming the remote MCP does, so a long list never floods a model."""
    if not isinstance(data, dict):
        return data
    out = dict(data)
    for op in tool.get("shape", []):
        rows, kind = out.get(op["key"]), op["op"]
        if kind == "slice" and isinstance(rows, list):
            out[op["key"]] = rows[: args[op["by"]]]
            if op.get("total"):
                out[op["total"]] = len(rows)
        elif kind == "omitKey" and not args.get(op["unless"]):
            out.pop(op["key"], None)
        elif kind == "omitRowKey" and not args.get(op["unless"]) and isinstance(rows, list):
            out[op["key"]] = [{k: v for k, v in r.items() if k != op["rowKey"]} if isinstance(r, dict) else r for r in rows]
        elif kind == "filterRows" and args.get(op["by"]) and isinstance(rows, list):
            out[op["key"]] = [r for r in rows if isinstance(r, dict) and r.get(op["rowKey"]) == args[op["by"]]]
    return out

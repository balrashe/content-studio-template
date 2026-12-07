"""The Python SDK against the shared tool table (content_studio/tools.json). No network: ContentStudio._request is replaced by a recorder."""
import inspect
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # needed under python -I

from content_studio import AgentError, ContentStudio, cli  # noqa: E402
from content_studio.tools import BY_METHOD, TABLE  # noqa: E402

ENV = {"STUDIO_URL": "http://127.0.0.1:9", "CF_AGENT_CLIENT_ID": "i", "CF_AGENT_CLIENT_SECRET": "s", "AGENT_API_KEY": "k"}
SOURCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "mcp", "src", "agent-tools.json")

CANNED = {
    "brief": {"keepers": [{"id": "a"}], "days": 14},
    "audit": {"days": 30},
    "decode": {"days": 7, "videos": [{"id": "v%d" % i, "transcript": "t", "views": i} for i in range(50)], "outside": []},
    "hot": {"items": [{"title": "s%d" % i} for i in range(40)], "blowing": [], "viral": []},
    "own": {"days": 30, "posts": [{"id": "p%d" % i} for i in range(70)]},
    "competitors": {"watchlist": {}, "creators": [{"c": 1}], "accounts": [{"a": 1}]},
    "queue": {"queue": [{"post_id": "x", "status": "saved"}, {"post_id": "y", "status": "filming"}, {"post_id": "z", "status": "saved"}]},
}


def client():
    c = ContentStudio(env=ENV, sleep=lambda s: None)
    c.sent = []

    def fake(method, path, query=None, body=None):
        c.sent.append({"method": method, "path": path, "query": dict(query or {}), "body": body})
        return json.loads(json.dumps(CANNED.get(path, {"ok": True})))

    c._request = fake
    return c


def call(c, tool, **kw):
    if tool["name"] == "add_to_film_list":
        kw.setdefault("post_id", "p1")
    return getattr(c, tool["python"])(raw=True, **kw)


class TableTests(unittest.TestCase):
    def test_bundled_copy_matches_the_source_table(self):
        if not os.path.exists(SOURCE):
            self.skipTest("mcp/src/agent-tools.json is not next to this package (installed standalone)")
        with open(SOURCE, "rb") as a, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "content_studio", "tools.json"), "rb") as b:
            self.assertEqual(a.read(), b.read(), "run: node mcp/scripts/sync-agent-tools.mjs")

    def test_every_tool_has_a_method_with_every_table_parameter(self):
        for tool in TABLE["tools"]:
            sig = inspect.signature(getattr(ContentStudio, tool["python"])).parameters
            for k in tool["params"]:
                self.assertIn(k, sig, "%s.%s" % (tool["python"], k))

    def test_defaults_are_the_tables_and_are_sent(self):
        c = client()
        call(c, BY_METHOD["brief"])
        self.assertEqual(c.sent[-1]["query"], {"days": 14, "limit": 4})
        call(c, BY_METHOD["audit"])
        self.assertEqual(c.sent[-1]["query"], {"days": 30, "scope": "all"})
        call(c, BY_METHOD["decode"])
        self.assertEqual(c.sent[-1]["query"], {"days": 7})  # decode defaults to 7, not 14
        call(c, BY_METHOD["own"])
        self.assertEqual(c.sent[-1]["query"], {"days": 30})
        call(c, BY_METHOD["queue_add"])
        self.assertEqual(c.sent[-1]["body"], {"post_id": "p1", "status": "saved"})
        self.assertEqual(c.sent[-1]["method"], "POST")

    def test_every_allowed_value_is_accepted_and_every_other_is_rejected_before_sending(self):
        for tool in TABLE["tools"]:
            for key, spec in tool["params"].items():
                c = client()
                good, bad = [], []
                if "enum" in spec:
                    good = list(spec["enum"])
                    bad = [max(spec["enum"]) + 1, 21 if spec["type"] == "integer" and 21 not in spec["enum"] else None] if spec["type"] == "integer" else ["nope"]
                elif spec["type"] == "integer":
                    good = [spec["minimum"], spec["maximum"]]
                    bad = [spec["minimum"] - 1, spec["maximum"] + 1]
                for v in good:
                    call(c, tool, **{key: v})
                n = len(c.sent)
                for v in [b for b in bad if b is not None]:
                    with self.assertRaises(AgentError, msg="%s %s=%r" % (tool["name"], key, v)) as cm:
                        call(c, tool, **{key: v})
                    self.assertEqual(cm.exception.code, "usage")
                    if spec.get("enum"):
                        self.assertIn(str(spec["enum"][0]), str(cm.exception))
                self.assertEqual(len(c.sent), n, "a rejected value must not be sent")

    def test_days_21_is_rejected_not_silently_replaced(self):
        c = client()
        for method in ("brief", "audit", "decode", "own"):
            with self.assertRaises(AgentError) as cm:
                getattr(c, method)(days=21)
            self.assertIn("one of:", str(cm.exception))
        self.assertEqual(c.sent, [])
        with self.assertRaises(AgentError) as cm:
            c.brief(limit=5)
        self.assertIn("1 to 4", str(cm.exception))
        self.assertEqual(c.sent, [])

    def test_client_side_parameters_trim_the_read(self):
        c = client()
        d = c.decode(raw=True)
        self.assertEqual((len(d["videos"]), d["videos_total"]), (12, 50))
        self.assertTrue(all("transcript" not in v for v in d["videos"]))
        self.assertTrue(all("transcript" in v for v in c.decode(raw=True, include_transcripts=True, limit=2)["videos"]))
        self.assertEqual(len(c.hot(raw=True)["items"]), 10)
        self.assertEqual(len(c.hot(raw=True, limit=30)["items"]), 30)
        o = c.own(raw=True)
        self.assertEqual((len(o["posts"]), o["total_posts"]), (20, 70))
        self.assertNotIn("accounts", c.competitors(raw=True))
        self.assertIn("accounts", c.competitors(raw=True, include_accounts=True))
        self.assertEqual([r["post_id"] for r in c.queue(raw=True, status="saved")["queue"]], ["x", "z"])
        self.assertEqual(len(c.queue(raw=True)["queue"]), 3)
        self.assertTrue(all("limit" not in s["query"] for s in c.sent if not s["path"].endswith("hot")), "client-side parameters are never sent to the server")
        self.assertEqual([s["query"].get("limit") for s in c.sent if s["path"].endswith("hot")], [10, 30], "the hot limit is sent: the server cuts by it")

    def test_cli_rejects_bad_values_and_unknown_options_without_a_request(self):
        for argv, text in ((["record", "--days", "21"], "7, 14, 30, 90"), (["record", "--limit", "9"], "1 to 4"), (["hot", "--limit", "31"], "1 to 30"),
                           (["decode", "--days", "90"], "7, 14, 30"), (["hot", "--include-accounts"], "Unknown option"), (["queue", "add", "p1", "nope"], "one of")):
            out, err = [], []
            self.assertEqual(cli.main(argv, env=ENV, out=out.append, err=err.append), 1, argv)
            self.assertIn(text, err[-1])
        out, err = [], []
        self.assertEqual(cli.main(["--help"], out=out.append, err=err.append), 0)
        self.assertIn("--include-transcripts", out[0])
        self.assertIn("(defaults: days 7, limit 12)", out[0])


if __name__ == "__main__":
    unittest.main()

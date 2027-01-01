"""Offline tests: a local http.server on 127.0.0.1 (random port) stands in for the Worker."""
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # needed under python -I
os.environ["no_proxy"] = os.environ["NO_PROXY"] = "127.0.0.1"

from content_studio import AgentError, ContentStudio, parse_env_file, trim  # noqa: E402
from content_studio import cli  # noqa: E402

ID, SECRET, KEY = "id-VALUE-111", "secret-VALUE-222", "key-VALUE-333"


class Handler(BaseHTTPRequestHandler):
    plan = {}
    queue = []
    seen = []

    def log_message(self, *a):
        pass

    def _go(self):
        n = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(n).decode() if n else ""
        Handler.seen.append({"method": self.command, "path": self.path, "headers": dict(self.headers), "body": body})
        p = Handler.queue.pop(0) if len(Handler.queue) > 1 else (Handler.queue[0] if Handler.queue else Handler.plan)
        self.send_response(p.get("status", 200))
        for k, v in p.get("headers", {}).items():
            self.send_header(k, v)
        payload = p.get("body", "{}").encode()
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    do_GET = do_POST = _go


def good_env(port):
    return {"STUDIO_URL": "http://127.0.0.1:%d" % port, "CF_AGENT_CLIENT_ID": ID, "CF_AGENT_CLIENT_SECRET": SECRET, "AGENT_API_KEY": KEY}


class ClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = HTTPServer(("127.0.0.1", 0), Handler)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def setUp(self):
        Handler.seen = []
        Handler.queue = []
        Handler.plan = {"status": 200, "body": "{}"}
        self.sleeps = []
        self.c = ContentStudio(env=good_env(self.port), timeout=3, sleep=self.sleeps.append)

    def fail_with(self, fn, *a, **k):
        with self.assertRaises(AgentError) as cm:
            fn(*a, **k)
        return cm.exception

    def test_sends_three_headers_and_query(self):
        Handler.plan["body"] = '{"candidates":[{"id":"a"}]}'
        self.c.brief(days=7, limit=3)
        r = Handler.seen[0]
        self.assertEqual(r["path"], "/api/agent/brief?days=7&limit=3")
        h = {k.lower(): v for k, v in r["headers"].items()}
        self.assertEqual(h["cf-access-client-id"], ID)
        self.assertEqual(h["cf-access-client-secret"], SECRET)
        self.assertEqual(h["x-studio-agent-key"], KEY)
        self.assertEqual(h["accept"], "application/json")

    def test_redirect_to_access_is_reported_not_followed(self):
        Handler.plan = {"status": 302, "headers": {"location": "https://team.cloudflareaccess.com/login"}}
        e = self.fail_with(self.c.hot)
        self.assertEqual(e.code, "access")
        self.assertEqual(len(Handler.seen), 1)  # no second request
        self.assertNotIn(SECRET, str(e))

    def test_429_has_retry_after(self):
        Handler.plan = {"status": 429, "headers": {"retry-after": "42"}}
        e = self.fail_with(self.c.hot)
        self.assertEqual(len(Handler.seen), 1)  # too long to wait, so no retry
        self.assertEqual((e.code, e.retry_after), ("rate_limited", "42"))
        self.assertIn("Retry after 42s", str(e))

    def test_401_403_503_and_http_error(self):
        for status, code in ((401, "unauthorized"), (403, "forbidden"), (503, "not_configured")):
            Handler.plan = {"status": status, "body": '{"error":"Agent access is not configured."}'}
            e = self.fail_with(self.c.hot)
            self.assertEqual(e.code, code)
            for v in (ID, SECRET, KEY):
                self.assertNotIn(v, str(e))
        Handler.plan = {"status": 500, "body": '{"error":"boom"}'}
        self.assertIn("boom", str(self.fail_with(self.c.hot)))

    def test_non_json_and_network_errors(self):
        Handler.plan = {"body": "<html>"}
        self.assertEqual(self.fail_with(self.c.hot).code, "bad_response")
        dead = ContentStudio(env=good_env(1), timeout=8, sleep=lambda s: None)
        e = self.fail_with(dead.hot)
        self.assertEqual(e.code, "network")
        self.assertNotIn(KEY, str(e))

    def steps(self, *plans):
        """Serve these plans in order, repeating the last one."""
        Handler.queue = list(plans)

    CF1102 = {"status": 503, "body": "error code: 1102"}
    OK = {"status": 200, "body": '{"ok":true}'}

    def test_1102_retries_then_succeeds_with_backoff(self):
        self.steps(self.CF1102, self.CF1102, self.OK)
        self.assertEqual(self.c.hot(raw=True), {"ok": True})
        self.assertEqual(len(Handler.seen), 3)
        self.assertEqual(self.sleeps, [0.5, 1.5])

    def test_persistent_1102_message_shows_code_not_config(self):
        self.steps(self.CF1102)
        e = self.fail_with(self.c.hot)
        self.assertEqual((e.code, e.cf_code), ("worker_limit", "1102"))
        self.assertIn("1102", str(e))
        self.assertIn("CPU or memory", str(e))
        self.assertNotIn("not configured", str(e))
        self.assertEqual(len(Handler.seen), 3)  # 1 try + 2 retries

    def test_app_json_503_is_config_and_not_retried(self):
        self.steps({"status": 503, "body": '{"error":"Agent access is not configured."}'})
        e = self.fail_with(self.c.hot)
        self.assertEqual(e.code, "not_configured")
        self.assertEqual(len(Handler.seen), 1)

    def test_502_504_retry_but_500_does_not(self):
        for status in (502, 504):
            Handler.seen = []
            self.steps({"status": status, "body": "<html>"}, self.OK)
            self.assertEqual(self.c.hot(raw=True), {"ok": True})
            self.assertEqual(len(Handler.seen), 2)
        Handler.seen = []
        self.steps({"status": 500, "body": '{"error":"boom"}'})
        self.assertIn("Server error (500): boom", str(self.fail_with(self.c.hot)))
        self.assertEqual(len(Handler.seen), 1)

    def test_cloudflare_json_problem_body_is_recognised(self):
        body = json.dumps({"title": "Error 1102", "status": 503, "error_code": 1102, "cloudflare_error": True})
        self.steps({"status": 503, "body": body}, self.OK)
        self.assertEqual(self.c.hot(raw=True), {"ok": True})
        self.assertEqual(len(Handler.seen), 2)
        self.steps({"status": 503, "body": body})
        e = self.fail_with(self.c.hot)
        self.assertEqual((e.code, e.cf_code), ("worker_limit", "1102"))

    def test_cloudflare_403_1010_is_not_an_app_refusal(self):
        self.steps({"status": 403, "body": json.dumps({"error_code": 1010, "cloudflare_error": True})})
        e = self.fail_with(self.c.hot)
        self.assertEqual((e.code, e.cf_code), ("cloudflare", "1010"))
        self.assertNotIn("AGENT_WRITE_ENABLED", str(e))
        self.assertEqual(len(Handler.seen), 1)

    def test_sends_custom_user_agent(self):
        self.c.hot(raw=True)
        h = {k.lower(): v for k, v in Handler.seen[0]["headers"].items()}
        self.assertTrue(h["user-agent"].startswith("studio-py/"))  # default Python-urllib is banned (1010)

    def test_other_cloudflare_code_is_shown(self):
        self.steps({"status": 520, "body": "error code: 520"})
        e = self.fail_with(self.c.hot)
        self.assertEqual((e.code, e.cf_code), ("cloudflare", "520"))
        self.assertEqual(len(Handler.seen), 1)

    def test_429_small_retry_after_is_honored(self):
        self.steps({"status": 429, "headers": {"retry-after": "2"}}, self.OK)
        self.assertEqual(self.c.hot(raw=True), {"ok": True})
        self.assertEqual(self.sleeps, [2.0])

    def test_never_retry_400_401_403(self):
        for status in (400, 401, 403):
            Handler.seen = []
            self.steps({"status": status, "body": '{"error":"x"}'})
            self.fail_with(self.c.hot)
            self.assertEqual(len(Handler.seen), 1, status)

    def test_writes_not_retried_on_server_errors(self):
        for plan in (self.CF1102, {"status": 502, "body": "x"}, {"status": 429, "headers": {"retry-after": "1"}}):
            Handler.seen = []
            self.steps(plan)
            self.fail_with(self.c.queue_add, "p1", "saved")
            self.assertEqual(len(Handler.seen), 1)

    def test_write_retries_on_connection_refused_only(self):
        dead = ContentStudio(env=good_env(1), timeout=8, sleep=self.sleeps.append)
        e = self.fail_with(dead.queue_add, "p1", "saved")
        self.assertEqual(e.code, "network")
        self.assertEqual(self.sleeps, [0.5, 1.5])  # refused before send, so retried twice

    def test_missing_env_names_only(self):
        e = self.fail_with(ContentStudio, env={"CF_AGENT_CLIENT_ID": ID, "CF_AGENT_CLIENT_SECRET": "", "AGENT_API_KEY": ""})
        self.assertIn("CF_AGENT_CLIENT_SECRET", str(e))
        self.assertIn("AGENT_API_KEY", str(e))
        self.assertNotIn(ID, str(e))

    def test_queue_add_posts_json(self):
        self.c.queue_add("p1", "saved")
        r = Handler.seen[0]
        self.assertEqual((r["method"], r["path"]), ("POST", "/api/agent/queue"))
        self.assertEqual(json.loads(r["body"]), {"post_id": "p1", "status": "saved"})
        self.assertEqual(r["body"], '{"post_id":"p1","status":"saved"}')  # minified
        self.assertEqual(self.fail_with(self.c.queue_add, "p1", "nope").code, "usage")

    def test_trim_fields_and_limit(self):
        rows = [{"id": i, "views": i * 10, "hook": "h%d" % i, "stats": {"er": i}, "gone": None} for i in range(5)]
        out = trim({"candidates": rows, "meta": "x"}, fields="id,stats.er,missing", limit=2)
        self.assertEqual(out, {"candidates": [{"id": 0, "stats.er": 0}, {"id": 1, "stats.er": 1}], "meta": "x"})
        self.assertEqual(trim(rows, limit=1), rows[:1])
        self.assertEqual(self.fail_with(trim, rows, limit=0).code, "usage")

    def test_text_is_compact_and_raw_is_trimmed(self):
        Handler.plan["body"] = json.dumps({"candidates": [{"id": "a", "hook": "x", "junk": "y"}, {"id": "b", "hook": "z", "junk": "w"}]})
        text = self.c.brief(limit=1, fields="id")
        self.assertEqual(text, 'what_should_i_record_today: 1 candidates.\n{"candidates":[{"id":"a"}]}')
        self.assertEqual(self.c.competitors(raw=True, limit=1, fields=["id"]), {"candidates": [{"id": "a"}]})

    def test_long_output_truncates(self):
        Handler.plan["body"] = json.dumps({"hot": [{"t": "x" * 100}] * 200})
        self.assertIn("[truncated", self.c.hot())

    def test_validation(self):
        self.assertEqual(self.fail_with(self.c.audit, scope="bad").code, "usage")
        self.assertEqual(self.fail_with(self.c.decode, days=0).code, "usage")
        self.assertEqual(Handler.seen, [])

    def test_rejects_non_http_url(self):
        env = good_env(self.port)
        env["STUDIO_URL"] = "file:///etc/passwd"
        self.assertEqual(self.fail_with(ContentStudio, env=env).code, "config")


class EnvFileTests(unittest.TestCase):
    def write(self, text):
        fd, path = tempfile.mkstemp()
        self.addCleanup(os.unlink, path)
        with os.fdopen(fd, "w") as fh:
            fh.write(text)
        return path

    def test_parse_key_value_only(self):
        path = self.write('# c\n\nexport CF_AGENT_CLIENT_ID="abc 1"\nCF_AGENT_CLIENT_SECRET=\'s3\'\nAGENT_API_KEY=k # note\nnot a pair\n9BAD=1\n')
        self.assertEqual(parse_env_file(path), {"CF_AGENT_CLIENT_ID": "abc 1", "CF_AGENT_CLIENT_SECRET": "s3", "AGENT_API_KEY": "k"})

    def test_missing_file_error_does_not_leak(self):
        e = None
        try:
            parse_env_file("/nonexistent/dir/.env")
        except AgentError as ex:
            e = ex
        self.assertEqual(e.code, "config")

    def test_client_uses_env_file_via_param_and_var(self):
        path = self.write("CF_AGENT_CLIENT_ID=%s\nCF_AGENT_CLIENT_SECRET=%s\nAGENT_API_KEY=%s\nSTUDIO_URL=http://127.0.0.1:1\n" % (ID, SECRET, KEY))
        old = {k: os.environ.pop(k, None) for k in ("CF_AGENT_CLIENT_ID", "CF_AGENT_CLIENT_SECRET", "AGENT_API_KEY", "STUDIO_URL")}
        try:
            self.assertEqual(ContentStudio(env_file=path).missing_env(), [])
            self.assertEqual(ContentStudio(env={"STUDIO_ENV_FILE": path}).missing_env(), [])
            # real env wins over the file
            self.assertEqual(ContentStudio(env={"AGENT_API_KEY": "other"}, env_file=path)._headers["x-studio-agent-key"], "other")
        finally:
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v

    def test_cli_output_never_contains_values(self):
        path = self.write("CF_AGENT_CLIENT_ID=%s\nCF_AGENT_CLIENT_SECRET=%s\nAGENT_API_KEY=%s\nSTUDIO_URL=http://127.0.0.1:1\n" % (ID, SECRET, KEY))
        lines = []
        rc = cli.main(["doctor", "--env-file", path], env={}, out=lines.append, err=lines.append)
        text = "\n".join(lines)
        self.assertEqual(rc, 1)
        self.assertIn("ECONNREFUSED", text)
        for v in (ID, SECRET, KEY):
            self.assertNotIn(v, text)


class CliTests(unittest.TestCase):
    def test_cli_record_json_and_text(self):
        srv = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        Handler.queue = []
        Handler.plan = {"status": 200, "body": '{"candidates":[{"id":"a","x":1},{"id":"b","x":2}]}'}
        env = good_env(srv.server_address[1])
        out, err = [], []
        self.assertEqual(cli.main(["record", "--limit", "1", "--fields", "id", "--json"], env=env, out=out.append, err=err.append), 0)
        self.assertEqual(out, ['{"candidates":[{"id":"a"}]}'])
        out.clear()
        self.assertEqual(cli.main(["--days", "7", "record"], env=env, out=out.append, err=err.append), 0)
        self.assertTrue(out[0].startswith("what_should_i_record_today: 2 candidates."))

    def test_cli_usage_errors_are_clean(self):
        out, err = [], []
        self.assertEqual(cli.main(["bogus"], env={}, out=out.append, err=err.append), 1)
        self.assertEqual(cli.main(["queue", "add", "p1", "nope"], env=good_env(1), out=out.append, err=err.append), 1)
        self.assertIn("status must be one of", err[-1])


if __name__ == "__main__":
    unittest.main()

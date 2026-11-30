"""Tests HTTP de la app web local contra un servidor real en un puerto efímero (Meta simulada con FakeGraph)."""
import http.client
import json
import re
import tempfile
import threading
import unittest
from pathlib import Path

from common import ROOT, spec_with_assets
from fake_graph import FakeGraph
from meta_ads.api_client import MetaAdsClient
from meta_ads.webapp import CONFIRM_PHRASE, App, make_server


class WebAppTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        t = Path(cls.tmp.name)
        cls.graph = FakeGraph().__enter__()
        cls.factory = lambda **kw: MetaAdsClient(access_token="TEST_TOKEN", base_url=cls.graph.url,
                                                 sleep=lambda s: None, api_version="v24.0", **kw)
        app = App(reports_dir=t / "reports", specs_dir=t / "specs", account_path=t / "account.json",
                  client_factory=cls.factory)
        app.quiet = True
        cls.srv, cls.app = make_server("127.0.0.1", 0, app)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.graph.__exit__()
        cls.tmp.cleanup()

    def req(self, method, path, body=None, headers=None, csrf=True, raw=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        h = {"Host": f"127.0.0.1:{self.port}"}
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        if csrf and method == "POST":
            h["X-CSRF-Token"] = self.app.csrf
        h.update(headers or {})
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        payload = r.read()
        c.close()
        ctype = r.getheader("Content-Type") or ""
        return r.status, (json.loads(payload) if "json" in ctype else payload.decode()), r

    # -------------------------------------------------------------- básicos y seguridad
    def test_index_has_csrf_and_security_headers(self):
        st, html, r = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn(self.app.csrf, html)
        self.assertNotIn("__CSRF_TOKEN__", html)
        self.assertIn("default-src 'self'", r.getheader("Content-Security-Policy"))
        self.assertEqual(r.getheader("X-Content-Type-Options"), "nosniff")

    def test_host_header_rebinding_blocked(self):
        st, _, _ = self.req("GET", "/api/status", headers={"Host": "evil.com"})
        self.assertEqual(st, 403)

    def test_post_requires_csrf_and_json(self):
        self.assertEqual(self.req("POST", "/api/validate", {"spec": {}}, csrf=False)[0], 403)
        self.assertEqual(self.req("POST", "/api/validate", {"spec": {}}, headers={"X-CSRF-Token": "bad"})[0], 403)
        st, _, _ = self.req("POST", "/api/validate", raw=b"x=1", headers={"Content-Type": "text/plain"})
        self.assertEqual(st, 415)
        st, _, _ = self.req("POST", "/api/validate", raw=b"[1]", headers={"Content-Type": "application/json"})
        self.assertEqual(st, 400)
        self.assertEqual(self.req("PUT", "/api/validate")[0], 405)
        self.assertEqual(self.req("POST", "/api/nope", {})[0], 404)

    def test_path_traversal_blocked(self):
        for p in ("/reports/../config/decision_rules.json", "/reports/%2e%2e%2fCLAUDE.md", "/reports/x.py",
                  "/reports/..%5c..%5cCLAUDE.md", "/etc/passwd"):
            self.assertEqual(self.req("GET", p)[0], 404, p)

    def test_status(self):
        st, s, _ = self.req("GET", "/api/status")
        self.assertEqual(st, 200)
        self.assertTrue(s["token_configured"])
        self.assertEqual(s["confirm_phrase"], CONFIRM_PHRASE)
        self.assertTrue(s["rules_ok"])

    # -------------------------------------------------------------- informes
    def test_report_from_sample_and_list(self):
        _, sample, _ = self.req("GET", "/api/sample")
        st, res, _ = self.req("POST", "/api/report", {"current": sample["current"], "previous": sample["previous"],
                                                      "daily": sample["daily"], "account": sample["account"],
                                                      "tag": "demo"})
        self.assertEqual(st, 200, res)
        self.assertIn("PAUSAR", res["summary"]["decisions"])
        st, html, _ = self.req("GET", res["url"])
        self.assertEqual(st, 200)
        self.assertIn("Meta Ads Command Center", html)
        st, lst, _ = self.req("GET", "/api/reports")
        self.assertTrue(any(r["url"] == res["url"] and r["spend"] > 0 for r in lst["reports"]))

    def test_analysis_endpoint_with_advanced_metrics(self):
        _, sample, _ = self.req("GET", "/api/sample")
        self.assertIn("breakdown", sample)
        st, res, _ = self.req("POST", "/api/report", {"current": sample["current"], "previous": sample["previous"],
                                                      "daily": sample["daily"], "breakdown": sample["breakdown"],
                                                      "account": sample["account"]})
        self.assertEqual(st, 200, res)
        name = res["url"].split("/")[-1]
        st, a, _ = self.req("GET", "/api/analysis/" + name)
        self.assertEqual(st, 200, a)
        adv = a["advanced"]
        self.assertGreater(adv["economics"]["poas"], 1)
        self.assertEqual(len(adv["breakdowns"]), 4)
        self.assertEqual(a["html_url"], res["url"])
        st, html, _ = self.req("GET", res["url"])
        self.assertIn('id="advanced"', html)
        self.assertIn("Confianza estadística", html)
        for bad in ("../../CLAUDE.md", "command-center_..%2f..%2fx.html", "nope.html", "%00.json"):
            self.assertEqual(self.req("GET", "/api/analysis/" + bad)[0], 404, bad)

    def test_report_from_csv(self):
        csv = ("Campaign name,Ad set name,Ad name,Amount spent (EUR),Impressions,Reach,Link clicks,Purchases,"
               "Purchases conversion value,Reporting starts,Reporting ends\n"
               "C1,S1,A1,500,50000,20000,700,20,1400,2026-11-01,2026-11-07\n"
               "C1,S1,A2,300,30000,15000,200,0,0,2026-11-01,2026-11-07\n")
        st, res, _ = self.req("POST", "/api/report", {"current": csv, "account": {
            "currency": "EUR", "kpi": {"type": "CPA", "target_cpa": 30}}})
        self.assertEqual(st, 200, res)
        self.assertEqual(res["summary"]["kpis"]["conversions"]["value"], 20)

    def test_report_errors_are_400_with_message(self):
        st, res, _ = self.req("POST", "/api/report", {"current": "esto no es nada"})
        self.assertEqual(st, 400)
        self.assertIn("periodo actual", res["error"])
        self.assertEqual(self.req("POST", "/api/report", {})[0], 400)
        self.assertEqual(self.req("POST", "/api/report", {"current": "[]"})[0], 400)

    def test_fetch_from_meta(self):
        st, res, _ = self.req("POST", "/api/fetch", {"account_id": "act_1", "last": 7})
        self.assertEqual(st, 200, res)
        self.assertTrue(res["url"].startswith("/reports/"))
        self.assertEqual(self.req("POST", "/api/fetch", {"account_id": "123"})[0], 400)

    # -------------------------------------------------------------- plan / validar / crear
    def test_plan(self):
        st, p, _ = self.req("POST", "/api/plan", {"brief": {"aov": 60, "gross_margin": 60, "daily_budget": 120,
                                                            "product": "Prod", "link": "https://x.com"}})
        self.assertEqual(st, 200, p)
        self.assertEqual(p["mode"], "TESTING")
        self.assertEqual(self.req("POST", "/api/plan", {"brief": {}})[0], 400)

    def test_validate(self):
        st, v, _ = self.req("POST", "/api/validate", {"spec": spec_with_assets()})
        self.assertEqual(st, 200)
        self.assertNotEqual(v["verdict"], "BLOQUEADO")
        st, v, _ = self.req("POST", "/api/validate", {"spec": "{mal json"})
        self.assertEqual(st, 400)
        self.assertIn("línea", v["error"])

    def test_create_flow(self):
        spec = spec_with_assets()
        before = len(self.graph.posts)
        st, dry, _ = self.req("POST", "/api/create", {"spec": spec, "execute": False})
        self.assertEqual(st, 200)
        self.assertEqual(dry["mode"], "DRY_RUN")
        self.assertEqual(len(self.graph.posts), before)          # dry-run no envía nada
        st, _, _ = self.req("POST", "/api/create", {"spec": spec, "execute": True, "confirm": "crear en pausa"})
        self.assertEqual(st, 403)                                 # frase incorrecta
        self.assertEqual(len(self.graph.posts), before)
        st, real, _ = self.req("POST", "/api/create", {"spec": spec, "execute": True, "confirm": CONFIRM_PHRASE})
        self.assertEqual(st, 200, real)
        self.assertEqual(real["mode"], "EXECUTE")
        self.assertIsNone(real["error"])
        new = self.graph.posts[before:]
        self.assertTrue(new and all(p["params"].get("status", "PAUSED") == "PAUSED" for p in new))
        self.assertTrue(all(v["ok"] for v in real["verification"]))
        self.assertEqual(self.req("GET", real["log_url"])[0], 200)
        self.assertTrue(list((Path(self.tmp.name) / "specs").glob("spec_*.json")))

    def test_create_blocked_spec(self):
        spec = spec_with_assets()
        spec["campaign"]["status"] = "ACTIVE"
        before = len(self.graph.posts)
        st, res, _ = self.req("POST", "/api/create", {"spec": spec, "execute": True, "confirm": CONFIRM_PHRASE})
        self.assertEqual(st, 200)
        self.assertEqual(res["error"], "BLOQUEADO por auditoría")
        self.assertEqual(len(self.graph.posts), before)

    # -------------------------------------------------------------- cuenta
    def test_account_save_and_validation(self):
        st, a, _ = self.req("GET", "/api/account")
        self.assertFalse(a["exists"])
        self.assertEqual(self.req("POST", "/api/account", {"account": {"ad_account_id": "123", "currency": "euro"}})[0], 400)
        self.assertEqual(self.req("POST", "/api/account", {"account": {"ad_account_id": "act_1",
                                                                       "note": "EAA" + "B" * 30}})[0], 400)
        self.assertEqual(self.req("POST", "/api/account", {"account": {"gross_margin": "60%"}})[0], 400)
        self.assertEqual(self.req("POST", "/api/account", {"account": {"gross_margin": 150}})[0], 400)
        good = {"ad_account_id": "act_1", "currency": "EUR", "conversion_event": "purchase",
                "kpi": {"type": "CPA", "target_cpa": 25}}
        self.assertEqual(self.req("POST", "/api/account", {"account": good})[0], 200)
        st, a, _ = self.req("GET", "/api/account")
        self.assertTrue(a["exists"])
        self.assertEqual(a["account"]["kpi"]["target_cpa"], 25)
        Path(self.app.account_path).unlink()

    def test_large_body_rejected(self):
        st, _, _ = self.req("POST", "/api/validate", raw=b"{}", headers={"Content-Type": "application/json",
                                                                         "Content-Length": str(10 ** 9)})
        self.assertEqual(st, 413)


class ServerBindTests(unittest.TestCase):
    def test_csrf_unique_per_app(self):
        self.assertNotEqual(App().csrf, App().csrf)
        self.assertTrue(re.fullmatch(r"[A-Za-z0-9_\-]{40,}", App().csrf))
        self.assertTrue((ROOT / "scripts" / "meta_ads" / "static" / "app.html").exists())


if __name__ == "__main__":
    unittest.main()

"""Tests de la capa de integración para Jarvis (integration/jarvis_adapter.py)."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

from common import ROOT, spec_with_assets
from fake_graph import FakeGraph
from meta_ads.api_client import MetaAdsClient

sys.path.insert(0, str(ROOT))
from integration.jarvis_adapter import MetaAdsTools  # noqa: E402

S = ROOT / "data" / "sample"
ACC = json.loads((S / "account_sample.json").read_text())


class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.g = FakeGraph().__enter__()
        self.factory = lambda **kw: MetaAdsClient(access_token="TEST_TOKEN", base_url=self.g.url,
                                                  sleep=lambda s: None, api_version="v24.0", **kw)
        self.approvals = []

    def tearDown(self):
        self.g.__exit__()
        self.tmp.cleanup()

    def tools(self, approve=None, account=None):
        cb = None if approve is None else (lambda req: (self.approvals.append(req), approve)[1])
        acc = dict(account or ACC, ad_account_id="act_1")
        return MetaAdsTools(approval_callback=cb, account=acc, reports_dir=self.tmp.name, client_factory=self.factory)

    def test_schemas_match_implemented_tools(self):
        schemas = MetaAdsTools.schemas()
        names = [s["name"] for s in schemas]
        self.assertEqual(len(names), len(set(names)))
        for s in schemas:
            self.assertTrue(hasattr(MetaAdsTools, "_t_" + s["name"]), s["name"])
            self.assertEqual(s["input_schema"]["type"], "object")
            self.assertGreater(len(s["description"]), 40)
            self.assertLessEqual(len(s["name"]), 64)
        impl = {m[3:] for m in dir(MetaAdsTools) if m.startswith("_t_")}
        self.assertEqual(impl, set(names))

    def test_unknown_and_bad_input_never_raise(self):
        t = self.tools()
        self.assertFalse(t.call("rm_rf", {})["ok"])
        self.assertFalse(t.call("meta_ads_plan", {})["ok"])
        self.assertFalse(t.call("meta_ads_analyze", {"current": "basura"})["ok"])
        self.assertFalse(t.call("meta_ads_validate_spec", {"spec": "{no json"})["ok"])
        self.assertFalse(t.call("meta_ads_create_paused", {"spec": 5})["ok"])
        self.assertFalse(MetaAdsTools(account={"ad_account_id": "123"}).call("meta_ads_analyze", {"current": []})["ok"])

    def test_rules_doctor_plan_validate(self):
        t = self.tools()
        self.assertIn("kill", t.call("meta_ads_get_rules")["rules"])
        d = t.call("meta_ads_doctor")
        self.assertTrue(d["ok"] and d["token_configured"])
        self.assertFalse(d["approval_callback_configured"])
        p = t.call("meta_ads_plan", {"brief": {"aov": 60, "gross_margin": 0.6, "daily_budget": 120,
                                               "product": "X", "link": "https://x.com"}})
        self.assertTrue(p["ok"])
        self.assertEqual(p["specs"][0]["account_id"], "act_1")          # completa desde la cuenta
        v = t.call("meta_ads_validate_spec", {"spec": p["specs"][0]})
        self.assertEqual(v["verdict"], "BLOQUEADO")                      # copies PENDIENTE
        v2 = t.call("meta_ads_validate_spec", {"spec": spec_with_assets()})
        self.assertNotEqual(v2["verdict"], "BLOQUEADO")

    def test_analyze_summary(self):
        t = self.tools()
        r = t.call("meta_ads_analyze", {"current": json.loads((S / "insights_current.json").read_text()),
                                        "previous": (S / "insights_previous.json").read_text(),
                                        "daily": json.loads((S / "insights_daily.json").read_text()),
                                        "breakdown": json.loads((S / "insights_breakdown.json").read_text())})
        self.assertTrue(r["ok"], r)
        s = r["summary"]
        by = {d["name"]: d["decision"] for d in s["decisions"]}
        self.assertEqual(by["CAR_OFERTA_BF"], "PAUSAR")
        self.assertGreater(s["advanced"]["poas"], 1)
        self.assertTrue(s["advanced"]["significant"])
        self.assertTrue(Path(r["report_files"]["html"]).exists())
        json.dumps(r, default=str)
        full = t.call("meta_ads_analyze", {"current": json.loads((S / "insights_current.json").read_text()),
                                           "detail": "full", "save_report": False})
        self.assertIn("advanced", full["analysis"])
        self.assertIsNone(full["report_files"])

    def test_create_requires_platform_approval(self):
        spec = spec_with_assets()
        spec["account_id"] = "act_1"
        # dry-run: nada enviado
        r = self.tools().call("meta_ads_create_paused", {"spec": spec})
        self.assertEqual(r["status"], "DRY_RUN")
        self.assertEqual(self.g.posts, [])
        # sin callback: no se ejecuta aunque el modelo pida execute
        r = self.tools().call("meta_ads_create_paused", {"spec": spec, "execute": True})
        self.assertEqual(r["status"], "REQUIERE_APROBACION_HUMANA")
        self.assertEqual(self.g.posts, [])
        # la persona rechaza
        r = self.tools(approve=False).call("meta_ads_create_paused", {"spec": spec, "execute": True})
        self.assertEqual(r["status"], "RECHAZADO_POR_HUMANO")
        self.assertEqual(self.g.posts, [])
        self.assertEqual(self.approvals[-1]["daily_budget_total"], 120)
        # callback que devuelve algo "truthy" pero no True no aprueba
        t = MetaAdsTools(approval_callback=lambda req: "sí", account=dict(ACC, ad_account_id="act_1"),
                         reports_dir=self.tmp.name, client_factory=self.factory)
        self.assertEqual(t.call("meta_ads_create_paused", {"spec": spec, "execute": True})["status"], "RECHAZADO_POR_HUMANO")
        # la persona aprueba → todo PAUSED y verificado
        r = self.tools(approve=True).call("meta_ads_create_paused", {"spec": spec, "execute": True})
        self.assertEqual(r["status"], "CREADO_EN_PAUSA", r)
        self.assertTrue(all(v["ok"] for v in r["verification"]))
        self.assertTrue(all(p["params"].get("status", "PAUSED") == "PAUSED" for p in self.g.posts))
        self.assertTrue(Path(r["log_file"]).exists())

    def test_blocked_spec_never_reaches_approval(self):
        spec = spec_with_assets()
        spec["account_id"] = "act_1"
        spec["campaign"]["status"] = "ACTIVE"
        r = self.tools(approve=True).call("meta_ads_create_paused", {"spec": spec, "execute": True})
        self.assertEqual(r["status"], "BLOQUEADO")
        self.assertEqual(self.approvals, [])
        self.assertEqual(self.g.posts, [])

    def test_offer_lab_and_autopilot(self):
        offer = json.loads((ROOT / "templates" / "oferta-hormozi.json").read_text())
        r = self.tools().call("meta_ads_offer_lab", {"offer": offer, "hooks": 5})
        self.assertTrue(r["ok"] and len(r["hooks"]) == 5 and r["grand_slam_score"] > 0)
        self.assertFalse(self.tools().call("meta_ads_offer_lab", {})["ok"])
        acc = dict(ACC, ad_account_id="act_1", offer=offer,
                   autopilot={"enabled": True, "auto_pause": True, "auto_create_iterations": False,
                              "max_data_age_days": 400})
        t = MetaAdsTools(account=acc, reports_dir=self.tmp.name, client_factory=self.factory)
        cur = json.loads((S / "insights_current.json").read_text())
        sim = t.call("meta_ads_autopilot", {"current": cur})
        self.assertTrue(sim["ok"], sim)
        self.assertFalse(sim["executed"])
        self.assertEqual(self.g.posts, [])
        auto = [x for x in sim["actions"] if x["mode"] == "AUTO"]
        self.assertTrue(auto and all(x["type"] == "PAUSE" for x in auto))
        real = t.call("meta_ads_autopilot", {"current": cur, "execute": True})
        self.assertTrue(real["executed"])
        self.assertTrue(self.g.posts and all(p["params"] == {"status": "PAUSED"} for p in self.g.posts))

    def test_fetch_and_analyze(self):
        r = self.tools().call("meta_ads_fetch_and_analyze", {"last_days": 7, "raw_dir": self.tmp.name})
        self.assertTrue(r["ok"], r)
        self.assertEqual(set(r["raw_files"]), {"current", "previous", "daily", "breakdown"})
        self.assertTrue(r["summary"]["decisions"])
        self.assertEqual(self.g.posts, [])                                 # solo lectura


if __name__ == "__main__":
    unittest.main()

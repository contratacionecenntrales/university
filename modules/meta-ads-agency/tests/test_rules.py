import json
import tempfile
import unittest
from pathlib import Path

from common import ROOT
from meta_ads.analysis import analyze
from meta_ads.metrics import Row
from meta_ads.rules import (HOLD, INSUFFICIENT, ITERATE, KILL, SCALE, RulesError, decide, load_rules,
                            reference_cpa)

KPI = {"type": "CPA", "target_cpa": 20}


class RulesTests(unittest.TestCase):
    rules = load_rules()

    def test_kill_no_conversions(self):
        d = decide(Row(spend=50, impressions=6000, reach=4000, link_clicks=60), None, KPI, self.rules)
        self.assertEqual(d.action, KILL)

    def test_insufficient(self):
        d = decide(Row(spend=10, impressions=1000, reach=900, link_clicks=10), None, KPI, self.rules)
        self.assertEqual(d.action, INSUFFICIENT)

    def test_kill_expensive_cpa_only_after_enough_spend(self):
        cheap_test = Row(spend=45, impressions=5000, reach=4000, link_clicks=60, conversions=1)  # CPA 45 pero poco gasto
        self.assertNotEqual(decide(cheap_test, None, KPI, self.rules).action, KILL)
        heavy = Row(spend=80, impressions=9000, reach=6000, link_clicks=100, conversions=2)       # CPA 40 > 30, gasto 4×
        self.assertEqual(decide(heavy, None, KPI, self.rules).action, KILL)

    def test_scale(self):
        r = Row(spend=300, impressions=30000, reach=20000, link_clicks=500, conversions=25, conversion_value=1500)
        d = decide(r, None, KPI, self.rules)
        self.assertEqual(d.action, SCALE)
        self.assertIn("+20%", d.suggested)

    def test_efficient_but_few_conversions_holds_with_reason(self):
        r = Row(spend=120, impressions=12000, reach=9000, link_clicks=200, conversions=8)   # CPA 15, solo 8 conv
        d = decide(r, None, KPI, self.rules)
        self.assertEqual(d.action, HOLD)
        self.assertIn("no se escala", d.reasons[0])

    def test_fatigue_blocks_scale(self):
        cur = Row(spend=300, impressions=30000, reach=8000, link_clicks=240, conversions=20)
        prev = Row(spend=300, impressions=40000, reach=20000, link_clicks=600, conversions=30)
        d = decide(cur, prev, KPI, self.rules)
        self.assertTrue(d.fatigue)
        self.assertEqual(d.action, ITERATE)

    def test_retargeting_frequency_tolerated(self):
        r = Row(spend=300, impressions=50000, reach=10000, link_clicks=900, conversions=25)  # freq 5
        self.assertEqual(decide(r, None, KPI, self.rules, retargeting=True).action, SCALE)
        self.assertNotEqual(decide(r, None, KPI, self.rules, retargeting=False).action, SCALE)

    def test_roas_kpi_uses_implied_cpa(self):
        kpi = {"type": "ROAS", "target_roas": 3}
        self.assertAlmostEqual(reference_cpa(kpi, account_aov=60), 20)
        burner = Row(spend=5000, impressions=500000, reach=200000, link_clicks=3000)
        self.assertEqual(decide(burner, None, kpi, self.rules, account_aov=60).action, KILL)

    def test_roas_kpi_without_any_reference_is_conservative(self):
        kpi = {"type": "ROAS", "target_roas": 3}
        small = Row(spend=30, impressions=4000, reach=3000, link_clicks=40)
        self.assertNotEqual(decide(small, None, kpi, self.rules).action, KILL)

    def test_iterate_low_hook(self):
        r = Row(spend=60, impressions=8000, reach=6000, link_clicks=100, conversions=3, video_3s=1000)
        d = decide(r, None, KPI, self.rules)
        self.assertEqual(d.action, ITERATE)
        self.assertTrue(any("Hook rate" in x for x in d.reasons))

    def test_overrides_and_validation(self):
        r = load_rules(overrides={"scale": {"budget_step_pct": 15}})
        self.assertEqual(r["scale"]["budget_step_pct"], 15)
        with self.assertRaises(RulesError):
            load_rules(overrides={"kill": {"cpa_multiple_of_target": "x"}})
        with self.assertRaises(RulesError):
            load_rules(overrides={"scale": {"cpa_multiple_of_target": 2.0}})
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "r.json"
            p.write_text("{bad", encoding="utf-8")
            with self.assertRaises(RulesError):
                load_rules(p)


class AnalysisTests(unittest.TestCase):
    def setUp(self):
        s = ROOT / "data" / "sample"
        self.cur = json.loads((s / "insights_current.json").read_text())
        self.prev = json.loads((s / "insights_previous.json").read_text())
        self.daily = json.loads((s / "insights_daily.json").read_text())
        self.acc = json.loads((s / "account_sample.json").read_text())

    def test_demo_analysis(self):
        a = analyze(self.cur, self.prev, self.acc, load_rules(), self.daily)
        self.assertEqual(a["period"], {"since": "2026-11-22", "until": "2026-11-28", "has_comparison": True})
        by = {i["name"]: i["decision"] for i in a["items"]}
        self.assertEqual(by["CAR_OFERTA_BF"], KILL)
        self.assertEqual(by["IMG_MECANISMO_A"], KILL)
        self.assertEqual(by["VID_DOLOR_HOOK1"], SCALE)
        self.assertEqual(by["UGC_PRUEBA_SOCIAL_V2"], ITERATE)
        self.assertEqual(len(a["daily"]), 7)
        self.assertFalse(a["reach_approx"] and any(i["reach_approx"] for i in a["items"]))
        self.assertEqual(a["alerts"][0]["level"], "critical")      # ordenadas por severidad
        self.assertGreater(a["spend_at_risk"], 0)
        json.dumps(a, default=str)                                  # serializable

    def test_tracking_drop_alert(self):
        prev = [dict(r) for r in self.cur]
        cur = []
        for r in self.cur:
            r2 = dict(r)
            r2["actions"] = [x for x in r["actions"] if x["action_type"] not in ("omni_purchase", "purchase")]
            r2["action_values"] = []
            cur.append(r2)
        a = analyze(cur, prev, self.acc, load_rules())
        self.assertTrue(any("tracking" in x["text"] or "Conversiones a 0" in x["text"] for x in a["alerts"]))

    def test_no_kpi_warns(self):
        a = analyze(self.cur, None, {}, load_rules())
        self.assertTrue(any("Sin CPA objetivo" in x["text"] for x in a["alerts"]))

    def test_empty_input_raises(self):
        with self.assertRaises(ValueError):
            analyze([], None, {}, load_rules())


if __name__ == "__main__":
    unittest.main()

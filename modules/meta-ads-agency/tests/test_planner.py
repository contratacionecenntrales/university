import datetime as dt
import random
import unittest

from common import ROOT  # configura sys.path

__all__ = ["ROOT"]
from meta_ads.planner import PlanError, plan
from meta_ads.validation import validate_spec

BASE = dict(aov=60, gross_margin=0.6, daily_budget=120, product="Soporte lumbar", link="https://x.com/p",
            account_id="act_1", pixel_id="123", page_id="456", currency="EUR")
TODAY = dt.date(2026, 12, 1)


class PlannerTests(unittest.TestCase):
    def test_economics(self):
        p = plan(BASE, TODAY)
        e = p["economics"]
        self.assertAlmostEqual(e["cpa_max"], 36)
        self.assertAlmostEqual(e["target_cpa"], 28.8)
        self.assertAlmostEqual(e["breakeven_roas"], 1.67)
        self.assertEqual(e["optimization_event"], "PURCHASE")
        self.assertAlmostEqual(e["monthly_budget_estimate"], 120 * 30.4)

    def test_margin_as_percent(self):
        self.assertEqual(plan(dict(BASE, gross_margin=60), TODAY)["economics"]["cpa_max"], 36)

    def test_modes(self):
        self.assertEqual(plan(dict(BASE, has_history=False), TODAY)["mode"], "TESTING")
        self.assertEqual(plan(dict(BASE, daily_budget=400, has_history=True), TODAY)["mode"], "TESTING+ESCALADO")
        self.assertEqual(plan(dict(BASE, daily_budget=30), TODAY)["mode"], "CONSOLIDADA")

    def test_event_ladder_when_low_budget(self):
        p = plan(dict(BASE, daily_budget=20), TODAY)
        self.assertNotEqual(p["economics"]["optimization_event"], "PURCHASE")
        self.assertTrue(any("Recomiendo optimizar" in w for w in p["warnings"]))

    def test_specs_only_fail_on_pending_copy(self):
        for brief in (BASE, dict(BASE, daily_budget=400, has_history=True), dict(BASE, business_type="leads", target_cpa=10, lead_gen_form_id="123456789")):
            for spec in plan(brief, TODAY)["specs"]:
                self.assertEqual(spec["campaign"]["status"], "PAUSED")
                self.assertTrue(all(a["status"] == "PAUSED" for a in spec["adsets"] + spec["ads"]))
                errs = validate_spec(spec).errors
                self.assertTrue(errs and all("pendiente" in e for e in errs), errs)

    def test_specs_valid_once_copy_filled(self):
        spec = plan(BASE, TODAY)["specs"][0]
        for c in spec["creatives"]:
            c.update(hook="Hook real", primary_text="Texto real del anuncio", headline="Titular real")
        self.assertEqual(validate_spec(spec).errors, [])

    def test_never_exceeds_budget_random(self):
        rnd = random.Random(42)
        for _ in range(2000):
            b = dict(aov=rnd.uniform(3, 900), gross_margin=rnd.uniform(0.03, 0.97), daily_budget=round(rnd.uniform(1, 5000), 2),
                     has_history=rnd.random() < .5, business_type=rnd.choice(["sales", "leads"]))
            p = plan(b, TODAY)
            self.assertLessEqual(sum(c["daily_budget"] for c in p["campaigns"]), b["daily_budget"] + 1e-9)
            for s in p["specs"]:
                tot = s["campaign"].get("daily_budget", 0) + sum(a.get("daily_budget", 0) for a in s["adsets"])
                self.assertLessEqual(tot, s["meta"]["approved_budget_daily"] + 1e-9)

    def test_input_errors(self):
        for bad in ({}, dict(BASE, daily_budget=0), dict(BASE, daily_budget="abc"), dict(BASE, business_type="x"),
                    dict(BASE, gross_margin=150), {"daily_budget": 50}, dict(BASE, aov=float("nan"))):
            with self.assertRaises(PlanError, msg=str(bad)):
                plan(bad, TODAY)


if __name__ == "__main__":
    unittest.main()

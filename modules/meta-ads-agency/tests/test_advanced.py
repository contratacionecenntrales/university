import json
import math
import random
import unittest

from common import ROOT
from meta_ads.advanced import (DEFAULT_BENCH, breakdowns, concentration, confidence, economics, elasticity, funnel,
                               pacing, parse_creative_name, resolve_margin, two_prop_p_value, video_retention, wilson)
from meta_ads.analysis import analyze
from meta_ads.csv_import import read_csv_text
from meta_ads.metrics import Row, normalize
from meta_ads.rules import load_rules

S = ROOT / "data" / "sample"


def load(name):
    return json.loads((S / name).read_text())


class StatsTests(unittest.TestCase):
    def test_wilson_reference_values(self):
        lo, hi = wilson(10, 100)                 # valores de referencia: 0.0552 – 0.1744
        self.assertAlmostEqual(lo, 0.0552, places=3)
        self.assertAlmostEqual(hi, 0.1744, places=3)
        self.assertEqual(wilson(0, 0), (0.0, 0.0))
        lo, hi = wilson(0, 50)
        self.assertEqual(lo, 0.0)
        self.assertGreater(hi, 0)

    def test_two_proportion_p_value(self):
        p = two_prop_p_value(50, 1000, 30, 1000)  # z ≈ 2.29 → p ≈ 0.022
        self.assertAlmostEqual(p, 0.022, places=2)
        self.assertAlmostEqual(two_prop_p_value(30, 1000, 30, 1000), 1.0)
        self.assertIsNone(two_prop_p_value(1, 0, 1, 10))

    def test_confidence_verdicts(self):
        items = [{"name": "A", "link_clicks": 2000, "conversions": 120, "cvr": 6},
                 {"name": "B", "link_clicks": 2000, "conversions": 40, "cvr": 2},
                 {"name": "C", "link_clicks": 10, "conversions": 1, "cvr": 10}]
        rows = {r["name"]: r["verdict"] for r in confidence(items, DEFAULT_BENCH)["rows"]}
        self.assertEqual(rows, {"A": "Significativamente mejor", "B": "Significativamente peor", "C": "Datos insuficientes"})


class FunnelEconomicsTests(unittest.TestCase):
    def test_funnel_rates_benchmarks_and_worst(self):
        t = Row(impressions=100000, link_clicks=1500, landing_page_views=900, add_to_cart=30, initiate_checkout=15,
                conversions=6, spend=1000)
        f = funnel(t, None, DEFAULT_BENCH, "purchase")
        by = {s["field"]: s for s in f["steps"]}
        self.assertAlmostEqual(by["landing_page_views"]["rate_from_previous_pct"], 60)
        self.assertTrue(by["landing_page_views"]["below_benchmark"])
        self.assertAlmostEqual(by["add_to_cart"]["rate_from_previous_pct"], 30 / 900 * 100)
        self.assertEqual(f["worst_step"], "Añadir al carrito")      # 3,3 % vs 6 % es la peor brecha relativa
        self.assertAlmostEqual(by["conversions"]["cost_per"], 1000 / 6)

    def test_funnel_lead_and_missing_steps(self):
        t = Row(impressions=10000, link_clicks=200, conversions=10, spend=100)
        f = funnel(t, None, DEFAULT_BENCH, "lead")
        self.assertEqual([s["field"] for s in f["steps"]], ["impressions", "link_clicks", "conversions"])
        t2 = Row(impressions=10000, link_clicks=200, conversions=10, spend=100)
        f2 = funnel(t2, None, DEFAULT_BENCH, "purchase")
        self.assertIsNone(f2["steps"][-1]["benchmark_pct"])         # sin pago iniciado no se compara con bench

    def test_funnel_delta_vs_previous(self):
        cur = Row(impressions=1000, link_clicks=20, conversions=1)
        prev = Row(impressions=1000, link_clicks=10, conversions=1)
        f = funnel(cur, prev, DEFAULT_BENCH, "purchase")
        self.assertAlmostEqual(f["steps"][1]["rate_delta_pp"], 1.0)

    def test_economics(self):
        t = Row(spend=1000, conversions=20, conversion_value=2000)
        items = [{"spend": 600, "conversions": 20, "decision": "ESCALAR"}, {"spend": 400, "conversions": 0, "decision": "PAUSAR"}]
        e = economics(t, items, 0.4, 25)
        self.assertAlmostEqual(e["gross_profit"], 800)
        self.assertAlmostEqual(e["contribution"], -200)
        self.assertAlmostEqual(e["poas"], 0.8)
        self.assertFalse(e["profitable"])
        self.assertAlmostEqual(e["breakeven_roas"], 2.5)
        self.assertAlmostEqual(e["breakeven_cpa"], 40)
        self.assertAlmostEqual(e["excess_cost_over_target"], 100 + 400)
        self.assertEqual(e["spend_on_kill"], 400)
        self.assertNotIn("poas", economics(t, items, None, None))

    def test_resolve_margin(self):
        self.assertEqual(resolve_margin({"gross_margin": 0.6}), 0.6)
        self.assertEqual(resolve_margin({"gross_margin": 60}), 0.6)
        self.assertAlmostEqual(resolve_margin({"kpi": {"breakeven_roas": 2}}), 0.5)
        self.assertIsNone(resolve_margin({"gross_margin": "x"}))
        self.assertIsNone(resolve_margin({}))

    def test_pacing(self):
        p = pacing(Row(spend=700, conversions=35), "2026-02-01", "2026-02-07", 0.5)
        self.assertEqual(p["days_in_month"], 28)
        self.assertAlmostEqual(p["month_spend"], 2800)
        self.assertAlmostEqual(p["month_conversions"], 140)
        self.assertIsNone(pacing(Row(), "", "", None))


class CreativeConcentrationTests(unittest.TestCase):
    def test_parse_names(self):
        self.assertEqual(parse_creative_name("VID_DOLOR_HOOK1"), {"format": "Video", "angle": "Dolor", "hook": "H1"})
        self.assertEqual(parse_creative_name("UGC_PRUEBA_SOCIAL_V2")["angle"], "Prueba social")
        self.assertEqual(parse_creative_name("CAR_OFERTA_BF")["format"], "Carrusel")
        self.assertEqual(parse_creative_name("img mecanismo h3 v1"), {"format": "Imagen", "angle": "Mecanismo", "hook": "H3"})
        self.assertEqual(parse_creative_name("Anuncio 7"), {"format": None, "angle": None, "hook": None})
        self.assertIsNone(parse_creative_name("ANUNCIO_BFF")["angle"])   # "BF" solo como token completo

    def test_concentration(self):
        items = [{"name": str(i), "spend": s, "conversions": c} for i, (s, c) in enumerate([(800, 40), (100, 5), (50, 2), (50, 1)])]
        c = concentration(items)
        self.assertEqual(c["ads_for_80pct_spend"], 1)
        self.assertAlmostEqual(c["top20_spend_share_pct"], 80)
        self.assertAlmostEqual(c["pareto"][-1]["cum_share_pct"], 100)
        self.assertEqual(concentration([])["n"], 0)


class ElasticityVideoBreakdownTests(unittest.TestCase):
    def test_elasticity_detects_diminishing_returns(self):
        daily = [{"spend": s, "cpa": 20 * (s / 100) ** 0.8} for s in (80, 100, 120, 150, 180, 220)]
        e = elasticity(daily, DEFAULT_BENCH)
        self.assertAlmostEqual(e["elasticity"], 0.8, places=3)
        self.assertIn("decrecientes", e["interpretation"])
        self.assertAlmostEqual(e["cpa_change_per_10pct_spend_pct"], (1.1 ** 0.8 - 1) * 100, places=3)

    def test_elasticity_insufficient_and_flat(self):
        self.assertFalse(elasticity([{"spend": 1, "cpa": 1}] * 3, DEFAULT_BENCH)["available"])
        flat = elasticity([{"spend": 100, "cpa": c} for c in (10, 12, 11, 13, 9)], DEFAULT_BENCH)
        self.assertFalse(flat["available"])

    def test_video_retention(self):
        v = video_retention(Row(impressions=10000, video_3s=3000, video_p25=1500, video_p50=900, video_p75=600,
                                video_p100=300, thruplays=450))
        self.assertEqual([c["step"] for c in v["curve"]], ["3 s", "25 %", "50 %", "75 %", "100 %"])
        self.assertAlmostEqual(v["curve"][2]["pct_of_3s"], 30)
        self.assertIsNone(video_retention(Row(impressions=100)))

    def test_breakdowns_from_csv(self):
        csv = ("Plataforma;Ubicación;Importe gastado (EUR);Impresiones;Clics en el enlace;Compras\n"
               "Facebook;Feed;200;20000;300;10\nInstagram;Reels;200;25000;350;14\nAudience Network;Classic;60;30000;100;0\n")
        rows = [normalize(r) for r in read_csv_text(csv)]
        bd = {b["dimension"]: b for b in breakdowns(rows, 20)}
        self.assertEqual(set(bd), {"publisher_platform", "platform_position"})
        groups = {g["key"]: g for g in bd["platform_position"]["groups"]}
        self.assertEqual(groups["reels"]["vs_target"], "mejor")
        self.assertEqual(groups["classic"]["vs_target"], "peor")
        self.assertAlmostEqual(sum(g["share_of_spend_pct"] for g in groups.values()), 100)


class AnalysisIntegrationTests(unittest.TestCase):
    def test_demo_has_full_advanced_block(self):
        a = analyze(load("insights_current.json"), load("insights_previous.json"), load("account_sample.json"),
                    load_rules(), load("insights_daily.json"), load("insights_breakdown.json"))
        adv = a["advanced"]
        self.assertEqual(len(adv["funnel"]["steps"]), 6)
        self.assertGreater(adv["economics"]["poas"], 1)
        self.assertEqual(adv["pacing"]["days_in_month"], 30)
        self.assertEqual({b["dimension"] for b in adv["breakdowns"]}, {"publisher_platform", "platform_position", "age", "gender"})
        self.assertTrue(adv["elasticity"]["available"])
        self.assertEqual(adv["video"]["curve"][0]["pct_of_3s"], 100)
        self.assertIn("Dolor", [g["key"] for g in adv["creative"]["angle"]])
        json.dumps(a, default=str, allow_nan=False)

    def test_loss_alert(self):
        acc = dict(load("account_sample.json"), gross_margin=0.2)
        a = analyze(load("insights_current.json"), None, acc, load_rules())
        self.assertTrue(any("pérdidas" in x["text"] for x in a["alerts"]))

    def test_fuzz_random_accounts_never_crash(self):
        rnd = random.Random(3)
        for _ in range(400):
            rows = []
            for i in range(rnd.randint(1, 8)):
                r = {"ad_id": str(i), "ad_name": rnd.choice(["VID_DOLOR_H1", "IMG_X", "", "CAR_OFERTA"]),
                     "spend": rnd.choice(["0", "", str(rnd.uniform(0, 5000))]),
                     "impressions": rnd.choice(["0", str(rnd.randint(0, 10 ** 6))]),
                     "reach": rnd.choice(["0", "", str(rnd.randint(0, 10 ** 5))]),
                     "inline_link_clicks": str(rnd.randint(0, 5000)),
                     "actions": [{"action_type": t, "value": str(rnd.randint(0, 300))}
                                 for t in rnd.sample(["omni_purchase", "landing_page_view", "omni_add_to_cart",
                                                      "video_view", "omni_initiated_checkout"], rnd.randint(0, 5))],
                     "action_values": [{"action_type": "omni_purchase", "value": str(rnd.uniform(0, 9000))}],
                     "date_start": rnd.choice(["", "2026-11-01"]), "date_stop": rnd.choice(["", "2026-11-07"]),
                     "publisher_platform": rnd.choice(["facebook", "instagram", None])}
                rows.append(r)
            acc = {"kpi": rnd.choice([{}, {"type": "CPA", "target_cpa": rnd.uniform(1, 80)},
                                      {"type": "ROAS", "target_roas": rnd.uniform(0.5, 6)}]),
                   "gross_margin": rnd.choice([None, 0.3, 0.7]),
                   "conversion_event": rnd.choice(["purchase", "lead"])}
            daily = [{"date_start": f"2026-11-0{d}", "spend": str(rnd.uniform(0, 300)),
                      "actions": [{"action_type": "omni_purchase", "value": str(rnd.randint(0, 9))}]} for d in range(1, 8)]
            a = analyze(rows, rows if rnd.random() < .5 else None, acc, load_rules(), daily, rows)
            json.dumps(a, default=str, allow_nan=False)
            self.assertFalse(any(isinstance(v, float) and math.isnan(v) for v in (a["advanced"]["economics"].get("poas") or 0,)))


if __name__ == "__main__":
    unittest.main()

"""Metodología de oferta (Hormozi), campañas de leads con formulario, calidad de leads (CRM) y autopiloto."""
import datetime as dt
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from common import ROOT
from fake_graph import FakeGraph
from meta_ads import autopilot
from meta_ads.advanced import lead_quality
from meta_ads.analysis import analyze
from meta_ads.api_client import MetaAdsClient
from meta_ads.creator import create_from_spec
from meta_ads.csv_import import load_crm_any
from meta_ads.hormozi import ad_copy, creatives_for, hooks, offer_audit, value_equation
from meta_ads.planner import plan
from meta_ads.rules import load_rules
from meta_ads.validation import validate_spec

OFFER = json.loads((ROOT / "templates" / "oferta-hormozi.json").read_text())
FULL_OFFER = dict(OFFER, proof="+120 clínicas ya lo usan", guarantee="Si no llegan 30 citas en 30 días, trabajamos gratis",
                  bonuses=["Guiones de WhatsApp"], scarcity="Solo 5 clínicas nuevas por mes")
TODAY = dt.date(2026, 11, 29)


class HormoziTests(unittest.TestCase):
    def test_value_equation(self):
        hi = value_equation({"dream_outcome_score": 9, "likelihood_score": 9, "time_delay_score": 2, "effort_score": 2})
        lo = value_equation({"dream_outcome_score": 3, "likelihood_score": 2, "time_delay_score": 9, "effort_score": 9})
        self.assertGreater(hi["value_index"], 80)
        self.assertLess(lo["value_index"], 25)
        self.assertAlmostEqual(value_equation({"dream_outcome_score": 5, "likelihood_score": 5, "time_delay_score": 5,
                                               "effort_score": 5})["value_index"], 50)
        self.assertEqual(lo["weakest_lever"], "likelihood")
        self.assertEqual(value_equation({})["value_index"], value_equation({"likelihood_score": "x"})["value_index"])

    def test_audit(self):
        a = offer_audit(OFFER)
        self.assertIn("Garantía que revierte el riesgo", a["missing"])
        self.assertEqual(offer_audit(FULL_OFFER)["grand_slam_score"], 100)
        self.assertEqual(len(a["lead_magnets"]), 3)
        self.assertTrue(all(len(n) < 120 for n in a["names"]))

    def test_never_invents_proof_guarantee_or_gifts(self):
        hs = " ".join(h["hook"] for h in hooks({"dream_outcome": "Vender más"}, 50))
        for forbidden in ("no pagas", "Gratis", "clientes", "garant"):
            self.assertNotIn(forbidden.lower(), hs.lower())
        copy = ad_copy({"dream_outcome": "Vender más"}, "Hook", "DESEO", lead_ad=True)
        self.assertNotIn("garant", copy["primary_text"].lower())

    def test_copies_fit_meta_limits_and_pass_policy(self):
        crs = creatives_for(FULL_OFFER, ["DOLOR", "DESEO", "PRUEBA_SOCIAL", "OBJECION"], 4, "https://x.com",
                            "123456789", "SIGN_UP")
        self.assertEqual(len(crs), 16)
        self.assertEqual(len({c["hook"] for c in crs}), 16)           # hooks distintos (hook-tests reales)
        for c in crs:
            self.assertLessEqual(len(c["headline"]), 40)
            self.assertLessEqual(len(c["primary_text"].split("\n")[0]), 125)
            self.assertLessEqual(len(c["description"]), 30)
            self.assertNotIn("(V", c["hook"])
            self.assertNotRegex(c["primary_text"], r"que quieren [^.]*\btu\b")   # tercera persona coherente

    def test_spec_with_generated_copies_has_no_policy_risks(self):
        p = plan({"business_type": "leads", "target_cpa": 12, "daily_budget": 90, "product": "Clinicas",
                  "link": "https://agencia.com", "page_id": "1234567", "account_id": "act_1",
                  "lead_gen_form_id": "987654321", "offer": FULL_OFFER}, TODAY)
        rep = validate_spec(p["specs"][0])
        self.assertEqual(rep.errors, [])
        self.assertEqual(rep.policy, [])
        self.assertEqual(p["offer_audit"]["grand_slam_score"], 100)


class LeadCampaignTests(unittest.TestCase):
    BRIEF = {"business_type": "leads", "target_cpa": 12, "daily_budget": 90, "product": "Clinicas",
             "link": "https://agencia.com", "page_id": "1234567", "account_id": "act_1", "offer": FULL_OFFER}

    def test_instant_form_structure(self):
        p = plan(dict(self.BRIEF, lead_gen_form_id="987654321"), TODAY)
        s = p["specs"][0]
        a = s["adsets"][0]
        self.assertEqual((a["optimization_goal"], a["destination_type"], a["promoted_object"]),
                         ("LEAD_GENERATION", "ON_AD", {"page_id": "1234567"}))
        self.assertEqual(p["economics"]["optimization_event"], "LEAD")
        self.assertTrue(all(c["lead_gen_form_id"] == "987654321" for c in s["creatives"]))
        self.assertEqual(plan(dict(self.BRIEF, lead_gen_form_id="9876543", crm_connected=True), TODAY)["specs"][0]
                         ["adsets"][0]["optimization_goal"], "QUALITY_LEAD")

    def test_missing_form_or_page_blocks(self):
        s = plan(self.BRIEF, TODAY)["specs"][0]
        self.assertTrue(any("lead_gen_form_id" in e for e in validate_spec(s).errors))
        s2 = plan(dict(self.BRIEF, lead_gen_form_id="987654321", page_id=""), TODAY)["specs"][0]
        self.assertTrue(any("page_id" in e for e in validate_spec(s2).errors))

    def test_website_mode_uses_pixel(self):
        s = plan(dict(self.BRIEF, lead_mode="website", pixel_id="111"), TODAY)["specs"][0]
        self.assertEqual(s["adsets"][0]["optimization_goal"], "OFFSITE_CONVERSIONS")
        self.assertEqual(s["adsets"][0]["promoted_object"]["custom_event_type"], "LEAD")

    def test_payloads_sent_to_meta(self):
        s = plan(dict(self.BRIEF, lead_gen_form_id="987654321"), TODAY)["specs"][0]
        for c in s["creatives"]:
            c["video_id"] = "v1"
        with FakeGraph() as g:
            cl = MetaAdsClient(access_token="TEST_TOKEN", base_url=g.url, sleep=lambda x: None, api_version="v24.0",
                               dry_run=False)
            res = create_from_spec(s, None, cl)
            self.assertIsNone(res["error"])
            adset = next(p for p in g.posts if p["path"].endswith("adsets"))["params"]
            self.assertEqual(adset["destination_type"], "ON_AD")
            self.assertEqual(adset["optimization_goal"], "LEAD_GENERATION")
            cr = json.loads(next(p for p in g.posts if p["path"].endswith("adcreatives"))["params"]["object_story_spec"])
            self.assertEqual(cr["video_data"]["call_to_action"]["value"]["lead_gen_form_id"], "987654321")


class CrmTests(unittest.TestCase):
    def test_crm_csv_es_en_and_json(self):
        es = load_crm_any("Anuncio;Cualificados;Ventas;Ingresos\nAD_A;12;3;1.500,50\nAD_B;1;0;0\n")
        self.assertEqual(es[0], {"ad_id": "", "ad_name": "AD_A", "qualified": 12, "sales": 3, "revenue": 1500.5})
        en = load_crm_any("utm_content,qualified leads,deals won,revenue\nAD_A,4,1,900\n")
        self.assertEqual(en[0]["qualified"], 4)
        self.assertEqual(load_crm_any('[{"ad_id": "1", "qualified": 2}]')[0]["sales"], 0)
        for bad in ("", "x,y\n1,2", "[1]"):
            with self.assertRaises(ValueError):
                load_crm_any(bad)

    def test_lead_quality_flags_cheap_bad_leads(self):
        items = [{"id": "1", "name": "AD_A", "conversions": 40, "spend": 400},
                 {"id": "2", "name": "AD_B", "conversions": 60, "spend": 300},
                 {"id": "3", "name": "AD_C", "conversions": 5, "spend": 100}]
        crm = [{"ad_id": "", "ad_name": "ad_a", "qualified": 20, "sales": 4, "revenue": 4000},
               {"ad_id": "2", "ad_name": "", "qualified": 6, "sales": 0, "revenue": 0}]
        q = lead_quality(items, crm, 10)
        self.assertEqual(q["matched_ads"], 2)
        self.assertAlmostEqual(q["cpql"], 800 / 26)
        self.assertEqual([f["name"] for f in q["flags"]], ["AD_B"])     # CPL barato (5 €) pero 10 % de calidad
        self.assertEqual(q["rows"][0]["name"], "AD_A")                  # ordenado por coste por lead cualificado
        self.assertIsNone(lead_quality(items, None, 10))


def lead_rows(since="2026-11-22", until="2026-11-28"):
    def r(i, adset, spend, leads, impr=20000, clicks=300, status="ACTIVE", name=None):
        return {"ad_id": f"a{i}", "ad_name": name or f"VID_DOLOR_H{i}", "adset_id": adset,
                "adset_name": f"TEST_{adset}" if adset == "s0" else "SCALE_ES_BROAD",
                "campaign_id": "c1", "campaign_name": "LEADS_TEST_ES_X_20261101", "spend": str(spend),
                "impressions": str(impr), "reach": str(impr // 2), "inline_link_clicks": str(clicks),
                "actions": [{"action_type": "lead", "value": str(leads)}], "effective_status": status,
                "date_start": since, "date_stop": until}
    return [r(0, "s0", 300, 40, name="VID_DESEO_H1"),     # ganador: CPL 7,5
            r(1, "s0", 60, 0),                            # perdedor: 5× CPA sin leads
            r(2, "s0", 70, 6, clicks=60),                 # ITERAR: CPA 11,7 en objetivo pero CTR 0,3 % (hook débil)
            r(3, "s1", 70, 0)]                            # perdedor, pero único anuncio de su ad set


ACC = {"ad_account_id": "act_1", "currency": "EUR", "conversion_event": "lead",
       "kpi": {"type": "CPA", "target_cpa": 12}, "offer": FULL_OFFER,
       "autopilot": {"enabled": True, "auto_pause": True, "auto_create_iterations": True}}


def analysis(rows=None, prev=None, acc=None):
    return analyze(rows or lead_rows(), prev, acc or ACC, load_rules())


class AutopilotPlanTests(unittest.TestCase):
    def by(self, plan, typ):
        return {(a.get("ad_name") or a.get("source_ad_name")): a for a in plan["actions"] if a["type"] == typ}

    def test_enabled_pauses_with_safeguards(self):
        p = autopilot.plan_actions(analysis(), ACC, TODAY)
        self.assertEqual(p["gates"], [])
        pauses = self.by(p, "PAUSE")
        self.assertEqual(pauses["VID_DOLOR_H1"]["mode"], "AUTO")
        self.assertEqual(pauses["VID_DOLOR_H3"]["mode"], "PROPUESTA")           # último activo del ad set s1
        self.assertIn("último anuncio", pauses["VID_DOLOR_H3"]["why"])
        scale = self.by(p, "SCALE")
        self.assertTrue(scale and all(a["mode"] == "PROPUESTA" for a in scale.values()))   # escalar nunca es auto
        its = self.by(p, "ITERATE")
        self.assertEqual(its["VID_DOLOR_H2"]["mode"], "AUTO")
        self.assertEqual(its["VID_DESEO_H1"]["mode"], "AUTO")                   # ganador → probar hooks nuevos
        self.assertTrue(all(v["primary_text"] for v in its["VID_DOLOR_H2"]["variants"]))
        self.assertEqual([m["step"] for m in p["more_better_new"]], ["MORE", "BETTER", "NEW"])

    def test_disabled_or_switches_off_only_propose(self):
        for cfg in ({"enabled": False}, {"enabled": True, "auto_pause": False, "auto_create_iterations": False},
                    {"enabled": True, "auto_pause": True, "max_pauses_per_run": 0, "max_iterations_per_run": 0}):
            acc = dict(ACC, autopilot=cfg)
            p = autopilot.plan_actions(analysis(acc=acc), acc, TODAY)
            self.assertFalse([a for a in p["actions"] if a["mode"] == "AUTO"], cfg)

    def test_losing_test_concept_can_be_switched_off(self):
        rows = lead_rows()
        rows[3]["adset_name"] = "TEST_ES_CONCEPTO_X"
        p = autopilot.plan_actions(analysis(rows), ACC, TODAY)
        self.assertEqual(self.by(p, "PAUSE")["VID_DOLOR_H3"]["mode"], "AUTO")
        acc = dict(ACC, autopilot=dict(ACC["autopilot"], pause_losing_test_adsets=False))
        p = autopilot.plan_actions(analysis(rows, acc=acc), acc, TODAY)
        self.assertEqual(self.by(p, "PAUSE")["VID_DOLOR_H3"]["mode"], "PROPUESTA")

    def test_protected_and_already_paused(self):
        acc = dict(ACC, autopilot=dict(ACC["autopilot"], protect=["dolor_h1"]))
        p = autopilot.plan_actions(analysis(acc=acc), acc, TODAY)
        self.assertEqual(self.by(p, "PAUSE")["VID_DOLOR_H1"]["mode"], "PROPUESTA")
        rows = lead_rows()
        rows[1]["effective_status"] = "PAUSED"
        p = autopilot.plan_actions(analysis(rows), ACC, TODAY)
        self.assertEqual(self.by(p, "PAUSE")["VID_DOLOR_H1"]["mode"], "OMITIDA")

    def test_gates_stale_data_and_broken_tracking(self):
        p = autopilot.plan_actions(analysis(), ACC, TODAY + dt.timedelta(days=10))
        self.assertTrue(p["gates"] and "antigüedad" in p["gates"][0])
        self.assertFalse([a for a in p["actions"] if a["mode"] == "AUTO"])
        prev = lead_rows("2026-11-15", "2026-11-21")
        cur = lead_rows()
        for r in cur:
            r["actions"] = []
        p = autopilot.plan_actions(analysis(cur, prev), ACC, TODAY)
        self.assertTrue(any("tracking" in g for g in p["gates"]))
        self.assertFalse([a for a in p["actions"] if a["mode"] == "AUTO"])

    def test_no_offer_means_no_auto_iterations(self):
        acc = {k: v for k, v in ACC.items() if k != "offer"}
        p = autopilot.plan_actions(analysis(acc=acc), acc, TODAY)
        self.assertTrue(all(a["mode"] == "PROPUESTA" for a in p["actions"] if a["type"] == "ITERATE"))


class AutopilotExecutionTests(unittest.TestCase):
    def test_execute_against_meta(self):
        with FakeGraph() as g, tempfile.TemporaryDirectory() as d:
            cl = MetaAdsClient(access_token="TEST_TOKEN", base_url=g.url, sleep=lambda x: None, api_version="v24.0",
                               dry_run=False)
            plan = autopilot.run(analysis(), ACC, cl, d, TODAY)
            self.assertTrue(plan["executed"])
            paused = [p for p in g.posts if re.search(r"/a\d+$", p["path"])]
            self.assertEqual([p["path"].split("/")[-1] for p in paused], ["a1"])
            self.assertEqual(paused[0]["params"], {"status": "PAUSED"})
            creatives = [json.loads(p["params"]["object_story_spec"]) for p in g.posts if p["path"].endswith("adcreatives")]
            self.assertEqual(len(creatives), 4)                                    # 2 anuncios × 2 variantes
            self.assertTrue(all(c["video_data"]["video_id"].startswith("v") and c["video_data"]["message"] != "viejo"
                                for c in creatives))                               # mismo asset, copy nuevo
            self.assertEqual(creatives[0]["video_data"]["call_to_action"]["value"]["lead_gen_form_id"], "555")
            ads = [p["params"] for p in g.posts if p["path"].endswith("/ads")]
            self.assertTrue(ads and all(a["status"] == "PAUSED" for a in ads))
            for p in g.posts:                                                       # nunca activa ni toca presupuestos
                self.assertNotIn("ACTIVE", json.dumps(p["params"]))
                self.assertFalse({"daily_budget", "lifetime_budget", "bid_amount"} & set(p["params"]))
            files = plan["files"]
            self.assertTrue(Path(files["md"]).exists())
            pending = json.loads(Path(files["pending"]).read_text())
            self.assertTrue(any(a["type"] == "SCALE" for a in pending))

    def test_simulation_sends_nothing(self):
        with FakeGraph() as g:
            cl = MetaAdsClient(access_token="TEST_TOKEN", base_url=g.url, sleep=lambda x: None, api_version="v24.0",
                               dry_run=True)
            plan = autopilot.run(analysis(), ACC, cl, None, TODAY)
            self.assertFalse(plan["executed"])
            self.assertEqual(g.posts, [])
            self.assertEqual(g.gets, [])
            self.assertTrue(all("SIMULADO" in a["result"] for a in plan["actions"] if a["mode"] == "AUTO"))


class CliTests(unittest.TestCase):
    def test_offer_and_autopilot_cli(self):
        cli = [sys.executable, str(ROOT / "scripts" / "metaads.py")]
        r = subprocess.run([*cli, "offer", str(ROOT / "templates" / "oferta-hormozi.json")], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("grand_slam_score", r.stdout)
        with tempfile.TemporaryDirectory() as d:
            acc = Path(d) / "acc.json"
            acc.write_text(json.dumps(ACC), encoding="utf-8")
            cur = Path(d) / "cur.json"
            cur.write_text(json.dumps(lead_rows(until=dt.date.today().isoformat())), encoding="utf-8")
            r = subprocess.run([*cli, "autopilot", "--account", str(acc), "--input", str(cur), "--out", d],
                               capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", "META_ACCESS_TOKEN": ""})
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("SIMULACIÓN", r.stdout)
            self.assertIn("| PAUSE | AUTO |", r.stdout)
            self.assertTrue(list(Path(d).glob("autopilot_*.md")))


if __name__ == "__main__":
    unittest.main()

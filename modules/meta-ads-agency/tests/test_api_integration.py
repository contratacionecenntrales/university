"""Integración real por HTTP contra un servidor que imita la Graph API (paginación, rate limit, errores)."""
import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path

from common import spec_with_assets
from fake_graph import FakeGraph
from meta_ads.api_client import MetaAdsClient, MetaAPIError, SpendSafetyError
from meta_ads.creator import create_from_spec, to_minor
from meta_ads.fetcher import fetch, resolve_period
from meta_ads.reporting import build_report


def client(fake, dry=False, token="TEST_TOKEN"):
    return MetaAdsClient(access_token=token, dry_run=dry, base_url=fake.url, sleep=lambda s: None, api_version="v24.0")


class ClientTests(unittest.TestCase):
    def test_pagination_and_rate_limit_retry(self):
        with FakeGraph() as g:
            g.rate_limit_first = 2
            rows = client(g).insights("act_1", "2026-11-01", "2026-11-07")
            self.assertEqual(len(rows), 5)          # 2 páginas
            self.assertTrue(all(r["level"] == "ad" for r in rows))

    def test_bad_token_error_is_clear_and_redacted(self):
        with FakeGraph() as g:
            with self.assertRaises(MetaAPIError) as cm:
                client(g, token="WRONG_SECRET").me_adaccounts()
            self.assertEqual(cm.exception.code, 190)
            self.assertNotIn("WRONG_SECRET", str(cm.exception))

    def test_breakdowns_param_validated(self):
        c = MetaAdsClient(access_token="x", dry_run=True)
        with self.assertRaises(MetaAPIError):
            c.insights("act_1", "2026-01-01", "2026-01-02", breakdowns="age;DROP")

    def test_invalid_inputs(self):
        with self.assertRaises(MetaAPIError):
            MetaAdsClient(access_token="x", api_version="24")
        with self.assertRaises(MetaAPIError):
            MetaAdsClient(access_token="", dry_run=False)
        c = MetaAdsClient(access_token="x", dry_run=True)
        with self.assertRaises(MetaAPIError):
            c.insights("123", "2026-01-01", "2026-01-02")

    def test_safety(self):
        c = MetaAdsClient(access_token="x", dry_run=True)
        for fn in (c.create_campaign, c.create_adset, c.create_ad):
            with self.assertRaises(SpendSafetyError):
                fn("act_1", {"name": "x", "status": "ACTIVE"})
        with self.assertRaises(SpendSafetyError):
            c.create_ad("act_1", {"name": "x", "status": "PAUSED", "configured_status": "ACTIVE"})
        c.create_adset("act_1", {"name": "x"})
        self.assertEqual(c.log[-1]["params"]["status"], "PAUSED")
        for forbidden in ("activate", "set_status", "update_budget", "resume"):
            self.assertFalse(hasattr(c, forbidden))

    def test_dry_run_sends_nothing(self):
        with FakeGraph() as g:
            s = create_from_spec(spec_with_assets(), None, client(g, dry=True))
            self.assertEqual(g.posts, [])
            self.assertEqual(s["mode"], "DRY_RUN")
            self.assertEqual(len(s["requests"]), 1 + 3 + 4 + 6)


class FetchTests(unittest.TestCase):
    def test_resolve_period(self):
        self.assertEqual(resolve_period(7, None, None, dt.date(2026, 11, 29)), (dt.date(2026, 11, 22), dt.date(2026, 11, 28)))
        for args in ((0, None, None), (None, "2026-11-10", "2026-11-01"), (None, None, None), (None, "x", "y")):
            with self.assertRaises(ValueError):
                resolve_period(*args)

    def test_fetch_and_report_end_to_end(self):
        with FakeGraph() as g, tempfile.TemporaryDirectory() as d:
            paths = fetch(client(g), "act_1", dt.date(2026, 11, 22), dt.date(2026, 11, 28), compare=True, daily=True,
                          with_status=True, out_dir=Path(d), breakdowns=True)
            self.assertEqual(set(paths), {"current", "previous", "daily", "breakdown"})
            self.assertTrue(any("breakdowns=publisher_platform%2Cplatform_position" in u for u in g.gets))
            self.assertTrue(any("breakdowns=age%2Cgender" in u for u in g.gets))
            cur = json.loads(Path(paths["current"]).read_text())
            self.assertTrue(all(r["effective_status"] == "ACTIVE" for r in cur))
            prev_get = [u for u in g.gets if "2026-11-15" in u and "2026-11-21" in u]
            self.assertTrue(prev_get, "el periodo anterior debe ser los 7 días previos")
            res = build_report(cur, json.loads(Path(paths["previous"]).read_text()),
                               {"currency": "EUR", "kpi": {"type": "CPA", "target_cpa": 60}}, d,
                               json.loads(Path(paths["daily"]).read_text()),
                               breakdown=json.loads(Path(paths["breakdown"]).read_text()))
            self.assertTrue(Path(res["paths"]["html"]).exists())
            dims = {b["dimension"] for b in res["analysis"]["advanced"]["breakdowns"]}
            self.assertEqual(dims, {"publisher_platform", "platform_position", "age", "gender"})
            self.assertEqual(len(res["analysis"]["daily"]), 7)


class CreateTests(unittest.TestCase):
    def test_create_everything_paused_with_minor_units(self):
        with FakeGraph() as g:
            spec = spec_with_assets()
            s = create_from_spec(spec, None, client(g))
            self.assertIsNone(s["error"])
            paths = [p["path"].split("/")[-1] for p in g.posts]
            self.assertEqual(paths, ["campaigns"] + ["adsets"] * 3 + ["adcreatives"] * 4 + ["ads"] * 6)
            for p in g.posts:
                if p["path"].endswith(("campaigns", "adsets", "ads")):
                    self.assertEqual(p["params"]["status"], "PAUSED", p)
            adset = next(p for p in g.posts if p["path"].endswith("adsets"))
            self.assertEqual(adset["params"]["daily_budget"], "4000")      # 40 € → 4000 céntimos
            self.assertEqual(json.loads(adset["params"]["targeting"])["geo_locations"]["countries"], ["ES"])
            camp = g.posts[0]["params"]
            self.assertEqual(camp["is_adset_budget_sharing_enabled"], "false")
            self.assertTrue(all(v["ok"] for v in s["verification"]))
            self.assertEqual(len(s["verification"]), 1 + 3 + 6)
            ad = next(p for p in g.posts if p["path"].endswith("/ads"))
            self.assertIn("creative_id", json.loads(ad["params"]["creative"]))

    def test_partial_failure_reports_what_exists(self):
        with FakeGraph() as g:
            g.fail_on_post = 3                         # falla el 2º ad set
            s = create_from_spec(spec_with_assets(), None, client(g))
            self.assertIn("El ad set no es válido", s["error"])
            self.assertEqual([o["kind"] for o in s["created_objects"]], ["campaign", "adset"])
            self.assertTrue(all(v["ok"] for v in s["verification"]))

    def test_verification_detects_non_paused(self):
        with FakeGraph() as g:
            g.override_status = "ACTIVE"
            s = create_from_spec(spec_with_assets(), None, client(g))
            self.assertTrue(s["verification"] and not any(v["ok"] for v in s["verification"]))

    def test_blocked_spec_sends_nothing(self):
        with FakeGraph() as g:
            spec = spec_with_assets()
            spec["ads"][0]["status"] = "ACTIVE"
            s = create_from_spec(spec, None, client(g))
            self.assertEqual(s["error"], "BLOQUEADO por auditoría")
            self.assertEqual(g.posts, [])

    def test_currency_minor_units(self):
        self.assertEqual(to_minor(40, "EUR"), 4000)
        self.assertEqual(to_minor(19.99, "USD"), 1999)
        self.assertEqual(to_minor(5000, "CLP"), 5000)
        self.assertEqual(to_minor(0.1 + 0.2, "EUR"), 30)


if __name__ == "__main__":
    unittest.main()

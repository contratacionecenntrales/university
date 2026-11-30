import unittest

from common import ROOT  # configura sys.path

__all__ = ["ROOT"]
from meta_ads.metrics import Row, aggregate, normalize, pct_change, totals


class NormalizeTests(unittest.TestCase):
    def test_api_row_no_double_count_and_all_metrics(self):
        r = normalize({"ad_id": "1", "ad_name": "A", "spend": "100", "impressions": "10000", "reach": "5000",
                       "inline_link_clicks": "150",
                       "actions": [{"action_type": "omni_purchase", "value": "5"},
                                   {"action_type": "purchase", "value": "5"},
                                   {"action_type": "offsite_conversion.fb_pixel_purchase", "value": "5"},
                                   {"action_type": "video_view", "value": "3000"}],
                       "action_values": [{"action_type": "omni_purchase", "value": "400"}],
                       "video_thruplay_watched_actions": [{"action_type": "video_view", "value": "600"}]})
        self.assertEqual(r.conversions, 5)
        self.assertAlmostEqual(r.cpa, 20)
        self.assertAlmostEqual(r.roas, 4)
        self.assertAlmostEqual(r.aov, 80)
        self.assertAlmostEqual(r.cpm, 10)
        self.assertAlmostEqual(r.ctr_link, 1.5)
        self.assertAlmostEqual(r.cpc_link, 100 / 150)
        self.assertAlmostEqual(r.cvr, 5 / 150 * 100)
        self.assertAlmostEqual(r.frequency, 2)
        self.assertAlmostEqual(r.hook_rate, 30)
        self.assertAlmostEqual(r.hold_rate, 20)

    def test_lead_event_aliases(self):
        r = normalize({"ad_id": "1", "spend": "50", "actions": [{"action_type": "onsite_conversion.lead_grouped", "value": "4"}]}, "lead")
        self.assertEqual(r.conversions, 4)

    def test_custom_event(self):
        r = normalize({"ad_id": "1", "actions": [{"action_type": "offsite_conversion.custom.123", "value": "7"}]},
                      "offsite_conversion.custom.123")
        self.assertEqual(r.conversions, 7)

    def test_zero_conversions_present_beats_flat_fallback(self):
        r = normalize({"ad_id": "1", "actions": [{"action_type": "omni_purchase", "value": "0"}], "conversions": 9})
        self.assertEqual(r.conversions, 0)

    def test_purchase_roas_fallback(self):
        r = normalize({"ad_id": "1", "spend": "100", "actions": [{"action_type": "omni_purchase", "value": "2"}],
                       "purchase_roas": [{"action_type": "omni_purchase", "value": "3.5"}]})
        self.assertAlmostEqual(r.conversion_value, 350)

    def test_empty_and_garbage_values(self):
        r = normalize({"ad_id": "1", "spend": "", "impressions": None, "reach": "abc"})
        self.assertEqual((r.spend, r.impressions, r.reach), (0, 0, 0))
        self.assertIsNone(r.cpa)
        self.assertIsNone(r.roas)
        self.assertEqual(r.cpm, 0)

    def test_reach_from_frequency(self):
        r = normalize({"ad_id": "1", "impressions": "9000", "frequency": "3"})
        self.assertAlmostEqual(r.reach, 3000)

    def test_level_detection(self):
        self.assertEqual(normalize({"campaign_id": "c", "spend": "1"}).level, "campaign")
        self.assertEqual(normalize({"adset_id": "s", "campaign_id": "c"}).level, "adset")
        self.assertEqual(normalize({"spend": "1"}).level, "account")
        self.assertEqual(normalize({"ad_name": "X"}).id, "X")   # CSV sin IDs: usa el nombre

    def test_invalid_row_type(self):
        with self.assertRaises(ValueError):
            normalize(["no", "dict"])  # type: ignore[arg-type]


class AggregateTests(unittest.TestCase):
    def test_daily_rows_mark_reach_approx(self):
        rows = [normalize({"ad_id": "1", "date_start": f"2026-11-0{d}", "impressions": "1000", "reach": "800",
                           "spend": "10"}) for d in range(1, 8)]
        a = aggregate(rows)[0]
        self.assertTrue(a.reach_approx)
        self.assertEqual(a.days, 7)
        self.assertEqual(a.spend, 70)

    def test_period_rows_not_approx(self):
        a = aggregate([normalize({"ad_id": "1", "date_start": "2026-11-01", "date_stop": "2026-11-07",
                                  "impressions": "7000", "reach": "2000"})])[0]
        self.assertFalse(a.reach_approx)
        self.assertAlmostEqual(a.frequency, 3.5)

    def test_totals_and_pct_change(self):
        t = totals([Row(spend=10, conversions=1), Row(spend=30, conversions=1)])
        self.assertEqual(t.cpa, 20)
        self.assertEqual(pct_change(150, 100), 50)
        self.assertIsNone(pct_change(1, 0))
        self.assertIsNone(pct_change(None, 3))
        self.assertEqual(pct_change(-50, -100), 50)


if __name__ == "__main__":
    unittest.main()

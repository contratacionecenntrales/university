import copy
import random
import unittest

from common import EXAMPLE_SPEC
from meta_ads.validation import validate_spec


def mutate(**changes):
    s = copy.deepcopy(EXAMPLE_SPEC)
    for path, value in changes.items():
        obj = s
        keys = path.split("__")
        for k in keys[:-1]:
            obj = obj[int(k)] if k.isdigit() else obj[k]
        last = keys[-1]
        obj[int(last) if last.isdigit() else last] = value
    return s


class ValidationTests(unittest.TestCase):
    def assertError(self, spec, needle, account=None):
        errs = validate_spec(spec, account).errors
        self.assertTrue(any(needle in e for e in errs), f"'{needle}' no está en {errs}")

    def test_example_spec_passes(self):
        rep = validate_spec(EXAMPLE_SPEC)
        self.assertEqual(rep.errors, [])
        self.assertTrue(rep.as_dict()["all_paused"])

    def test_paused_enforced_everywhere(self):
        for path in ("campaign__status", "adsets__0__status", "ads__3__status"):
            rep = validate_spec(mutate(**{path: "ACTIVE"}))
            self.assertEqual(rep.verdict, "BLOQUEADO", path)
            self.assertFalse(rep.as_dict()["all_paused"])

    def test_budget_limits(self):
        self.assertError(mutate(adsets__0__daily_budget=500), "aprobado")
        self.assertError(EXAMPLE_SPEC, "tope de cuenta", {"budget": {"max_daily_account": 50}})
        self.assertError(EXAMPLE_SPEC, "tope por ad set", {"budget": {"max_daily_per_adset": 10}})
        self.assertError(mutate(meta__approved_budget_daily=0), "approved_budget_daily")
        self.assertError(mutate(adsets__0__daily_budget="40"), "número > 0")
        self.assertError(mutate(adsets__0__daily_budget=-5), "número > 0")

    def test_cbo_conflicts(self):
        s = mutate(campaign__daily_budget=100)
        self.assertError(s, "usa CBO")
        s = copy.deepcopy(EXAMPLE_SPEC)
        del s["adsets"][0]["daily_budget"]
        self.assertError(s, "sin presupuesto")
        self.assertError(mutate(campaign__lifetime_budget=500), "end_time")

    def test_account_mismatch(self):
        self.assertError(EXAMPLE_SPEC, "≠ cuenta configurada", {"ad_account_id": "act_999"})
        self.assertError(EXAMPLE_SPEC, "Moneda", {"currency": "USD"})

    def test_strategy_coherence(self):
        self.assertError(mutate(adsets__0__optimization_goal="THRUPLAY"), "incompatible")
        self.assertError(mutate(adsets__0__promoted_object={}), "promoted_object")
        self.assertError(mutate(campaign__objective="CONVERSIONS"), "no válido")

    def test_references_and_duplicates(self):
        self.assertError(mutate(ads__0__creative_key="nope"), "creative_key inexistente")
        self.assertError(mutate(ads__0__adset_key="nope"), "adset_key inexistente")
        self.assertError(mutate(adsets__1__key="as_dolor"), "duplicado")
        self.assertError(mutate(ads__1__name="AD_DOLOR_H1"), "duplicado")

    def test_creative_checks(self):
        self.assertError(mutate(creatives__0__link="http://inseguro.com"), "https")
        self.assertError(mutate(creatives__0__cta="BUY_IT"), "CTA")
        self.assertError(mutate(creatives__0__primary_text="PENDIENTE"), "pendiente")
        self.assertError(mutate(creatives__0__headline=""), "obligatorios")
        w = validate_spec(mutate(creatives__0__headline="x" * 50)).warnings
        self.assertTrue(any("headline > 40" in x for x in w))

    def test_targeting_and_dates(self):
        self.assertError(mutate(adsets__0__targeting__age_min=70), "rango de edad")
        self.assertError(mutate(adsets__0__end_time="2020-01-01T00:00:00"), "pasado")
        self.assertError(mutate(adsets__0__start_time="mañana"), "ISO-8601")
        s = mutate(campaign__special_ad_categories=["HOUSING"])
        s["adsets"][0]["targeting"]["genders"] = [1]
        self.assertError(s, "categoría especial")

    def test_policy_flags(self):
        s = mutate(creatives__0__primary_text="¿Sufres de dolor de espalda? Resultados garantizados. Pierde 10 kg.")
        pol = validate_spec(s).policy
        self.assertGreaterEqual(len(pol), 3)

    def test_url_tag_macros_are_not_placeholders(self):
        self.assertEqual(validate_spec(EXAMPLE_SPEC).errors, [])

    def test_fuzz_never_crashes(self):
        rnd = random.Random(1)
        junk = [None, 1, -1, 0.5, "", "x", [], {}, [1, "a"], {"a": 1}, True, "ACTIVE", {"status": "ACTIVE"}]
        keys = ["meta", "account_id", "campaign", "adsets", "creatives", "ads", "kpi", "page_id"]
        for _ in range(1500):
            s = copy.deepcopy(EXAMPLE_SPEC)
            for _ in range(rnd.randint(1, 4)):
                if rnd.random() < 0.5:
                    s[rnd.choice(keys)] = rnd.choice(junk)
                else:
                    coll = rnd.choice(["adsets", "creatives", "ads"])
                    if isinstance(s.get(coll), list) and s[coll]:
                        item = rnd.choice(s[coll])
                        if isinstance(item, dict) and item:
                            item[rnd.choice(list(item))] = rnd.choice(junk)
            validate_spec(s, rnd.choice([None, {}, {"budget": "x"}, {"kpi": 3}]))
        validate_spec([])  # type: ignore[arg-type]
        validate_spec("x")  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()

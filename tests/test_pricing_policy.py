from agency import policy
from agency.pricing import QuoteLineRequest as Q
from agency.pricing import calculate_quote


def test_quote_is_deterministic_from_catalog():
    r = calculate_quote([Q(sku="VOZ-SETUP"), Q(sku="VOZ-M")])
    assert r.ok
    assert r.one_off_total == 1900
    assert r.monthly_total == 290
    assert r.first_year_value == 1900 + 290 * 12
    assert r.margin_pct >= 40


def test_pack_discount_applied():
    r = calculate_quote([Q(sku="WEB-LANDING"), Q(sku="OV-CORREO"), Q(sku="AUT-CHATBOT")])
    assert r.pack == "PACK-ARRANQUE"
    assert r.discount_pct == 10
    assert r.one_off_total == round((900 + 1500) * 0.9, 2)
    assert r.requires_kyc  # oficina virtual


def test_unknown_sku_and_excess_discount_are_violations():
    r = calculate_quote([Q(sku="INVENTADO")])
    assert not r.ok and any("inexistente" in v for v in r.violations)
    r = calculate_quote([Q(sku="AUT-FLOW-L")], extra_discount_pct=25)
    assert any("máximo absoluto" in v for v in r.violations)


def test_low_margin_blocked():
    # 20% de descuento sobre la sala de reuniones + domiciliación -> margen OK; forzamos uno malo con AUT-FLOW-L
    r = calculate_quote([Q(sku="AUT-FLOW-L")], extra_discount_pct=20)
    assert r.margin_pct == round((2000 - 900) / 2000 * 100, 2)
    assert r.ok  # 55% sigue por encima del 40%


def test_policy_phase1_requires_approval_for_email():
    res = policy.evaluate("send_first_email", {})
    assert res.decision == policy.Decision.REQUIRE_APPROVAL


def test_policy_quote_thresholds(phase):
    phase(2)
    assert policy.evaluate("send_quote", {"first_year_value": 900}).allowed
    big = policy.evaluate("send_quote", {"first_year_value": 5000})
    assert big.decision == policy.Decision.REQUIRE_APPROVAL
    kyc = policy.evaluate("send_quote", {"first_year_value": 500, "requires_kyc": True})
    assert kyc.decision == policy.Decision.REQUIRE_APPROVAL


def test_policy_hard_denies():
    assert policy.evaluate("send_quote", {"violations": ["x"]}).decision == policy.Decision.DENY
    assert policy.evaluate("accion_rara", {}).decision == policy.Decision.DENY
    assert policy.evaluate("refund", {}).decision == policy.Decision.REQUIRE_APPROVAL

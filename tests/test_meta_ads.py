"""Módulo de Meta Ads integrado en la agencia: demo, cola de aprobación y creación EN PAUSA (contra una Graph API falsa)."""

import json
import sys

import pytest
from fastapi.testclient import TestClient

from agency import meta_ads, office
from agency.api.main import app
from agency.approvals import decide
from agency.models import AgentRun, Approval

sys.path.insert(0, str(meta_ads.MODULE_DIR / "tests"))
sys.path.insert(0, str(meta_ads.MODULE_DIR / "scripts"))
from common import spec_with_assets  # noqa: E402
from fake_graph import FakeGraph  # noqa: E402
from meta_ads.api_client import MetaAdsClient  # noqa: E402  (paquete del módulo, no agency.meta_ads)

H = {"X-API-Key": "test-key"}
BRIEF = {"business_type": "leads", "product": "Recepcionista IA 24/7", "link": "https://agencia.example/auditoria",
         "country": "ES", "currency": "EUR", "aov": 1900, "gross_margin": 0.6, "daily_budget": 60, "has_history": False}


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.delenv("META_ACCESS_TOKEN", raising=False)
    monkeypatch.setenv("META_ADS_ACCOUNT", str(tmp_path / "no-existe.json"))
    monkeypatch.setattr(meta_ads, "REPORTS_DIR", tmp_path / "reports")
    monkeypatch.setattr(meta_ads, "client_factory", None)
    yield


@pytest.fixture
def real(tmp_path, monkeypatch):
    """Cuenta real simulada: token + config de cuenta + Graph API falsa."""
    acc = json.loads((meta_ads.SAMPLE_DIR / "account_sample.json").read_text())
    acc["ad_account_id"] = "act_1"
    path = tmp_path / "account.json"
    path.write_text(json.dumps(acc))
    monkeypatch.setenv("META_ADS_ACCOUNT", str(path))
    monkeypatch.setenv("META_ACCESS_TOKEN", "TEST_TOKEN")
    with FakeGraph() as g:
        monkeypatch.setattr(meta_ads, "client_factory", lambda **kw: MetaAdsClient(
            access_token="TEST_TOKEN", base_url=g.url, sleep=lambda s: None, api_version="v24.0", **kw))
        yield g


def test_demo_status_and_analysis(session):
    st = meta_ads.status(session)
    assert st["demo"] is True and st["token_configured"] is False
    r = meta_ads.analyze(session)
    assert r["demo"] is True
    assert r["decision_counts"].get("PAUSAR", 0) >= 1
    assert any(a["level"] == "critical" for a in r["summary"]["alerts"])
    run = session.query(AgentRun).filter_by(agent="meta_ads", action="analyze").one()
    assert office.attribute(run) == "metaads"


def test_campaign_request_queues_approval_and_never_writes(session, real):
    spec = spec_with_assets()
    r = meta_ads.request_campaign(session, spec=spec, requested_by="jarvis")
    assert r["queued"] and r["status"] == "PENDIENTE_APROBACION"
    assert real.posts == []  # nada enviado a Meta
    ap = session.get(Approval, r["approval_id"])
    assert ap.action == "meta_ads_create" and ap.status == "pending" and "EN PAUSA" in ap.reason
    assert office.approval_owner(ap.action) == "metaads"
    # Rechazar no crea nada
    decide(session, ap, approve=False, user="ana")
    assert real.posts == []


def test_human_approval_creates_everything_paused(session, real):
    r = meta_ads.request_campaign(session, spec=spec_with_assets())
    ap = session.get(Approval, r["approval_id"])
    decide(session, ap, approve=True, user="ana")
    assert ap.payload["result"]["status"] == "CREADO_EN_PAUSA", ap.payload["result"]
    assert real.posts and all(p["params"].get("status", "PAUSED") == "PAUSED" for p in real.posts)


def test_tampered_spec_is_not_executed(session, real):
    r = meta_ads.request_campaign(session, spec=spec_with_assets())
    ap = session.get(Approval, r["approval_id"])
    p = dict(ap.payload)
    p["spec"] = {**p["spec"], "meta": {**p["spec"]["meta"], "approved_budget_daily": 9999}}
    ap.payload = p
    with pytest.raises(meta_ads.MetaAdsError, match="cambió"):
        decide(session, ap, approve=True, user="ana")
    assert real.posts == []


def test_blocked_spec_never_reaches_queue(session, real):
    spec = spec_with_assets()
    spec["campaign"]["status"] = "ACTIVE"
    r = meta_ads.request_campaign(session, spec=spec)
    assert r["queued"] is False and r["status"] == "BLOQUEADO" and r["validation"]["errors"]
    assert session.query(Approval).filter_by(action="meta_ads_create").count() == 0


def test_brief_without_ids_is_blocked_with_clear_missing_list(session):
    r = meta_ads.request_campaign(session, brief=BRIEF)
    assert r["status"] == "BLOQUEADO" and not r["queued"]
    joined = " ".join(r["missing"])
    assert "page_id" in joined and "lead_gen_form_id" in joined and "Copies" in joined
    assert json.loads(open(r["draft_file"]).read())["campaign"]["status"] == "PAUSED"
    assert session.query(Approval).filter_by(action="meta_ads_create").count() == 0


def test_brief_with_full_account_config_writes_copies_and_queues(session, real, tmp_path, monkeypatch):
    acc = meta_ads._real_account()
    acc.update(page_id="111222333", lead_gen_form_id="987654321",
               offer=json.loads((meta_ads.MODULE_DIR / "templates" / "oferta-hormozi.json").read_text()))
    path = tmp_path / "full.json"
    path.write_text(json.dumps(acc))
    monkeypatch.setenv("META_ADS_ACCOUNT", str(path))
    r = meta_ads.request_campaign(session, brief=BRIEF)
    assert r["status"] == "PENDIENTE_APROBACION", r
    spec = session.get(Approval, r["approval_id"]).payload["spec"]
    assert all(c["hook"] != "PENDIENTE" and c["lead_gen_form_id"] == "987654321" for c in spec["creatives"])
    assert real.posts == []


def test_execute_requires_human_decision(session, real):
    r = meta_ads.request_campaign(session, spec=spec_with_assets())
    ap = session.get(Approval, r["approval_id"])
    with pytest.raises(meta_ads.MetaAdsError):
        meta_ads.execute_approved(session, ap)  # sigue pendiente
    assert real.posts == []


def test_autopilot_demo_never_executes(session):
    r = meta_ads.autopilot(session, execute=True)
    assert r["demo"] is True and r["executed"] is False


def test_api_endpoints():
    with TestClient(app) as c:
        assert c.get("/api/meta-ads/status").status_code == 401
        assert c.get("/api/meta-ads/status", headers=H).json()["demo"] is True
        a = c.post("/api/meta-ads/analyze", headers=H, json={}).json()
        assert a["demo"] and a["summary"]["decisions"]
        offer = json.loads((meta_ads.MODULE_DIR / "templates" / "oferta-hormozi.json").read_text())
        o = c.post("/api/meta-ads/offer", headers=H, json={"offer": offer, "hooks": 3}).json()
        assert len(o["hooks"]) == 3
        p = c.post("/api/meta-ads/plan", headers=H, json={"brief": BRIEF}).json()
        assert p["specs"] and p["specs"][0]["campaign"]["status"] == "PAUSED"
        v = c.post("/api/meta-ads/validate", headers=H, json={"spec": p["specs"][0]}).json()
        assert "errors" in v
        bad = c.post("/api/meta-ads/plan", headers=H, json={"brief": {}})
        assert bad.status_code == 422
        # Pedir campaña desde un brief: o se encola o queda bloqueada por la auditoría; nunca se crea
        q = c.post("/api/meta-ads/campaign-request", headers=H, json={"brief": BRIEF}).json()
        assert q["status"] in ("PENDIENTE_APROBACION", "BLOQUEADO")
        assert c.get("/oficina", auth=("admin", "pw")).status_code == 200


def test_failed_creation_keeps_approval_pending_and_panel_shows_summary(tmp_path, monkeypatch):
    """Sin token: aprobar no crea nada, devuelve un error claro y la aprobación sigue pendiente para reintentar."""
    acc = json.loads((meta_ads.SAMPLE_DIR / "account_sample.json").read_text())
    acc["ad_account_id"] = "act_1"
    path = tmp_path / "account.json"
    path.write_text(json.dumps(acc))
    monkeypatch.setenv("META_ADS_ACCOUNT", str(path))
    with TestClient(app) as c:
        r = c.post("/api/meta-ads/campaign-request", headers=H, json={"spec": spec_with_assets()}).json()
        assert r["status"] == "PENDIENTE_APROBACION"
        st = c.get("/office/state", auth=("admin", "pw")).json()
        dec = next(d for d in st["decisions"] if d["action"] == "meta_ads_create")
        assert dec["owner"] == "metaads" and "spec" not in dec["payload"] and dec["payload"]["presupuesto diario"] == "120 EUR"
        page = c.get("/", auth=("admin", "pw")).text
        assert "presupuesto diario" in page and "approved_budget_daily" not in page
        res = c.post(f"/office/decisions/{r['approval_id']}", auth=("admin", "pw"), json={"approve": True})
        assert res.status_code == 422 and "META_ACCESS_TOKEN" in res.json()["detail"]
        st = c.get("/office/state", auth=("admin", "pw")).json()
        assert any(d["id"] == r["approval_id"] for d in st["decisions"])  # sigue pendiente
        # Rechazar sí se registra
        assert c.post(f"/office/decisions/{r['approval_id']}", auth=("admin", "pw"), json={"approve": False}).status_code == 200


# ------------------------------------------------------------------ modo plataforma (multiempresa, sin estado)

def _tenant_account():
    acc = json.loads((meta_ads.SAMPLE_DIR / "account_sample.json").read_text())
    acc.update(ad_account_id="act_1", page_id="111222333", lead_gen_form_id="987654321",
               offer=json.loads((meta_ads.MODULE_DIR / "templates" / "oferta-hormozi.json").read_text()))
    return acc


def test_tenant_endpoints_plan_and_create_paused(monkeypatch):
    with FakeGraph() as g:
        monkeypatch.setattr(meta_ads, "client_factory", lambda **kw: MetaAdsClient(
            access_token="TEST_TOKEN", base_url=g.url, sleep=lambda s: None, api_version="v24.0", **kw))
        acc = _tenant_account()
        T = {**H, "X-Meta-Token": "TOKEN_EMPRESA"}
        with TestClient(app) as c:
            assert c.get("/api/meta-ads/health").status_code == 401
            assert c.get("/api/meta-ads/health", headers=H).json()["ok"] is True
            # Sin token de la empresa o con autopiloto en la cuenta: rechazado
            assert c.post("/api/meta-ads/t/plan-campaign", headers=H, json={"account": acc, "brief": BRIEF}).status_code == 422
            bad = {**acc, "autopilot": {"enabled": True}}
            assert c.post("/api/meta-ads/t/plan-campaign", headers=T, json={"account": bad, "brief": BRIEF}).status_code == 422
            # Análisis descargando de la API (Graph falsa)
            a = c.post("/api/meta-ads/t/analyze", headers=T, json={"account": acc, "last_days": 7}).json()
            assert a["demo"] is False and "decisions" in a["summary"]
            # Plan: listo y sellado; nada escrito en Meta
            p = c.post("/api/meta-ads/t/plan-campaign", headers=T, json={"account": acc, "brief": BRIEF}).json()
            assert p["status"] == "LISTO", p
            assert g.posts == []
            # Spec manipulado: no se ejecuta
            tampered = {**p["spec"], "meta": {**p["spec"]["meta"], "approved_budget_daily": 9999}}
            r = c.post("/api/meta-ads/t/create", headers=T, json={"account": acc, "spec": tampered, "spec_hash": p["spec_hash"], "approved_by": "ana"})
            assert r.status_code == 422 and g.posts == []
            # El spec aprobado se crea todo EN PAUSA (los creativos sin asset quedan como aviso)
            r = c.post("/api/meta-ads/t/create", headers=T, json={"account": acc, "spec": p["spec"], "spec_hash": p["spec_hash"], "approved_by": "ana"})
            assert r.status_code == 200, r.text
            assert g.posts and all(x["params"].get("status", "PAUSED") == "PAUSED" for x in g.posts)
            # Sin quién aprobó: rechazado
            assert c.post("/api/meta-ads/t/create", headers=T, json={"account": acc, "spec": p["spec"], "spec_hash": p["spec_hash"]}).status_code == 422


def test_tenant_plan_blocked_explains_missing():
    acc = json.loads((meta_ads.SAMPLE_DIR / "account_sample.json").read_text())
    acc["ad_account_id"] = "act_2"
    r = meta_ads.tenant_plan_campaign(meta_ads.Tenant(acc, "tok"), BRIEF)
    assert r["status"] == "BLOQUEADO" and "spec" not in r
    assert any("page_id" in m for m in r["missing"])


def test_tenant_uses_its_own_token():
    acc = _tenant_account()
    t = meta_ads.tools(None, meta_ads.Tenant(acc, "TOKEN_DE_ESTA_EMPRESA"))
    assert t.client_factory(dry_run=True).token == "TOKEN_DE_ESTA_EMPRESA"
    assert str(t.reports_dir).endswith("tenants/act_1")

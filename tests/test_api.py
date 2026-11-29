from fastapi.testclient import TestClient

from agency.api.main import app
from agency.guardrails import optout_token

H = {"X-API-Key": "test-key"}


def test_api_requires_key():
    with TestClient(app) as c:
        assert c.post("/api/jarvis/tick").status_code == 401


def test_ingest_tick_and_dashboard():
    with TestClient(app) as c:
        r = c.post("/api/leads/ingest", headers=H, json={
            "source": "google_places_api",
            "leads": [{"company": "Inmobiliaria Centro", "email": "info@inmocentro.es", "sector": "inmobiliaria"}],
        })
        assert r.json()["created"] == 1
        assert c.post("/api/jarvis/tick", headers=H).json()["qualified"] == 1
        assert c.get("/").status_code == 401
        page = c.get("/", auth=("admin", "pw"))
        assert page.status_code == 200 and "Cola de aprobaciones" in page.text
        assert "send_first_email" in page.text
        ans = c.post("/jarvis/chat", auth=("admin", "pw"), json={"question": "¿Cómo vamos?"}).json()
        assert "answer" in ans


def test_quote_preview_and_optout():
    with TestClient(app) as c:
        r = c.post("/api/quotes/preview", headers=H, json={"items": [{"sku": "MKT-SEO-M"}]}).json()
        assert r["monthly_total"] == 600
        assert c.get("/baja", params={"email": "a@b.es", "t": "malo"}).status_code == 400
        ok = c.get("/baja", params={"email": "a@b.es", "t": optout_token("a@b.es")})
        assert ok.status_code == 200

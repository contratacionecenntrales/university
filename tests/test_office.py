import pytest
from fastapi.testclient import TestClient

from agency import brain, mailer, office, policy
from agency.agents import commercial, jarvis, prospector
from agency.api.main import app
from agency.approvals import decide
from agency.models import Approval, Lead, Message, Suppression, utcnow

ADMIN = ("admin", "pw")


def _lead(session, email="info@clinicasol.es", sector="clínica dental"):
    prospector.ingest(session, [prospector.LeadIn(company="Clínica Sol", email=email, sector=sector)], source="test")
    return session.query(Lead).filter_by(email=email).one()


def test_graduated_autonomy(session, phase):
    phase(1)
    pol = policy.load_policies()
    pol["actions"]["send_first_email"]["graduate_after"] = 2
    # dos aprobaciones humanas seguidas sin rechazo -> la tercera sale sola
    for i in range(2):
        session.add(Approval(action="send_first_email", entity_type="message", entity_id=900 + i,
                             reason="x", status="approved"))
    session.flush()
    assert policy.check(session, "send_first_email", {}).allowed
    # un rechazo reinicia el contador
    session.add(Approval(action="send_first_email", entity_type="message", entity_id=999, reason="x", status="rejected"))
    session.flush()
    res = policy.check(session, "send_first_email", {})
    assert not res.allowed and "0/2" in res.reasons[-1]
    # los umbrales duros nunca se "ganan"
    pol["actions"]["send_quote"]["graduate_after"] = 1
    session.add(Approval(action="send_quote", entity_type="quote", entity_id=1, reason="x", status="approved"))
    session.flush()
    assert not policy.check(session, "send_quote", {"first_year_value": 99999}).allowed


def test_paused_agent_is_skipped(session, phase):
    phase(2)
    _lead(session)
    office.set_paused(session, "cualificador", True, by="admin", reason="test")
    report = jarvis.tick(session)
    assert report["qualified"] == 0 and "cualificador" in report["skipped_paused"]
    office.set_paused(session, "cualificador", False, by="admin")
    assert jarvis.tick(session)["qualified"] == 1


def test_paused_inbox_queues_and_retries(session, phase):
    phase(2)
    _lead(session)
    jarvis.tick(session)
    office.set_paused(session, "respuestas", True, by="admin")
    res = commercial.handle_inbound(session, "info@clinicasol.es", "Re", "Me interesa, cuénteme más")
    assert res["status"] == "queued"
    assert len(commercial.pending_inbound(session)) == 1
    office.set_paused(session, "respuestas", False, by="admin")
    report = jarvis.tick(session)
    assert report["replies"] == 1
    assert commercial.pending_inbound(session) == []


def test_director_auto_pauses_on_bounces(session, phase):
    phase(2)
    lead = _lead(session)
    for i in range(25):
        session.add(Message(lead_id=lead.id, direction="out", body="x", status="sent", sent_at=utcnow()))
    for i in range(3):
        session.add(Suppression(value=f"b{i}@x.es", reason="bounce"))
    session.flush()
    jarvis.tick(session)
    assert office.is_paused(session, "email")
    ap = session.query(Approval).filter_by(action="resume_agent", status="pending").one()
    assert "rebotes" in ap.reason
    decide(session, ap, True, "admin")
    assert not office.is_paused(session, "email")


def test_shared_brain_is_injected_into_prompts(session, env):
    brain.add(session, kind="rule", title="Solo Madrid", content="Prioriza Madrid capital", scope=["cualificador"])
    _lead(session)
    jarvis.tick(session)
    qualify_call = next(c for c in env.calls if c["schema"] == "Qualification")
    assert "Shared Brain" in qualify_call["system"] and "Prioriza Madrid capital" in qualify_call["system"]
    email_call = next(c for c in env.calls if c["schema"] == "EmailDraft")
    assert "Prioriza Madrid capital" not in email_call["system"]  # scope solo del cualificador
    assert "Cliente ideal" in email_call["system"]  # las globales sí


def test_office_state_derives_status(session):
    _lead(session)
    jarvis.tick(session)  # fase 1: el email queda pendiente de aprobación
    states = {a["slug"]: a for a in office.office_state(session)}
    assert states["email"]["status"] == "waiting"
    assert states["cualificador"]["status"] == "working"
    assert states["voz"]["status"] == "offline"
    log = office.agent_log(session, "cualificador")
    assert log and "puntuado" in log[0]["text"]


def test_lock_prevents_concurrent_runs():
    with office.lease("tick"):
        with pytest.raises(office.LockBusy):
            with office.lease("tick"):
                pass
    with office.lease("tick"):  # liberado al salir
        pass


def test_office_api():
    H = {"X-API-Key": "test-key"}
    with TestClient(app) as c:
        c.post("/api/leads/ingest", headers=H, json={"source": "t", "leads": [
            {"company": "Gestoría Norte", "email": "hola@gestorianorte.es", "sector": "gestoría"}]})
        c.post("/api/jarvis/tick", headers=H)
        assert c.get("/oficina").status_code == 401
        assert "Oficina virtual" in c.get("/oficina", auth=ADMIN).text
        st = c.get("/office/state", auth=ADMIN).json()
        assert {z["slug"] for z in st["zones"]} == {"command", "leadgen", "outreach", "calling", "closing"}
        assert st["decisions"] and st["decisions"][0]["owner"] == "email"
        ag = c.get("/office/agents/email", auth=ADMIN).json()
        assert ag["rules"] and ag["log"]
        r = c.post("/office/agents/email/chat", auth=ADMIN, json={"message": "Tono más directo", "save_as_rule": True})
        assert r.json()["answer"]
        assert any(x["content"] == "Tono más directo" for x in c.get("/office/agents/email", auth=ADMIN).json()["rules"])
        assert c.post("/office/agents/vault/pause", auth=ADMIN, json={"paused": True}).status_code == 400
        assert c.post("/office/agents/scraper/pause", auth=ADMIN, json={"paused": True}).status_code == 200
        assert c.post("/api/leads/ingest", headers=H, json={"source": "t", "leads": []}).status_code == 423
        d = st["decisions"][0]["id"]
        assert c.post(f"/office/decisions/{d}", auth=ADMIN, json={"approve": True}).json()["ok"]
        assert len(mailer.OUTBOX) == 1
        e = c.post("/office/brain", auth=ADMIN, json={"kind": "objection", "title": "«Lo pensaré»",
                                                    "content": "Ofrecer resumen por email"}).json()["id"]
        assert c.post(f"/office/brain/{e}/active", auth=ADMIN, json={"active": False}).json()["ok"]

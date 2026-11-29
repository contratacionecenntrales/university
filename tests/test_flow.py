from agency import guardrails, mailer
from agency.agents import commercial, jarvis, operations, prospector
from agency.approvals import decide
from agency.models import Approval, Invoice, Lead, Message, Project, PromptVersion, Quote


def _seed(session):
    return prospector.ingest(session, [
        prospector.LeadIn(company="Clínica Dental Sol", email="info@clinicasol.es", sector="clínica dental", city="Madrid"),
        prospector.LeadIn(company="Clínica Dental Sol (dup)", email="citas@clinicasol.es", website="www.clinicasol.es"),
        prospector.LeadIn(company="Bar Pepe", email="pepe@gmail.com"),
        prospector.LeadIn(company="Fábrica X", email="no-es-un-email"),
        prospector.LeadIn(company="Metal SA", email="hola@metalsa.es", sector="metalurgia"),
    ], source="google_places_api", campaign="madrid-salud")


def test_ingest_dedupes_and_filters(session):
    stats = _seed(session)
    assert stats["created"] == 2
    assert stats["duplicate"] == 1
    assert stats["personal_email"] == 1
    assert stats["invalid"] == 1


def test_phase1_everything_goes_to_approval(session):
    _seed(session)
    report = jarvis.tick(session)
    assert report["qualified"] == 2
    clinic = session.query(Lead).filter_by(email="info@clinicasol.es").one()
    metal = session.query(Lead).filter_by(email="hola@metalsa.es").one()
    assert clinic.state == "cualificado" and metal.state == "descartado"
    msg = session.query(Message).filter_by(lead_id=clinic.id).one()
    assert msg.status == "pending_approval"
    assert "/baja?" in msg.body  # enlace de baja obligatorio
    assert mailer.OUTBOX == []  # nada sale sin aprobación en fase 1

    ap = session.query(Approval).filter_by(action="send_first_email").one()
    decide(session, ap, True, "admin")
    assert msg.status == "sent"
    assert clinic.state == "contactado"
    assert len(mailer.OUTBOX) == 1


def test_full_customer_journey(session, phase):
    phase(2)
    _seed(session)
    jarvis.tick(session)
    clinic = session.query(Lead).filter_by(email="info@clinicasol.es").one()
    assert clinic.state == "contactado"  # fase 2: primer email autónomo

    res = commercial.handle_inbound(session, "info@clinicasol.es", "Re: llamadas",
                                    "Hola, ¿qué precio tendría el recepcionista? Mándenme presupuesto.")
    quote = session.get(Quote, res["quote_id"])
    assert quote.first_year_value == 1900 + 290 * 12
    assert quote.status == "pending_approval"  # > 1500 € -> humano
    assert quote.pdf_path and quote.pdf_path.endswith(".pdf")

    ap = session.query(Approval).filter_by(action="send_quote").one()
    decide(session, ap, True, "admin")
    assert quote.status == "sent"
    assert mailer.OUTBOX[-1]["attachments"] == [quote.pdf_path]

    project = operations.on_quote_accepted(session, quote)
    assert clinic.state == "ganado"
    assert project.status == "onboarding" and project.checklist
    inv = session.query(Invoice).filter_by(quote_id=quote.id).one()
    assert inv.status == "issued"
    assert inv.base_amount == 1900 + 290


def test_unsubscribe_is_deterministic_and_final(session, phase):
    phase(2)
    _seed(session)
    jarvis.tick(session)
    res = commercial.handle_inbound(session, "info@clinicasol.es", "Re", "Por favor, darme de baja.")
    assert res["status"] == "unsubscribed"
    lead = session.query(Lead).filter_by(email="info@clinicasol.es").one()
    assert lead.state == "baja"
    assert guardrails.is_suppressed(session, "info@clinicasol.es")
    # re-ingestar el mismo email no lo resucita
    stats = prospector.ingest(session, [prospector.LeadIn(company="X", email="info@clinicasol.es")], source="csv")
    assert stats["suppressed"] == 1


def test_daily_quota_blocks_sending(session, phase):
    phase(2, emails_per_mailbox_per_day=0)
    _seed(session)
    report = jarvis.tick(session)
    assert report["outreach"] == 0
    assert mailer.OUTBOX == []


def test_virtual_office_requires_kyc_approval(session, phase):
    phase(2)
    prospector.ingest(session, [prospector.LeadIn(company="Gestoría Norte", email="hola@gestorianorte.es",
                                                  sector="gestoría")], source="inbound_form")
    lead = session.query(Lead).one()
    lead.state = "en_conversacion"
    from agency.pricing import QuoteLineRequest as Q

    quote = commercial.build_quote(session, lead, [Q(sku="OV-DOMI")])
    assert quote.status == "pending_approval"  # KYC
    decide(session, session.query(Approval).filter_by(action="send_quote").one(), True, "admin")
    project = operations.on_quote_accepted(session, quote)
    assert project.status == "blocked_kyc"
    ap = session.query(Approval).filter_by(action="activate_virtual_office").one()
    decide(session, ap, True, "admin")
    assert session.get(Project, project.id).kyc_verified


def test_daily_review_creates_experiment_for_approval(session):
    review = jarvis.daily_review(session)
    assert review.recommendations
    cand = session.query(PromptVersion).filter_by(status="candidate").one()
    assert cand.traffic_pct == 0  # fase 1: no arranca sin humano
    ap = session.query(Approval).filter_by(action="start_experiment").one()
    decide(session, ap, True, "admin")
    assert cand.traffic_pct > 0


def test_llm_budget_stops_work(session, phase):
    phase(2, llm_daily_budget_usd=0)
    _seed(session)
    report = jarvis.tick(session)
    assert report["qualified"] == 0
    assert report["stopped"] == "presupuesto IA agotado"


def test_lead_with_meeting_skips_cold_outreach(session, phase):
    """Un lead que llega con reunión agendada (oficina virtual) no recibe un primer email en frío."""
    phase(2)
    stats = prospector.ingest(session, [prospector.LeadIn(company="Clínica Puente", email="info@clinicapuente.es",
                                                          sector="clínica dental", stage="reunion")], source="oficina-virtual")
    assert stats["created"] == 1
    lead = session.query(Lead).one()
    assert lead.state == "reunion"
    jarvis.tick(session)
    assert lead.state == "reunion"
    assert session.query(Message).filter_by(lead_id=lead.id).count() == 0
    assert mailer.OUTBOX == []

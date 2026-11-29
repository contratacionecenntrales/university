"""Agente comercial y de presupuestos.

Redacta correos, interpreta respuestas y construye presupuestos. Nada sale sin
pasar por guardrails (código) + motor de políticas (aprobación humana si toca).
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from .. import policy, prompts, state
from ..audit import log_run
from ..guardrails import check_outbound, footer, suppress
from ..mailer import send_email
from ..models import Lead, Message, Quote, utcnow
from ..pdf import render_quote_pdf
from ..pricing import QuoteLineRequest, calculate_quote, load_catalog
from ..schemas import EmailDraft, QuoteSummary, ReplyAnalysis
from .base import call_llm
from .qualifier import lead_card

AGENT = "comercial"
ACTION_BY_KIND = {"first_email": "send_first_email", "followup": "send_followup", "reply": "reply_to_lead"}


# ---------------------------------------------------------------- envío

def deliver_message(session: Session, msg: Message, lead: Lead) -> Message:
    """Último control antes de enviar (también se usa al ejecutar una aprobación)."""
    problems = check_outbound(session, lead, msg.kind)
    if problems:
        msg.status = "blocked"
        msg.block_reason = "; ".join(problems)
        log_run(session, AGENT, "deliver", entity_type="message", entity_id=msg.id, decision="blocked",
                detail={"problems": problems})
        return msg
    assert lead.email
    send_email(lead.email, msg.subject or "", msg.body)
    msg.status = "sent"
    msg.sent_at = utcnow()
    lead.last_contacted_at = msg.sent_at
    if msg.kind == "followup":
        lead.followups_sent += 1
    if msg.kind == "first_email" and lead.state == state.CUALIFICADO:
        state.transition(session, lead, state.CONTACTADO, actor=AGENT)
    log_run(session, AGENT, "deliver", entity_type="message", entity_id=msg.id, decision="sent")
    return msg


def _route_outbound(session: Session, msg: Message, lead: Lead, context: dict | None = None) -> Message:
    """Guardrails -> política -> enviar / pedir aprobación / bloquear."""
    problems = check_outbound(session, lead, msg.kind)
    if problems:
        msg.status = "blocked"
        msg.block_reason = "; ".join(problems)
        log_run(session, AGENT, "route", entity_type="message", entity_id=msg.id, decision="blocked",
                detail={"problems": problems})
        return msg
    action = ACTION_BY_KIND[msg.kind]
    result = policy.check(session, action, context or {})
    if result.decision == policy.Decision.ALLOW:
        return deliver_message(session, msg, lead)
    if result.decision == policy.Decision.REQUIRE_APPROVAL:
        msg.status = "pending_approval"
        policy.request_approval(session, action, "message", msg.id, result,
                                payload={"to": lead.email, "subject": msg.subject, "company": lead.company,
                                         "texto": msg.body})
    else:
        msg.status = "blocked"
        msg.block_reason = "; ".join(result.reasons)
    log_run(session, AGENT, "route", entity_type="message", entity_id=msg.id, decision=result.decision.value,
            detail={"reasons": result.reasons})
    return msg


# ---------------------------------------------------------------- correos salientes

def draft_outreach(session: Session, lead: Lead, kind: str = "first_email") -> Message:
    key = "first_email" if kind == "first_email" else "followup"
    pv = prompts.select_for(session, key, lead.id)
    context = lead_card(lead)
    if lead.score_reason:
        context += f"\nAnálisis previo: {lead.score_reason}"
    if kind == "followup":
        prev = (session.query(Message).filter_by(lead_id=lead.id, direction="out", status="sent")
                .order_by(Message.id.desc()).first())
        if prev:
            context += f"\n\nCorreo anterior:\nAsunto: {prev.subject}\n{prev.body}"
    draft = call_llm(session, agent=AGENT, action=f"draft_{kind}", system=pv.text, prompt=context,
                     schema=EmailDraft, entity_type="lead", entity_id=lead.id, effort="medium", max_tokens=3000,
                     persona="email")
    assert lead.email
    msg = Message(lead_id=lead.id, direction="out", kind=kind, subject=draft.subject.strip(),
                  body=draft.body.strip() + footer(lead.email), prompt_version_id=pv.id)
    session.add(msg)
    session.flush()
    return _route_outbound(session, msg, lead)


# ---------------------------------------------------------------- respuestas entrantes

def _catalog_text() -> str:
    cat = load_catalog()
    return "\n".join(f"{i.sku} — {i.name} — {i.billing}" for i in cat.items)


def handle_inbound(session: Session, from_email: str, subject: str, body: str) -> dict:
    email = from_email.strip().lower()
    lead = session.query(Lead).filter(Lead.email == email).first()
    if lead is None:
        log_run(session, AGENT, "inbound_unknown", decision="ignored", detail={"from": email})
        return {"status": "unknown_sender"}

    inbound = Message(lead_id=lead.id, direction="in", kind="inbound", subject=subject, body=body, status="received")
    session.add(inbound)
    session.flush()

    # Atajo determinista: la baja no depende del LLM ni de que el agente esté en pausa
    lowered = f"{subject} {body}".lower()
    if any(w in lowered for w in ("darme de baja", "dar de baja", "no me escriba", "unsubscribe", "baja de la lista")):
        inbound.status = "processed"
        return _unsubscribe(session, lead, "palabra clave de baja")

    from .. import office

    if office.is_paused(session, "respuestas"):
        return {"status": "queued", "detail": "Bandeja en pausa: se procesará al reanudar"}
    return analyze_inbound(session, lead, inbound)


def pending_inbound(session: Session) -> list[Message]:
    """Respuestas recibidas aún sin analizar (agente en pausa o fallo previo -> reintento)."""
    return session.query(Message).filter_by(direction="in", status="received").order_by(Message.id).all()


def analyze_inbound(session: Session, lead: Lead, inbound: Message) -> dict:
    email = (lead.email or "").lower()
    subject = inbound.subject or ""
    pv = prompts.active(session, "reply")
    system = pv.text.replace("{catalog}", _catalog_text())
    history = "\n\n".join(
        f"[{'Nosotros' if m.direction == 'out' else 'Cliente'}] {m.subject or ''}\n{m.body}"
        for m in session.query(Message).filter_by(lead_id=lead.id).order_by(Message.id).all()[-6:]
    )
    analysis = call_llm(session, agent=AGENT, action="analyze_reply", system=system,
                        prompt=f"Ficha:\n{lead_card(lead)}\n\nConversación:\n{history}", schema=ReplyAnalysis,
                        entity_type="lead", entity_id=lead.id, effort="medium", max_tokens=4000,
                        persona="respuestas")
    inbound.intent = analysis.intent
    inbound.status = "processed"

    if analysis.intent == "unsubscribe":
        return _unsubscribe(session, lead, "intención detectada")
    if analysis.intent == "out_of_office":
        return {"status": "out_of_office"}
    if analysis.intent == "not_interested":
        if lead.state in state.TRANSITIONS and state.PERDIDO in state.TRANSITIONS[lead.state]:
            state.transition(session, lead, state.PERDIDO, actor=AGENT, note=analysis.summary)
        return {"status": "lost", "summary": analysis.summary}

    if lead.state == state.CONTACTADO:
        state.transition(session, lead, state.EN_CONVERSACION, actor=AGENT, note=analysis.summary)
    lead.notes = ((lead.notes or "") + f"\n[necesidades] {analysis.needs}").strip()

    result: dict = {"status": "in_conversation", "intent": analysis.intent, "summary": analysis.summary}
    if analysis.proposed_items and analysis.intent in ("interested", "pricing_question", "meeting_request"):
        quote = build_quote(session, lead, [QuoteLineRequest(sku=i.sku, qty=i.qty) for i in analysis.proposed_items],
                            needs=analysis.needs)
        result["quote_id"] = quote.id
        result["quote_status"] = quote.status
    else:
        reply = Message(lead_id=lead.id, direction="out", kind="reply",
                        subject=f"Re: {subject}" if subject and not subject.lower().startswith("re:") else subject,
                        body=analysis.draft_reply.strip() + footer(email))
        session.add(reply)
        session.flush()
        _route_outbound(session, reply, lead, {"intent": analysis.intent})
        result["reply_status"] = reply.status
    return result


def _unsubscribe(session: Session, lead: Lead, why: str) -> dict:
    assert lead.email
    suppress(session, lead.email, "opt_out")
    if state.BAJA in state.TRANSITIONS.get(lead.state, set()):
        state.transition(session, lead, state.BAJA, actor=AGENT, note=why)
    log_run(session, AGENT, "unsubscribe", entity_type="lead", entity_id=lead.id, decision="suppressed")
    return {"status": "unsubscribed"}


# ---------------------------------------------------------------- presupuestos

def build_quote(session: Session, lead: Lead, items: list[QuoteLineRequest], extra_discount_pct: float = 0,
                needs: str | None = None) -> Quote:
    calc = calculate_quote(items, extra_discount_pct)
    quote = Quote(
        lead_id=lead.id, lines=[l.model_dump() for l in calc.lines], one_off_total=calc.one_off_total,
        monthly_total=calc.monthly_total, first_year_value=calc.first_year_value, discount_pct=calc.discount_pct,
        margin_pct=calc.margin_pct, requires_kyc=calc.requires_kyc,
    )
    session.add(quote)
    session.flush()

    if not calc.ok:
        quote.status = "blocked"
        policy.request_approval(session, "review_blocked_quote", "quote", quote.id,
                                policy.PolicyResult(policy.Decision.DENY, calc.violations),
                                payload={"violations": calc.violations})
        log_run(session, AGENT, "build_quote", entity_type="quote", entity_id=quote.id, decision="blocked",
                detail={"violations": calc.violations})
        return quote

    lines_txt = "\n".join(f"- {l.name} x{l.qty:g}" for l in calc.lines)
    summary = call_llm(session, agent=AGENT, action="quote_summary",
                       system="Redactas resúmenes ejecutivos de propuestas comerciales en español de España, "
                              "en usted, sin mencionar importes (van en la tabla).",
                       prompt=f"Cliente: {lead.company} ({lead.sector or 'sector n/d'})\nNecesidades: {needs or 'n/d'}\n"
                              f"Servicios incluidos:\n{lines_txt}",
                       schema=QuoteSummary, entity_type="quote", entity_id=quote.id, effort="low", max_tokens=1500,
                       persona="presupuestos")
    quote.summary = summary.summary
    quote.pdf_path = render_quote_pdf(quote, lead, calc.vat_pct)

    if state.PROPUESTA in state.TRANSITIONS.get(lead.state, set()):
        state.transition(session, lead, state.PROPUESTA, actor=AGENT, note=f"presupuesto {quote.id}")

    result = policy.check(session, "send_quote", {
        "first_year_value": calc.first_year_value, "extra_discount_pct": extra_discount_pct,
        "requires_kyc": calc.requires_kyc,
    })
    if result.allowed:
        send_quote(session, quote, lead)
    else:
        quote.status = "pending_approval"
        policy.request_approval(session, "send_quote", "quote", quote.id, result, payload={
            "company": lead.company, "first_year_value": calc.first_year_value,
            "one_off": calc.one_off_total, "monthly": calc.monthly_total, "margin_pct": calc.margin_pct,
        })
    log_run(session, AGENT, "build_quote", entity_type="quote", entity_id=quote.id, decision=result.decision.value,
            detail={"first_year_value": calc.first_year_value, "reasons": result.reasons})
    return quote


def send_quote(session: Session, quote: Quote, lead: Lead) -> None:
    assert lead.email
    body = (f"Buenos días{(' ' + lead.contact_name) if lead.contact_name else ''},\n\n"
            f"Le adjunto la propuesta que hemos preparado para {lead.company}.\n\n{quote.summary or ''}\n\n"
            "Si le encaja, puede responder a este correo con su conformidad y le indicamos los siguientes pasos."
            + footer(lead.email))
    send_email(lead.email, f"Propuesta para {lead.company}", body, [quote.pdf_path] if quote.pdf_path else None)
    quote.status = "sent"
    session.add(Message(lead_id=lead.id, direction="out", kind="quote", subject=f"Propuesta para {lead.company}",
                        body=body, status="sent", sent_at=utcnow()))
    log_run(session, AGENT, "send_quote", entity_type="quote", entity_id=quote.id, decision="sent")

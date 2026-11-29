"""JARVIS — cerebro orquestador.

No ejecuta trabajo de campo: mira el estado del sistema, decide qué toca y delega.
- tick():          bucle operativo (lo llama n8n cada X minutos).
- daily_review():  análisis nocturno -> informe, aprendizajes y propuestas de experimentos.
- chat():          responde preguntas del equipo con datos reales (panel).
"""

from __future__ import annotations

import logging
from datetime import timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from .. import policy, prompts, state
from ..audit import log_run
from ..guardrails import bounce_rate_pct, emails_sent_today, llm_budget_left, llm_spend_today
from ..llm import LLMBudgetExceeded, LLMRefusal
from ..models import AgentRun, Approval, Invoice, Lead, Memory, Message, PromptVersion, Quote, utcnow
from ..schemas import ChatAnswer, DailyReview
from . import commercial, finance, operations, qualifier
from .base import call_llm

log = logging.getLogger(__name__)


# ---------------------------------------------------------------- bucle operativo

def tick(session: Session, max_qualify: int = 20, max_outreach: int = 10) -> dict:
    """Un ciclo de trabajo: cualificar -> contactar -> seguimientos. Respeta cuotas y presupuesto."""
    report = {"qualified": 0, "outreach": 0, "followups": 0, "errors": 0, "stopped": None}
    lim = policy.limits()

    def budget_ok() -> bool:
        if llm_budget_left(session) <= 0:
            report["stopped"] = "presupuesto IA agotado"
            return False
        return True

    for lead in session.query(Lead).filter_by(state=state.NUEVO).order_by(Lead.id).limit(max_qualify).all():
        if not budget_ok():
            break
        try:
            qualifier.qualify(session, lead)
            report["qualified"] += 1
        except (LLMRefusal, LLMBudgetExceeded, RuntimeError) as e:
            report["errors"] += 1
            log_run(session, "jarvis", "qualify_failed", entity_type="lead", entity_id=lead.id, decision="error",
                    detail={"error": str(e)})

    remaining_quota = max(0, lim["emails_per_mailbox_per_day"] - emails_sent_today(session))
    pending = {m.lead_id for m in session.query(Message).filter(Message.status == "pending_approval")}
    for lead in (session.query(Lead).filter_by(state=state.CUALIFICADO)
                 .order_by(Lead.score.desc()).limit(min(max_outreach, remaining_quota)).all()):
        if lead.id in pending or not budget_ok():
            continue
        try:
            commercial.draft_outreach(session, lead, "first_email")
            report["outreach"] += 1
        except (LLMRefusal, LLMBudgetExceeded, RuntimeError) as e:
            report["errors"] += 1
            log_run(session, "jarvis", "outreach_failed", entity_type="lead", entity_id=lead.id, decision="error",
                    detail={"error": str(e)})

    cutoff = utcnow() - timedelta(days=lim["lead_contact_cooldown_days"])
    for lead in (session.query(Lead).filter(Lead.state == state.CONTACTADO, Lead.last_contacted_at < cutoff,
                                            Lead.followups_sent < lim["max_followups_per_lead"])
                 .limit(max_outreach).all()):
        if lead.id in pending or not budget_ok():
            continue
        try:
            commercial.draft_outreach(session, lead, "followup")
            report["followups"] += 1
        except (LLMRefusal, LLMBudgetExceeded, RuntimeError) as e:
            report["errors"] += 1
            log_run(session, "jarvis", "followup_failed", entity_type="lead", entity_id=lead.id, decision="error",
                    detail={"error": str(e)})

    finance.flag_overdue(session)
    log_run(session, "jarvis", "tick", decision="ok", detail=report)
    return report


# ---------------------------------------------------------------- métricas

def metrics(session: Session) -> dict:
    since = utcnow() - timedelta(days=7)
    by_state = dict(session.query(Lead.state, func.count(Lead.id)).group_by(Lead.state).all())
    sent_7d = session.query(func.count(Message.id)).filter(
        Message.direction == "out", Message.status == "sent", Message.sent_at >= since).scalar()
    replies_7d = session.query(func.count(Message.id)).filter(
        Message.direction == "in", Message.created_at >= since).scalar()

    # Tasa de respuesta por versión de prompt (base de los experimentos)
    per_prompt = []
    for pv in session.query(PromptVersion).filter(PromptVersion.key.in_(["first_email", "followup"])):
        sent_leads = {m.lead_id for m in session.query(Message).filter_by(prompt_version_id=pv.id, status="sent")}
        if not sent_leads:
            continue
        replied = session.query(func.count(func.distinct(Message.lead_id))).filter(
            Message.direction == "in", Message.lead_id.in_(sent_leads)).scalar()
        per_prompt.append({"prompt_version_id": pv.id, "key": pv.key, "version": pv.version, "status": pv.status,
                           "sent": len(sent_leads), "reply_rate_pct": round(replied / len(sent_leads) * 100, 1)})

    quotes = dict(session.query(Quote.status, func.count(Quote.id)).group_by(Quote.status).all())
    open_value = session.query(func.coalesce(func.sum(Quote.first_year_value), 0.0)).filter(
        Quote.status.in_(["sent", "pending_approval"])).scalar()
    won_value = session.query(func.coalesce(func.sum(Quote.first_year_value), 0.0)).filter(
        Quote.status == "accepted").scalar()
    pending_invoices = session.query(func.coalesce(func.sum(Invoice.total), 0.0)).filter(
        Invoice.status.in_(["issued", "overdue"])).scalar()
    overdue_invoices = session.query(func.count(Invoice.id)).filter(Invoice.status == "overdue").scalar()

    return {
        "leads_by_state": by_state,
        "emails_sent_today": emails_sent_today(session),
        "emails_sent_7d": sent_7d,
        "replies_7d": replies_7d,
        "reply_rate_7d_pct": round(replies_7d / sent_7d * 100, 1) if sent_7d else 0.0,
        "bounce_rate_7d_pct": round(bounce_rate_pct(session), 2),
        "prompt_performance": per_prompt,
        "quotes_by_status": quotes,
        "pipeline_open_eur": round(float(open_value), 2),
        "won_first_year_eur": round(float(won_value), 2),
        "invoices_pending_eur": round(float(pending_invoices), 2),
        "invoices_overdue": overdue_invoices,
        "pending_approvals": session.query(func.count(Approval.id)).filter_by(status="pending").scalar(),
        "overdue_projects": len(operations.overdue_projects(session)),
        "llm_spend_today_usd": round(llm_spend_today(session), 4),
        "llm_budget_left_usd": round(llm_budget_left(session), 4),
        "errors_24h": session.query(func.count(AgentRun.id)).filter(
            AgentRun.decision == "error", AgentRun.created_at >= utcnow() - timedelta(days=1)).scalar(),
    }


# ---------------------------------------------------------------- revisión diaria (bucle autodidacta)

JARVIS_SYSTEM = """Eres JARVIS, director de operaciones de una agencia de IA española con agentes autónomos.
Analizas métricas reales y propones mejoras concretas y medibles. Reglas:
- Basa cada conclusión en los datos aportados; si la muestra es pequeña (<30 envíos), dilo y no saques conclusiones fuertes.
- Los experimentos se prueban en un lote pequeño ({batch} leads) y un humano decide si se promueven.
- Un experimento de prompt debe cambiar UNA variable (asunto, ángulo, longitud, CTA...) respecto al prompt activo.
- Nunca propongas saltarte límites legales (RGPD/LSSI), subir cuotas de envío ni inventar precios.
Responde en español."""


def daily_review(session: Session) -> DailyReview:
    m = metrics(session)
    lim = policy.limits()
    active_prompts = {k: prompts.active(session, k).text for k in ("first_email", "followup")}
    recent_learnings = [x.content for x in session.query(Memory).filter_by(kind="learning")
                        .order_by(Memory.id.desc()).limit(10)]
    prompt = (f"Métricas actuales:\n{m}\n\nAprendizajes previos:\n{recent_learnings or 'ninguno'}\n\n"
              f"Prompt activo first_email:\n{active_prompts['first_email']}\n\n"
              f"Prompt activo followup:\n{active_prompts['followup']}")
    review = call_llm(session, agent="jarvis", action="daily_review",
                      system=JARVIS_SYSTEM.format(batch=lim["experiment_batch_size"]), prompt=prompt,
                      schema=DailyReview, effort="high", max_tokens=12000)

    session.add(Memory(kind="report", content=f"{review.headline}\n{review.summary}", tags=["daily_review"]))
    for learning in review.learnings:
        session.add(Memory(kind="learning", content=learning, tags=["daily_review"]))

    _propose_promotions(session, m)
    for rec in review.recommendations:
        if rec.kind == "experiment" and rec.prompt_key in ("first_email", "followup") and rec.candidate_prompt:
            cand = prompts.create_candidate(session, rec.prompt_key, rec.candidate_prompt, rationale=rec.detail)
            res = policy.evaluate("start_experiment", {})
            if res.allowed:
                cand.traffic_pct = _experiment_pct(session)
            else:
                policy.request_approval(session, "start_experiment", "prompt_version", cand.id, res,
                                        payload={"title": rec.title, "detail": rec.detail, "key": rec.prompt_key})
    return review


def _propose_promotions(session: Session, m: dict) -> None:
    """Si un candidato ya tiene muestra suficiente y supera al activo, pide al humano promoverlo."""
    batch = policy.limits()["experiment_batch_size"]
    perf = {p["prompt_version_id"]: p for p in m["prompt_performance"]}
    for cand in session.query(PromptVersion).filter_by(status="candidate").filter(PromptVersion.traffic_pct > 0).all():
        c = perf.get(cand.id)
        base = prompts.active(session, cand.key)
        b = perf.get(base.id)
        if not c or c["sent"] < batch:
            continue
        if b and c["reply_rate_pct"] <= b["reply_rate_pct"]:
            cand.status, cand.traffic_pct = "retired", 0  # pierde: se retira automáticamente
            session.add(Memory(kind="learning", tags=["experiment"],
                               content=f"Candidato {cand.key} v{cand.version} no mejora ({c['reply_rate_pct']}% vs "
                                       f"{b['reply_rate_pct']}%): {cand.rationale}"))
            continue
        res = policy.evaluate("promote_prompt", {})
        if res.allowed:
            prompts.promote(session, cand)
        else:
            policy.request_approval(session, "promote_prompt", "prompt_version", cand.id, res, payload={
                "key": cand.key, "candidate": c, "active": b, "rationale": cand.rationale})


def _experiment_pct(session: Session) -> int:
    """% de tráfico para que el candidato reciba ~experiment_batch_size leads."""
    batch = policy.limits()["experiment_batch_size"]
    pool = session.query(func.count(Lead.id)).filter(Lead.state.in_([state.NUEVO, state.CUALIFICADO])).scalar() or 1
    return max(5, min(50, round(batch / pool * 100)))


# ---------------------------------------------------------------- chat del panel

def chat(session: Session, question: str) -> str:
    m = metrics(session)
    pending = [{"id": a.id, "action": a.action, "reason": a.reason, "payload": a.payload}
               for a in session.query(Approval).filter_by(status="pending").limit(20)]
    last_report = session.query(Memory).filter_by(kind="report").order_by(Memory.id.desc()).first()
    context = (f"Métricas:\n{m}\n\nAprobaciones pendientes:\n{pending}\n\n"
               f"Último informe:\n{last_report.content if last_report else 'n/d'}")
    ans = call_llm(session, agent="jarvis", action="chat",
                   system="Eres JARVIS, el orquestador de la agencia. Respondes al dueño con datos concretos del "
                          "contexto, en español, breve y accionable. Si un dato no está en el contexto, dilo.",
                   prompt=f"{context}\n\nPregunta: {question}", schema=ChatAnswer, effort="medium", max_tokens=4000)
    return ans.answer

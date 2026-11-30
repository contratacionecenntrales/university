"""Ejecución de decisiones humanas sobre la cola de aprobaciones."""

from __future__ import annotations

from sqlalchemy.orm import Session

from . import meta_ads, office, prompts
from .agents import commercial
from .agents.jarvis import _experiment_pct
from .audit import log_run
from .models import Approval, Invoice, Lead, Message, Project, PromptVersion, Quote, utcnow


class ApprovalError(Exception):
    pass


def decide(session: Session, approval: Approval, approve: bool, user: str) -> Approval:
    if approval.status != "pending":
        raise ApprovalError("La aprobación ya fue resuelta")
    approval.status = "approved" if approve else "rejected"
    approval.decided_by = user
    approval.decided_at = utcnow()
    if approve:
        _execute(session, approval)
    else:
        _reject(session, approval)
    log_run(session, "humano", f"{approval.action}:{approval.status}", entity_type=approval.entity_type,
            entity_id=approval.entity_id, decision=approval.status, detail={"by": user})
    return approval


def _execute(session: Session, ap: Approval) -> None:
    if ap.entity_type == "message":
        msg = session.get(Message, ap.entity_id)
        lead = session.get(Lead, msg.lead_id) if msg else None
        if msg and lead:
            commercial.deliver_message(session, msg, lead)  # los guardrails se vuelven a comprobar
    elif ap.action == "send_quote":
        quote = session.get(Quote, ap.entity_id)
        if quote:
            commercial.send_quote(session, quote, session.get(Lead, quote.lead_id))
    elif ap.action == "issue_invoice":
        inv = session.get(Invoice, ap.entity_id)
        if inv:
            inv.status = "issued"
    elif ap.action == "activate_virtual_office":
        project = session.get(Project, ap.entity_id)
        if project:
            project.kyc_verified = True
            project.status = "onboarding"
    elif ap.action == "start_experiment":
        pv = session.get(PromptVersion, ap.entity_id)
        if pv:
            pv.traffic_pct = _experiment_pct(session)
    elif ap.action == "resume_agent":
        slug = (ap.payload or {}).get("slug")
        if slug and office.is_paused(session, slug):
            office.set_paused(session, slug, False, by=ap.decided_by or "humano")
    elif ap.action == "promote_prompt":
        pv = session.get(PromptVersion, ap.entity_id)
        if pv:
            prompts.promote(session, pv)
    elif ap.action == meta_ads.CREATE_ACTION:
        # Crea la campaña EN PAUSA en Meta (el módulo vuelve a auditar y verifica el estado tras crear)
        meta_ads.execute_approved(session, ap)
    # review_blocked_quote: aprobar = "visto"; el presupuesto sigue bloqueado y debe rehacerse


def _reject(session: Session, ap: Approval) -> None:
    if ap.entity_type == "message":
        msg = session.get(Message, ap.entity_id)
        if msg:
            msg.status = "blocked"
            msg.block_reason = "Rechazado por humano"
    elif ap.action == "send_quote":
        quote = session.get(Quote, ap.entity_id)
        if quote:
            quote.status = "draft"
    elif ap.action in ("start_experiment", "promote_prompt"):
        pv = session.get(PromptVersion, ap.entity_id)
        if pv and pv.status == "candidate":
            pv.status = "retired"
            pv.traffic_pct = 0

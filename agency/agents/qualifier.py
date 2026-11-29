"""Agente de cualificación: puntúa el encaje del lead con el cliente ideal."""

from __future__ import annotations

from sqlalchemy.orm import Session

from .. import prompts, state
from ..models import Lead
from ..schemas import Qualification
from .base import call_llm

QUALIFY_THRESHOLD = 50


def lead_card(lead: Lead) -> str:
    fields = {
        "Empresa": lead.company, "Sector": lead.sector, "Ciudad": lead.city, "Web": lead.website,
        "Contacto": lead.contact_name, "Notas": lead.notes, "Fuente": lead.source,
    }
    return "\n".join(f"{k}: {v}" for k, v in fields.items() if v)


def qualify(session: Session, lead: Lead) -> Qualification:
    pv = prompts.active(session, "qualify")
    q = call_llm(session, agent="captacion", action="qualify", system=pv.text,
                 prompt=f"Ficha del lead:\n{lead_card(lead)}", schema=Qualification,
                 entity_type="lead", entity_id=lead.id, effort="low", max_tokens=2000, persona="cualificador")
    score = max(0, min(100, q.score))
    lead.score = score
    lead.score_reason = f"{q.reason}\nÁngulo: {q.angle}"
    lead.interested_lines = list(q.interested_lines)
    state.transition(session, lead, state.CUALIFICADO if score >= QUALIFY_THRESHOLD else state.DESCARTADO,
                     actor="captacion", note=f"score={score}")
    return q

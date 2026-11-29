"""Máquina de estados del lead. Toda transición queda registrada en lead_events."""

from __future__ import annotations

from sqlalchemy.orm import Session

from .models import Lead, LeadEvent

NUEVO = "nuevo"
CUALIFICADO = "cualificado"
DESCARTADO = "descartado"
CONTACTADO = "contactado"
EN_CONVERSACION = "en_conversacion"
REUNION = "reunion"
PROPUESTA = "propuesta"
GANADO = "ganado"
PERDIDO = "perdido"
BAJA = "baja"

TRANSITIONS: dict[str, set[str]] = {
    NUEVO: {CUALIFICADO, DESCARTADO, BAJA},
    CUALIFICADO: {CONTACTADO, DESCARTADO, BAJA},
    CONTACTADO: {EN_CONVERSACION, PERDIDO, BAJA},
    EN_CONVERSACION: {REUNION, PROPUESTA, PERDIDO, BAJA},
    REUNION: {PROPUESTA, PERDIDO, BAJA},
    PROPUESTA: {GANADO, PERDIDO, EN_CONVERSACION, BAJA},
    GANADO: set(),
    PERDIDO: {EN_CONVERSACION, BAJA},
    DESCARTADO: set(),
    BAJA: set(),  # una baja es definitiva
}


class InvalidTransition(Exception):
    pass


def transition(session: Session, lead: Lead, to_state: str, actor: str, note: str | None = None) -> None:
    if to_state == lead.state:
        return
    allowed = TRANSITIONS.get(lead.state, set())
    if to_state not in allowed:
        raise InvalidTransition(f"{lead.state} -> {to_state} no permitido")
    session.add(LeadEvent(lead_id=lead.id, from_state=lead.state, to_state=to_state, actor=actor, note=note))
    lead.state = to_state

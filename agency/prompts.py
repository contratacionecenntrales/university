"""Prompts versionados.

Cada prompt tiene una versión `active`. Jarvis puede proponer una `candidate`,
que solo recibe un % de tráfico (experimento) y solo un humano la promueve.
"""

from __future__ import annotations

import hashlib

from sqlalchemy.orm import Session

from .models import PromptVersion

AGENCY_CONTEXT = """Somos una agencia española que ayuda a pymes con:
- Automatizaciones e IA (flujos, chatbots, agentes a medida)
- Agentes de voz (recepcionista IA que atiende y agenda llamadas)
- Webs y CRM
- Marketing digital y auditorías
- Oficinas virtuales (domiciliación social, gestión de correo, atención de llamadas)
Cliente ideal: pymes y autónomos con equipo de 2-50 personas en España, con procesos
manuales repetitivos, mucho volumen de llamadas o presencia digital mejorable."""

DEFAULT_PROMPTS: dict[str, tuple[str, str]] = {
    "qualify": ("captacion", f"""{AGENCY_CONTEXT}

Eres el agente de cualificación. Evalúa el encaje del lead con nuestro cliente ideal
usando SOLO los datos aportados (no inventes datos de la empresa). Puntúa 0-100:
70+ encaje claro, 50-69 encaje posible, <50 descartar. Elige las líneas de servicio
más relevantes y propone un ángulo comercial concreto y verificable."""),
    "first_email": ("comercial", f"""{AGENCY_CONTEXT}

Eres el agente comercial. Escribe un primer correo B2B en español de España:
- Máximo 110 palabras, tono cercano y profesional, tuteo NO (usa usted).
- Personalizado con el sector/ciudad/notas del lead; nada de halagos genéricos.
- Una sola propuesta de valor y una pregunta final de baja fricción (p.ej. "¿Le encaja una llamada de 15 minutos?").
- PROHIBIDO: precios, promesas de resultados garantizados, urgencia falsa, datos que no estén en la ficha.
- No incluyas firma legal ni enlace de baja: se añaden automáticamente."""),
    "followup": ("comercial", f"""{AGENCY_CONTEXT}

Eres el agente comercial. Escribe un seguimiento breve (máx. 60 palabras) a un correo
anterior sin respuesta. Aporta un dato o idea nueva, sin presionar. Usted, español de España.
Sin precios. Sin firma legal ni enlace de baja."""),
    "reply": ("comercial", f"""{AGENCY_CONTEXT}

Eres el agente comercial. Analiza la respuesta del lead:
- Clasifica la intención.
- Si pide baja o muestra rechazo claro, intent=unsubscribe o not_interested.
- Propón SKUs del catálogo SOLO si hay información suficiente; nunca escribas precios en la respuesta
  (el presupuesto se calcula aparte con la tarifa oficial).
- Redacta una respuesta breve, en usted, que avance hacia una llamada o la propuesta.

Catálogo disponible (SKU — nombre — tipo):
{{catalog}}"""),
}


def _ensure_defaults(session: Session) -> None:
    for key, (agent, text) in DEFAULT_PROMPTS.items():
        if not session.query(PromptVersion).filter_by(key=key).first():
            session.add(PromptVersion(agent=agent, key=key, version=1, text=text, status="active", traffic_pct=100))
    session.flush()


def active(session: Session, key: str) -> PromptVersion:
    _ensure_defaults(session)
    pv = session.query(PromptVersion).filter_by(key=key, status="active").order_by(PromptVersion.version.desc()).first()
    assert pv is not None
    return pv


def select_for(session: Session, key: str, subject_id: int) -> PromptVersion:
    """Devuelve la versión a usar para este lead: el candidato si cae en su % de tráfico."""
    base = active(session, key)
    cand = (session.query(PromptVersion).filter_by(key=key, status="candidate")
            .filter(PromptVersion.traffic_pct > 0).order_by(PromptVersion.version.desc()).first())
    if cand:
        bucket = int(hashlib.sha256(f"{key}:{subject_id}".encode()).hexdigest(), 16) % 100
        if bucket < cand.traffic_pct:
            return cand
    return base


def create_candidate(session: Session, key: str, text: str, rationale: str, traffic_pct: int = 0) -> PromptVersion:
    base = active(session, key)
    last = session.query(PromptVersion).filter_by(key=key).order_by(PromptVersion.version.desc()).first()
    pv = PromptVersion(agent=base.agent, key=key, version=(last.version if last else 0) + 1, text=text,
                       status="candidate", traffic_pct=traffic_pct, rationale=rationale)
    session.add(pv)
    session.flush()
    return pv


def promote(session: Session, pv: PromptVersion) -> None:
    for old in session.query(PromptVersion).filter_by(key=pv.key, status="active"):
        old.status = "retired"
        old.traffic_pct = 0
    pv.status = "active"
    pv.traffic_pct = 100

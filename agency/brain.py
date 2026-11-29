"""Shared Brain: base de conocimiento central que heredan todos los agentes.

- Los humanos editan reglas, ICP, ofertas, scripts y objeciones desde la oficina.
- El Director añade `learning` tras cada revisión.
- Las instrucciones dadas a un agente por chat se guardan como `instruction` con su scope.
Cada llamada a Claude recibe el bloque de conocimiento que aplica a ese agente.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from .models import BrainEntry

KIND_LABEL = {
    "rule": "Regla", "icp": "Cliente ideal", "offer": "Oferta", "script": "Script",
    "objection": "Objeción", "learning": "Aprendizaje", "instruction": "Instrucción",
}

SEED: list[dict] = [
    {"kind": "icp", "title": "Cliente ideal", "content":
        "Pymes y autónomos en España con 2-50 empleados: clínicas, despachos, gestorías, inmobiliarias, "
        "academias, talleres y comercios con mucho volumen de llamadas, citas o tareas administrativas repetitivas."},
    {"kind": "offer", "title": "Oferta principal", "content":
        "Recepcionista IA por voz que atiende 24/7 y agenda citas; automatizaciones que eliminan tareas manuales; "
        "webs/CRM que convierten; oficinas virtuales para domiciliar la sociedad."},
    {"kind": "rule", "title": "Tono y legalidad", "content":
        "Español de España, trato de usted, frases cortas. Nunca precios fuera del presupuesto oficial, "
        "nunca resultados garantizados, nunca urgencia falsa. Solo datos que estén en la ficha del lead."},
    {"kind": "objection", "title": "«Es caro»", "content":
        "Reencuadrar en coste de una llamada perdida o de horas administrativas al mes; proponer empezar por el "
        "módulo más pequeño (auditoría o un solo flujo)."},
    {"kind": "objection", "title": "«Ya tenemos proveedor»", "content":
        "No atacar al proveedor; ofrecer una auditoría breve para detectar lo que aún se hace a mano."},
    {"kind": "objection", "title": "«Ahora no tengo tiempo»", "content":
        "Proponer una llamada de 15 minutos en la fecha que elija o enviar un resumen de 3 líneas por email."},
    {"kind": "script", "title": "CTA estándar", "content": "¿Le encaja una llamada de 15 minutos esta semana?"},
]


def ensure_seed(session: Session) -> None:
    if session.query(BrainEntry).first() is None:
        for e in SEED:
            session.add(BrainEntry(author="sistema", **e))
        session.flush()


def entries_for(session: Session, slug: str, include_inactive: bool = False) -> list[BrainEntry]:
    ensure_seed(session)
    q = session.query(BrainEntry)
    if not include_inactive:
        q = q.filter(BrainEntry.active.is_(True))
    return [e for e in q.order_by(BrainEntry.kind, BrainEntry.id).all() if "*" in e.scope or slug in e.scope]


def context_for(session: Session, slug: str, max_learnings: int = 8) -> str:
    """Bloque de texto que se añade al system prompt del agente."""
    entries = entries_for(session, slug)
    learnings = [e for e in entries if e.kind == "learning"][-max_learnings:]
    others = [e for e in entries if e.kind != "learning"]
    if not entries:
        return ""
    lines = ["\n\n## Shared Brain (conocimiento compartido de la agencia; obligatorio respetarlo)"]
    for e in others + learnings:
        lines.append(f"- [{KIND_LABEL.get(e.kind, e.kind)}] {e.title}: {e.content}")
    return "\n".join(lines)


def add(session: Session, *, kind: str, title: str, content: str, scope: list[str] | None = None,
        author: str = "humano") -> BrainEntry:
    if kind not in KIND_LABEL:
        raise ValueError(f"Tipo no válido: {kind}")
    e = BrainEntry(kind=kind, title=title.strip()[:255], content=content.strip(), scope=scope or ["*"], author=author)
    session.add(e)
    session.flush()
    return e

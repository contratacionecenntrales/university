"""Oficina virtual: plantilla de agentes, zonas, estado en vivo, pausas y locks.

Cada "empleado virtual" agrupa una o varias acciones reales del backend
(registradas en agent_runs). El estado se DERIVA de la actividad real:
nada de animaciones falsas.
"""

from __future__ import annotations

import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Iterator

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .db import session_scope
from .models import AgentControl, AgentRun, Approval, Lock, PromptVersion, utcnow


@dataclass(frozen=True)
class Zone:
    slug: str
    name: str
    color: str


ZONES = [
    Zone("command", "Command", "#8b5cf6"),
    Zone("leadgen", "Lead Generation", "#0ea5e9"),
    Zone("outreach", "Outreach", "#f59e0b"),
    Zone("calling", "Calling", "#ef4444"),
    Zone("closing", "Cierre y Operaciones", "#10b981"),
]


@dataclass(frozen=True)
class AgentDef:
    slug: str
    name: str
    zone: str
    role: str
    # (agente en agent_runs, prefijo de acción, decisión opcional) que se atribuyen a este empleado
    matches: tuple[tuple[str, str, str | None], ...] = ()
    approvals: tuple[str, ...] = ()  # acciones de la cola de aprobación que le corresponden
    pausable: bool = False
    connected: bool = True
    tags: tuple[str, ...] = field(default_factory=tuple)


ROSTER: list[AgentDef] = [
    AgentDef("director", "Director", "command", "Orquesta, audita métricas, reasigna prioridades y eleva alertas",
             matches=(("jarvis", "", None),), approvals=("resume_agent",), pausable=True),
    AgentDef("scraper", "Investigador", "command", "Recibe leads de fuentes (n8n), limpia y valida",
             matches=(("captacion", "ingest", None),), pausable=True),
    AgentDef("cualificador", "Cualificador", "leadgen", "Puntúa el encaje con el cliente ideal",
             matches=(("captacion", "qualify", None),), pausable=True),
    AgentDef("metaads", "Meta Ads", "leadgen",
             "Campañas de Facebook/Instagram: analiza, planifica y pide crear EN PAUSA (activar es humano)",
             matches=(("meta_ads", "", None),), approvals=("meta_ads_create",)),
    AgentDef("vault", "Lead Vault", "leadgen", "Base de datos central: duplicados, bajas y trazabilidad RGPD",
             matches=(("comercial", "unsubscribe", None), ("comercial", "inbound_unknown", None))),
    AgentDef("email", "Email", "outreach", "Redacta y envía primeros contactos y seguimientos",
             matches=(("comercial", "draft_first_email", None), ("comercial", "draft_followup", None),
                      ("comercial", "deliver", "sent"), ("comercial", "route", "allow"),
                      ("comercial", "route", "require_approval")),
             approvals=("send_first_email", "send_followup"), pausable=True),
    AgentDef("entregabilidad", "Entregabilidad", "outreach", "Bloquea envíos de riesgo: cuotas, bajas, rebotes",
             matches=(("comercial", "deliver", "blocked"), ("comercial", "route", "blocked"))),
    AgentDef("abtest", "Tests A/B", "outreach", "Experimentos de prompts en lotes pequeños",
             matches=(("humano", "start_experiment", None), ("humano", "promote_prompt", None)),
             approvals=("start_experiment", "promote_prompt")),
    AgentDef("respuestas", "Respuestas", "outreach", "Clasifica respuestas y propone el siguiente paso",
             matches=(("comercial", "analyze_reply", None),), approvals=("reply_to_lead",), pausable=True),
    AgentDef("whatsapp", "WhatsApp", "outreach", "Mensajería (requiere WhatsApp Business API)", connected=False),
    AgentDef("voz", "Voz", "calling", "Llamadas salientes y entrantes (requiere proveedor de voz)",
             connected=False),
    AgentDef("objeciones", "Objeciones", "calling", "Manejo de objeciones en llamada", connected=False),
    AgentDef("agenda", "Agenda", "calling", "Agenda reuniones en el calendario (requiere Cal.com/Google)",
             connected=False),
    AgentDef("presupuestos", "Presupuestos", "closing", "Calcula y envía propuestas desde el catálogo",
             matches=(("comercial", "build_quote", None), ("comercial", "quote_summary", None),
                      ("comercial", "send_quote", None)), approvals=("send_quote", "review_blocked_quote")),
    AgentDef("operaciones", "Operaciones", "closing", "Onboarding, checklist, plazos y KYC",
             matches=(("operaciones", "", None),), approvals=("activate_virtual_office",)),
    AgentDef("finanzas", "Finanzas", "closing", "Facturas, cobros y alertas de gasto",
             matches=(("finanzas", "", None),), approvals=("issue_invoice",)),
]
BY_SLUG = {a.slug: a for a in ROSTER}


def attribute(run: AgentRun) -> str | None:
    """¿A qué empleado virtual pertenece este registro de actividad? (la coincidencia más específica gana)"""
    best, best_score = None, -1
    for a in ROSTER:
        for agent, prefix, decision in a.matches:
            if run.agent != agent or not run.action.startswith(prefix):
                continue
            if decision is not None and run.decision != decision:
                continue
            score = len(prefix) + (100 if decision else 0)
            if score > best_score:
                best, best_score = a.slug, score
    return best


def approval_owner(action: str) -> str | None:
    return next((a.slug for a in ROSTER if action in a.approvals), None)


# ---------------------------------------------------------------- pausas

def get_control(session: Session, slug: str) -> AgentControl:
    c = session.get(AgentControl, slug)
    if c is None:
        c = AgentControl(slug=slug, paused=False)
        session.add(c)
        session.flush()
    return c


def is_paused(session: Session, slug: str) -> bool:
    c = session.get(AgentControl, slug)
    return bool(c and c.paused)


def set_paused(session: Session, slug: str, paused: bool, by: str, reason: str | None = None) -> AgentControl:
    if slug not in BY_SLUG or not BY_SLUG[slug].pausable:
        raise ValueError(f"El agente '{slug}' no se puede pausar")
    c = get_control(session, slug)
    c.paused = paused
    c.paused_by = by
    c.paused_reason = reason if paused else None
    session.add(AgentRun(agent="humano" if by != "director" else "jarvis",
                         action="pause_agent" if paused else "resume_agent", entity_type="agent",
                         decision="paused" if paused else "resumed", detail={"slug": slug, "reason": reason, "by": by}))
    return c


# ---------------------------------------------------------------- estado en vivo

STATUS_LABEL = {
    "working": "Trabajando", "learning": "Aprendiendo", "waiting": "Esperando decisión",
    "paused": "En pausa", "idle": "En espera", "offline": "Sin conectar",
}


def _runs_since(session: Session, minutes: int) -> list[AgentRun]:
    return session.query(AgentRun).filter(AgentRun.created_at >= utcnow() - timedelta(minutes=minutes)).all()


def office_state(session: Session, window_min: int = 60, active_min: int = 5) -> list[dict]:
    runs = _runs_since(session, window_min)
    per: dict[str, list[AgentRun]] = {}
    for r in runs:
        slug = attribute(r)
        if slug:
            per.setdefault(slug, []).append(r)
    pending = {}
    for action, n in session.query(Approval.action, func.count(Approval.id)).filter_by(status="pending").group_by(Approval.action):
        owner = approval_owner(action)
        if owner:
            pending[owner] = pending.get(owner, 0) + n
    controls = {c.slug: c for c in session.query(AgentControl).all()}
    experiments = session.query(PromptVersion).filter_by(status="candidate").filter(PromptVersion.traffic_pct > 0).count()
    now = utcnow()

    out = []
    for a in ROSTER:
        mine = sorted(per.get(a.slug, []), key=lambda r: r.id)
        last = mine[-1] if mine else None
        ctrl = controls.get(a.slug)
        if not a.connected:
            status = "offline"
        elif ctrl and ctrl.paused:
            status = "paused"
        elif pending.get(a.slug):
            status = "waiting"
        elif last and now - last.created_at <= timedelta(minutes=active_min):
            status = "learning" if last.action in ("daily_review",) else "working"
        elif a.slug == "abtest" and experiments:
            status = "learning"
        else:
            status = "idle"
        out.append({
            "slug": a.slug, "name": a.name, "zone": a.zone, "role": a.role, "pausable": a.pausable,
            "connected": a.connected, "status": status, "status_label": STATUS_LABEL[status],
            "pending": pending.get(a.slug, 0),
            "paused_reason": ctrl.paused_reason if ctrl and ctrl.paused else None,
            "task": _describe(last) if last else None,
            "metrics": {
                "runs": len(mine),
                "errors": sum(1 for r in mine if r.decision in ("error", "budget_exceeded")),
                "cost_usd": round(sum(r.cost_usd for r in mine), 4),
                "last_at": last.created_at.isoformat() + "Z" if last else None,
            },
        })
    return out


def agent_log(session: Session, slug: str, limit: int = 40) -> list[dict]:
    rows = session.query(AgentRun).order_by(AgentRun.id.desc()).limit(1500).all()
    mine = [r for r in rows if attribute(r) == slug][:limit]
    return [{"at": r.created_at.isoformat() + "Z", "action": r.action, "decision": r.decision,
             "text": _describe(r), "cost_usd": r.cost_usd} for r in mine]


def _describe(r: AgentRun) -> str:
    d = r.detail or {}
    texts = {
        "ingest": lambda: f"Ingesta '{d.get('source')}': {d.get('created', 0)} nuevos, {d.get('duplicate', 0)} duplicados",
        "qualify": lambda: f"Lead {r.entity_id} puntuado: {d.get('output', {}).get('score', '?')}",
        "draft_first_email": lambda: f"Borrador de primer email para lead {r.entity_id}",
        "draft_followup": lambda: f"Borrador de seguimiento para lead {r.entity_id}",
        "deliver": lambda: (f"Email {r.entity_id} enviado" if r.decision == "sent"
                            else f"Email {r.entity_id} bloqueado: {'; '.join(d.get('problems', []))}"),
        "route": lambda: (f"Email {r.entity_id} → {r.decision}"
                          + (f" ({'; '.join(d.get('problems', d.get('reasons', [])))})" if r.decision != "allow" else "")),
        "analyze_reply": lambda: f"Respuesta del lead {r.entity_id}: {d.get('output', {}).get('intent', '?')}",
        "build_quote": lambda: f"Presupuesto {r.entity_id}: {d.get('first_year_value', '')} € → {r.decision}",
        "send_quote": lambda: f"Presupuesto {r.entity_id} enviado",
        "tick": lambda: (f"Ciclo: {d.get('qualified', 0)} cualificados, {d.get('outreach', 0)} contactos, "
                         f"{d.get('followups', 0)} seguimientos" + (f" · detenido: {d['stopped']}" if d.get("stopped") else "")),
        "daily_review": lambda: f"Revisión diaria: {d.get('output', {}).get('headline', '')}",
        "auto_pause": lambda: f"Pausa automática de {d.get('slug')}: {d.get('reason')}",
        "chat": lambda: "Conversación en el panel",
    }
    fn = texts.get(r.action)
    try:
        return fn() if fn else f"{r.action} → {r.decision or 'ok'}"
    except Exception:  # un detalle mal formado no debe romper el panel
        return f"{r.action} → {r.decision or 'ok'}"


# ---------------------------------------------------------------- locks

class LockBusy(Exception):
    pass


@contextmanager
def lease(name: str, seconds: int = 900) -> Iterator[None]:
    """Impide dos ejecuciones simultáneas del mismo proceso (p. ej. ticks solapados de n8n)."""
    holder = uuid.uuid4().hex
    try:
        with session_scope() as s:
            lock = s.get(Lock, name)
            now = utcnow()
            if lock and lock.expires_at > now:
                raise LockBusy(f"'{name}' ya se está ejecutando")
            if lock:
                lock.holder, lock.expires_at = holder, now + timedelta(seconds=seconds)
            else:
                s.add(Lock(name=name, holder=holder, expires_at=now + timedelta(seconds=seconds)))
    except IntegrityError as e:  # otro proceso insertó el lock a la vez
        raise LockBusy(f"'{name}' ya se está ejecutando") from e
    try:
        yield
    finally:
        with session_scope() as s:
            lock = s.get(Lock, name)
            if lock and lock.holder == holder:
                s.delete(lock)

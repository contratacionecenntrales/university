"""Guardrails de envío y coste: se ejecutan en código antes de cualquier acción externa."""

from __future__ import annotations

import hashlib
import hmac
from datetime import timedelta

from email_validator import EmailNotValidError, validate_email
from sqlalchemy import func
from sqlalchemy.orm import Session

from .models import AgentRun, Lead, Message, Suppression, utcnow
from .policy import limits
from .settings import get_settings

# Proveedores de correo personal: en B2B no se contacta a estas direcciones en frío
PERSONAL_DOMAINS = {
    "gmail.com", "hotmail.com", "hotmail.es", "outlook.com", "outlook.es", "yahoo.com",
    "yahoo.es", "icloud.com", "live.com", "msn.com", "protonmail.com", "gmx.com",
}


def normalize_email(email: str, check_mx: bool | None = None) -> str:
    """Valida sintaxis (y opcionalmente MX) y devuelve el email normalizado. Lanza ValueError."""
    check = get_settings().check_mx if check_mx is None else check_mx
    try:
        info = validate_email(email, check_deliverability=check)
    except EmailNotValidError as e:
        raise ValueError(str(e)) from e
    return info.normalized.lower()


def is_personal_email(email: str) -> bool:
    return email.rsplit("@", 1)[-1].lower() in PERSONAL_DOMAINS


def is_suppressed(session: Session, email: str) -> bool:
    email = email.lower()
    domain = "@" + email.rsplit("@", 1)[-1]
    return session.query(Suppression).filter(Suppression.value.in_([email, domain])).first() is not None


def suppress(session: Session, value: str, reason: str) -> None:
    value = value.lower()
    if not session.query(Suppression).filter_by(value=value).first():
        session.add(Suppression(value=value, reason=reason))


def emails_sent_today(session: Session) -> int:
    start = utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    return (
        session.query(func.count(Message.id))
        .filter(Message.direction == "out", Message.status == "sent", Message.sent_at >= start)
        .scalar()
    )


def check_outbound(session: Session, lead: Lead, kind: str) -> list[str]:
    """Devuelve la lista de motivos que BLOQUEAN el envío (vacía = puede enviarse)."""
    lim = limits()
    problems: list[str] = []
    if not lead.email:
        return ["Lead sin email"]
    if is_suppressed(session, lead.email):
        problems.append("Email o dominio en lista de bajas")
    if is_personal_email(lead.email):
        problems.append("Email personal: no se contacta en frío (solo B2B corporativo)")
    if lead.state in ("baja", "descartado", "ganado"):
        problems.append(f"Lead en estado '{lead.state}'")
    if emails_sent_today(session) >= lim["emails_per_mailbox_per_day"]:
        problems.append("Cuota diaria de envíos alcanzada")
    if kind in ("first_email", "followup") and lead.last_contacted_at:
        if utcnow() - lead.last_contacted_at < timedelta(days=lim["lead_contact_cooldown_days"]):
            problems.append("Periodo de espera entre contactos no cumplido")
    if kind == "followup" and lead.followups_sent >= lim["max_followups_per_lead"]:
        problems.append("Máximo de seguimientos alcanzado")
    if bounce_rate_pct(session) > lim["bounce_rate_pause_pct"]:
        problems.append("Outbound pausado: tasa de rebote por encima del umbral")
    return problems


def bounce_rate_pct(session: Session, days: int = 7) -> float:
    since = utcnow() - timedelta(days=days)
    sent = session.query(func.count(Message.id)).filter(
        Message.direction == "out", Message.status == "sent", Message.sent_at >= since).scalar()
    if sent < 20:  # muestra mínima antes de pausar
        return 0.0
    bounces = session.query(func.count(Suppression.id)).filter(
        Suppression.reason == "bounce", Suppression.created_at >= since).scalar()
    return bounces / sent * 100


def complaint_rate_pct(session: Session, days: int = 7) -> float:
    since = utcnow() - timedelta(days=days)
    sent = session.query(func.count(Message.id)).filter(
        Message.direction == "out", Message.status == "sent", Message.sent_at >= since).scalar()
    if sent < 20:
        return 0.0
    complaints = session.query(func.count(Suppression.id)).filter(
        Suppression.reason == "complaint", Suppression.created_at >= since).scalar()
    return complaints / sent * 100


def llm_spend_today(session: Session) -> float:
    start = utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    return float(session.query(func.coalesce(func.sum(AgentRun.cost_usd), 0.0))
                 .filter(AgentRun.created_at >= start).scalar())


def llm_budget_left(session: Session) -> float:
    return limits()["llm_daily_budget_usd"] - llm_spend_today(session)


# ---------- Opt-out firmado (enlace de baja en cada correo) ----------

def optout_token(email: str) -> str:
    key = get_settings().optout_secret.encode()
    return hmac.new(key, email.lower().encode(), hashlib.sha256).hexdigest()[:32]


def verify_optout(email: str, token: str) -> bool:
    return hmac.compare_digest(optout_token(email), token)


def optout_link(email: str) -> str:
    from urllib.parse import urlencode

    base = get_settings().public_base_url.rstrip("/")
    return f"{base}/baja?{urlencode({'email': email, 't': optout_token(email)})}"


def footer(email: str) -> str:
    s = get_settings()
    return f"\n\n--\n{s.company_legal_footer}\nSi no desea recibir más correos: {optout_link(email)}"


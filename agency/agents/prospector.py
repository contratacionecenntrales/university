"""Agente de captación: ingesta, limpieza, validación y deduplicación de leads.

La extracción en sí (Google Places API, directorios, registros mercantiles, formularios
inbound, CSV comprados con licencia...) la hace n8n y envía aquí los resultados.
Cada lead DEBE traer su `source` (trazabilidad RGPD).
"""

from __future__ import annotations

from urllib.parse import urlparse

from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..audit import log_run
from ..guardrails import is_personal_email, is_suppressed, normalize_email
from ..models import Lead


class LeadIn(BaseModel):
    company: str
    email: str | None = None
    website: str | None = None
    sector: str | None = None
    city: str | None = None
    phone: str | None = None
    contact_name: str | None = None
    notes: str | None = None


def _domain(website: str | None, email: str | None) -> str | None:
    if website:
        host = urlparse(website if "://" in website else f"https://{website}").hostname or ""
        return host.removeprefix("www.").lower() or None
    if email and not is_personal_email(email):
        return email.rsplit("@", 1)[-1].lower()
    return None


def ingest(session: Session, leads: list[LeadIn], source: str, campaign: str | None = None) -> dict[str, int]:
    stats = {"created": 0, "duplicate": 0, "invalid": 0, "suppressed": 0, "personal_email": 0}
    for item in leads:
        email = None
        if item.email:
            try:
                email = normalize_email(item.email)
            except ValueError:
                stats["invalid"] += 1
                continue
            if is_suppressed(session, email):
                stats["suppressed"] += 1
                continue
            if is_personal_email(email):
                stats["personal_email"] += 1
                continue
        domain = _domain(item.website, email)
        dup_q = session.query(Lead)
        if email and dup_q.filter(Lead.email == email).first():
            stats["duplicate"] += 1
            continue
        if domain and session.query(Lead).filter(Lead.domain == domain).first():
            stats["duplicate"] += 1
            continue
        if not email:
            stats["invalid"] += 1  # sin email no hay canal de outbound
            continue
        session.add(Lead(
            company=item.company.strip(), email=email, website=item.website, domain=domain,
            sector=item.sector, city=item.city, phone=item.phone, contact_name=item.contact_name,
            notes=item.notes, source=source, campaign=campaign,
        ))
        session.flush()
        stats["created"] += 1
    log_run(session, "captacion", "ingest", decision="ok", detail={"source": source, **stats})
    return stats

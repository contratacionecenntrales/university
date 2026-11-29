"""Agente de operaciones: presupuesto aceptado -> proyecto, checklist, plazos y KYC."""

from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy.orm import Session

from .. import policy, state
from ..audit import log_run
from ..models import Lead, Project, Quote

# Checklist de onboarding por línea de servicio (datos a pedir al cliente + hitos)
CHECKLISTS: dict[str, list[str]] = {
    "AUT": ["Reunión de kick-off", "Accesos a herramientas actuales", "Mapa del proceso validado",
            "Desarrollo del flujo", "Pruebas con datos reales", "Formación y entrega"],
    "VOZ": ["Guion y FAQs del negocio", "Horarios y reglas de derivación", "Número/desvío de llamadas",
            "Configuración de agenda", "Llamadas de prueba", "Puesta en marcha"],
    "WEB": ["Logotipo y guía de marca", "Textos e imágenes", "Accesos dominio/hosting",
            "Maqueta aprobada", "Desarrollo", "Revisión final y publicación"],
    "CRM": ["Exportación de datos actuales", "Definición de pipeline", "Migración", "Formación"],
    "MKT": ["Accesos a Analytics / Search Console / Ads", "Objetivos y KPIs", "Informe inicial"],
    "OV": ["Documento de identidad del administrador", "Escrituras / CIF de la sociedad",
           "Descripción de la actividad (KYC)", "Contrato de domiciliación firmado", "Alta de dirección"],
}
DURATION_DAYS = {"AUT": 21, "VOZ": 14, "WEB": 30, "CRM": 21, "MKT": 10, "OV": 3}


def on_quote_accepted(session: Session, quote: Quote) -> Project:
    lead = session.get(Lead, quote.lead_id)
    assert lead is not None
    quote.status = "accepted"
    if state.GANADO in state.TRANSITIONS.get(lead.state, set()):
        state.transition(session, lead, state.GANADO, actor="operaciones", note=f"presupuesto {quote.id} aceptado")

    prefixes = sorted({l["sku"].split("-")[0] for l in quote.lines})
    checklist = [{"task": t, "area": p, "done": False} for p in prefixes for t in CHECKLISTS.get(p, [])]
    days = max((DURATION_DAYS.get(p, 14) for p in prefixes), default=14)
    project = Project(lead_id=lead.id, quote_id=quote.id, checklist=checklist,
                      requires_kyc=quote.requires_kyc, due_date=date.today() + timedelta(days=days),
                      status="blocked_kyc" if quote.requires_kyc else "onboarding")
    session.add(project)
    session.flush()

    if quote.requires_kyc:
        res = policy.evaluate("activate_virtual_office", {})
        policy.request_approval(session, "activate_virtual_office", "project", project.id, res,
                                payload={"company": lead.company, "note": "Verificar documentación KYC antes de activar"})

    from .finance import create_invoice_for_quote

    create_invoice_for_quote(session, quote)
    log_run(session, "operaciones", "open_project", entity_type="project", entity_id=project.id, decision="ok",
            detail={"areas": prefixes, "due": str(project.due_date)})
    return project


def overdue_projects(session: Session) -> list[Project]:
    return (session.query(Project)
            .filter(Project.status.in_(["onboarding", "in_progress"]), Project.due_date < date.today()).all())

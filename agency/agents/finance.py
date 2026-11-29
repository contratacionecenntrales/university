"""Agente de finanzas y control: facturas, cobros y alertas de gasto."""

from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy.orm import Session

from .. import policy
from ..audit import log_run
from ..models import Invoice, Quote, utcnow
from ..pricing import load_catalog


def create_invoice_for_quote(session: Session, quote: Quote) -> Invoice:
    """Primera factura: importe único + primera cuota mensual. Siempre cuadra con el presupuesto."""
    vat = load_catalog().vat_pct
    base = round(quote.one_off_total + quote.monthly_total, 2)
    inv = Invoice(
        lead_id=quote.lead_id, quote_id=quote.id, concept=f"Presupuesto {quote.id:05d} — alta de servicios",
        base_amount=base, vat_amount=round(base * vat / 100, 2), total=round(base * (1 + vat / 100), 2),
        due_date=date.today() + timedelta(days=15),
    )
    session.add(inv)
    session.flush()
    matches = quote.status == "accepted" and abs(base - (quote.one_off_total + quote.monthly_total)) < 0.01
    res = policy.check(session, "issue_invoice", {"matches_accepted_quote": matches})
    if res.allowed:
        inv.status = "issued"
    else:
        inv.status = "pending_approval"
        policy.request_approval(session, "issue_invoice", "invoice", inv.id, res,
                                payload={"total": inv.total, "concept": inv.concept})
    log_run(session, "finanzas", "create_invoice", entity_type="invoice", entity_id=inv.id,
            decision=res.decision.value, detail={"total": inv.total})
    return inv


def mark_paid(session: Session, invoice: Invoice) -> None:
    invoice.status = "paid"
    invoice.paid_at = utcnow()
    log_run(session, "finanzas", "payment_received", entity_type="invoice", entity_id=invoice.id, decision="ok")


def flag_overdue(session: Session) -> list[Invoice]:
    overdue = session.query(Invoice).filter(Invoice.status == "issued", Invoice.due_date < date.today()).all()
    for inv in overdue:
        inv.status = "overdue"
        log_run(session, "finanzas", "invoice_overdue", entity_type="invoice", entity_id=inv.id, decision="alert")
    return overdue

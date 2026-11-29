"""Generación del PDF de presupuesto (reportlab)."""

from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .models import Lead, Quote
from .settings import get_settings

BILLING_LABEL = {"one_off": "Pago único", "monthly": "Mensual", "hourly": "Por hora", "per_unit": "Por unidad"}


def _eur(x: float) -> str:
    s = f"{x:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return f"{s} €"


def render_quote_pdf(quote: Quote, lead: Lead, vat_pct: float = 21) -> str:
    out_dir = Path(get_settings().pdf_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"presupuesto-{quote.id:05d}.pdf"

    styles = getSampleStyleSheet()
    doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm)
    story = [
        Paragraph(f"Presupuesto nº {quote.id:05d}", styles["Title"]),
        Paragraph(f"Cliente: <b>{lead.company}</b>{' — ' + lead.contact_name if lead.contact_name else ''}", styles["Normal"]),
        Paragraph(f"Fecha: {date.today():%d/%m/%Y} · Válido hasta: {date.today() + timedelta(days=30):%d/%m/%Y}", styles["Normal"]),
        Spacer(1, 8 * mm),
    ]
    if quote.summary:
        story += [Paragraph(quote.summary, styles["BodyText"]), Spacer(1, 6 * mm)]

    rows = [["Servicio", "Tipo", "Cant.", "Precio", "Subtotal"]]
    for l in quote.lines:
        rows.append([Paragraph(l["name"], styles["BodyText"]), BILLING_LABEL[l["billing"]],
                     f"{l['qty']:g}", _eur(l["unit_price"]), _eur(l["subtotal"])])
    table = Table(rows, colWidths=[78 * mm, 24 * mm, 14 * mm, 28 * mm, 28 * mm])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1f2937")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("ALIGN", (2, 1), (-1, -1), "RIGHT"),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#d1d5db")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story += [table, Spacer(1, 6 * mm)]

    totals = []
    if quote.discount_pct:
        totals.append(f"Descuento aplicado: {quote.discount_pct:g}%")
    totals.append(f"Total pago único: <b>{_eur(quote.one_off_total)}</b> + IVA ({vat_pct:g}%)")
    if quote.monthly_total:
        totals.append(f"Cuota mensual: <b>{_eur(quote.monthly_total)}</b> + IVA")
    for t in totals:
        story.append(Paragraph(t, styles["Normal"]))
    if quote.requires_kyc:
        story += [Spacer(1, 4 * mm), Paragraph(
            "Los servicios de oficina virtual requieren identificación del titular y de la actividad "
            "(Ley 10/2010) antes de su activación. Permanencia mínima de 12 meses.", styles["Italic"])]
    story += [Spacer(1, 6 * mm), Paragraph(get_settings().company_legal_footer, styles["Italic"])]
    doc.build(story)
    return str(path)

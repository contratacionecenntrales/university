"""Cálculo DETERMINISTA de presupuestos a partir del catálogo.

El LLM solo propone SKUs + cantidades; los importes, márgenes y descuentos
salen siempre de aquí. Si algo no cuadra, se devuelven `violations` y el
presupuesto no puede enviarse.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, Field

from .settings import get_settings

Billing = Literal["one_off", "monthly", "hourly", "per_unit"]


class CatalogItem(BaseModel):
    sku: str
    line: str
    name: str
    billing: Billing
    price: float
    cost: float
    requires_kyc: bool = False
    min_qty: float = 1


class Pack(BaseModel):
    code: str
    name: str
    skus: list[str]
    discount_pct: float


class Catalog(BaseModel):
    currency: str = "EUR"
    vat_pct: float = 21
    min_margin_pct: float = 40
    max_discount_pct: float = 20
    items: list[CatalogItem]
    packs: list[Pack] = Field(default_factory=list)

    def get(self, sku: str) -> CatalogItem | None:
        return next((i for i in self.items if i.sku == sku), None)


@lru_cache
def load_catalog(path: str | None = None) -> Catalog:
    p = Path(path) if path else get_settings().catalog_path
    return Catalog.model_validate(yaml.safe_load(p.read_text(encoding="utf-8")))


class QuoteLineRequest(BaseModel):
    sku: str
    qty: float = 1


class QuoteLine(BaseModel):
    sku: str
    name: str
    billing: Billing
    qty: float
    unit_price: float
    subtotal: float


class QuoteResult(BaseModel):
    lines: list[QuoteLine]
    pack: str | None
    discount_pct: float
    one_off_total: float
    monthly_total: float
    variable_items: list[str]  # hourly/per_unit: se facturan por uso
    first_year_value: float
    margin_pct: float
    vat_pct: float
    requires_kyc: bool
    violations: list[str]

    @property
    def ok(self) -> bool:
        return not self.violations


def _r(x: float) -> float:
    return round(x + 1e-9, 2)


def calculate_quote(
    requested: list[QuoteLineRequest],
    extra_discount_pct: float = 0,
    catalog: Catalog | None = None,
) -> QuoteResult:
    cat = catalog or load_catalog()
    violations: list[str] = []
    lines: list[QuoteLine] = []
    cost_one_off = cost_monthly = 0.0
    requires_kyc = False

    seen: set[str] = set()
    for req in requested:
        item = cat.get(req.sku)
        if item is None:
            violations.append(f"SKU inexistente: {req.sku}")
            continue
        if req.sku in seen:
            violations.append(f"SKU duplicado: {req.sku}")
            continue
        seen.add(req.sku)
        if req.qty <= 0:
            violations.append(f"Cantidad no válida en {req.sku}")
            continue
        qty = req.qty
        # Para cuotas mensuales la cantidad son unidades (p.ej. 1 domiciliación);
        # la permanencia mínima (min_qty en meses) se aplica al valor anual.
        if item.billing != "monthly" and qty < item.min_qty:
            violations.append(f"{req.sku}: cantidad mínima {item.min_qty}")
        requires_kyc |= item.requires_kyc
        subtotal = _r(item.price * qty)
        lines.append(QuoteLine(sku=item.sku, name=item.name, billing=item.billing, qty=qty,
                               unit_price=item.price, subtotal=subtotal))
        if item.billing == "one_off":
            cost_one_off += item.cost * qty
        elif item.billing == "monthly":
            cost_monthly += item.cost * qty

    # Pack: se aplica el mayor descuento de pack cuyos SKUs estén todos incluidos
    pack = None
    pack_discount = 0.0
    for p in cat.packs:
        if set(p.skus) <= seen and p.discount_pct > pack_discount:
            pack, pack_discount = p.code, p.discount_pct

    if extra_discount_pct < 0:
        violations.append("Descuento negativo")
        extra_discount_pct = 0
    discount = pack_discount + extra_discount_pct
    if discount > cat.max_discount_pct:
        violations.append(f"Descuento total {discount}% supera el máximo absoluto {cat.max_discount_pct}%")

    factor = 1 - discount / 100
    one_off = _r(sum(l.subtotal for l in lines if l.billing == "one_off") * factor)
    monthly = _r(sum(l.subtotal for l in lines if l.billing == "monthly") * factor)
    first_year = _r(one_off + monthly * 12)
    cost_year = cost_one_off + cost_monthly * 12

    margin = _r((first_year - cost_year) / first_year * 100) if first_year > 0 else 0.0
    if not lines:
        violations.append("Presupuesto vacío")
    elif first_year > 0 and margin < cat.min_margin_pct:
        violations.append(f"Margen {margin}% por debajo del mínimo {cat.min_margin_pct}%")

    return QuoteResult(
        lines=lines,
        pack=pack,
        discount_pct=discount,
        one_off_total=one_off,
        monthly_total=monthly,
        variable_items=[l.sku for l in lines if l.billing in ("hourly", "per_unit")],
        first_year_value=first_year,
        margin_pct=margin,
        vat_pct=cat.vat_pct,
        requires_kyc=requires_kyc,
        violations=violations,
    )

"""Motor de políticas: decide si una acción es autónoma, requiere aprobación o se bloquea.

Las reglas viven en config/policies.yaml (editable sin tocar código).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy.orm import Session

from .models import Approval
from .settings import get_settings


class Decision(str, Enum):
    ALLOW = "allow"
    REQUIRE_APPROVAL = "require_approval"
    DENY = "deny"


@dataclass
class PolicyResult:
    decision: Decision
    reasons: list[str] = field(default_factory=list)
    phase_only: bool = False  # True si lo ÚNICO que impide la autonomía es la fase

    @property
    def allowed(self) -> bool:
        return self.decision == Decision.ALLOW


@lru_cache
def load_policies(path: str | None = None) -> dict[str, Any]:
    p = Path(path) if path else get_settings().policies_path
    return yaml.safe_load(p.read_text(encoding="utf-8"))


def limits() -> dict[str, Any]:
    return load_policies()["limits"]


def evaluate(action: str, context: dict[str, Any] | None = None, policies: dict[str, Any] | None = None) -> PolicyResult:
    """Evalúa una acción. `context` aporta datos (importe, descuento, intención, violaciones...)."""
    pol = policies or load_policies()
    ctx = context or {}
    rule = pol["actions"].get(action)
    if rule is None:
        return PolicyResult(Decision.DENY, [f"Acción desconocida '{action}': denegada por defecto"])

    # 1) Bloqueos duros: siempre ganan
    if ctx.get("violations"):
        return PolicyResult(Decision.DENY, list(ctx["violations"]))
    if ctx.get("suppressed"):
        return PolicyResult(Decision.DENY, ["Destinatario en lista de bajas/negra"])

    reasons: list[str] = []
    phase = pol.get("phase", 1)
    phase_blocked = phase < rule.get("autonomous_from_phase", 99)
    if phase_blocked:
        reasons.append(f"Fase {phase}: '{action}' aún requiere aprobación humana")

    # 2) Umbrales específicos
    if action == "send_quote":
        if ctx.get("first_year_value", 0) > rule.get("auto_max_first_year_eur", 0):
            reasons.append(f"Importe primer año {ctx['first_year_value']} € > umbral {rule['auto_max_first_year_eur']} €")
        if ctx.get("extra_discount_pct", 0) > rule.get("auto_max_discount_pct", 0):
            reasons.append(f"Descuento comercial {ctx['extra_discount_pct']}% > {rule['auto_max_discount_pct']}% autónomo")
        if ctx.get("requires_kyc"):
            reasons.append("Incluye oficina virtual: requiere KYC")
    if action == "reply_to_lead" and ctx.get("intent") in rule.get("require_approval_if_intent", []):
        reasons.append(f"Intención '{ctx['intent']}' requiere revisión humana")
    if action == "issue_invoice" and not ctx.get("matches_accepted_quote", False):
        reasons.append("La factura no coincide con un presupuesto aceptado")

    if reasons:
        return PolicyResult(Decision.REQUIRE_APPROVAL, reasons, phase_only=phase_blocked and len(reasons) == 1)
    return PolicyResult(Decision.ALLOW, ["Dentro de política"])


def check(session: Session, action: str, context: dict[str, Any] | None = None,
          policies: dict[str, Any] | None = None) -> PolicyResult:
    """Como `evaluate`, más AUTONOMÍA GANADA: si la acción solo está frenada por la fase y las
    últimas N aprobaciones humanas de esa acción fueron todas aprobadas, se permite sola.
    Umbrales de importe, KYC, intención, violaciones y bajas NO se pueden ganar: siguen mandando."""
    pol = policies or load_policies()
    result = evaluate(action, context, pol)
    n = pol["actions"].get(action, {}).get("graduate_after", 0)
    if result.decision != Decision.REQUIRE_APPROVAL or not result.phase_only or not n:
        return result
    last = (session.query(Approval.status).filter(Approval.action == action, Approval.status != "pending")
            .order_by(Approval.id.desc()).limit(n).all())
    if len(last) == n and all(s == "approved" for (s,) in last):
        return PolicyResult(Decision.ALLOW, [f"Autonomía ganada: {n} aprobaciones seguidas sin rechazo"])
    done = 0
    for (s,) in last:
        if s != "approved":
            break
        done += 1
    result.reasons.append(f"Autonomía ganada: {done}/{n} aprobaciones consecutivas")
    return result


def request_approval(session: Session, action: str, entity_type: str, entity_id: int | None,
                     result: PolicyResult, payload: dict | None = None) -> Approval:
    """Crea (sin duplicar) una solicitud de aprobación pendiente."""
    existing = (
        session.query(Approval)
        .filter_by(action=action, entity_type=entity_type, entity_id=entity_id, status="pending")
        .first()
    )
    if existing:
        return existing
    ap = Approval(action=action, entity_type=entity_type, entity_id=entity_id,
                  reason="; ".join(result.reasons), payload=payload or {})
    session.add(ap)
    session.flush()
    return ap

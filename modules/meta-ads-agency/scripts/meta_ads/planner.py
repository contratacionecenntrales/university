"""Planificador estratégico determinista (parte calculable del Agente 1 — Estratega).

De la unidad económica y el presupuesto saca: CPA máximo/objetivo, ROAS de equilibrio, volumen esperado,
evento de optimización recomendado, arquitectura (consolidada / testing / testing + escalado) y un
campaign spec esqueleto con TODO en PAUSED. Los copies quedan marcados como PENDIENTE para que el
Agente 2 (creativo) los complete: el validador bloquea cualquier spec con PENDIENTE.
"""
from __future__ import annotations

import datetime as dt
import math
import re
from typing import Any

from .hormozi import creatives_for, offer_audit

EVENT_LADDER = {
    "sales": ["PURCHASE", "INITIATED_CHECKOUT", "ADD_TO_CART", "VIEW_CONTENT"],
    "leads": ["LEAD", "COMPLETE_REGISTRATION", "VIEW_CONTENT"],
}
OBJECTIVE = {"sales": "OUTCOME_SALES", "leads": "OUTCOME_LEADS"}
DEFAULT_CTA = {"sales": "SHOP_NOW", "leads": "SIGN_UP"}
# Relación aproximada de coste entre escalones del embudo (heurística de agencia, para estimar volumen).
EVENT_COST_FACTOR = {"PURCHASE": 1.0, "INITIATED_CHECKOUT": 0.45, "ADD_TO_CART": 0.25, "VIEW_CONTENT": 0.06,
                     "LEAD": 1.0, "COMPLETE_REGISTRATION": 0.6}
ANGLES = ["DOLOR", "DESEO", "PRUEBA_SOCIAL", "OBJECION", "MECANISMO", "URGENCIA_OFERTA"]
MIN_WEEKLY_CONV = 25        # mínimo práctico para salir de aprendizaje
IDEAL_WEEKLY_CONV = 50


def _floor2(x: float) -> float:
    """Redondeo HACIA ABAJO a céntimos: el reparto nunca puede superar el presupuesto aprobado."""
    return math.floor(x * 100 + 1e-9) / 100


class PlanError(ValueError):
    pass


def _num(d: dict, k: str, required: bool = False, minimum: float = 0.0) -> float | None:
    v = d.get(k)
    if v in (None, ""):
        if required:
            raise PlanError(f"Falta '{k}'")
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise PlanError(f"'{k}' debe ser numérico (valor: {v!r})") from None
    if f < minimum or math.isnan(f) or math.isinf(f):
        raise PlanError(f"'{k}' debe ser ≥ {minimum}")
    return f


def _slug(s: str, n: int = 14) -> str:
    s = re.sub(r"[^A-Za-z0-9]+", "", (s or "").upper())
    return s[:n] or "X"


def plan(brief: dict[str, Any], today: dt.date | None = None) -> dict[str, Any]:
    """brief: business_type (sales|leads), aov, gross_margin (0-1 o %), target_cpa?, target_roas?,
    daily_budget, has_history (bool), weekly_conversions_hist?, country, product, link, currency,
    account_id?, pixel_id?, page_id?, concepts? (lista de ángulos)."""
    today = today or dt.date.today()
    btype = str(brief.get("business_type", "sales")).lower()
    if btype not in OBJECTIVE:
        raise PlanError("business_type debe ser 'sales' o 'leads'")
    budget = _num(brief, "daily_budget", required=True, minimum=1)
    aov = _num(brief, "aov")
    margin = _num(brief, "gross_margin")
    if margin is not None and margin > 1:
        margin = margin / 100
    if margin is not None and not 0 < margin <= 1:
        raise PlanError("gross_margin debe estar entre 0 y 1 (o 0–100 %)")
    target_cpa = _num(brief, "target_cpa")
    target_roas = _num(brief, "target_roas")
    warnings: list[str] = []

    # ---------------- Unidad económica
    cpa_max = aov * margin if aov and margin else None
    if not target_cpa:
        if cpa_max:
            target_cpa = round(cpa_max * 0.8, 2)
        elif target_roas and aov:
            target_cpa = round(aov / target_roas, 2)
        else:
            raise PlanError("Necesito target_cpa, o aov + gross_margin, o aov + target_roas")
    breakeven_roas = round(1 / margin, 2) if margin else None
    if btype == "sales" and not target_roas and breakeven_roas:
        target_roas = round(breakeven_roas * 1.3, 2)
    if cpa_max and target_cpa > cpa_max:
        warnings.append(f"CPA objetivo {target_cpa} > CPA máximo rentable {cpa_max:.2f}: perderás dinero en cada venta")

    # ---------------- Evento de optimización (subir escalones si no hay volumen)
    instant_form_mode = btype == "leads" and str(brief.get("lead_mode", "instant_form")) == "instant_form"
    ladder = ["LEAD"] if instant_form_mode else EVENT_LADDER[btype]   # el formulario optimiza a lead en Meta
    weekly_budget = budget * 7
    chosen, est_weekly = ladder[0], weekly_budget / target_cpa
    for ev in ladder:
        est = weekly_budget / (target_cpa * EVENT_COST_FACTOR[ev])
        chosen, est_weekly = ev, est
        if est >= MIN_WEEKLY_CONV:
            break
    if chosen != ladder[0]:
        warnings.append(f"Con {budget:.0f}/día solo saldrían ~{weekly_budget / target_cpa:.0f} {ladder[0]}/semana "
                        f"(< {MIN_WEEKLY_CONV}). Recomiendo optimizar a {chosen} hasta tener volumen, o subir presupuesto "
                        f"a ≥ {math.ceil(MIN_WEEKLY_CONV * target_cpa / 7)}/día.")
    if est_weekly < MIN_WEEKLY_CONV:
        warnings.append("Ni el escalón más alto alcanza 25 eventos/semana: valora presupuesto mayor o campaña de tráfico "
                        "cualificado temporal.")

    # ---------------- Arquitectura
    has_history = bool(brief.get("has_history"))
    concepts = [c for c in (brief.get("concepts") or ANGLES[:3]) if c in ANGLES] or ANGLES[:3]
    cpa_ev = target_cpa * EVENT_COST_FACTOR[chosen]
    max_test_adsets = int(budget // max(cpa_ev, 1e-9))
    campaigns: list[dict[str, Any]] = []
    # Consolidar si el presupuesto no da para 2× el CPA de NEGOCIO (aunque se optimice a un evento proxy más barato).
    if budget < target_cpa * 2 or max_test_adsets < 2:
        mode = "CONSOLIDADA"
        campaigns.append({"stage": "SCALE", "budget_type": "ADSET", "daily_budget": budget,
                          "adsets": [{"concept": "BROAD", "daily_budget": budget, "ads": max(3, len(concepts))}]})
        if budget < cpa_ev:
            warnings.append(f"Presupuesto diario {budget} < 1× CPA del evento ({cpa_ev:.2f}): el aprendizaje será lento")
    elif not has_history:
        mode = "TESTING"
        n = min(len(concepts), max_test_adsets, 5)
        per = _floor2(budget / n)
        campaigns.append({"stage": "TEST", "budget_type": "ADSET", "daily_budget": _floor2(per * n),
                          "adsets": [{"concept": c, "daily_budget": per, "ads": 3} for c in concepts[:n]]})
    else:
        mode = "TESTING+ESCALADO"
        test_budget = _floor2(budget * 0.25)
        n = max(1, min(len(concepts), int(test_budget // cpa_ev), 4))
        per = _floor2(test_budget / n)
        scale_budget = _floor2(budget - per * n)
        campaigns.append({"stage": "SCALE", "budget_type": "CAMPAIGN", "daily_budget": scale_budget,
                          "adsets": [{"concept": "GANADORES", "ads": 4}]})
        campaigns.append({"stage": "TEST", "budget_type": "ADSET", "daily_budget": _floor2(per * n),
                          "adsets": [{"concept": c, "daily_budget": per, "ads": 3} for c in concepts[:n]]})
        if per < cpa_ev:
            warnings.append(f"Cada ad set de test tendría {per}/día < 1× CPA ({cpa_ev:.2f}); reduce conceptos")

    total = round(sum(c["daily_budget"] for c in campaigns), 2)
    economics = {
        "aov": aov, "gross_margin": margin, "cpa_max": round(cpa_max, 2) if cpa_max else None,
        "target_cpa": target_cpa, "breakeven_roas": breakeven_roas, "target_roas": target_roas,
        "optimization_event": chosen, "event_cost_estimate": round(cpa_ev, 2),
        "expected_weekly_events": round(weekly_budget / cpa_ev, 1),
        "daily_budget": budget, "monthly_budget_estimate": round(budget * 30.4, 2),
    }
    if btype == "leads" and str(brief.get("lead_mode", "instant_form")) == "instant_form":
        economics["lead_mode"] = "instant_form"
        if not brief.get("lead_gen_form_id"):
            warnings.append("Formulario instantáneo sin lead_gen_form_id: crea el formulario (ver "
                            "templates/formulario-leads.md) y añade su ID; hasta entonces el spec queda BLOQUEADO.")
        if not brief.get("page_id"):
            warnings.append("Falta page_id: obligatorio para anuncios de formulario instantáneo.")
    specs = [_spec_for(brief, btype, c, economics, c["daily_budget"], today) for c in campaigns]
    if total > budget + 1e-9:  # no usar assert: se elimina con python -O
        raise PlanError(f"Error interno: el reparto ({total}) supera el presupuesto ({budget})")
    offer = brief.get("offer") if isinstance(brief.get("offer"), dict) else None
    return {"mode": mode, "economics": economics, "campaigns": campaigns, "warnings": warnings, "specs": specs,
            "offer_audit": offer_audit(offer) if offer else None,
            "next_steps": [
                "Completar copies con el agente meta-creative (los campos PENDIENTE bloquean la validación)",
                "Subir assets y rellenar image_hash/video_id",
                "Validar con scripts/validate_campaign_spec.py y presentar resumen para «OK, crea en pausa»",
            ]}


def _spec_for(brief: dict, btype: str, camp: dict, eco: dict, approved_total: float, today: dt.date) -> dict:
    date = today.strftime("%Y%m%d")
    market = _slug(brief.get("country", "ES"), 2)
    product = _slug(brief.get("product", "PRODUCTO"), 12)
    obj = "SALES" if btype == "sales" else "LEADS"
    pixel = str(brief.get("pixel_id", ""))
    country = str(brief.get("country", "ES")).upper()[:2]
    link = str(brief.get("link", "https://"))
    campaign: dict[str, Any] = {
        "name": f"{obj}_{camp['stage']}_{market}_{product}_{date}", "objective": OBJECTIVE[btype],
        "status": "PAUSED", "special_ad_categories": brief.get("special_ad_categories") or [], "buying_type": "AUCTION",
        "bid_strategy": "LOWEST_COST_WITHOUT_CAP",
    }
    if campaign["special_ad_categories"]:
        campaign["special_ad_category_country"] = [country]
    if camp["budget_type"] == "CAMPAIGN":
        campaign["daily_budget"] = camp["daily_budget"]
    instant_form = btype == "leads" and str(brief.get("lead_mode", "instant_form")) == "instant_form"
    form_id = str(brief.get("lead_gen_form_id") or "") or None
    offer = brief.get("offer") if isinstance(brief.get("offer"), dict) and brief["offer"].get("dream_outcome") else None
    concepts = [c for c in (brief.get("concepts") or []) if c in ANGLES]
    adsets, creatives, ads = [], [], []
    for i, a in enumerate(camp["adsets"]):
        key = f"as{i + 1}_{a['concept'].lower()}"
        adset: dict[str, Any] = {
            "key": key, "name": f"{camp['stage']}_{market}_BROAD_{_slug(a['concept'])}_{date}", "status": "PAUSED",
            "stage": camp["stage"], "optimization_goal": "OFFSITE_CONVERSIONS", "billing_event": "IMPRESSIONS",
            "promoted_object": {"pixel_id": pixel, "custom_event_type": eco["optimization_event"]},
            "targeting": {"geo_locations": {"countries": [country]}, "age_min": 18,
                          "targeting_automation": {"advantage_audience": 1}},
        }
        if instant_form:
            adset["optimization_goal"] = "QUALITY_LEAD" if brief.get("crm_connected") else "LEAD_GENERATION"
            adset["destination_type"] = "ON_AD"
            adset["promoted_object"] = {"page_id": str(brief.get("page_id", ""))}
        if camp["budget_type"] == "ADSET":
            adset["daily_budget"] = a["daily_budget"]
            adset["bid_strategy"] = "LOWEST_COST_WITHOUT_CAP"
        adsets.append(adset)
        angle = a["concept"] if a["concept"] in ANGLES else ANGLES[i % len(ANGLES)]
        if offer:
            # Copies reales con la metodología de oferta (Hook → Retain → Reward); varios hooks por concepto
            angles = [angle] if a["concept"] in ANGLES else (concepts or [angle])
            per = max(1, math.ceil(a["ads"] / len(angles)))
            gen = creatives_for(offer, angles, per, link, form_id or ("PENDIENTE" if instant_form else None),
                                DEFAULT_CTA[btype], prefix=f"c{i + 1}_")[: a["ads"]]
            for j, c in enumerate(gen):
                c["key"] = f"c{i + 1}_{j + 1}"
                creatives.append(c)
                ads.append({"name": f"AD_{c['angle']}_H{j + 1}", "adset_key": key, "creative_key": c["key"], "status": "PAUSED"})
            continue
        for j in range(a["ads"]):
            ck = f"c{i + 1}_{j + 1}"
            cr = {
                "key": ck, "name": f"VID_{angle}_H{j + 1}_V1", "format": "VIDEO_REEL", "angle": angle,
                "hook": "PENDIENTE", "primary_text": "PENDIENTE", "headline": "PENDIENTE", "description": "",
                "cta": DEFAULT_CTA[btype], "link": link,
                "url_tags": "utm_source=meta&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}",
            }
            if instant_form:
                cr["lead_gen_form_id"] = form_id or "PENDIENTE"
            creatives.append(cr)
            ads.append({"name": f"AD_{angle}_H{j + 1}", "adset_key": key, "creative_key": ck, "status": "PAUSED"})
    return {
        "meta": {"brief_ref": brief.get("product", ""), "currency": brief.get("currency", "EUR"),
                 "approved_budget_daily": approved_total,
                 "notes": f"Generado por planner ({camp['stage']}). "
                          + ("Copies generados con la metodología de oferta: revisar y subir assets." if offer
                             else "Completar copies y assets.")},
        "account_id": brief.get("account_id", "act_0"), "page_id": brief.get("page_id", ""),
        "instagram_actor_id": brief.get("instagram_actor_id", ""), "pixel_id": pixel,
        "kpi": {"type": "ROAS" if btype == "sales" and brief.get("kpi_type") == "ROAS" else "CPA",
                "target_cpa": eco["target_cpa"], "target_roas": eco["target_roas"]},
        "campaign": campaign, "adsets": adsets, "creatives": creatives, "ads": ads,
    }

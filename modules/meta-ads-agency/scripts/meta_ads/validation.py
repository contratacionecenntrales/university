"""Auditoría automática de un campaign spec (Agente 4, parte determinista)."""
from __future__ import annotations

import datetime as dt
import math
import re
from dataclasses import dataclass, field
from typing import Any

OBJECTIVES = {"OUTCOME_SALES", "OUTCOME_LEADS", "OUTCOME_ENGAGEMENT", "OUTCOME_TRAFFIC",
              "OUTCOME_AWARENESS", "OUTCOME_APP_PROMOTION"}
GOALS_BY_OBJECTIVE = {
    "OUTCOME_SALES": {"OFFSITE_CONVERSIONS", "VALUE", "LINK_CLICKS", "LANDING_PAGE_VIEWS", "CONVERSATIONS", "IMPRESSIONS", "REACH"},
    "OUTCOME_LEADS": {"OFFSITE_CONVERSIONS", "LEAD_GENERATION", "QUALITY_LEAD", "CONVERSATIONS", "LINK_CLICKS", "LANDING_PAGE_VIEWS"},
    "OUTCOME_TRAFFIC": {"LINK_CLICKS", "LANDING_PAGE_VIEWS", "IMPRESSIONS", "REACH", "CONVERSATIONS"},
    "OUTCOME_ENGAGEMENT": {"POST_ENGAGEMENT", "THRUPLAY", "CONVERSATIONS", "LINK_CLICKS", "IMPRESSIONS", "REACH"},
    "OUTCOME_AWARENESS": {"REACH", "IMPRESSIONS", "THRUPLAY"},
    "OUTCOME_APP_PROMOTION": {"APP_INSTALLS", "OFFSITE_CONVERSIONS", "VALUE", "LINK_CLICKS"},
}
CTAS = {"SHOP_NOW", "LEARN_MORE", "SIGN_UP", "SUBSCRIBE", "GET_OFFER", "BOOK_TRAVEL", "CONTACT_US", "DOWNLOAD",
        "APPLY_NOW", "GET_QUOTE", "ORDER_NOW", "WHATSAPP_MESSAGE", "SEND_MESSAGE", "BOOK_NOW", "BUY_NOW",
        "GET_STARTED", "SEE_MORE", "REQUEST_TIME", "INSTALL_APP", "WATCH_MORE", "DONATE_NOW", "NO_BUTTON"}
PLACEHOLDER_RE = re.compile(r"\b(PENDIENTE|TODO|TBD|LOREM|XXX)\b|\{\{\s*(?!campaign\.|adset\.|ad\.|placement|site_source)", re.I)
NAME_RE = re.compile(r"^[A-Z0-9]+(_[A-Za-z0-9\-]+){3,}$")

# (patrón, motivo). Riesgos habituales de rechazo por políticas de publicidad de Meta (ES/EN).
POLICY_PATTERNS: list[tuple[str, str]] = [
    (r"¿\s*(tienes|sufres|padeces|estás|eres|te sientes)\b", "Pregunta que puede afirmar atributos personales del usuario"),
    (r"\b(tu|tus)\s+(diabetes|deudas?|depresi[oó]n|ansiedad|sobrepeso|obesidad|calvicie|acn[eé]|enfermedad|divorcio|religi[oó]n)\b",
     "Referencia a atributo personal (salud/finanzas/vida privada)"),
    (r"\b(do you|are you)\s+(suffer|struggling|overweight|in debt|depressed)", "Personal attributes (EN)"),
    (r"garantizad[oa]s?|100\s?%\s*(seguro|efectivo|garantizado)|resultados? asegurados?", "Promesa de resultado garantizado"),
    (r"\bcura(r|s)?\b|\bmilagro(so)?\b", "Claim de salud no permitido"),
    (r"pierde\s+\d+\s*(kg|kilos|libras)|adelgaza\s+\d+", "Pérdida de peso con cifra/plazo"),
    (r"gana(r|s)?\s+[\d.,]+\s*(€|\$|euros|d[oó]lares).{0,25}(al|por|cada)\s+(d[ií]a|mes|semana)", "Promesa de ingresos"),
    (r"\bsin riesgo\b|\bdinero f[aá]cil\b|hazte rico", "Claim financiero engañoso"),
    (r"antes\s+y\s+despu[eé]s|before\s+and\s+after", "Antes/después: revisar que no sea engañoso"),
    (r"\b(solo hoy|últimas? \d+ unidades|quedan \d+)\b", "Urgencia: verificar que sea real y demostrable"),
]


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    policy: list[str] = field(default_factory=list)

    @property
    def verdict(self) -> str:
        if self.errors:
            return "BLOQUEADO"
        return "APROBADO CON CAMBIOS" if (self.warnings or self.policy) else "APROBADO"

    def as_dict(self) -> dict[str, Any]:
        return {"verdict": self.verdict, "all_paused": not any("PAUSED" in e for e in self.errors),
                "errors": self.errors, "warnings": self.warnings, "policy_risks": self.policy}


def _f(v: Any) -> float:
    try:
        f = float(v) if v is not None and not isinstance(v, bool) else 0.0
    except (TypeError, ValueError, OverflowError):
        return 0.0
    return f if math.isfinite(f) else 0.0


def _texts(c: dict) -> list[tuple[str, str]]:
    return [(k, str(c.get(k, ""))) for k in ("hook", "primary_text", "headline", "description") if c.get(k)]


def validate_spec(spec: dict[str, Any], account: dict[str, Any] | None = None) -> Report:
    r = Report()
    if not isinstance(spec, dict):
        r.errors.append("El spec debe ser un objeto JSON")
        return r
    account = account if isinstance(account, dict) else {}

    def as_dict(v: Any) -> dict:
        return v if isinstance(v, dict) else {}

    def as_list(name: str) -> list[dict]:
        v = spec.get(name) or []
        if not isinstance(v, list):
            r.errors.append(f"'{name}' debe ser una lista")
            return []
        bad = [x for x in v if not isinstance(x, dict)]
        if bad:
            r.errors.append(f"'{name}' contiene {len(bad)} elemento(s) que no son objetos")
        return [x for x in v if isinstance(x, dict)]

    camp = as_dict(spec.get("campaign"))
    adsets, creatives, ads = as_list("adsets"), as_list("creatives"), as_list("ads")
    meta = as_dict(spec.get("meta"))
    kpi = as_dict(spec.get("kpi")) or as_dict(account.get("kpi"))

    for k in ("meta", "account_id", "campaign", "adsets", "creatives", "ads"):
        if not spec.get(k):
            r.errors.append(f"Falta '{k}' en el spec")

    # ---------- A. Seguridad de gasto
    def need_paused(obj: dict, label: str) -> None:
        if str(obj.get("status", "")).upper() != "PAUSED":
            r.errors.append(f"{label}: status='{obj.get('status')}' — debe ser PAUSED")

    need_paused(camp, f"Campaña '{camp.get('name')}'")
    for a in adsets:
        need_paused(a, f"Ad set '{a.get('name')}'")
    for ad in ads:
        need_paused(ad, f"Anuncio '{ad.get('name')}'")

    if not re.match(r"^act_\d+$", str(spec.get("account_id", ""))):
        r.errors.append("account_id debe tener formato act_<números>")
    if account.get("ad_account_id") and spec.get("account_id") != account["ad_account_id"]:
        r.errors.append(f"account_id {spec.get('account_id')} ≠ cuenta configurada {account['ad_account_id']}")
    if account.get("currency") and meta.get("currency") and meta["currency"] != account["currency"]:
        r.errors.append(f"Moneda del spec {meta['currency']} ≠ moneda de la cuenta {account['currency']}")

    cbo = bool(camp.get("daily_budget") or camp.get("lifetime_budget"))
    if camp.get("lifetime_budget") and not camp.get("end_time"):
        r.errors.append("Campaña con lifetime_budget sin end_time")
    total_daily = _f(camp.get("daily_budget"))
    for a in adsets:
        has_budget = bool(a.get("daily_budget") or a.get("lifetime_budget"))
        if cbo and has_budget:
            r.errors.append(f"Ad set '{a.get('name')}' tiene presupuesto pero la campaña usa CBO")
        if not cbo and not has_budget:
            r.errors.append(f"Ad set '{a.get('name')}' sin presupuesto y la campaña no usa CBO")
        if a.get("lifetime_budget") and not a.get("end_time"):
            r.errors.append(f"Ad set '{a.get('name')}' con lifetime_budget sin end_time")
        if not cbo:
            total_daily += _f(a.get("daily_budget"))

    approved = _f(meta.get("approved_budget_daily"))
    if not approved:
        r.errors.append("meta.approved_budget_daily no definido: el humano debe aprobar un presupuesto diario")
    elif total_daily > approved + 1e-9:
        r.errors.append(f"Presupuesto diario total {total_daily:.2f} > aprobado {approved:.2f}")
    max_acc = as_dict(account.get("budget")).get("max_daily_account")
    if max_acc and total_daily > _f(max_acc):
        r.errors.append(f"Presupuesto diario total {total_daily:.2f} > tope de cuenta {max_acc}")
    max_as = as_dict(account.get("budget")).get("max_daily_per_adset")
    for a in adsets:
        if max_as and _f(a.get("daily_budget")) > _f(max_as):
            r.errors.append(f"Ad set '{a.get('name')}' supera el tope por ad set ({max_as})")

    # ---------- B. Coherencia estratégica
    objective = camp.get("objective") if isinstance(camp.get("objective"), str) else str(camp.get("objective"))
    if objective not in OBJECTIVES:
        r.errors.append(f"Objetivo '{objective}' no válido (usa objetivos ODAX OUTCOME_*)")
    target_cpa = _f(kpi.get("target_cpa"))
    for a in adsets:
        goal = a.get("optimization_goal") if isinstance(a.get("optimization_goal"), str) else str(a.get("optimization_goal"))
        if objective in GOALS_BY_OBJECTIVE and goal not in GOALS_BY_OBJECTIVE[objective]:
            r.errors.append(f"Ad set '{a.get('name')}': optimization_goal {goal} incompatible con {objective}")
        if goal in {"OFFSITE_CONVERSIONS", "VALUE"}:
            po = a.get("promoted_object") if isinstance(a.get("promoted_object"), dict) else {}
            if not (po.get("pixel_id") and po.get("custom_event_type")):
                r.errors.append(f"Ad set '{a.get('name')}': falta promoted_object.pixel_id/custom_event_type")
        if goal in {"LEAD_GENERATION", "QUALITY_LEAD"}:
            po = a.get("promoted_object") if isinstance(a.get("promoted_object"), dict) else {}
            if not str(po.get("page_id") or spec.get("page_id") or "").strip():
                r.errors.append(f"Ad set '{a.get('name')}': formulario instantáneo requiere promoted_object.page_id")
            if a.get("destination_type") not in (None, "ON_AD", "LEAD_FROM_MESSENGER", "LEAD_FROM_IG_DIRECT"):
                r.warnings.append(f"Ad set '{a.get('name')}': destination_type {a.get('destination_type')} inusual para formulario")
            for ad in ads:
                if str(ad.get("adset_key")) == str(a.get("key")):
                    cr = next((c for c in creatives if str(c.get("key")) == str(ad.get("creative_key"))), None)
                    fid = str((cr or {}).get("lead_gen_form_id") or "")
                    if cr is not None and not re.fullmatch(r"\d{5,}", fid):
                        r.errors.append(f"Anuncio '{ad.get('name')}': falta lead_gen_form_id válido (ID numérico del "
                                        "formulario instantáneo)")
        if objective == "OUTCOME_SALES" and goal in {"LINK_CLICKS", "LANDING_PAGE_VIEWS", "IMPRESSIONS", "REACH"}:
            r.warnings.append(f"Ad set '{a.get('name')}': campaña de ventas optimizando a {goal} (señal débil)")
        if not cbo and target_cpa and _f(a.get("daily_budget")) < target_cpa:
            r.warnings.append(f"Ad set '{a.get('name')}': presupuesto diario < 1× CPA objetivo ({target_cpa}); aprendizaje lento")
        bid = a.get("bid_amount")
        if bid and target_cpa and not (0.5 * target_cpa <= _f(bid) <= 3 * target_cpa):
            r.warnings.append(f"Ad set '{a.get('name')}': bid_amount {bid} fuera de 0.5–3× CPA objetivo")
        t = a.get("targeting") if isinstance(a.get("targeting"), dict) else {}
        if not t.get("geo_locations"):
            r.errors.append(f"Ad set '{a.get('name')}': targeting.geo_locations obligatorio")
        if camp.get("special_ad_categories") and (t.get("genders") or _f(t.get("age_min", 18)) > 18
                                                  or _f(t.get("age_max", 65)) < 65):
            r.errors.append(f"Ad set '{a.get('name')}': categoría especial no permite segmentar por edad/género")
    if target_cpa and total_daily and len(adsets) > max(1, int(total_daily / target_cpa)) + 1:
        r.warnings.append(f"{len(adsets)} ad sets para {total_daily:.0f}/día con CPA {target_cpa}: señal fragmentada, consolida")

    # Nomenclatura
    for label, name in [("Campaña", camp.get("name", ""))] + [("Ad set", a.get("name", "")) for a in adsets]:
        if name and not isinstance(name, str):
            r.errors.append(f"{label}: 'name' debe ser texto")
        elif name and not NAME_RE.match(name):
            r.warnings.append(f"{label} '{name}' no sigue la convención [OBJ]_[ETAPA]_[MERCADO]_[CONCEPTO]_[FECHA]")

    # Referencias
    adset_keys = {str(a.get("key")) for a in adsets}
    creative_keys = {str(c.get("key")) for c in creatives}
    for ad in ads:
        if str(ad.get("adset_key")) not in adset_keys:
            r.errors.append(f"Anuncio '{ad.get('name')}' referencia adset_key inexistente '{ad.get('adset_key')}'")
        if str(ad.get("creative_key")) not in creative_keys:
            r.errors.append(f"Anuncio '{ad.get('name')}' referencia creative_key inexistente '{ad.get('creative_key')}'")
    for k in adset_keys:
        n = sum(1 for ad in ads if str(ad.get("adset_key")) == k)
        if n < 2:
            r.warnings.append(f"Ad set '{k}' con {n} anuncio(s): mínimo recomendado 3")
        elif n > 8:
            r.warnings.append(f"Ad set '{k}' con {n} anuncios: > 8 diluye el gasto entre variaciones")

    # ---------- C/D. Creatividades, políticas, URLs
    for c in creatives:
        name = c.get("name", c.get("key"))
        link = str(c.get("link", ""))
        if not link.startswith("https://"):
            r.errors.append(f"Creative '{name}': link debe ser https:// ({link or 'vacío'})")
        if "utm_" not in link and "utm_" not in str(c.get("url_tags", "")):
            r.warnings.append(f"Creative '{name}': sin UTMs (url_tags)")
        if str(c.get("cta", "")).upper() not in CTAS:
            r.errors.append(f"Creative '{name}': CTA '{c.get('cta')}' no válido")
        if len(str(c.get("headline", ""))) > 40:
            r.warnings.append(f"Creative '{name}': headline > 40 caracteres (se truncará)")
        first_line = str(c.get("primary_text", "")).split("\n")[0]
        if len(first_line) > 125:
            r.warnings.append(f"Creative '{name}': primera línea > 125 caracteres (corte en 'Ver más')")
        if len(str(c.get("description", ""))) > 30:
            r.warnings.append(f"Creative '{name}': descripción > 30 caracteres")
        if not (c.get("image_hash") or c.get("image_url") or c.get("video_id")):
            r.warnings.append(f"Creative '{name}': sin asset (image_hash/image_url/video_id); requiere producción antes de crear el anuncio")
        for field_name, text in _texts(c):
            for pat, why in POLICY_PATTERNS:
                m = re.search(pat, text, re.I)
                if m:
                    r.policy.append(f"Creative '{name}' · {field_name}: «{m.group(0)}» → {why}")
    # ---------- E. Integridad del spec
    for label, coll, key in (("adset", adsets, "key"), ("creative", creatives, "key"), ("anuncio", ads, "name")):
        seen: set = set()
        for o in coll:
            v = str(o.get(key))
            if v in seen:
                r.errors.append(f"{label} duplicado: {key}='{v}'")
            seen.add(v)
    for label, obj, keys in [("Campaña", camp, ("daily_budget", "lifetime_budget"))] + \
            [(f"Ad set '{a.get('name')}'", a, ("daily_budget", "lifetime_budget", "bid_amount")) for a in adsets]:
        for k in keys:
            v = obj.get(k)
            if v is not None and (isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0):
                r.errors.append(f"{label}: {k} debe ser un número > 0 en unidades de moneda (valor: {v!r})")
    for a in adsets:
        t = a.get("targeting") if isinstance(a.get("targeting"), dict) else {}
        amin, amax = t.get("age_min", 18), t.get("age_max", 65)
        if not isinstance(amin, int) or not isinstance(amax, int) or amin < 13 or amax > 65 or amin > amax:
            r.errors.append(f"Ad set '{a.get('name')}': rango de edad no válido ({amin}-{amax}); Meta admite 13–65")
        elif amin < 18:
            r.warnings.append(f"Ad set '{a.get('name')}': edad mínima {amin} < 18 (muchos productos lo prohíben)")
        for k in ("start_time", "end_time"):
            if a.get(k):
                try:
                    when = dt.datetime.fromisoformat(str(a[k]).replace("Z", "+00:00"))
                    now = dt.datetime.now(when.tzinfo) if when.tzinfo else dt.datetime.now()
                    if k == "end_time" and when <= now:
                        r.errors.append(f"Ad set '{a.get('name')}': end_time en el pasado")
                    if k == "start_time" and when < now - dt.timedelta(minutes=5):
                        r.warnings.append(f"Ad set '{a.get('name')}': start_time en el pasado (empezaría al activar)")
                except ValueError:
                    r.errors.append(f"Ad set '{a.get('name')}': {k} no es una fecha ISO-8601 válida")
    if camp.get("special_ad_categories") and not camp.get("special_ad_category_country"):
        r.warnings.append("Categoría especial declarada sin special_ad_category_country (Meta lo exige: p. ej. [\"ES\"])")
    if spec.get("page_id") in (None, "", "000000000000000"):
        r.warnings.append("page_id vacío o de ejemplo: necesario para crear las creatividades")
    for c in creatives:
        name = c.get("name", c.get("key"))
        for k in ("hook", "primary_text", "headline", "description", "link"):
            if c.get(k) and PLACEHOLDER_RE.search(str(c[k])):
                r.errors.append(f"Creative '{name}': {k} contiene texto pendiente/placeholder")
        if not str(c.get("primary_text", "")).strip() or not str(c.get("headline", "")).strip():
            r.errors.append(f"Creative '{name}': primary_text y headline son obligatorios")
        fmt_ = str(c.get("format", ""))
        if fmt_.startswith("VIDEO") and (c.get("image_hash") or c.get("image_url")) and not c.get("video_id"):
            r.warnings.append(f"Creative '{name}': formato {fmt_} pero solo hay imagen")
        if fmt_ == "CAROUSEL":
            r.warnings.append(f"Creative '{name}': carrusel — create_from_spec crea anuncio de enlace simple; "
                              "créalo vía MCP/Ads Manager con child_attachments")
    return r

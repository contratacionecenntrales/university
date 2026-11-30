"""Análisis completo de un periodo: agrega, compara, decide y genera alertas.

Salida: dict serializable que consumen el dashboard HTML, el resumen Markdown, la app web y los agentes.
"""
from __future__ import annotations

from collections import defaultdict
from typing import Any

from .metrics import ADDITIVE, Row, aggregate, normalize, pct_change, totals
from .advanced import build_advanced
from .rules import ALL_DECISIONS, INSUFFICIENT, KILL, decide, reference_cpa

ACTION_ORDER = {d: i for i, d in enumerate(ALL_DECISIONS)}
SEVERITY_ORDER = {"critical": 0, "serious": 1, "warning": 2, "info": 3}
KPI_KEYS = ("spend", "impressions", "reach", "frequency", "cpm", "ctr_link", "cpc_link", "conversions",
            "cpa", "roas", "aov", "cvr", "hook_rate", "hold_rate", "conversion_value")


def is_retargeting(*names: str) -> bool:
    n = " ".join(x for x in names if x).upper()
    return any(t in n for t in ("RTG", "RETARG", "REMARK", "_WARM", "_HOT", "RETENTION"))


def _kpi_block(t: Row, tp: Row | None) -> dict[str, dict[str, Any]]:
    return {k: {"value": getattr(t, k), "delta": pct_change(getattr(t, k), getattr(tp, k)) if tp else None}
            for k in KPI_KEYS}


def analyze(current_raw: list[dict], previous_raw: list[dict] | None, account: dict[str, Any],
            rules: dict[str, Any], daily_raw: list[dict] | None = None,
            breakdown_raw: list[dict] | None = None, crm: list[dict] | None = None) -> dict[str, Any]:
    if not current_raw:
        raise ValueError("No hay filas de insights en el periodo actual")
    event = account.get("conversion_event") or "purchase"
    kpi = dict(account.get("kpi") or {})
    cur_rows = [normalize(r, event) for r in current_raw]
    prev_rows = [normalize(r, event) for r in (previous_raw or [])]

    level = cur_rows[0].level
    cur = aggregate(cur_rows)
    prev = {r.id: r for r in aggregate(prev_rows)}
    tot = totals(cur)
    tot_prev = totals(prev.values()) if prev else None

    account_aov = tot.aov or (tot_prev.aov if tot_prev else None)
    ref_cpa = reference_cpa(kpi, account_aov)

    # Serie diaria: --daily (nivel cuenta) o derivada de filas con date_start distintas.
    daily_src = [normalize(r, event, level="account") for r in daily_raw] if daily_raw else cur_rows
    by_day: dict[str, Row] = {}
    if len({r.date for r in daily_src} - {""}) > 1:
        groups: dict[str, list[Row]] = defaultdict(list)
        for r in daily_src:
            if r.date:
                groups[r.date].append(r)
        by_day = {d: totals(rs) for d, rs in sorted(groups.items())}

    items = []
    for r in cur:
        p = prev.get(r.id)
        dec = decide(r, p, kpi, rules, retargeting=is_retargeting(r.adset_name, r.campaign_name, r.name),
                     account_aov=account_aov)
        m = r.metrics()
        m.update({
            "decision": dec.action, "reasons": dec.reasons, "suggested": dec.suggested,
            "fatigue": dec.fatigue, "fatigue_signals": dec.fatigue_signals,
            "share_of_spend": (r.spend / tot.spend * 100) if tot.spend else 0.0,
            "delta": {k: pct_change(getattr(r, k), getattr(p, k)) if p else None
                      for k in ("spend", "cpa", "roas", "ctr_link", "cpm", "frequency", "hook_rate")},
        })
        items.append(m)
    items.sort(key=lambda x: (ACTION_ORDER.get(x["decision"], 9), -x["spend"]))

    # Agregado por campaña (gráfico)
    camp: dict[str, Row] = {}
    for r in cur:
        key = r.campaign_id or r.campaign_name or r.id
        c = camp.setdefault(key, Row(level="campaign", id=key, name=r.campaign_name or r.name))
        for f in ADDITIVE:
            setattr(c, f, getattr(c, f) + getattr(r, f))

    # ---------------- Alertas
    alerts: list[dict[str, str]] = []
    for it in items:
        if it["fatigue"]:
            alerts.append({"level": "serious",
                           "text": f"Fatiga creativa en «{it['name']}»: " + "; ".join(it["fatigue_signals"])})
        if it["conversions"] == 0 and ref_cpa and it["spend"] >= ref_cpa:
            alerts.append({"level": "critical", "text": f"«{it['name']}» gastó {it['spend']:.2f} sin conversiones"})
        st = (it.get("status") or "").upper()
        if "LIMITED" in st:
            alerts.append({"level": "warning",
                           "text": f"«{it['name']}» en aprendizaje limitado: consolidar ad sets o subir de evento"})
    if tot_prev:
        conv_ch = pct_change(tot.conversions, tot_prev.conversions)
        clicks_ch = pct_change(tot.link_clicks, tot_prev.link_clicks)
        if tot.conversions == 0 and tot_prev.conversions > 0:
            alerts.append({"level": "critical", "text": "Conversiones a 0 en el periodo: revisar píxel/CAPI y eventos"})
        elif conv_ch is not None and clicks_ch is not None and conv_ch <= -50 and clicks_ch > -20:
            alerts.append({"level": "critical",
                           "text": f"Conversiones {conv_ch:+.0f}% con clics {clicks_ch:+.0f}%: posible caída de "
                                   "tracking (píxel/CAPI) o problema en la landing"})
    if any(r.reach_approx for r in cur):
        alerts.append({"level": "info",
                       "text": "Alcance y frecuencia por anuncio aproximados (suma de filas diarias). Para decidir "
                               "por fatiga usa insights agregados del periodo (sin time_increment)."})
    if not ref_cpa:
        alerts.append({"level": "warning",
                       "text": "Sin CPA objetivo ni CPA implícito: las reglas de corte por gasto están desactivadas. "
                               "Define kpi.target_cpa (o target_roas con ventas con valor) en config/account.json"})
    top3 = sum(sorted((i["spend"] for i in items), reverse=True)[:3])
    if tot.spend and len(items) > 5 and top3 / tot.spend < 0.5:
        alerts.append({"level": "info", "text": "Gasto muy repartido (top 3 < 50 %): el algoritmo no encuentra "
                                                 "ganador claro; consolida anuncios/ad sets"})
    alerts.sort(key=lambda a: SEVERITY_ORDER.get(a["level"], 9))

    counts: dict[str, int] = defaultdict(int)
    for it in items:
        counts[it["decision"]] += 1
    wasted = sum(i["spend"] for i in items if i["decision"] == KILL)

    starts = sorted({r.date for r in cur_rows if r.date})
    stops = sorted({r.date_stop for r in cur_rows if r.date_stop})
    period = {"since": starts[0] if starts else "", "until": (stops or starts or [""])[-1], "has_comparison": bool(prev)}
    daily_list = [{"date": d, "spend": r.spend, "conversions": r.conversions, "cpa": r.cpa, "roas": r.roas,
                   "ctr_link": r.ctr_link, "cpm": r.cpm} for d, r in by_day.items()]
    bd_rows = [normalize(r, event, level="account") for r in breakdown_raw] if breakdown_raw else None
    advanced = build_advanced(cur_rows, items, tot, tot_prev, daily_list, period, account, rules, ref_cpa, bd_rows, crm)
    for fl in (advanced.get("lead_quality") or {}).get("flags", []):
        alerts.append({"level": "serious", "text": f"«{fl['name']}»: {fl['text']}"})
    if advanced["funnel"]["worst_step"]:
        f = advanced["funnel"]
        alerts.append({"level": "warning", "text": f"Paso débil del embudo: «{f['worst_step']}» "
                                                    f"{f['worst_gap_pct']:+.0f}% vs. benchmark"})
    eco = advanced["economics"]
    if eco.get("profitable") is False:
        alerts.append({"level": "critical", "text": f"Cuenta en pérdidas: contribución {eco['contribution']:.2f} "
                                                     f"(POAS {eco['poas']:.2f} < 1)"})
    alerts.sort(key=lambda a: SEVERITY_ORDER.get(a["level"], 9))
    return {
        "level": level,
        "account": {k: account.get(k) for k in ("account_name", "ad_account_id", "currency", "conversion_event")},
        "kpi_target": kpi,
        "reference_cpa": ref_cpa,
        "reference_cpa_is_implied": bool(ref_cpa) and not float(kpi.get("target_cpa") or 0),
        "period": period,
        "kpis": _kpi_block(tot, tot_prev),
        "reach_approx": tot.reach_approx,
        "daily": daily_list,
        "advanced": advanced,
        "campaigns": sorted([c.metrics() for c in camp.values()], key=lambda x: -x["spend"]),
        "items": items,
        "decision_counts": {d: counts[d] for d in ALL_DECISIONS if counts.get(d)},
        "spend_at_risk": wasted,
        "insufficient": counts.get(INSUFFICIENT, 0),
        "alerts": alerts,
    }

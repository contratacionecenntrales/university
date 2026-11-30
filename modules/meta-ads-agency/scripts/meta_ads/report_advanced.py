"""Render HTML de la zona «Métricas avanzadas» (usado por el dashboard estático; la app web la reutiliza vía iframe)."""
from __future__ import annotations

import html
from typing import Any

from .report_html_base import fmt

CSS = """
.adv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,520px),1fr));gap:12px}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px;min-width:0}
.panel.wide{grid-column:1/-1}
.panel h3{font-size:14px;margin:0 0 4px}.panel .sub{color:var(--text2);font-size:12px;margin:0 0 10px}
.mini{width:100%;border-collapse:collapse;min-width:0}.mini th,.mini td{padding:6px 6px;border-bottom:1px solid var(--border);
text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;font-size:13px}.mini th{font-size:11px;color:var(--text2);font-weight:600}
.mini td.l,.mini th.l{text-align:left;white-space:normal;min-width:110px}
.track{position:relative;height:10px;background:var(--grid);border-radius:5px;min-width:90px}
.fill{position:absolute;left:0;top:0;bottom:0;background:var(--series);border-radius:5px}
.mark{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--text)}
.ci{position:absolute;top:2px;bottom:2px;background:var(--series);opacity:.35;border-radius:3px}
.ci-dot{position:absolute;top:-1px;width:8px;height:12px;margin-left:-4px;border-radius:3px;background:var(--series)}
.tag{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;white-space:nowrap}
.tag.good{color:var(--good);background:var(--good-bg)}.tag.bad{color:var(--bad);background:var(--bad-bg)}
.tag.neutral{color:var(--text2);background:var(--grid)}
.kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:6px}
.kv div{background:var(--bg);border-radius:8px;padding:8px 10px}.kv b{display:block;font-size:17px;font-variant-numeric:tabular-nums}
.kv span{font-size:11px;color:var(--text2)}
.note{font-size:12px;color:var(--text2);margin:8px 0 0}
.scroll{overflow-x:auto}
.scatter .pt2{fill:var(--series);stroke:var(--surface);stroke-width:2}
"""


def _e(s: Any) -> str:
    return html.escape(str(s))


def _tag(kind: str, text: str, icon: str = "") -> str:
    return f'<span class="tag {kind}">{icon + " " if icon else ""}{_e(text)}</span>'


def _track(value_pct: float | None, max_pct: float, bench: float | None = None) -> str:
    if value_pct is None or max_pct <= 0:
        return ""
    w = max(1.5, min(100.0, value_pct / max_pct * 100))
    mk = f'<div class="mark" style="left:{min(100.0, bench / max_pct * 100):.1f}%" title="Benchmark {bench}%"></div>' if bench else ""
    return f'<div class="track"><div class="fill" style="width:{w:.1f}%"></div>{mk}</div>'


def _kv(items: list[tuple[str, str]]) -> str:
    return '<div class="kv">' + "".join(f"<div><span>{_e(k)}</span><b>{v}</b></div>" for k, v in items) + "</div>"


# ------------------------------------------------------------------------------------------------ bloques
def _economics(eco: dict, pac: dict | None, cur: str) -> str:
    items = [("Ingresos atribuidos", fmt(eco.get("revenue"), "money", cur)), ("ROAS", fmt(eco.get("roas"), "x"))]
    if eco.get("gross_margin"):
        contrib = eco.get("contribution")
        items += [("Beneficio bruto", fmt(eco.get("gross_profit"), "money", cur)),
                  ("Contribución (tras inversión)", fmt(contrib, "money", cur) + " " +
                   (_tag("good", "rentable", "▲") if eco.get("profitable") else _tag("bad", "pérdidas", "▼"))),
                  ("POAS", fmt(eco.get("poas"), "x")), ("ROAS de equilibrio", fmt(eco.get("breakeven_roas"), "x")),
                  ("CPA de equilibrio", fmt(eco.get("breakeven_cpa"), "money", cur)),
                  ("Contribución por conversión", fmt(eco.get("contribution_per_conversion"), "money", cur))]
    if eco.get("excess_cost_over_target") is not None:
        items.append(("Coste pagado sobre CPA objetivo", fmt(eco["excess_cost_over_target"], "money", cur)))
    items.append(("Inversión en anuncios a pausar", fmt(eco.get("spend_on_kill"), "money", cur)))
    note = ("" if eco.get("gross_margin") else
            '<p class="note">Añade <code>gross_margin</code> (p. ej. 0.6) en config/account.json para ver beneficio y POAS.</p>')
    pace = ""
    if pac:
        pace = (f'<h3 style="margin-top:12px">Proyección {_e(pac["month"])} al ritmo actual</h3>'
                f'<p class="sub">Basada en {pac["days_in_period"]} días · {pac["days_in_month"]} días del mes</p>' + _kv([
                    ("Inversión diaria media", fmt(pac["daily_spend"], "money", cur)),
                    ("Inversión del mes", fmt(pac["month_spend"], "money", cur)),
                    ("Conversiones del mes", fmt(pac["month_conversions"], "int")),
                    ("Ingresos del mes", fmt(pac["month_revenue"], "money", cur)),
                ] + ([("Contribución del mes", fmt(pac["month_contribution"], "money", cur))]
                     if pac.get("month_contribution") is not None else [])))
    return (f'<div class="panel"><h3>Rentabilidad real</h3><p class="sub">POAS = beneficio bruto / inversión. '
            f'≥ 1 significa que la publicidad se paga sola.</p>{_kv(items)}{note}{pace}</div>')


def _funnel(f: dict, cur: str) -> str:
    rows = []
    for s in f["steps"]:
        rate = s["rate_from_previous_pct"]
        status = ""
        if s["benchmark_pct"] and rate is not None:
            status = _tag("bad", "bajo benchmark", "▼") if s["below_benchmark"] else _tag("good", "ok", "✓")
        delta = s.get("rate_delta_pp")
        dtxt = f'{delta:+.2f} pp' if delta is not None else "—"
        max_pct = max(100.0, (s["benchmark_pct"] or 0) * 1.4) if s["field"] != "link_clicks" else 5.0
        rows.append(f'<tr><td class="l">{_e(s["label"])}</td><td>{fmt(s["count"], "int")}</td>'
                    f'<td>{fmt(rate, "pct") if rate is not None else "—"}</td>'
                    f'<td style="width:28%">{_track(rate, max_pct, s["benchmark_pct"])}</td>'
                    f'<td>{(str(s["benchmark_pct"]) + " %") if s["benchmark_pct"] else "—"}</td><td>{dtxt}</td>'
                    f'<td>{fmt(s["cost_per"], "money", cur)}</td><td class="l">{status}</td></tr>')
    worst = (f'<p class="note"><b>Paso débil:</b> {_e(f["worst_step"])} ({f["worst_gap_pct"]:+.0f} % vs. benchmark). '
             'Prioriza la optimización en ese punto.</p>' if f.get("worst_step") else
             '<p class="note">Ningún paso por debajo del benchmark configurado.</p>')
    return (f'<div class="panel wide"><h3>Embudo de conversión</h3><p class="sub">Tasa respecto al paso anterior · línea negra = '
            f'benchmark (config/decision_rules.json → benchmarks) · Δ vs. periodo anterior en puntos porcentuales</p>'
            f'<div class="scroll"><table class="mini"><thead><tr><th class="l">Paso</th><th>Volumen</th><th>Tasa</th><th></th>'
            f'<th>Bench.</th><th>Δ</th><th>Coste/paso</th><th class="l"></th></tr></thead><tbody>{"".join(rows)}</tbody>'
            f'</table></div>{worst}</div>')


def _video(v: dict | None) -> str:
    if not v:
        return ""
    rows = "".join(f'<tr><td class="l">{_e(c["step"])}</td><td>{fmt(c["views"], "int")}</td>'
                   f'<td>{fmt(c["pct_of_3s"], "pct")}</td><td style="width:45%">{_track(c["pct_of_3s"], 100)}</td></tr>'
                   for c in v["curve"])
    return (f'<div class="panel"><h3>Retención de video</h3><p class="sub">Hook rate {fmt(v["hook_rate_pct"], "pct")} · '
            f'Hold rate (ThruPlay / 3 s) {fmt(v["hold_rate_pct"], "pct")} · % sobre reproducciones de 3 s</p>'
            f'<div class="scroll"><table class="mini"><thead><tr><th class="l">Punto</th><th>Reproducciones</th><th>% de 3 s</th>'
            f'<th></th></tr></thead><tbody>{rows}</tbody></table></div>'
            f'<p class="note">La mayor caída entre dos puntos indica dónde se pierde la atención: recorta o reordena ese tramo.</p></div>')


def _dim_table(title: str, sub: str, groups: list[dict], cur: str, extra_col: bool = False) -> str:
    if not groups:
        return ""
    rows = []
    for g in groups:
        vt = g.get("vs_target")
        badge = {"mejor": _tag("good", "mejor", "▲"), "peor": _tag("bad", "peor", "▼"),
                 "en objetivo": _tag("neutral", "en objetivo")}.get(vt, "") if extra_col else ""
        rows.append(f'<tr><td class="l">{_e(g["key"])}{" <small>(" + str(g["ads"]) + ")</small>" if g.get("ads") else ""}</td>'
                    f'<td>{fmt(g["spend"], "money", cur)}</td><td style="width:18%">{_track(g["share_of_spend_pct"], 100)}</td>'
                    f'<td>{fmt(g["conversions"], "int")}</td><td>{fmt(g["cpa"], "money", cur)}</td><td>{fmt(g["roas"], "x")}</td>'
                    f'<td>{fmt(g["ctr_link"], "pct")}</td><td>{fmt(g["cpm"], "money", cur)}</td>'
                    + (f'<td class="l">{badge}</td>' if extra_col else "") + "</tr>")
    return (f'<div class="panel wide"><h3>{_e(title)}</h3><p class="sub">{_e(sub)}</p><div class="scroll"><table class="mini">'
            f'<thead><tr><th class="l">Grupo</th><th>Inversión</th><th>% gasto</th><th>Conv.</th><th>CPA</th><th>ROAS</th>'
            f'<th>CTR</th><th>CPM</th>{"<th class=l>vs. obj.</th>" if extra_col else ""}</tr></thead><tbody>{"".join(rows)}'
            f'</tbody></table></div></div>')


def _confidence(c: dict) -> str:
    rows_ok = [r for r in c["rows"] if r["ci_high_pct"] is not None]
    max_hi = max([r["ci_high_pct"] for r in rows_ok] + [1.0])
    rows = []
    for r in c["rows"]:
        v = r["verdict"]
        badge = (_tag("good", v, "▲") if v.endswith("mejor") else _tag("bad", v, "▼") if v.endswith("peor")
                 else _tag("neutral", v))
        bar = ""
        if r["ci_high_pct"] is not None:
            lo, hi, mid = (r["ci_low_pct"] / max_hi * 100, r["ci_high_pct"] / max_hi * 100, r["cvr_pct"] / max_hi * 100)
            bar = (f'<div class="track" style="background:transparent;border-bottom:1px solid var(--grid)">'
                   f'<div class="ci" style="left:{lo:.1f}%;width:{max(1, hi - lo):.1f}%"></div>'
                   f'<div class="ci-dot" style="left:{mid:.1f}%"></div></div>')
        ci = f'{fmt(r["ci_low_pct"], "pct")} – {fmt(r["ci_high_pct"], "pct")}' if r["ci_low_pct"] is not None else "—"
        pv = f'{r["p_value"]:.3f}' if r["p_value"] is not None else "—"
        rows.append(f'<tr><td class="l">{_e(r["name"])}</td><td>{fmt(r["clicks"], "int")}</td><td>{fmt(r["conversions"], "int")}</td>'
                    f'<td>{fmt(r["cvr_pct"], "pct")}</td><td>{ci}</td><td style="width:22%">{bar}</td><td>{pv}</td>'
                    f'<td class="l">{badge}</td></tr>')
    return (f'<div class="panel wide"><h3>Confianza estadística</h3><p class="sub">Tasa de conversión (conv./clics) con intervalo '
            f'de Wilson al {c["level"]:.0%} y test de dos proporciones contra el resto de la cuenta · mínimo '
            f'{c["min_clicks"]} clics</p><div class="scroll"><table class="mini"><thead><tr><th class="l">Anuncio</th>'
            f'<th>Clics</th><th>Conv.</th><th>CVR</th><th>IC</th><th></th><th>p</th><th class="l">Veredicto</th></tr></thead>'
            f'<tbody>{"".join(rows)}</tbody></table></div><p class="note">«No concluyente» = la diferencia puede ser azar: '
            f'no declares ganador todavía.</p></div>')


def _elasticity(e: dict, cur: str) -> str:
    if not e.get("available"):
        return (f'<div class="panel"><h3>Elasticidad del escalado</h3><p class="sub">¿Sube el CPA cuando gastas más?</p>'
                f'<p class="note">{_e(e.get("interpretation", ""))} ({e.get("days", 0)} días disponibles).</p></div>')
    pts = e["points"]
    W, H, L, B, T, R = 480, 200, 56, 28, 12, 12
    xs, ys = [p["spend"] for p in pts], [p["cpa"] for p in pts]
    x0, x1 = min(xs) * 0.95, max(xs) * 1.05
    y1 = max(ys) * 1.15
    sx = lambda v: L + (v - x0) / (x1 - x0 or 1) * (W - L - R)  # noqa: E731
    sy = lambda v: T + (1 - v / y1) * (H - T - B)  # noqa: E731
    dots = "".join(f'<circle class="pt2" cx="{sx(p["spend"]):.1f}" cy="{sy(p["cpa"]):.1f}" r="5" data-tip="'
                   f'Gasto {fmt(p["spend"], "money", cur)} · CPA {fmt(p["cpa"], "money", cur)}"><title>Gasto '
                   f'{fmt(p["spend"], "money", cur)} · CPA {fmt(p["cpa"], "money", cur)}</title></circle>' for p in pts)
    grid = "".join(f'<line class="grid" x1="{L}" x2="{W - R}" y1="{sy(y1 * f):.1f}" y2="{sy(y1 * f):.1f}"/>'
                   f'<text class="axis" x="{L - 6}" y="{sy(y1 * f) + 4:.1f}" text-anchor="end">{fmt(y1 * f, "dec")}</text>'
                   for f in (0, 0.5, 1))
    axes = (f'<text class="axis" x="{L}" y="{H - 6}">{fmt(x0, "dec")}</text>'
            f'<text class="axis" x="{W - R}" y="{H - 6}" text-anchor="end">{fmt(x1, "dec")} · gasto diario</text>')
    tone = "bad" if e["cpa_change_per_10pct_spend_pct"] > 3 and abs(e["correlation"]) >= 0.3 else "good"
    return (f'<div class="panel"><h3>Elasticidad del escalado</h3><p class="sub">Cada punto es un día: gasto vs. CPA · '
            f'elasticidad {e["elasticity"]:.2f} · correlación {e["correlation"]:.2f}</p>'
            f'<svg class="scatter" viewBox="0 0 {W} {H}" role="img" aria-label="Gasto diario frente a CPA">{grid}{axes}{dots}</svg>'
            f'<p class="note">{_tag(tone, f"+10 % gasto ≈ {e["cpa_change_per_10pct_spend_pct"]:+.1f} % CPA")} '
            f'{_e(e["interpretation"])}</p></div>')


def _concentration(c: dict, cur: str) -> str:
    if not c.get("n"):
        return ""
    share_conv = c.get("top20_conversion_share_pct")
    items = [("Anuncios que suman el 80 % del gasto", f'{c["ads_for_80pct_spend"]} de {c["n"]}'),
             (f'Top 20 % ({c["top20_count"]}) · % del gasto', fmt(c["top20_spend_share_pct"], "pct")),
             ("Top 20 % · % de conversiones", fmt(share_conv, "pct") if share_conv is not None else "—"),
             ("Anuncios «efectivos» (1/HHI)", fmt(c["effective_ads"], "dec"))]
    rows = "".join(f'<tr><td class="l">{_e(p["name"])}</td><td>{fmt(p["spend"], "money", cur)}</td>'
                   f'<td>{fmt(p["cum_share_pct"], "pct")}</td><td style="width:35%">{_track(p["cum_share_pct"], 100, 80)}</td></tr>'
                   for p in c["pareto"][:10])
    return (f'<div class="panel"><h3>Concentración del gasto (Pareto)</h3><p class="sub">Cuánto depende la cuenta de pocos '
            f'anuncios · línea = 80 %</p>{_kv(items)}<div class="scroll"><table class="mini"><thead><tr><th class="l">Anuncio</th><th>Inversión</th>'
            f'<th>% acumulado</th><th></th></tr></thead><tbody>{rows}</tbody></table></div>'
            f'<p class="note">Muy concentrado = riesgo si el ganador se fatiga: ten iteraciones listas.</p></div>')


def _lead_quality(q: dict | None, cur: str) -> str:
    if not q:
        return ('<div class="panel"><h3>Calidad de leads (CRM)</h3><p class="note">Sin datos del CRM. Pasa un CSV '
                '<code>anuncio, cualificados, ventas, ingresos</code> con <code>--crm</code> para medir coste por lead '
                'cualificado, coste por venta y ROAS real.</p></div>')
    items = [("Leads", fmt(q["leads"], "int")), ("Cualificados", fmt(q["qualified"], "int")),
             ("Tasa de calidad", fmt(q["quality_rate_pct"], "pct")), ("Coste por lead cualificado", fmt(q["cpql"], "money", cur)),
             ("Ventas", fmt(q["sales"], "int")), ("Coste por venta", fmt(q["cost_per_sale"], "money", cur)),
             ("Lead → venta", fmt(q["lead_to_sale_pct"], "pct")), ("ROAS real (CRM)", fmt(q["crm_roas"], "x"))]
    flagged = {f["name"] for f in q["flags"]}
    rows = "".join(
        f'<tr><td class="l">{_e(r["name"])}{" " + _tag("bad", "leads malos", "▼") if r["name"] in flagged else ""}</td>'
        f'<td>{fmt(r["leads"], "int")}</td><td>{fmt(r["cpl"], "money", cur)}</td><td>{fmt(r["qualified"], "int")}</td>'
        f'<td>{fmt(r["quality_rate_pct"], "pct")}</td><td>{fmt(r["cpql"], "money", cur)}</td><td>{fmt(r["sales"], "int")}</td>'
        f'<td>{fmt(r["cost_per_sale"], "money", cur)}</td><td>{fmt(r["crm_roas"], "x")}</td></tr>' for r in q["rows"])
    return (f'<div class="panel wide"><h3>Calidad de leads (CRM)</h3><p class="sub">{q["matched_ads"]} de {q["total_ads"]} '
            f'anuncios cruzados con el CRM · ordenado por coste por lead cualificado (lo que de verdad importa)</p>'
            f'{_kv(items)}<div class="scroll"><table class="mini"><thead><tr><th class="l">Anuncio</th><th>Leads</th>'
            f'<th>CPL</th><th>Cualif.</th><th>Calidad</th><th>CPQL</th><th>Ventas</th><th>Coste/venta</th><th>ROAS CRM</th>'
            f'</tr></thead><tbody>{rows}</tbody></table></div></div>')


def render_advanced(adv: dict[str, Any] | None, cur: str) -> str:
    if not adv:
        return ""
    cr = adv.get("creative") or {}
    blocks = [
        _economics(adv["economics"], adv.get("pacing"), cur),
        _concentration(adv["concentration"], cur),
        _funnel(adv["funnel"], cur),
        _lead_quality(adv.get("lead_quality"), cur),
        _dim_table("Rendimiento por ángulo", "Leído de la nomenclatura del anuncio (DOLOR, PRUEBA_SOCIAL…)", cr.get("angle", []), cur),
        _dim_table("Rendimiento por formato", "VID / IMG / CAR / UGC en el nombre del anuncio", cr.get("format", []), cur),
        _dim_table("Rendimiento por hook", "H1, H2… en el nombre del anuncio", cr.get("hook", []), cur),
        _confidence(adv["confidence"]),
        _elasticity(adv["elasticity"], cur),
        _video(adv.get("video")),
    ]
    for bd in adv.get("breakdowns") or []:
        blocks.append(_dim_table(f"Desglose por {bd['label'].lower()}", "vs. objetivo: CPA ≤ 0,9× (mejor) o > 1,2× (peor) "
                                 "del CPA de referencia, con gasto ≥ 1 CPA", bd["groups"], cur, extra_col=True))
    if not adv.get("breakdowns"):
        blocks.append('<div class="panel"><h3>Desgloses</h3><p class="note">Sin datos de desglose. Descárgalos con '
                      '<code>metaads fetch … --breakdowns</code> o sube un export con columnas Plataforma/Ubicación/Edad/Sexo.</p></div>')
    return (f'<section id="advanced"><h2>Métricas avanzadas</h2><div class="adv-grid">{"".join(b for b in blocks if b)}</div></section>')

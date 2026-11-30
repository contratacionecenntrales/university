"""Render del Meta Ads Command Center: HTML autocontenido (sin dependencias externas) + resumen Markdown."""
from __future__ import annotations

import html
from typing import Any

from .report_advanced import CSS as ADV_CSS, render_advanced
from .report_html_base import fmt, safe_json
from .rules import HOLD, INSUFFICIENT, ITERATE, KILL, SCALE

LOWER_IS_BETTER = {"cpa", "cpm", "cpc_link", "frequency"}
NEUTRAL = {"spend", "impressions", "reach"}
DECISION_STYLE = {
    SCALE: ("good", "▲"), HOLD: ("neutral", "●"), ITERATE: ("warning", "↻"),
    KILL: ("critical", "■"), INSUFFICIENT: ("muted", "…"),
}
KPI_TILES = [
    ("spend", "Inversión", "money"), ("conversions", "Conversiones", "int"), ("cpa", "CPA", "money"),
    ("roas", "ROAS", "x"), ("ctr_link", "CTR link", "pct"), ("cpm", "CPM", "money"),
    ("frequency", "Frecuencia", "dec"), ("hook_rate", "Hook rate", "pct"),
]


def _delta_html(key: str, d: float | None) -> str:
    if d is None:
        return '<span class="delta muted">sin comparación</span>'
    if key in NEUTRAL:
        cls = "neutral"
    else:
        good = (d < 0) if key in LOWER_IS_BETTER else (d > 0)
        cls = "good" if good else "bad"
        if abs(d) < 2:
            cls = "neutral"
    arrow = "▲" if d > 0 else "▼" if d < 0 else "■"
    label = {"good": "mejora", "bad": "empeora", "neutral": ""}[cls]
    return (f'<span class="delta {cls}"><span aria-hidden="true">{arrow}</span> {d:+.1f} % '
            f'<span class="sr">{label}</span></span>')


def _line_chart(points: list[tuple[str, float | None]], title: str, kind: str, cur: str,
                target: float | None = None) -> str:
    pts = [(d, v) for d, v in points if v is not None]
    if len(pts) < 2:
        return f'<figure class="chart"><figcaption>{title}</figcaption><p class="muted">Sin serie diaria suficiente.</p></figure>'
    W, H, L, R, T, B = 560, 200, 56, 16, 16, 28
    vals = [v for _, v in pts] + ([target] if target else [])
    vmax = max(vals) * 1.12 or 1
    xs = lambda i: L + i * (W - L - R) / (len(pts) - 1)  # noqa: E731
    ys = lambda v: T + (H - T - B) * (1 - v / vmax)  # noqa: E731
    grid = "".join(
        f'<line class="grid" x1="{L}" x2="{W - R}" y1="{ys(vmax * f):.1f}" y2="{ys(vmax * f):.1f}"/>'
        f'<text class="axis" x="{L - 6}" y="{ys(vmax * f) + 4:.1f}" text-anchor="end">{fmt(vmax * f, "dec" if kind != "int" else "int")}</text>'
        for f in (0, 0.5, 1))
    path = " ".join(f"{'M' if i == 0 else 'L'}{xs(i):.1f},{ys(v):.1f}" for i, (_, v) in enumerate(pts))
    xl = "".join(f'<text class="axis" x="{xs(i):.1f}" y="{H - 8}" text-anchor="middle">{d[5:]}</text>'
                 for i, (d, _) in enumerate(pts) if i in (0, len(pts) - 1) or (len(pts) <= 8))
    tgt = ""
    if target:
        tgt = (f'<line class="target" x1="{L}" x2="{W - R}" y1="{ys(target):.1f}" y2="{ys(target):.1f}"/>'
               f'<text class="axis" x="{L + 4}" y="{ys(target) + 14:.1f}" text-anchor="start">Objetivo {fmt(target, kind, cur)}</text>')
    hits = "".join(
        f'<g class="pt" data-tip="{d} · {fmt(v, kind, cur)}"><rect x="{xs(i) - 14:.1f}" y="{T}" width="28" height="{H - T - B}" fill="transparent"/>'
        f'<circle cx="{xs(i):.1f}" cy="{ys(v):.1f}" r="4"/></g>' for i, (d, v) in enumerate(pts))
    return (f'<figure class="chart"><figcaption>{title}</figcaption>'
            f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="{title}">{grid}{tgt}'
            f'<path class="line" d="{path}"/>{xl}{hits}</svg></figure>')


def _bar_chart(camps: list[dict], cur: str) -> str:
    camps = camps[:8]
    if not camps:
        return ""
    W, row, L, R = 560, 34, 210, 110
    H = row * len(camps) + 8
    vmax = max(c["spend"] for c in camps) or 1
    bars = []
    for i, c in enumerate(camps):
        y = 4 + i * row
        w = max(2, (W - L - R) * c["spend"] / vmax)
        name = html.escape(c["name"][:24] + ("…" if len(c["name"]) > 24 else ""))
        tip = html.escape(f'{c["name"]} · {fmt(c["spend"], "money", cur)} · CPA {fmt(c["cpa"], "money", cur)} · ROAS {fmt(c["roas"], "x")}')
        bars.append(
            f'<g class="bar" data-tip="{tip}"><rect x="0" y="{y}" width="{W}" height="{row - 4}" fill="transparent"/>'
            f'<text class="label" x="{L - 8}" y="{y + row / 2 + 2}" text-anchor="end">{name}</text>'
            f'<path d="M{L},{y + 6} h{w - 4:.1f} a4,4 0 0 1 4,4 v{row - 20} a4,4 0 0 1 -4,4 h-{w - 4:.1f} z"/>'
            f'<text class="value" x="{L + w + 6:.1f}" y="{y + row / 2 + 2}">{fmt(c["spend"], "money", cur)}</text></g>')
    return (f'<figure class="chart"><figcaption>Inversión por campaña</figcaption>'
            f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="Inversión por campaña">{"".join(bars)}</svg></figure>')


CSS = """
:root{color-scheme:light;--bg:#f6f6f4;--surface:#ffffff;--border:#e3e3df;--text:#191919;--text2:#666666;
--series:#257de0;--good:#0a7d1d;--good-bg:#e5f4e7;--bad:#c22f30;--bad-bg:#fbe9e9;--warning:#fbb315;--critical:#dc3c3d;
--serious:#f18a59;--neutral:#8a8a8a;--grid:#ececec;--target:#666666}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--bg:#111111;--surface:#191919;
--border:#2c2c2c;--text:#efefef;--text2:#9c9c9c;--series:#338ced;--good:#3fc256;--good-bg:#11301a;--bad:#eb6263;
--bad-bg:#3a1717;--neutral:#8a8a8a;--grid:#262626;--target:#9c9c9c}}
:root[data-theme="dark"]{color-scheme:dark;--bg:#111111;--surface:#191919;--border:#2c2c2c;--text:#efefef;--text2:#9c9c9c;
--series:#338ced;--good:#3fc256;--good-bg:#11301a;--bad:#eb6263;--bad-bg:#3a1717;--neutral:#8a8a8a;--grid:#262626;--target:#9c9c9c}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1180px;margin:0 auto;padding:24px 16px 48px}
header h1{font-size:22px;margin:0 0 4px}header p{margin:0;color:var(--text2)}
.badge-safe{display:inline-block;margin-top:8px;padding:3px 10px;border:1px solid var(--border);border-radius:999px;font-size:12px;color:var(--text2)}
section{margin-top:24px}h2{font-size:15px;margin:0 0 10px;text-transform:uppercase;letter-spacing:.04em;color:var(--text2)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.tile{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px}
.tile .k{color:var(--text2);font-size:12px}.tile .v{font-size:20px;white-space:nowrap;font-weight:650;margin:4px 0;font-variant-numeric:tabular-nums}
.tile .t{font-size:11px;color:var(--text2)}
.delta{font-size:12px;font-variant-numeric:tabular-nums;border-radius:6px;padding:1px 6px}
.delta.good{color:var(--good);background:var(--good-bg)}.delta.bad{color:var(--bad);background:var(--bad-bg)}
.delta.neutral,.delta.muted,.muted{color:var(--text2)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:12px}
.chart{margin:0;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px}
.chart figcaption{font-weight:600;margin-bottom:6px}.chart svg{width:100%;height:auto;display:block}
.grid{stroke:var(--grid);stroke-width:1}.axis{fill:var(--text2);font-size:11px}
.line{fill:none;stroke:var(--series);stroke-width:2;stroke-linejoin:round}
.pt circle{fill:var(--series);stroke:var(--surface);stroke-width:2;opacity:0}.pt:hover circle{opacity:1}
.target{stroke:var(--target);stroke-dasharray:4 4;stroke-width:1}
.bar path{fill:var(--series)}.bar:hover path{opacity:.85}.label,.value{fill:var(--text);font-size:11px}.value{fill:var(--text2)}
.alerts{list-style:none;padding:0;margin:0;display:grid;gap:6px}
.alerts li{background:var(--surface);border:1px solid var(--border);border-left:4px solid var(--neutral);border-radius:8px;padding:8px 12px}
.alerts li.critical{border-left-color:var(--critical)}.alerts li.serious{border-left-color:var(--serious)}.alerts li.warning{border-left-color:var(--warning)}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.filters button{font:inherit;font-size:12px;padding:5px 10px;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--text);cursor:pointer}
.filters button[aria-pressed="true"]{border-color:var(--text);font-weight:600}
.tablewrap{overflow-x:auto;background:var(--surface);border:1px solid var(--border);border-radius:12px}
table{border-collapse:collapse;width:100%;min-width:980px}th,td{padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;vertical-align:top;font-variant-numeric:tabular-nums;white-space:nowrap}
td.name,td.reasons{white-space:normal}
th{font-size:12px;color:var(--text2);font-weight:600;position:sticky;top:0;background:var(--surface)}
td.l,th.l{text-align:left}td.name{max-width:260px}td.name small{display:block;color:var(--text2)}
.dec{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-weight:600}
.dec i{font-style:normal;display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;font-size:10px;color:#fff}
.dec.good i{background:var(--good)}.dec.warning i{background:var(--warning);color:#191919}.dec.critical i{background:var(--critical)}
.dec.neutral i{background:var(--neutral)}.dec.muted i{background:transparent;border:1px solid var(--text2);color:var(--text2)}
.reasons{font-size:12px;color:var(--text2);text-align:left;min-width:240px;max-width:320px}
#tip{position:fixed;pointer-events:none;background:var(--text);color:var(--surface);padding:6px 9px;border-radius:6px;font-size:12px;opacity:0;transition:opacity .1s;z-index:9;max-width:320px}
footer{margin-top:28px;color:var(--text2);font-size:12px}
"""

JS = """
const tip=document.getElementById('tip');
document.querySelectorAll('[data-tip]').forEach(el=>{
 el.addEventListener('mousemove',e=>{tip.textContent=el.dataset.tip;tip.style.opacity=1;
  tip.style.left=Math.min(e.clientX+12,innerWidth-330)+'px';tip.style.top=(e.clientY+14)+'px'});
 el.addEventListener('mouseleave',()=>tip.style.opacity=0)});
document.querySelectorAll('.filters button').forEach(b=>b.addEventListener('click',()=>{
 document.querySelectorAll('.filters button').forEach(x=>x.setAttribute('aria-pressed',x===b));
 const f=b.dataset.f;document.querySelectorAll('#decisions tbody tr').forEach(tr=>{tr.hidden=!(f==='ALL'||tr.dataset.d===f)})}));
"""


def render_html(a: dict[str, Any], generated_at: str) -> str:
    cur = a["account"].get("currency") or ""
    k = a["kpis"]
    tgt = a["kpi_target"] or {}
    tiles = []
    for key, label, kind in KPI_TILES:
        v = k[key]["value"]
        target_txt = ""
        if key == "cpa" and tgt.get("target_cpa"):
            target_txt = f'<div class="t">Objetivo {fmt(tgt["target_cpa"], "money", cur)}</div>'
        if key == "roas" and tgt.get("target_roas"):
            target_txt = f'<div class="t">Objetivo {fmt(tgt["target_roas"], "x")}</div>'
        if key == "frequency" and a.get("reach_approx"):
            target_txt = '<div class="t">Aproximada (alcance sumado)</div>'
        tiles.append(f'<div class="tile"><div class="k">{label}</div><div class="v">{fmt(v, kind, cur)}</div>'
                     f'{_delta_html(key, k[key]["delta"])}{target_txt}</div>')

    daily = a["daily"]
    charts = [
        _line_chart([(d["date"], d["spend"]) for d in daily], "Inversión diaria", "money", cur),
        _line_chart([(d["date"], d["cpa"]) for d in daily], "CPA diario", "money", cur, tgt.get("target_cpa")),
        _bar_chart(a["campaigns"], cur),
    ]

    alerts = "".join(f'<li class="{x["level"]}">{html.escape(x["text"])}</li>' for x in a["alerts"]) \
        or '<li>Sin alertas en el periodo.</li>'

    counts = a["decision_counts"]
    filters = ['<button data-f="ALL" aria-pressed="true">Todos ({})</button>'.format(len(a["items"]))]
    for d in (KILL, SCALE, ITERATE, HOLD, INSUFFICIENT):
        if counts.get(d):
            filters.append(f'<button data-f="{d}" aria-pressed="false">{d.title()} ({counts[d]})</button>')

    rows = []
    for it in a["items"]:
        cls, icon = DECISION_STYLE.get(it["decision"], ("neutral", "●"))
        sub = " · ".join(html.escape(x) for x in (it.get("campaign_name"), it.get("adset_name")) if x)
        reasons = html.escape("; ".join(it["reasons"]))
        sugg = html.escape(it.get("suggested", ""))
        rows.append(
            f'<tr data-d="{it["decision"]}"><td class="l"><span class="dec {cls}"><i aria-hidden="true">{icon}</i>{it["decision"].title()}</span></td>'
            f'<td class="l name">{html.escape(it["name"])}<small>{sub}</small></td>'
            f'<td>{fmt(it["spend"], "money", cur)}</td><td>{fmt(it["conversions"], "int")}</td>'
            f'<td>{fmt(it["cpa"], "money", cur)}</td><td>{fmt(it["roas"], "x")}</td>'
            f'<td>{fmt(it["ctr_link"], "pct")}</td><td>{fmt(it["cpm"], "money", cur)}</td>'
            f'<td>{fmt(it["frequency"], "dec")}</td><td>{fmt(it["hook_rate"], "pct")}</td><td>{fmt(it["hold_rate"], "pct")}</td>'
            f'<td class="reasons">{reasons}<br><strong>→</strong> {sugg}</td></tr>')

    ref = a.get("reference_cpa")
    ref_note = (f" · CPA de referencia {fmt(ref, 'money', cur)}" + (" (implícito: AOV / ROAS objetivo)"
                if a.get("reference_cpa_is_implied") else "")) if ref else ""
    reach_note = " · Alcance/frecuencia aproximados (suma de filas)" if a.get("reach_approx") else ""
    acc = a["account"]
    title = f'Meta Ads Command Center · {html.escape(acc.get("account_name") or acc.get("ad_account_id") or "Cuenta")}'
    period = f'{a["period"]["since"]} → {a["period"]["until"]}' if a["period"]["since"] else "Periodo del export"
    comp = "vs. periodo anterior" if a["period"]["has_comparison"] else "sin periodo de comparación"
    return f"""<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Meta Ads Command Center</title><style>{CSS}{ADV_CSS}</style></head><body><main>
<header><h1>{title}</h1><p>{period} · {comp} · Evento: {html.escape(str(acc.get("conversion_event") or "—"))} · Nivel: {a["level"]}</p>
<span class="badge-safe">Solo lectura · las acciones son propuestas que requieren aprobación humana</span></header>
<section><h2>KPIs de la cuenta</h2><div class="tiles">{"".join(tiles)}</div></section>
<section><h2>Alertas</h2><ul class="alerts">{alerts}</ul></section>
<section><h2>Tendencias</h2><div class="charts">{"".join(charts)}</div></section>
<section><h2>Decisiones por {"anuncio" if a["level"] == "ad" else a["level"]}</h2><div class="filters">{"".join(filters)}</div>
<div class="tablewrap"><table id="decisions"><thead><tr><th class="l">Decisión</th><th class="l">Nombre</th><th>Inversión</th><th>Conv.</th><th>CPA</th><th>ROAS</th>
<th>CTR link</th><th>CPM</th><th>Frec.</th><th>Hook</th><th>Hold</th><th class="l">Motivo → acción propuesta</th></tr></thead>
<tbody>{"".join(rows)}</tbody></table></div></section>
{render_advanced(a.get("advanced"), cur)}
<footer>Generado {generated_at} · Umbrales: config/decision_rules.json{ref_note}{reach_note}</footer>
</main><div id="tip" role="tooltip"></div><script>{JS}</script>
<script type="application/json" id="data">{safe_json({"kpis": a["kpis"], "decision_counts": counts})}</script>
</body></html>"""


def render_markdown(a: dict[str, Any]) -> str:
    cur = a["account"].get("currency") or ""
    k = a["kpis"]
    lines = [f"# Meta Ads — Resumen {a['period']['since']} → {a['period']['until']}", ""]
    lines.append("| KPI | Valor | Δ vs. anterior |\n|---|---:|---:|")
    for key, label, kind in KPI_TILES:
        d = k[key]["delta"]
        lines.append(f"| {label} | {fmt(k[key]['value'], kind, cur)} | {'—' if d is None else f'{d:+.1f} %'} |")
    adv = a.get("advanced") or {}
    if adv:
        eco, f, el, pac = adv.get("economics", {}), adv.get("funnel", {}), adv.get("elasticity", {}), adv.get("pacing") or {}
        lines += ["", "## Métricas avanzadas"]
        if eco.get("gross_margin"):
            lines.append(f"- Rentabilidad: POAS {fmt(eco.get('poas'), 'x')} · contribución {fmt(eco.get('contribution'), 'money', cur)} "
                         f"· ROAS de equilibrio {fmt(eco.get('breakeven_roas'), 'x')} · CPA de equilibrio {fmt(eco.get('breakeven_cpa'), 'money', cur)}")
        if eco.get("excess_cost_over_target") is not None:
            lines.append(f"- Coste pagado por encima del CPA objetivo: {fmt(eco['excess_cost_over_target'], 'money', cur)}")
        if pac:
            lines.append(f"- Proyección {pac['month']}: inversión {fmt(pac['month_spend'], 'money', cur)} · "
                         f"{fmt(pac['month_conversions'], 'int')} conversiones")
        lines.append("- Embudo: " + " → ".join(f"{s_['label']} {fmt(s_['count'], 'int')}"
                                              + (f" ({fmt(s_['rate_from_previous_pct'], 'pct')})" if s_['rate_from_previous_pct'] is not None else "")
                                              for s_ in f.get("steps", [])))
        if f.get("worst_step"):
            lines.append(f"- Paso débil: {f['worst_step']} ({f['worst_gap_pct']:+.0f} % vs. benchmark)")
        if el.get("available"):
            lines.append(f"- Elasticidad: {el['interpretation']}")
        lq = adv.get("lead_quality")
        if lq:
            lines.append(f"- Calidad de leads (CRM): {fmt(lq['quality_rate_pct'], 'pct')} cualificados · CPQL "
                         f"{fmt(lq['cpql'], 'money', cur)} · coste por venta {fmt(lq['cost_per_sale'], 'money', cur)}")
        conf = (adv.get("confidence") or {}).get("rows", [])
        sig = [f"{r['name']} ({r['verdict'].split()[-1]})" for r in conf if r["verdict"].startswith("Significativamente")]
        if sig:
            lines.append("- Diferencias estadísticamente significativas: " + ", ".join(sig))
        for bd in adv.get("breakdowns") or []:
            bad = [g["key"] for g in bd["groups"] if g.get("vs_target") == "peor"]
            good = [g["key"] for g in bd["groups"] if g.get("vs_target") == "mejor"]
            if bad or good:
                lines.append(f"- {bd['label']}: mejor {', '.join(good) or '—'} · peor {', '.join(bad) or '—'}")
    lines += ["", "## Alertas"]
    lines += [f"- [{x['level']}] {x['text']}" for x in a["alerts"]] or ["- Sin alertas"]
    lines += ["", "## Acciones propuestas (requieren aprobación humana)", "",
              "| Decisión | Objeto | Inversión | CPA | ROAS | Motivo | Acción |", "|---|---|---:|---:|---:|---|---|"]
    for it in a["items"]:
        lines.append(f"| {it['decision']} | {it['name']} | {fmt(it['spend'], 'money', cur)} | {fmt(it['cpa'], 'money', cur)} | "
                     f"{fmt(it['roas'], 'x')} | {'; '.join(it['reasons'])} | {it['suggested']} |")
    return "\n".join(lines) + "\n"

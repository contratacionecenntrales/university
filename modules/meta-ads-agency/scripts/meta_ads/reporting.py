"""Servicio de reporting: de filas/archivos de insights a análisis + HTML + Markdown + JSON en disco."""
from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path
from typing import Any

from .analysis import analyze
from .csv_import import load_rows_any
from .report_html import render_html, render_markdown
from .rules import load_rules


def read_rows(path: str | Path | None, conversion_event: str = "purchase") -> list[dict] | None:
    if not path:
        return None
    p = Path(path)
    try:
        text = p.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        raise ValueError(f"No existe el archivo de insights: {p}") from None
    except UnicodeDecodeError:
        text = p.read_text(encoding="latin-1")  # exports antiguos de Excel
    try:
        return load_rows_any(text, conversion_event)
    except ValueError as e:
        raise ValueError(f"{p.name}: {e}") from None


def build_report(current: list[dict], previous: list[dict] | None, account: dict[str, Any],
                 out_dir: str | Path, daily: list[dict] | None = None, rules_path: str | None = None,
                 tag: str = "", breakdown: list[dict] | None = None, crm: list[dict] | None = None) -> dict[str, Any]:
    rules = load_rules(rules_path, account.get("decision_rules_overrides"))
    a = analyze(current, previous, account, rules, daily, breakdown, crm)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now()
    stamp = now.strftime("%Y-%m-%d_%H%M%S")
    safe_tag = re.sub(r"[^A-Za-z0-9_-]+", "", tag)[:40]
    base = f"{stamp}{'_' + safe_tag if safe_tag else ''}"
    paths = {
        "html": out / f"command-center_{base}.html",
        "md": out / f"resumen_{base}.md",
        "json": out / f"analysis_{base}.json",
    }
    paths["html"].write_text(render_html(a, now.strftime("%Y-%m-%d %H:%M")), encoding="utf-8")
    paths["md"].write_text(render_markdown(a), encoding="utf-8")
    paths["json"].write_text(json.dumps(a, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    return {"analysis": a, "paths": {k: str(v) for k, v in paths.items()}}


def console_summary(a: dict[str, Any]) -> str:
    k = a["kpis"]
    cur = a["account"].get("currency") or ""
    per = a["period"]
    period_txt = f"Periodo {per['since']} → {per['until']}" if per["since"] else "Periodo del export (sin fechas)"
    lines = [
        f"{period_txt} · Inversión {k['spend']['value']:.2f} {cur} · "
        f"Conv {k['conversions']['value']:.0f} · CPA {(k['cpa']['value'] or 0):.2f} · ROAS {(k['roas']['value'] or 0):.2f}",
        "Decisiones: " + (", ".join(f"{d}={n}" for d, n in a["decision_counts"].items()) or "—"),
    ]
    if a.get("spend_at_risk"):
        lines.append(f"Gasto en objetos a pausar: {a['spend_at_risk']:.2f} {cur}")
    lines += [f"  [{al['level']}] {al['text']}" for al in a["alerts"][:10]]
    return "\n".join(lines)

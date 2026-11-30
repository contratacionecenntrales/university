"""Utilidades de formato compartidas por los renderizadores HTML."""
from __future__ import annotations

import json
from typing import Any


def safe_json(obj: Any) -> str:
    """JSON seguro para incrustar en <script>: no se HTML-escapa (rompería el JSON) pero se neutraliza '</'."""
    return json.dumps(obj, default=str, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def fmt(v: Any, kind: str, cur: str = "") -> str:
    if v is None:
        return "—"
    if kind == "money":
        return f"{v:,.2f} {cur}".replace(",", "X").replace(".", ",").replace("X", ".").strip()
    if kind == "int":
        return f"{v:,.0f}".replace(",", ".")
    if kind == "pct":
        return f"{v:.2f} %".replace(".", ",")
    if kind == "x":
        return f"{v:.2f}×".replace(".", ",")
    return f"{v:.2f}".replace(".", ",")

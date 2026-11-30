"""Rutas y carga de configuración comunes."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
CONFIG_DIR = ROOT / "config"
REPORTS_DIR = ROOT / "reports"
RAW_DIR = ROOT / "data" / "raw"
SPECS_DIR = ROOT / "specs"
SAMPLE_DIR = ROOT / "data" / "sample"
ACCOUNT_PATH = CONFIG_DIR / "account.json"
ACCOUNT_EXAMPLE = CONFIG_DIR / "account.example.json"


def load_json(path: str | Path, label: str = "archivo") -> Any:
    p = Path(path)
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ValueError(f"No existe el {label}: {p}") from None
    except json.JSONDecodeError as e:
        raise ValueError(f"El {label} {p} no es JSON válido (línea {e.lineno}): {e.msg}") from None


def load_account(path: str | Path | None = None) -> dict[str, Any]:
    """Carga config/account.json; si no existe devuelve {} (el análisis funciona con defaults)."""
    p = Path(path) if path else ACCOUNT_PATH
    if not p.exists():
        return {}
    data = load_json(p, "config de cuenta")
    problems = check_account(data)
    if problems:
        raise ValueError("config de cuenta no válida: " + "; ".join(problems))
    return data


def check_account(data: Any) -> list[str]:
    if not isinstance(data, dict):
        return ["debe ser un objeto JSON"]
    out = []
    acc = data.get("ad_account_id")
    if acc and not re.fullmatch(r"act_\d+", str(acc)):
        out.append("ad_account_id debe tener formato act_<números>")
    cur = data.get("currency")
    if cur and not re.fullmatch(r"[A-Z]{3}", str(cur)):
        out.append("currency debe ser un código ISO de 3 letras (EUR, USD…)")
    gm = data.get("gross_margin")
    if gm is not None and (isinstance(gm, bool) or not isinstance(gm, (int, float)) or not 0 < gm <= 100):
        out.append("gross_margin debe ser un número entre 0 y 1 (o 0–100 %)")
    kpi = data.get("kpi", {})
    if kpi and not isinstance(kpi, dict):
        out.append("kpi debe ser un objeto")
    elif kpi:
        if str(kpi.get("type", "CPA")).upper() not in {"CPA", "ROAS"}:
            out.append("kpi.type debe ser CPA o ROAS")
        for k in ("target_cpa", "target_roas", "breakeven_roas", "aov"):
            v = kpi.get(k)
            if v is not None and (not isinstance(v, (int, float)) or isinstance(v, bool) or v < 0):
                out.append(f"kpi.{k} debe ser un número ≥ 0")
    return out

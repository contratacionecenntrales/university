#!/usr/bin/env python3
"""Meta Ads Command Center: convierte insights reales (MCP, Marketing API o export CSV de Ads Manager)
en dashboard + decisiones.

Entrada: JSON (lista de filas de insights tal como las devuelve Meta, o {"data": [...]}) o CSV/TSV de Ads Manager.
Salida en --out: command-center_<fecha>.html, resumen_<fecha>.md y analysis_<fecha>.json

Uso:
  python3 scripts/command_center.py --input data/raw/actual.json --compare data/raw/anterior.json \
      --account config/account.json --out reports/
  python3 scripts/command_center.py --input export_ads_manager.csv --account config/account.json
  python3 scripts/command_center.py --demo     # con datos de ejemplo ficticios de data/sample/
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from meta_ads.config import ACCOUNT_PATH, REPORTS_DIR, SAMPLE_DIR, load_account  # noqa: E402
from meta_ads.reporting import build_report, console_summary, read_rows  # noqa: E402
from meta_ads.rules import RulesError  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", help="Insights del periodo actual (JSON o CSV)")
    ap.add_argument("--compare", help="Insights del periodo anterior (mismo nivel)")
    ap.add_argument("--daily", help="Insights diarios de cuenta (time_increment=1), opcional")
    ap.add_argument("--breakdown", action="append", help="Insights con breakdowns (plataforma/ubicación, edad/sexo…); repetible")
    ap.add_argument("--crm", help="Resultados del CRM por anuncio (CSV/JSON: anuncio, cualificados, ventas, ingresos)")
    ap.add_argument("--account", help=f"Config de cuenta (por defecto {ACCOUNT_PATH.relative_to(ACCOUNT_PATH.parents[1])} si existe)")
    ap.add_argument("--rules", help="Ruta alternativa a decision_rules.json")
    ap.add_argument("--out", default=str(REPORTS_DIR))
    ap.add_argument("--demo", action="store_true", help="Usa los datos ficticios de data/sample/")
    args = ap.parse_args(argv)

    if args.demo:
        args.input = str(SAMPLE_DIR / "insights_current.json")
        args.compare = str(SAMPLE_DIR / "insights_previous.json")
        args.daily = str(SAMPLE_DIR / "insights_daily.json")
        args.breakdown = [str(SAMPLE_DIR / "insights_breakdown.json")]
        args.account = args.account or str(SAMPLE_DIR / "account_sample.json")
    if not args.input:
        ap.error("--input es obligatorio (o usa --demo)")

    try:
        account = load_account(args.account)
        event = account.get("conversion_event") or "purchase"
        current = read_rows(args.input, event) or []
        previous = read_rows(args.compare, event)
        daily = read_rows(args.daily, event)
        breakdown = [r for path in (args.breakdown or []) for r in (read_rows(path, event) or [])] or None
        crm = None
        if args.crm:
            from meta_ads.csv_import import load_crm_any
            crm = load_crm_any(Path(args.crm).read_text(encoding="utf-8-sig"))
        res = build_report(current, previous, account, args.out, daily, args.rules, breakdown=breakdown, crm=crm)
    except (ValueError, RulesError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    print(console_summary(res["analysis"]))
    print(f"Dashboard: {res['paths']['html']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

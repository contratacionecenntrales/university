#!/usr/bin/env python3
"""Auditoría determinista de un campaign spec antes de crearlo en PAUSED.

Uso:
  python3 scripts/validate_campaign_spec.py specs/mi_campana.json [--account config/account.json] [--json]

Código de salida: 0 = APROBADO / APROBADO CON CAMBIOS, 1 = BLOQUEADO.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from meta_ads.config import load_json  # noqa: E402
from meta_ads.validation import validate_spec  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("spec")
    ap.add_argument("--account", help="config/account.json con topes y moneda")
    ap.add_argument("--json", action="store_true", help="Salida JSON")
    args = ap.parse_args(argv)

    try:
        spec = load_json(args.spec, "spec")
        account = load_json(args.account, "config de cuenta") if args.account else None
    except ValueError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    rep = validate_spec(spec, account)

    if args.json:
        print(json.dumps(rep.as_dict(), ensure_ascii=False, indent=2))
    else:
        d = rep.as_dict()
        print(f"VEREDICTO: {d['verdict']}")
        print(f"Todos los objetos en PAUSED: {'SÍ' if d['all_paused'] else 'NO'}")
        for title, items in (("ERRORES BLOQUEANTES", rep.errors), ("ADVERTENCIAS", rep.warnings),
                             ("RIESGOS DE POLÍTICA", rep.policy)):
            print(f"\n{title} ({len(items)})")
            for i in items:
                print(f"  - {i}")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main())

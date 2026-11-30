#!/usr/bin/env python3
"""Crea una campaña completa EN PAUSA desde un campaign spec vía Marketing API (fallback del MCP).

Por defecto es DRY-RUN: muestra exactamente qué peticiones se enviarían, sin tocar la cuenta.
Con --execute crea los objetos, TODOS con status=PAUSED, y verifica leyendo de vuelta su estado. Nunca activa nada.

Uso:
  python3 scripts/create_from_spec.py specs/mi_campana.json --account config/account.json            # dry-run
  python3 scripts/create_from_spec.py specs/mi_campana.json --account config/account.json --execute  # crea en PAUSED
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from meta_ads.api_client import MetaAdsClient, MetaAPIError  # noqa: E402
from meta_ads.config import ROOT, load_json  # noqa: E402
from meta_ads.creator import create_from_spec  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("spec")
    ap.add_argument("--account", help="config/account.json")
    ap.add_argument("--execute", action="store_true", help="Enviar a Meta (crea en PAUSED). Sin esto: dry-run.")
    ap.add_argument("--out", default=str(ROOT / "reports"))
    args = ap.parse_args(argv)

    try:
        spec = load_json(args.spec, "spec")
        account = load_json(args.account, "account") if args.account else None
        client = MetaAdsClient(dry_run=not args.execute)
    except (ValueError, MetaAPIError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2

    summary = create_from_spec(spec, account, client)
    if summary["validation"]["errors"]:
        print("BLOQUEADO por auditoría:\n  - " + "\n  - ".join(summary["validation"]["errors"]))
        return 1

    out = Path(args.out) / f"created_{dt.datetime.now():%Y%m%d_%H%M%S}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    view = {k: summary[k] for k in ("mode", "all_status", "campaign_id", "adset_ids", "creative_ids", "ads",
                                    "creatives_without_asset", "error")}
    print(json.dumps(view, ensure_ascii=False, indent=2))
    print(f"\nDetalle guardado en {out}")
    if summary["creatives_without_asset"]:
        print(f"Aviso: {len(summary['creatives_without_asset'])} creatividad(es) sin asset no se crearon.")
    bad = [v for v in summary["verification"] if not v.get("ok")]
    if bad:
        print(f"ATENCIÓN: {len(bad)} objeto(s) no verificados como PAUSED: {bad}")
        return 3
    if summary["error"]:
        print(f"ERROR: {summary['error']}\nObjetos ya creados (todos en PAUSED): {summary['created_objects']}")
        return 4
    print("Todo quedó en PAUSED. La activación la realiza un humano en Ads Manager tras revisar.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

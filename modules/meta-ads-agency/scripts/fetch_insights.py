#!/usr/bin/env python3
"""Descarga insights reales vía Marketing API (fallback del MCP) y los guarda en data/raw/.

Uso:
  python3 scripts/fetch_insights.py --list-accounts
  python3 scripts/fetch_insights.py --account act_123 --since 2026-11-21 --until 2026-11-27 --level ad
  python3 scripts/fetch_insights.py --account act_123 --last 7 --level ad --compare --with-status --daily

Solo lectura (permiso ads_read). Imprime al final las rutas listas para command_center.py.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from meta_ads.api_client import MetaAdsClient, MetaAPIError  # noqa: E402
from meta_ads.config import RAW_DIR  # noqa: E402
from meta_ads.fetcher import fetch, resolve_period  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--account")
    ap.add_argument("--list-accounts", action="store_true", help="Lista las cuentas publicitarias accesibles")
    ap.add_argument("--since")
    ap.add_argument("--until")
    ap.add_argument("--last", type=int, help="Últimos N días completos (excluye hoy)")
    ap.add_argument("--level", default="ad", choices=["campaign", "adset", "ad"])
    ap.add_argument("--compare", action="store_true", help="Descarga también el periodo anterior equivalente")
    ap.add_argument("--daily", action="store_true", help="Serie diaria a nivel cuenta (time_increment=1)")
    ap.add_argument("--breakdowns", action="store_true", help="Desgloses plataforma/ubicación y edad/sexo (nivel cuenta)")
    ap.add_argument("--with-status", action="store_true", help="Añade effective_status a cada fila")
    ap.add_argument("--out", default=str(RAW_DIR))
    args = ap.parse_args(argv)

    try:
        client = MetaAdsClient(dry_run=False)
        if args.list_accounts:
            for a in client.me_adaccounts():
                print(f"{a.get('id')}\t{a.get('name')}\t{a.get('currency')}\t{a.get('timezone_name')}\testado={a.get('account_status')}")
            return 0
        if not args.account:
            ap.error("--account es obligatorio (o usa --list-accounts)")
        since, until = resolve_period(args.last, args.since, args.until)
        paths = fetch(client, args.account, since, until, args.level, args.compare, args.daily,
                      args.with_status, Path(args.out), breakdowns=args.breakdowns)
    except (ValueError, MetaAPIError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    for k, v in paths.items():
        print(f"{k:9s} {v}")
    cmd = f"python3 scripts/command_center.py --input {paths['current']}"
    if "previous" in paths:
        cmd += f" --compare {paths['previous']}"
    if "daily" in paths:
        cmd += f" --daily {paths['daily']}"
    if "breakdown" in paths:
        cmd += f" --breakdown {paths['breakdown']}"
    print(f"\nSiguiente paso:\n  {cmd}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

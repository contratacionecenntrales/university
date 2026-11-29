"""Utilidades de línea de comandos.

    python -m agency.cli demo           # carga leads de ejemplo y ejecuta un ciclo (usa LLM_ENABLED=false para no gastar)
    python -m agency.cli tick           # un ciclo de Jarvis
    python -m agency.cli review         # revisión diaria
    python -m agency.cli quote VOZ-SETUP VOZ-M [--discount 5]
"""

from __future__ import annotations

import argparse
import json

from .db import init_engine, session_scope


def main() -> None:
    ap = argparse.ArgumentParser(prog="agency")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("demo")
    sub.add_parser("tick")
    sub.add_parser("review")
    q = sub.add_parser("quote")
    q.add_argument("skus", nargs="+")
    q.add_argument("--discount", type=float, default=0)
    args = ap.parse_args()

    init_engine()
    from .agents import jarvis, prospector

    if args.cmd == "quote":
        from .pricing import QuoteLineRequest, calculate_quote

        r = calculate_quote([QuoteLineRequest(sku=s) for s in args.skus], args.discount)
        print(json.dumps(r.model_dump(), indent=2, ensure_ascii=False))
        return
    with session_scope() as s:
        if args.cmd == "demo":
            print(prospector.ingest(s, [
                prospector.LeadIn(company="Clínica Dental Sol", email="info@clinicasol-demo.es",
                                  sector="clínica dental", city="Madrid"),
                prospector.LeadIn(company="Inmobiliaria Centro", email="info@inmocentro-demo.es",
                                  sector="inmobiliaria", city="Valencia"),
                prospector.LeadIn(company="Metalúrgica Norte", email="hola@metalnorte-demo.es", sector="metalurgia"),
            ], source="demo"))
            print(jarvis.tick(s))
        elif args.cmd == "tick":
            print(jarvis.tick(s))
        elif args.cmd == "review":
            print(jarvis.daily_review(s).model_dump_json(indent=2))


if __name__ == "__main__":
    main()

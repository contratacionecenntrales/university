#!/usr/bin/env python3
"""metaads — CLI unificada del Sistema Experto de Meta Ads.

  python3 scripts/metaads.py serve [--port 8765] [--open]   App web local (Command Center)
  python3 scripts/metaads.py doctor                          Diagnóstico de instalación y configuración
  python3 scripts/metaads.py demo                            Dashboard con datos ficticios
  python3 scripts/metaads.py report  --input X [--compare Y] [--daily Z]
  python3 scripts/metaads.py fetch   --account act_X --last 7 --compare --daily --with-status
  python3 scripts/metaads.py plan    brief.json [--out specs/]
  python3 scripts/metaads.py validate spec.json
  python3 scripts/metaads.py create   spec.json [--execute]   (todo en PAUSED; dry-run por defecto)
  python3 scripts/metaads.py autopilot [--execute]           Ciclo diario: medir → pausar perdedores → iterar → proponer
  python3 scripts/metaads.py offer offer.json                Auditoría de oferta (Ecuación de Valor, Grand Slam, hooks)
  python3 scripts/metaads.py sample                          Regenera data/sample/
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def cmd_doctor(_: list[str]) -> int:
    from meta_ads import config
    from meta_ads.api_client import MetaAdsClient, MetaAPIError
    from meta_ads.rules import RulesError, load_rules

    ok = True

    def line(state: str, msg: str) -> None:
        print(f"  [{state}] {msg}")

    print("Meta Ads — diagnóstico\n")
    line("OK" if sys.version_info >= (3, 10) else "KO", f"Python {sys.version.split()[0]} (≥ 3.10)")
    ok &= sys.version_info >= (3, 10)
    try:
        load_rules()
        line("OK", "config/decision_rules.json válido")
    except RulesError as e:
        ok = False
        line("KO", str(e))
    if config.ACCOUNT_PATH.exists():
        try:
            acc = config.load_account()
            missing = [k for k in ("ad_account_id", "currency", "conversion_event") if not acc.get(k)]
            kpi = acc.get("kpi") or {}
            if not (kpi.get("target_cpa") or kpi.get("target_roas")):
                missing.append("kpi.target_cpa|target_roas")
            line("OK" if not missing else "!!", "config/account.json" + (f" — faltan: {', '.join(missing)}" if missing else ""))
        except ValueError as e:
            ok = False
            line("KO", str(e))
    else:
        line("!!", "config/account.json no existe → cp config/account.example.json config/account.json")
    mcp = config.ROOT / ".mcp.json"
    try:
        servers = json.loads(mcp.read_text(encoding="utf-8")).get("mcpServers", {})
        url = servers.get("meta-ads", {}).get("url")
        line("OK" if url == "https://mcp.facebook.com/ads" else "!!", f".mcp.json → meta-ads = {url}")
    except (OSError, ValueError):
        line("KO", ".mcp.json ausente o no válido")
        ok = False
    hook = config.ROOT / ".claude" / "hooks" / "guard_meta_spend.py"
    line("OK" if hook.exists() else "KO", "Hook de seguridad .claude/hooks/guard_meta_spend.py")
    ok &= hook.exists()
    try:
        c = MetaAdsClient(dry_run=True)
        if c.token:
            line("OK", f"META_ACCESS_TOKEN presente · Graph {c.version}")
            try:
                accs = MetaAdsClient(dry_run=False).me_adaccounts()
                line("OK", f"Conexión a Marketing API: {len(accs)} cuenta(s) accesibles")
            except MetaAPIError as e:
                line("!!", f"No se pudo consultar la API: {e}")
        else:
            line("--", "Sin META_ACCESS_TOKEN (opcional: solo para el fallback de Marketing API)")
    except MetaAPIError as e:
        ok = False
        line("KO", str(e))
    print("\nResultado:", "LISTO" if ok else "HAY PROBLEMAS")
    return 0 if ok else 1


def cmd_serve(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="metaads serve")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--open", action="store_true", help="Abre el navegador")
    a = ap.parse_args(argv)
    from meta_ads.webapp import serve
    serve(a.host, a.port, a.open)
    return 0


def cmd_plan(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="metaads plan", description="brief.json → plan + specs en PAUSED")
    ap.add_argument("brief")
    ap.add_argument("--out", help="Directorio donde guardar los specs generados")
    a = ap.parse_args(argv)
    from meta_ads.config import load_json
    from meta_ads.planner import PlanError, plan
    try:
        p = plan(load_json(a.brief, "brief"))
    except (ValueError, PlanError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    print(json.dumps({k: p[k] for k in ("mode", "economics", "campaigns", "warnings", "next_steps")},
                     ensure_ascii=False, indent=2))
    if a.out:
        out = Path(a.out)
        out.mkdir(parents=True, exist_ok=True)
        for s in p["specs"]:
            f = out / f"{s['campaign']['name']}.json"
            f.write_text(json.dumps(s, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"Spec guardado: {f}")
    return 0


def cmd_autopilot(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="metaads autopilot", description=(
        "Ciclo diario. Sin --execute es una simulación completa. Con --execute pausa perdedores y crea iteraciones "
        "EN PAUSA solo si account.autopilot lo permite. Nunca activa ni sube presupuestos."))
    ap.add_argument("--account", help="config/account.json (por defecto)")
    ap.add_argument("--input", help="Insights del periodo (si se omite, se descargan por API con token)")
    ap.add_argument("--compare")
    ap.add_argument("--daily")
    ap.add_argument("--breakdown", action="append")
    ap.add_argument("--crm")
    ap.add_argument("--last", type=int, default=7)
    ap.add_argument("--execute", action="store_true")
    ap.add_argument("--out", default=None)
    a = ap.parse_args(argv)
    from meta_ads import autopilot, config
    from meta_ads.api_client import MetaAdsClient, MetaAPIError
    from meta_ads.csv_import import load_crm_any
    from meta_ads.fetcher import fetch, resolve_period
    from meta_ads.reporting import build_report, read_rows
    from meta_ads.rules import RulesError
    out = Path(a.out or config.REPORTS_DIR)
    try:
        acc = config.load_account(a.account)
        if not acc.get("ad_account_id"):
            raise ValueError("Configura ad_account_id en config/account.json")
        ev = acc.get("conversion_event") or "purchase"
        client = None
        if a.input:
            cur, prev, daily = read_rows(a.input, ev), read_rows(a.compare, ev), read_rows(a.daily, ev)
            bd = [r for p in (a.breakdown or []) for r in (read_rows(p, ev) or [])] or None
        else:
            reader = MetaAdsClient(dry_run=False)
            since, until = resolve_period(a.last, None, None)
            paths = fetch(reader, acc["ad_account_id"], since, until, compare=True, daily=True, with_status=True,
                          breakdowns=True)
            load = lambda k: json.loads(Path(paths[k]).read_text(encoding="utf-8")) if k in paths else None  # noqa: E731
            cur, prev, daily, bd = load("current"), load("previous"), load("daily"), load("breakdown")
        crm = load_crm_any(Path(a.crm).read_text(encoding="utf-8-sig")) if a.crm else None
        rep = build_report(cur or [], prev, acc, out, daily, breakdown=bd, crm=crm, tag="autopilot")
        if a.execute:
            client = MetaAdsClient(dry_run=False)
        plan = autopilot.run(rep["analysis"], acc, client, out)
    except (ValueError, RulesError, MetaAPIError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    print(autopilot.render_markdown(plan))
    print(f"Dashboard: {rep['paths']['html']}")
    print("Modo:", "EJECUCIÓN REAL" if plan["executed"] else "SIMULACIÓN (añade --execute para aplicar las acciones AUTO)")
    return 0


def cmd_offer(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="metaads offer", description="Auditoría de oferta con la metodología Hormozi")
    ap.add_argument("offer", help="JSON con la oferta (ver templates/oferta-hormozi.json)")
    a = ap.parse_args(argv)
    from meta_ads.config import load_json
    from meta_ads.hormozi import hooks, offer_audit
    try:
        offer = load_json(a.offer, "oferta")
    except ValueError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    res = offer_audit(offer)
    res["hooks"] = hooks(offer, 12)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    cmd, rest = argv[0], argv[1:]
    if cmd == "doctor":
        return cmd_doctor(rest)
    if cmd == "serve":
        return cmd_serve(rest)
    if cmd == "plan":
        return cmd_plan(rest)
    if cmd == "autopilot":
        return cmd_autopilot(rest)
    if cmd == "offer":
        return cmd_offer(rest)
    if cmd in ("report", "demo"):
        import command_center
        return command_center.main(rest + (["--demo"] if cmd == "demo" else []))
    if cmd == "fetch":
        import fetch_insights
        return fetch_insights.main(rest)
    if cmd == "validate":
        import validate_campaign_spec
        return validate_campaign_spec.main(rest)
    if cmd == "create":
        import create_from_spec
        return create_from_spec.main(rest)
    if cmd == "sample":
        import make_sample_data
        make_sample_data.main()
        return 0
    print(f"Comando desconocido: {cmd}\n{__doc__}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())

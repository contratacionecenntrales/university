"""Autopiloto diario de la agencia: medir → corregir → parar → probar → proponer escalado.

Qué hace SOLO (si la persona lo habilitó en config/account.json → "autopilot"):
  * PAUSAR anuncios con decisión PAUSAR (pausar reduce gasto), con salvaguardas.
  * CREAR EN PAUSA iteraciones de copy (mismo asset, hook nuevo con la metodología de oferta) para anuncios
    fatigados/en ITERAR y para ganadores (More → Better). No gastan nada hasta que alguien las active.
Qué NUNCA hace: activar anuncios, subir presupuestos, cambiar pujas. Eso queda en `pending_approvals`.

Salvaguardas (si falla cualquiera, no se ejecuta ninguna acción automática, solo propuestas):
  * autopilot.enabled debe ser true; cada acción tiene su propio interruptor (auto_pause, auto_create_iterations).
  * Datos frescos (fin del periodo ≤ max_data_age_days) y sin alerta de tracking roto.
  * Nunca deja un ad set de escalado/retargeting con menos de min_active_ads_per_adset anuncios activos
    (en ad sets de TEST sí apaga el concepto perdedor: pause_losing_test_adsets).
  * Máximo de pausas y de iteraciones por ejecución. Lista de anuncios protegidos.
"""
from __future__ import annotations

import datetime as dt
import json
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

from .api_client import MetaAdsClient, MetaAPIError, SpendSafetyError
from .creator import clone_ad_with_new_copy
from .hormozi import ad_copy, hooks, more_better_new
from .rules import ITERATE, KILL, SCALE, load_rules

DEFAULTS = {
    "enabled": False, "auto_pause": False, "auto_create_iterations": False,
    "max_pauses_per_run": 3, "max_iterations_per_run": 4, "iterations_per_ad": 2,
    "min_active_ads_per_adset": 1, "max_data_age_days": 2, "protect": [],
    "pause_losing_test_adsets": True,   # en ad sets de TEST, un concepto perdedor se apaga entero (testing estructurado)
}
ACTIVE_STATES = {"ACTIVE", "ACTIVE_LEARNING", "LEARNING_LIMITED", "IN_PROCESS", "WITH_ISSUES", ""}


def settings(account: dict[str, Any]) -> dict[str, Any]:
    cfg = {**DEFAULTS, **(account.get("autopilot") or {})}
    for k in ("max_pauses_per_run", "max_iterations_per_run", "iterations_per_ad", "min_active_ads_per_adset",
              "max_data_age_days"):
        try:
            cfg[k] = max(0, int(cfg[k]))
        except (TypeError, ValueError):
            cfg[k] = DEFAULTS[k]
    cfg["min_active_ads_per_adset"] = max(1, cfg["min_active_ads_per_adset"])
    cfg["protect"] = [str(p).lower() for p in cfg.get("protect") or []]
    return cfg


def _gates(analysis: dict[str, Any], cfg: dict[str, Any], today: dt.date) -> list[str]:
    problems = []
    if not cfg["enabled"]:
        problems.append("Autopiloto deshabilitado (account.autopilot.enabled = false)")
    if analysis.get("level") != "ad":
        problems.append("El análisis no es a nivel anuncio: no se puede actuar con precisión")
    until = (analysis.get("period") or {}).get("until") or ""
    try:
        age = (today - dt.date.fromisoformat(until)).days
        if age > cfg["max_data_age_days"]:
            problems.append(f"Datos con {age} días de antigüedad (> {cfg['max_data_age_days']}): no se actúa con datos viejos")
    except ValueError:
        problems.append("Periodo del análisis desconocido: no se puede comprobar la frescura de los datos")
    for al in analysis.get("alerts", []):
        if al["level"] == "critical" and re.search(r"tracking|Conversiones a 0", al["text"], re.I):
            problems.append(f"Posible tracking roto («{al['text'][:80]}»): no se pausa nada hasta revisarlo")
    return problems


def _protected(item: dict, cfg: dict) -> bool:
    name = str(item.get("name", "")).lower()
    return any(p and p in name for p in cfg["protect"])


def plan_actions(analysis: dict[str, Any], account: dict[str, Any], today: dt.date | None = None) -> dict[str, Any]:
    """Decide (sin ejecutar) qué hacer hoy. Determinista y testeable."""
    today = today or dt.date.today()
    cfg = settings(account)
    gates = _gates(analysis, cfg, today)
    items = [i for i in analysis.get("items", []) if i.get("level") == "ad"]
    offer = account.get("offer") if isinstance(account.get("offer"), dict) else None

    # Anuncios activos por ad set (estado desconocido = se asume activo, por prudencia)
    active_by_adset: dict[str, int] = defaultdict(int)
    for i in items:
        if str(i.get("status") or "").upper() in ACTIVE_STATES:
            active_by_adset[i.get("adset_id") or i.get("adset_name") or "?"] += 1

    actions: list[dict[str, Any]] = []
    pauses = 0
    for i in sorted((x for x in items if x["decision"] == KILL), key=lambda x: -x["spend"]):
        adset = i.get("adset_id") or i.get("adset_name") or "?"
        base = {"type": "PAUSE", "ad_id": i["id"], "ad_name": i["name"], "adset": i.get("adset_name"),
                "spend": i["spend"], "reason": "; ".join(i["reasons"])}
        status = str(i.get("status") or "").upper()
        if status and status not in ACTIVE_STATES:
            actions.append({**base, "mode": "OMITIDA", "why": f"Ya no está activo ({status})"})
            continue
        if _protected(i, cfg):
            actions.append({**base, "mode": "PROPUESTA", "why": "Anuncio protegido: requiere decisión humana"})
            continue
        is_test_adset = bool(re.search(r"(^|_)TEST(_|$)", str(i.get("adset_name") or "").upper()))
        if active_by_adset[adset] - 1 < cfg["min_active_ads_per_adset"] and not (
                is_test_adset and cfg["pause_losing_test_adsets"]):
            actions.append({**base, "mode": "PROPUESTA", "why": "Es el último anuncio activo del ad set: pausarlo pararía "
                                                                "el conjunto. Revisa y lanza una iteración antes."})
            continue
        if gates or not cfg["auto_pause"] or pauses >= cfg["max_pauses_per_run"]:
            why = gates[0] if gates else ("auto_pause desactivado" if not cfg["auto_pause"]
                                          else f"Límite de {cfg['max_pauses_per_run']} pausas por ejecución")
            actions.append({**base, "mode": "PROPUESTA", "why": why})
            continue
        actions.append({**base, "mode": "AUTO"})
        active_by_adset[adset] -= 1
        pauses += 1

    # Escalado: siempre propuesta (aumenta gasto)
    step = load_rules(None, account.get("decision_rules_overrides"))["scale"]["budget_step_pct"]
    for i in (x for x in items if x["decision"] == SCALE):
        actions.append({"type": "SCALE", "mode": "PROPUESTA", "ad_id": i["id"], "ad_name": i["name"],
                        "adset": i.get("adset_name"), "adset_id": i.get("adset_id"),
                        "proposal": f"Subir el presupuesto del ad set «{i.get('adset_name')}» un +{step}% "
                                    "(o duplicar el ganador en la campaña de escalado)",
                        "reason": "; ".join(i["reasons"]), "why": "Aumentar gasto requiere aprobación humana"})

    # Iteraciones (Better): copy nuevo sobre el asset de anuncios en ITERAR/fatiga y de ganadores
    iters = 0
    sources = [x for x in items if x["decision"] == ITERATE or x.get("fatigue")] + \
              [x for x in items if x["decision"] == SCALE]
    seen = set()
    for i in sources:
        if i["id"] in seen:
            continue
        seen.add(i["id"])
        angle = _angle_of(i["name"])
        variants = _variants(offer, angle, i["name"], cfg["iterations_per_ad"]) if offer else []
        base = {"type": "ITERATE", "source_ad_id": i["id"], "source_ad_name": i["name"], "adset_id": i.get("adset_id"),
                "adset": i.get("adset_name"), "angle": angle, "variants": variants,
                "reason": "Ganador: probar nuevos hooks sobre el mismo asset (More → Better)" if i["decision"] == SCALE
                else "; ".join(i["reasons"])}
        if not offer:
            actions.append({**base, "mode": "PROPUESTA", "why": "Sin account.offer: define la oferta para generar copies"})
        elif gates or not cfg["auto_create_iterations"] or iters >= cfg["max_iterations_per_run"]:
            why = gates[0] if gates else ("auto_create_iterations desactivado" if not cfg["auto_create_iterations"]
                                          else f"Límite de {cfg['max_iterations_per_run']} iteraciones por ejecución")
            actions.append({**base, "mode": "PROPUESTA", "why": why})
        else:
            actions.append({**base, "mode": "AUTO"})
            iters += 1

    summary = {"decisions": [{"name": i["name"], "decision": i["decision"]} for i in items]}
    return {"date": today.isoformat(), "settings": cfg, "gates": gates, "actions": actions,
            "more_better_new": more_better_new(summary),
            "counts": {k: sum(1 for a in actions if a["type"] == k) for k in ("PAUSE", "SCALE", "ITERATE")}}


ANGLE_FROM_NAME = [("DOLOR", r"DOLOR|PAIN"), ("DESEO", r"DESEO|DESIRE"), ("PRUEBA_SOCIAL", r"PRUEBA|SOCIAL|TESTIMONI|UGC"),
                   ("OBJECION", r"OBJECION|PRECIO"), ("MECANISMO", r"MECANISMO|DEMO"), ("URGENCIA_OFERTA", r"OFERTA|URGENCIA|BF|PROMO")]


def _angle_of(name: str) -> str:
    up = (name or "").upper()
    return next((a for a, pat in ANGLE_FROM_NAME if re.search(pat, up)), "DESEO")


def _variants(offer: dict, angle: str, source_name: str, n: int) -> list[dict[str, str]]:
    pool = [h for h in hooks(offer, 50) if h["angle"] == angle] or hooks(offer, 50)
    lead_ad = bool(offer.get("lead_magnet"))
    out = []
    stamp = dt.date.today().strftime("%m%d")
    base = re.sub(r"[^A-Z0-9_]+", "_", source_name.upper())[:40].strip("_")
    for k, h in enumerate(pool[:n]):
        cp = ad_copy(offer, h["hook"], angle, lead_ad)
        out.append({"name": f"{base}_IT{stamp}{k + 1}", **{x: cp[x] for x in ("hook", "primary_text", "headline", "description")}})
    return out


def execute_actions(plan: dict[str, Any], client: MetaAdsClient | None, account_id: str) -> dict[str, Any]:
    """Ejecuta SOLO las acciones en modo AUTO. Sin cliente (o dry-run) registra lo que haría."""
    for a in plan["actions"]:
        if a["mode"] != "AUTO":
            continue
        if client is None or client.dry_run:
            a["result"] = "SIMULADO (no se envió nada a Meta)"
            continue
        try:
            if a["type"] == "PAUSE":
                client.pause(a["ad_id"])
                a["result"] = "PAUSADO"
            elif a["type"] == "ITERATE":
                created = []
                for v in a["variants"]:
                    created.append(clone_ad_with_new_copy(client, account_id, a["source_ad_id"], v, v["name"],
                                                          a.get("adset_id")))
                a["created"] = created
                a["result"] = f"CREADAS {len(created)} EN PAUSA"
            else:   # nunca debería llegar: SCALE es siempre PROPUESTA
                a["result"] = "IGNORADO"
        except (MetaAPIError, SpendSafetyError) as e:
            a["result"] = f"ERROR: {e}"
    return plan


def run(analysis: dict[str, Any], account: dict[str, Any], client: MetaAdsClient | None = None,
        out_dir: str | Path | None = None, today: dt.date | None = None) -> dict[str, Any]:
    plan = plan_actions(analysis, account, today)
    execute_actions(plan, client, str(account.get("ad_account_id") or ""))
    plan["executed"] = bool(client and not client.dry_run)
    if out_dir:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        stamp = dt.datetime.now().strftime("%Y-%m-%d_%H%M%S")
        (out / f"autopilot_{stamp}.json").write_text(json.dumps(plan, ensure_ascii=False, indent=1, default=str),
                                                     encoding="utf-8")
        (out / f"autopilot_{stamp}.md").write_text(render_markdown(plan), encoding="utf-8")
        pend_path = out / "pending_approvals.json"
        try:
            pending = json.loads(pend_path.read_text(encoding="utf-8")) if pend_path.exists() else []
        except ValueError:
            pending = []
        pending += [{**a, "date": plan["date"]} for a in plan["actions"] if a["mode"] == "PROPUESTA"]
        pend_path.write_text(json.dumps(pending[-500:], ensure_ascii=False, indent=1, default=str), encoding="utf-8")
        plan["files"] = {"json": str(out / f"autopilot_{stamp}.json"), "md": str(out / f"autopilot_{stamp}.md"),
                         "pending": str(pend_path)}
    return plan


def render_markdown(plan: dict[str, Any]) -> str:
    L = [f"# Autopiloto Meta Ads — {plan['date']}", ""]
    if plan["gates"]:
        L += ["**Acciones automáticas bloqueadas:**"] + [f"- {g}" for g in plan["gates"]] + [""]
    L += ["| Tipo | Modo | Anuncio | Resultado / motivo |", "|---|---|---|---|"]
    for a in plan["actions"]:
        name = a.get("ad_name") or a.get("source_ad_name")
        res = a.get("result") or a.get("why") or ""
        L.append(f"| {a['type']} | {a['mode']} | {name} | {res} — {a.get('reason', '')} |")
    L += ["", "## More → Better → New"] + [f"- **{m['step']}**: {m['action']}" for m in plan["more_better_new"]]
    L += ["", "_Las PROPUESTAS (escalar, pausas protegidas, iteraciones no automáticas) esperan aprobación humana en "
              "pending_approvals.json._"]
    return "\n".join(L) + "\n"

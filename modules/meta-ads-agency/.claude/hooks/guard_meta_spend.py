#!/usr/bin/env python3
"""PreToolUse hook — guardarraíl de gasto para Meta Ads (Human-in-the-Loop).

Claude Code lo ejecuta antes de cada herramienta `mcp__meta-ads__*` y de cada comando Bash.
Lee el evento JSON por stdin y decide:

  * DENY  → poner un objeto en ACTIVE / publicar / reanudar entrega (por nombre de herramienta o por payload).
            Con META_ALLOW_ACTIVATION=1 (sesión supervisada) pasa a "ask".
  * ASK   → cambios de presupuesto, puja o calendario; creaciones sin status=PAUSED explícito; cualquier
            otra escritura; ejecuciones reales de creación vía scripts o API local.
  * ALLOW → lecturas (aunque filtren por effective_status=ACTIVE) y escrituras que solo ponen PAUSED/ARCHIVED.

No depende de los nombres exactos de herramientas de Meta: tokeniza el nombre e inspecciona el payload.
Fail-closed: si el evento de una herramienta de Meta no se puede interpretar, se pide confirmación.
"""
from __future__ import annotations

import json
import os
import re
import sys
from typing import Any, Iterable

STATUS_KEYS = {"status", "configured_status", "effective_status", "desired_status", "new_status", "state"}
ACTIVE_VALUES = {"ACTIVE", "ENABLED", "ON", "RESUME", "RESUMED", "LIVE", "PUBLISHED", "UNPAUSED"}
SAFE_VALUES = {"PAUSED", "ARCHIVED", "DELETED"}
BUDGET_KEYS = {
    "daily_budget", "lifetime_budget", "budget", "spend_cap", "bid_amount", "bid_cap", "bid_constraints",
    "bid_strategy", "budget_amount", "campaign_budget", "adset_budget", "end_time", "start_time",
    "budget_rebalance_flag", "daily_spend_cap", "lifetime_spend_cap", "roas_average_floor",
}
ACTIVATION_TOKENS = {"activate", "publish", "resume", "enable", "unpause", "launch", "golive", "turnon"}
WRITE_TOKENS = {"create", "update", "edit", "set", "modify", "change", "duplicate", "copy", "post", "upsert",
                "delete", "archive", "add", "remove", "pause", "upload", "write", "patch", "put", "submit",
                "apply", "bulk", "mutate"}
READ_TOKENS = {"get", "list", "read", "fetch", "search", "insights", "insight", "report", "reports", "describe",
               "lookup", "query", "preview", "estimate", "reach", "status", "find", "show", "view", "summary"}


def _tokens(name: str) -> set[str]:
    """'update_adSet-status' -> {'update','ad','set','status','adset',...}: une pares contiguos (turn+on)."""
    parts = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name).lower()
    toks = [t for t in re.split(r"[^a-z0-9]+", parts) if t]
    return set(toks) | {a + b for a, b in zip(toks, toks[1:])}


def _walk(obj: Any, depth: int = 0) -> Iterable[tuple[str, Any]]:
    if depth > 25:
        return
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield str(k), v
            yield from _walk(v, depth + 1)
    elif isinstance(obj, list):
        for item in obj:
            yield from _walk(item, depth + 1)
    elif isinstance(obj, str):
        s = obj.strip()
        if s[:1] in "{[":
            try:
                yield from _walk(json.loads(s), depth + 1)
            except ValueError:
                pass


def _status_values(pairs: list[tuple[str, Any]]) -> set[str]:
    out: set[str] = set()
    for k, v in pairs:
        if k.lower() in STATUS_KEYS:
            if isinstance(v, str):
                out.add(v.strip().upper())
            elif isinstance(v, list):
                out |= {str(x).strip().upper() for x in v if isinstance(x, str)}
    return out


def classify(tool_name: str, tool_input: Any) -> tuple[str, str]:
    """Devuelve (decision, motivo). decision ∈ {allow, ask, deny}."""
    pairs = list(_walk(tool_input))
    statuses = _status_values(pairs)
    touches_budget = any(k.lower() in BUDGET_KEYS for k, _ in pairs)
    short = tool_name.split("__")[-1]
    toks = _tokens(short)

    write_toks = toks & WRITE_TOKENS
    # "get_ad_set" → tokens {get, ad, set, adset}: "set" ahí es parte de "ad set", no un verbo.
    if write_toks == {"set"} and "adset" in toks:
        write_toks = set()
    activation_name = bool(toks & ACTIVATION_TOKENS)
    is_read = bool(toks & READ_TOKENS) and not write_toks and not activation_name

    if is_read:
        return "allow", "Lectura"

    if activation_name or statuses & ACTIVE_VALUES:
        reason = (f"BLOQUEADO por regla de oro: intento de ACTIVAR/publicar en Meta Ads (herramienta '{short}', "
                  f"estados {sorted(statuses) or '-'}). Los objetos se crean en PAUSED; la activación la hace un "
                  "humano en Ads Manager o en una sesión supervisada con META_ALLOW_ACTIVATION=1.")
        if os.environ.get("META_ALLOW_ACTIVATION") == "1":
            return "ask", reason.replace("BLOQUEADO por regla de oro", "CONFIRMACIÓN REQUERIDA")
        return "deny", reason

    if not write_toks:
        # Herramienta desconocida (ni lectura ni escritura reconocible) sin estados activos: preguntar.
        return "ask", f"Herramienta de Meta no clasificada ('{short}'). Confirma que es de solo lectura."

    if statuses and statuses <= SAFE_VALUES and not touches_budget:
        return "allow", "Escritura segura (PAUSED/ARCHIVED)"
    if touches_budget:
        return "ask", (f"Cambio de presupuesto/puja/calendario vía '{short}'. Impacta gasto: confirma solo si el "
                       "usuario lo aprobó explícitamente en este turno.")
    if write_toks & {"create", "duplicate", "copy", "add", "upload", "post", "upsert", "bulk"}:
        return "ask", (f"Creación vía '{short}' sin status='PAUSED' explícito. Añade status='PAUSED' al payload "
                       "o confirma que el objeto quedará pausado.")
    return "ask", f"Escritura en Meta Ads vía '{short}'. Requiere confirmación humana."


def classify_bash(command: str) -> tuple[str, str]:
    cmd = command or ""
    if re.search(r"(create_from_spec\.py|metaads\.py\s+(create|autopilot))\b", cmd) and "--execute" in cmd:
        return "ask", "Ejecución REAL de creación contra Marketing API (todo en PAUSED). Confirma con el usuario."
    http_call = re.search(r"\b(curl|wget|httpie|Invoke-WebRequest|Invoke-RestMethod)\b|urlopen\(|requests\.post\("
                          r"|\bfetch\(|HTTPConnection\(", cmd, re.I)
    if http_call and re.search(r"/api/create\b", cmd) and re.search(r"execute\W+true", cmd, re.I):
        return "deny", ("BLOQUEADO: la creación real desde la app web es una acción humana (botón + frase de "
                        "confirmación). Usa scripts/create_from_spec.py --execute, que pide confirmación.")
    if re.search(r"graph\.facebook\.com", cmd) and re.search(r"(-X\s*POST|--data|\s-d\s|\s-F\s|--form|method=.POST)", cmd, re.I):
        if re.search(r"status\W{0,4}(ACTIVE|ENABLED)", cmd, re.I):
            return "deny", "BLOQUEADO: POST directo a Graph API con status=ACTIVE."
        return "ask", "POST directo a Graph API. Usa scripts/create_from_spec.py o confirma con el usuario."
    if re.search(r"META_ALLOW_ACTIVATION\s*=\s*1", cmd):
        return "deny", "BLOQUEADO: solo el usuario puede habilitar META_ALLOW_ACTIVATION, no Claude."
    return "allow", ""


def decide_event(event: Any) -> tuple[str, str]:
    if not isinstance(event, dict):
        return "allow", ""
    tool_name = str(event.get("tool_name") or "")
    tool_input = event.get("tool_input") or {}
    if tool_name == "Bash":
        return classify_bash(str(tool_input.get("command", "")) if isinstance(tool_input, dict) else "")
    if re.match(r"mcp__meta[-_]?ads__", tool_name):
        return classify(tool_name, tool_input)
    return "allow", ""


def main() -> int:
    raw = sys.stdin.read()
    try:
        event = json.loads(raw)
    except ValueError:
        if "meta-ads" in raw or "meta_ads" in raw:   # fail-closed para herramientas de Meta
            decision, reason = "ask", "Evento de herramienta Meta no interpretable: confirma manualmente."
        else:
            return 0
    else:
        decision, reason = decide_event(event)
    if decision == "allow":
        return 0
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision,
                                             "permissionDecisionReason": reason}}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())

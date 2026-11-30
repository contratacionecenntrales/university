"""Adaptador de integración: expone la agencia de Meta Ads como herramientas (tool use) para cualquier
orquestador de agentes (p. ej. una plataforma tipo «Jarvis» construida con la API de Claude).

Uso mínimo:

    from integration.jarvis_adapter import MetaAdsTools
    tools = MetaAdsTools(approval_callback=mi_funcion_que_pregunta_al_humano)
    TOOL_SCHEMAS = tools.schemas()                  # pásalos en `tools=[...]` a la API de Claude
    resultado = tools.call(nombre_tool, input_dict) # ejecuta el tool_use que devuelva el modelo

CONTRATO DE SEGURIDAD (no lo elimines al integrar):
  * Leer, analizar, planificar, validar y simular (dry-run) es autónomo.
  * Crear en Meta (`meta_ads_create_paused` con execute=true) SOLO ocurre si `approval_callback(resumen)`
    devuelve True. Esa función la implementa la PLATAFORMA (botón/confirmación de una persona real), nunca el
    modelo. Sin callback → la ejecución real se rechaza y se devuelve el resumen para pedir aprobación.
  * Aun aprobada, todo se crea en PAUSED y se verifica leyendo de vuelta. No existe ninguna herramienta para
    activar campañas ni subir presupuestos: eso lo hace una persona en Ads Manager.
"""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

from meta_ads import autopilot, config  # noqa: E402
from meta_ads.analysis import analyze  # noqa: E402
from meta_ads.api_client import MetaAdsClient, MetaAPIError, SpendSafetyError  # noqa: E402
from meta_ads.config import check_account, load_account  # noqa: E402
from meta_ads.creator import create_from_spec  # noqa: E402
from meta_ads.csv_import import load_crm_any, load_rows_any  # noqa: E402
from meta_ads.hormozi import hooks as offer_hooks, offer_audit  # noqa: E402
from meta_ads.fetcher import fetch, resolve_period  # noqa: E402
from meta_ads.planner import PlanError, plan  # noqa: E402
from meta_ads.reporting import build_report  # noqa: E402
from meta_ads.rules import RulesError, load_rules  # noqa: E402
from meta_ads.validation import validate_spec  # noqa: E402

SCHEMAS_PATH = Path(__file__).resolve().parent / "tools.json"
ApprovalCallback = Callable[[dict[str, Any]], bool]


class ToolError(Exception):
    pass


class MetaAdsTools:
    def __init__(self, approval_callback: ApprovalCallback | None = None, account: dict[str, Any] | None = None,
                 reports_dir: str | Path | None = None, client_factory: Callable[..., MetaAdsClient] | None = None):
        """
        approval_callback: función de la PLATAFORMA que muestra el resumen a una persona y devuelve True solo si
                           esa persona aprueba crear en pausa. None = nunca se ejecuta contra Meta.
        account:           config de cuenta (formato config/account.example.json). None = config/account.json.
        reports_dir:       dónde guardar dashboards HTML/MD/JSON (por defecto reports/).
        client_factory:    para tests o para inyectar token/URL: lambda **kw: MetaAdsClient(..., **kw)
        """
        self.approval_callback = approval_callback
        self._account = account
        self.reports_dir = Path(reports_dir or config.REPORTS_DIR)
        self.client_factory = client_factory or (lambda **kw: MetaAdsClient(**kw))

    # ------------------------------------------------------------------ infraestructura
    @staticmethod
    def schemas() -> list[dict[str, Any]]:
        """Definiciones de herramientas en formato de la API de Claude (name, description, input_schema)."""
        return json.loads(SCHEMAS_PATH.read_text(encoding="utf-8"))

    def call(self, name: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
        """Ejecuta una herramienta. Nunca lanza: devuelve {"ok": False, "error": ...} ante cualquier problema,
        para que el modelo pueda leer el error y corregir."""
        fn = getattr(self, f"_t_{name}", None)
        if fn is None or not name.startswith("meta_ads_"):
            return {"ok": False, "error": f"Herramienta desconocida: {name}"}
        try:
            return {"ok": True, **fn(dict(args or {}))}
        except (ToolError, ValueError, PlanError, RulesError, MetaAPIError, SpendSafetyError) as e:
            return {"ok": False, "error": str(e)}
        except Exception as e:  # noqa: BLE001 — el orquestador no debe caerse por una herramienta
            return {"ok": False, "error": f"Error interno {type(e).__name__}: {e}"}

    def account(self, override: Any = None) -> dict[str, Any]:
        acc = override if isinstance(override, dict) and override else self._account
        if acc is None:
            acc = load_account()
        problems = check_account(acc)
        if problems:
            raise ToolError("Config de cuenta no válida: " + "; ".join(problems))
        return acc

    @staticmethod
    def _rows(value: Any, event: str, label: str) -> list[dict] | None:
        if value in (None, "", []):
            return None
        if isinstance(value, list):
            return value
        if isinstance(value, str):
            try:
                return load_rows_any(value, event)
            except ValueError as e:
                raise ToolError(f"{label}: {e}") from None
        raise ToolError(f"{label}: debe ser lista de filas, JSON o CSV en texto")

    @staticmethod
    def _summary(a: dict[str, Any]) -> dict[str, Any]:
        adv = a.get("advanced") or {}
        eco = adv.get("economics") or {}
        conf = (adv.get("confidence") or {}).get("rows", [])
        return {
            "account": a["account"], "period": a["period"],
            "kpis": {k: a["kpis"][k] for k in ("spend", "conversions", "cpa", "roas", "ctr_link", "cpm", "frequency")},
            "decisions": [{"name": i["name"], "campaign": i.get("campaign_name"), "adset": i.get("adset_name"),
                           "decision": i["decision"], "spend": i["spend"], "cpa": i["cpa"], "roas": i["roas"],
                           "reasons": i["reasons"], "proposed_action": i["suggested"]} for i in a["items"]],
            "alerts": a["alerts"], "spend_at_risk": a.get("spend_at_risk"),
            "advanced": {
                "poas": eco.get("poas"), "contribution": eco.get("contribution"), "profitable": eco.get("profitable"),
                "excess_cost_over_target": eco.get("excess_cost_over_target"),
                "weak_funnel_step": (adv.get("funnel") or {}).get("worst_step"),
                "elasticity": {k: (adv.get("elasticity") or {}).get(k) for k in
                               ("available", "cpa_change_per_10pct_spend_pct", "interpretation")},
                "significant": [{"name": r["name"], "verdict": r["verdict"]} for r in conf
                                if r["verdict"].startswith("Significativamente")],
                "pacing": adv.get("pacing"),
                "worse_segments": [{"dimension": b["label"], "segment": g["key"], "cpa": g["cpa"]}
                                   for b in adv.get("breakdowns") or [] for g in b["groups"] if g.get("vs_target") == "peor"],
            },
            "note": "Las acciones de gasto (escalar, reactivar) son PROPUESTAS: requieren aprobación humana.",
        }

    # ------------------------------------------------------------------ herramientas
    def _t_meta_ads_get_rules(self, _: dict) -> dict:
        r = load_rules(None, (self._account or {}).get("decision_rules_overrides"))
        return {"rules": r, "golden_rules": [
            "Todo se crea en PAUSED; activar o subir presupuesto lo hace una persona",
            "Resumen y aprobación humana explícita antes de cualquier escritura en Meta",
            "Auditoría (meta_ads_validate_spec) sin errores antes de crear",
            "No inventar métricas: solo datos reales o etiquetados como estimación"]}

    def _t_meta_ads_doctor(self, _: dict) -> dict:
        probe = self.client_factory(dry_run=True)
        try:
            acc = self.account()
            acc_err = None
        except ToolError as e:
            acc, acc_err = {}, str(e)
        return {"token_configured": bool(probe.token), "api_version": probe.version,
                "account_configured": bool(acc), "account_error": acc_err,
                "account": {k: acc.get(k) for k in ("account_name", "ad_account_id", "currency", "conversion_event",
                                                    "gross_margin", "kpi")},
                "approval_callback_configured": self.approval_callback is not None}

    def _t_meta_ads_plan(self, a: dict) -> dict:
        brief = a.get("brief")
        if not isinstance(brief, dict):
            raise ToolError("Falta 'brief' (objeto)")
        acc = self._account or {}
        for kb, ka in (("account_id", "ad_account_id"), ("pixel_id", "pixel_id"), ("page_id", "page_id"),
                       ("currency", "currency"), ("instagram_actor_id", "instagram_actor_id")):
            if not brief.get(kb) and acc.get(ka):
                brief[kb] = acc[ka]
        return plan(brief)

    def _t_meta_ads_offer_lab(self, a: dict) -> dict:
        offer = a.get("offer")
        if not isinstance(offer, dict) or not offer:
            raise ToolError("Falta 'offer' (objeto). Plantilla: templates/oferta-hormozi.json")
        res = offer_audit(offer)
        res["hooks"] = offer_hooks(offer, int(a.get("hooks") or 10))
        return res

    def _t_meta_ads_autopilot(self, a: dict) -> dict:
        acc = self.account()
        if not acc.get("ad_account_id"):
            raise ToolError("La cuenta no tiene ad_account_id")
        ev = acc.get("conversion_event") or "purchase"
        if a.get("current"):
            cur, prev, daily = (self._rows(a.get(k), ev, k) for k in ("current", "previous", "daily"))
            bd = None
        else:
            since, until = resolve_period(int(a.get("last_days") or 7), None, None)
            paths = fetch(self.client_factory(dry_run=False), acc["ad_account_id"], since, until, compare=True,
                          daily=True, with_status=True, out_dir=Path(a.get("raw_dir") or config.RAW_DIR), breakdowns=True)
            load = lambda k: json.loads(Path(paths[k]).read_text(encoding="utf-8")) if k in paths else None  # noqa: E731
            cur, prev, daily, bd = load("current"), load("previous"), load("daily"), load("breakdown")
        crm_in = a.get("crm")
        crm = load_crm_any(crm_in) if isinstance(crm_in, str) and crm_in else (crm_in if isinstance(crm_in, list) else None)
        rep = build_report(cur or [], prev, acc, self.reports_dir, daily, breakdown=bd, crm=crm, tag="autopilot")
        client = self.client_factory(dry_run=False) if a.get("execute") else None
        plan = autopilot.run(rep["analysis"], acc, client, self.reports_dir)
        return {"executed": plan["executed"], "gates": plan["gates"], "counts": plan["counts"],
                "actions": [{k: v for k, v in x.items() if k != "variants"} | {"variants": len(x.get("variants", []))}
                            for x in plan["actions"]],
                "more_better_new": plan["more_better_new"], "summary": self._summary(rep["analysis"]),
                "report_files": rep["paths"], "autopilot_files": plan.get("files"),
                "note": "Escalar y activar no se ejecutan nunca: están en pending_approvals para la persona."}

    def _t_meta_ads_validate_spec(self, a: dict) -> dict:
        spec = a.get("spec")
        if isinstance(spec, str):
            spec = json.loads(spec)
        acc = self.account(a.get("account")) if (a.get("account") or self._account or config.ACCOUNT_PATH.exists()) else None
        return validate_spec(spec, acc).as_dict()

    def _t_meta_ads_analyze(self, a: dict) -> dict:
        acc = self.account(a.get("account"))
        event = acc.get("conversion_event") or "purchase"
        cur = self._rows(a.get("current"), event, "current")
        if not cur:
            raise ToolError("Falta 'current': filas de insights del periodo (JSON del MCP/API o CSV de Ads Manager)")
        prev = self._rows(a.get("previous"), event, "previous")
        daily = self._rows(a.get("daily"), event, "daily")
        bd = self._rows(a.get("breakdown"), event, "breakdown")
        if a.get("save_report", True):
            res = build_report(cur, prev, acc, self.reports_dir, daily, breakdown=bd, tag=str(a.get("tag", "")))
            analysis, paths = res["analysis"], res["paths"]
        else:
            analysis = analyze(cur, prev, acc, load_rules(None, acc.get("decision_rules_overrides")), daily, bd)
            paths = None
        out = {"summary": self._summary(analysis), "report_files": paths}
        if a.get("detail") == "full":
            out["analysis"] = json.loads(json.dumps(analysis, default=str))
        return out

    def _t_meta_ads_fetch_and_analyze(self, a: dict) -> dict:
        acc = self.account()
        account_id = str(a.get("account_id") or acc.get("ad_account_id") or "")
        since, until = resolve_period(int(a.get("last_days") or 7), None, None)
        client = self.client_factory(dry_run=False)
        raw_dir = Path(a.get("raw_dir") or config.RAW_DIR)
        paths = fetch(client, account_id, since, until, level="ad", compare=True, daily=True, with_status=True,
                      out_dir=raw_dir, breakdowns=bool(a.get("breakdowns", True)))
        load = lambda k: json.loads(Path(paths[k]).read_text(encoding="utf-8")) if k in paths else None  # noqa: E731
        res = self._t_meta_ads_analyze({"current": load("current"), "previous": load("previous"),
                                        "daily": load("daily"), "breakdown": load("breakdown"),
                                        "detail": a.get("detail"), "tag": account_id})
        res["raw_files"] = paths
        return res

    def _t_meta_ads_create_paused(self, a: dict) -> dict:
        spec = a.get("spec")
        if isinstance(spec, str):
            spec = json.loads(spec)
        if not isinstance(spec, dict):
            raise ToolError("Falta 'spec' (objeto)")
        acc = self.account() if (self._account or config.ACCOUNT_PATH.exists()) else None
        rep = validate_spec(spec, acc)
        if rep.errors:
            return {"status": "BLOQUEADO", "validation": rep.as_dict(), "created": False}
        if not a.get("execute"):
            summary = create_from_spec(spec, acc, self.client_factory(dry_run=True))
            return {"status": "DRY_RUN", "created": False, "validation": rep.as_dict(),
                    "requests_preview": summary["requests"],
                    "next_step": "Presenta el resumen a la persona y, si lo aprueba, llama con execute=true."}
        approval_payload = {
            "action": "CREAR EN META (todo en PAUSED)", "account_id": spec.get("account_id"),
            "campaign": spec.get("campaign", {}).get("name"), "objective": spec.get("campaign", {}).get("objective"),
            "daily_budget_total": spec.get("meta", {}).get("approved_budget_daily"),
            "currency": spec.get("meta", {}).get("currency"),
            "adsets": [x.get("name") for x in spec.get("adsets", [])], "ads": [x.get("name") for x in spec.get("ads", [])],
            "validation": rep.as_dict(),
        }
        if self.approval_callback is None:
            return {"status": "REQUIERE_APROBACION_HUMANA", "created": False, "approval_request": approval_payload,
                    "error": "La plataforma no ha configurado approval_callback: no se ejecuta nada contra Meta."}
        if self.approval_callback(approval_payload) is not True:
            return {"status": "RECHAZADO_POR_HUMANO", "created": False, "approval_request": approval_payload}
        summary = create_from_spec(spec, acc, self.client_factory(dry_run=False))
        self.reports_dir.mkdir(parents=True, exist_ok=True)
        log = self.reports_dir / f"created_{dt.datetime.now():%Y%m%d_%H%M%S}_jarvis.json"
        log.write_text(json.dumps(summary, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
        ok = not summary["error"] and all(v.get("ok") for v in summary["verification"])
        return {"status": "CREADO_EN_PAUSA" if ok else "ERROR_PARCIAL", "created": bool(summary["created_objects"]),
                "campaign_id": summary["campaign_id"], "adset_ids": summary["adset_ids"], "ads": summary["ads"],
                "verification": summary["verification"], "error": summary["error"],
                "creatives_without_asset": summary["creatives_without_asset"], "log_file": str(log),
                "next_step": "Una persona revisa en Ads Manager y activa manualmente."}


def run_claude_tool_loop_example() -> None:  # pragma: no cover — ejemplo de referencia, requiere API key
    """Ejemplo de bucle de tool use con el SDK oficial `anthropic` (pip install anthropic)."""
    import anthropic

    client = anthropic.Anthropic()
    tools = MetaAdsTools(approval_callback=lambda req: input(f"¿Aprobar? {json.dumps(req, ensure_ascii=False)}\n"
                                                             "Escribe CREAR EN PAUSA: ") == "CREAR EN PAUSA")
    system = (Path(__file__).resolve().parent / "SYSTEM_PROMPT.md").read_text(encoding="utf-8")
    messages: list[dict[str, Any]] = [{"role": "user", "content": "Analiza la cuenta demo y dime qué pausar."}]
    while True:
        resp = client.messages.create(model="claude-opus-5-5", max_tokens=4096, system=system,
                                      tools=tools.schemas(), messages=messages)
        messages.append({"role": "assistant", "content": resp.content})
        if resp.stop_reason != "tool_use":
            print("".join(b.text for b in resp.content if b.type == "text"))
            return
        results = [{"type": "tool_result", "tool_use_id": b.id,
                    "content": json.dumps(tools.call(b.name, b.input), ensure_ascii=False, default=str)}
                   for b in resp.content if b.type == "tool_use"]
        messages.append({"role": "user", "content": results})

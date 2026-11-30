"""Puente con el módulo «Agencia de Meta Ads» (modules/meta-ads-agency).

El módulo es autónomo (solo librería estándar) y trae su propio contrato de seguridad; aquí se conecta con
la cola de aprobaciones de la agencia:

* Leer, analizar, planificar, validar y simular es autónomo.
* Crear campañas en Meta NUNCA ocurre desde una herramienta: se encola una aprobación `meta_ads_create`
  con el spec auditado. Solo cuando una persona la aprueba (panel u /oficina) se ejecuta, y aun así todo nace
  en PAUSED. Activar o subir presupuesto lo hace una persona en Ads Manager (no existe herramienta para ello).
* Sin META_ACCESS_TOKEN ni config de cuenta, funciona en modo demo con los datos ficticios del módulo.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any, Callable

from sqlalchemy.orm import Session

from .audit import log_run
from .models import Approval
from .settings import ROOT

MODULE_DIR = Path(os.environ.get("META_ADS_DIR", ROOT / "modules" / "meta-ads-agency"))
SAMPLE_DIR = MODULE_DIR / "data" / "sample"
REPORTS_DIR = Path(os.environ.get("META_ADS_REPORTS_DIR", ROOT / "data" / "meta_ads"))
CREATE_ACTION = "meta_ads_create"

# Para pruebas: fábrica de clientes de la Marketing API (p. ej. contra un servidor simulado)
client_factory: Callable[..., Any] | None = None


class MetaAdsError(Exception):
    pass


def _tools_class():
    if not MODULE_DIR.exists():
        raise MetaAdsError(f"Módulo de Meta Ads no encontrado en {MODULE_DIR}")
    if str(MODULE_DIR) not in sys.path:
        sys.path.insert(0, str(MODULE_DIR))
    from integration.jarvis_adapter import MetaAdsTools  # noqa: PLC0415 — import perezoso: módulo opcional

    return MetaAdsTools


def _real_account() -> dict[str, Any] | None:
    path = Path(os.environ.get("META_ADS_ACCOUNT", MODULE_DIR / "config" / "account.json"))
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return None


def _sample(name: str) -> Any:
    return json.loads((SAMPLE_DIR / f"{name}.json").read_text(encoding="utf-8"))


def is_demo() -> bool:
    """Demo = sin cuenta real configurada o sin token: se usan los datos ficticios del módulo."""
    return _real_account() is None or not os.environ.get("META_ACCESS_TOKEN")


class Tenant:
    """Empresa cliente de la plataforma SaaS: su cuenta de Meta y su token viajan en cada petición (no se guardan)."""

    def __init__(self, account: dict[str, Any], token: str):
        acc_id = str(account.get("ad_account_id") or "")
        if not acc_id.startswith("act_") or not acc_id[4:].isdigit():
            raise MetaAdsError("Cuenta de Meta no válida: ad_account_id debe ser act_123…")
        if not token or len(token) > 4000:
            raise MetaAdsError("Falta el token de Meta de la empresa (cabecera X-Meta-Token)")
        if "autopilot" in account:
            raise MetaAdsError("La configuración del autopiloto no se acepta desde la plataforma")
        self.account = account
        self.token = token


def tools(approval_callback: Callable[[dict], bool] | None = None, tenant: Tenant | None = None):
    cls = _tools_class()
    if tenant is not None:
        from meta_ads.api_client import MetaAdsClient  # noqa: PLC0415 — paquete del módulo (scripts/)

        token = tenant.token
        factory = client_factory or (lambda **kw: MetaAdsClient(access_token=token, **kw))
        reports = REPORTS_DIR / "tenants" / str(tenant.account["ad_account_id"])
        return cls(approval_callback=approval_callback, account=tenant.account, reports_dir=reports, client_factory=factory)
    account = _real_account() or _sample("account_sample")
    kw: dict[str, Any] = {"approval_callback": approval_callback, "account": account, "reports_dir": REPORTS_DIR}
    if client_factory is not None:
        kw["client_factory"] = client_factory
    return cls(**kw)


def _call(name: str, args: dict[str, Any], approval_callback: Callable[[dict], bool] | None = None,
          tenant: Tenant | None = None) -> dict:
    res = tools(approval_callback, tenant).call(name, args)
    if not res.get("ok"):
        raise MetaAdsError(res.get("error") or "Error del módulo de Meta Ads")
    res.pop("ok", None)
    return res


def _demo_rows() -> dict[str, Any]:
    return {k: _sample(f"insights_{k}") for k in ("current", "previous", "daily", "breakdown")}


# ------------------------------------------------------------------ operaciones

def status(session: Session) -> dict:
    doc = _call("meta_ads_doctor", {})
    pending = session.query(Approval).filter_by(action=CREATE_ACTION, status="pending").count()
    return {"demo": is_demo(), "token_configured": doc["token_configured"], "api_version": doc["api_version"],
            "account": doc["account"], "pending_campaign_approvals": pending,
            "safety": "Todo se crea en PAUSED y solo tras aprobación humana; activar se hace en Ads Manager."}


def analyze(session: Session, payload: dict[str, Any] | None = None) -> dict:
    """Analiza filas de insights (MCP/API/CSV). Sin filas: descarga con el token o, en demo, datos ficticios."""
    payload = dict(payload or {})
    demo = False
    if payload.get("current"):
        res = _call("meta_ads_analyze", {**payload, "save_report": False})
    elif not is_demo():
        res = _call("meta_ads_fetch_and_analyze", {"last_days": int(payload.get("last_days") or 7)})
    else:
        demo = True
        res = _call("meta_ads_analyze", {**_demo_rows(), "save_report": False})
    s = res["summary"]
    counts: dict[str, int] = {}
    for d in s["decisions"]:
        counts[d["decision"]] = counts.get(d["decision"], 0) + 1
    log_run(session, "meta_ads", "analyze", decision="demo" if demo else "real",
            detail={"decisions": counts, "alerts": len(s["alerts"])})
    return {"demo": demo, "summary": s, "decision_counts": counts}


def offer_lab(offer: dict[str, Any], hooks: int = 10) -> dict:
    return _call("meta_ads_offer_lab", {"offer": offer, "hooks": hooks})


def plan(brief: dict[str, Any]) -> dict:
    return _call("meta_ads_plan", {"brief": brief})


def validate(spec: dict[str, Any]) -> dict:
    return _call("meta_ads_validate_spec", {"spec": spec})


def spec_hash(spec: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(spec, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def missing_summary(errors: list[str]) -> list[str]:
    """Agrupa los errores de la auditoría en lo que una persona tiene que hacer."""
    out: list[str] = []
    joined = " ".join(errors).lower()
    if "page_id" in joined:
        out.append("ID de la página de Facebook (page_id en la config de cuenta)")
    if "lead_gen_form_id" in joined or "formulario" in joined:
        out.append("ID del formulario instantáneo de Meta (lead_gen_form_id en la config de cuenta)")
    if "pendiente" in joined or "placeholder" in joined:
        out.append("Copies (hook, texto y titular): añade la oferta a la config de cuenta o escríbelos en el borrador")
    if any(w in joined for w in ("video_id", "image_hash", "image_url", "asset")):
        out.append("Creatividades: vídeo o imagen de cada anuncio")
    if not out:
        out.extend(errors[:5])
    return out


def request_campaign(session: Session, *, brief: dict | None = None, spec: dict | None = None,
                     requested_by: str = "jarvis") -> dict:
    """Planifica (si llega un brief), audita y simula; si pasa la auditoría, encola la aprobación humana.
    No escribe nada en Meta."""
    if spec is None:
        if not brief:
            raise MetaAdsError("Falta 'brief' o 'spec'")
        brief = dict(brief)
        acc = _real_account() or {}
        # Con la oferta de la cuenta el planificador escribe los copies; el formulario instantáneo necesita su ID
        for k in ("offer", "lead_gen_form_id"):
            if acc.get(k) and not brief.get(k):
                brief[k] = acc[k]
        p = plan(brief)
        if not p.get("specs"):
            raise MetaAdsError("El planificador no generó ninguna campaña: " + "; ".join(p.get("warnings") or []))
        spec = p["specs"][0]
    dry = _call("meta_ads_create_paused", {"spec": spec, "execute": False})
    if dry["status"] == "BLOQUEADO":
        errors = dry["validation"].get("errors", [])
        draft = REPORTS_DIR / "specs" / f"borrador_{spec_hash(spec)[:10]}.json"
        draft.parent.mkdir(parents=True, exist_ok=True)
        draft.write_text(json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
        log_run(session, "meta_ads", "campaign_request", decision="blocked", detail={"errors": errors[:10]})
        return {"queued": False, "status": "BLOQUEADO", "validation": dry["validation"], "missing": missing_summary(errors),
                "draft_file": str(draft),
                "next_step": "Completa lo que falta (o la config de cuenta) y vuelve a enviar el spec a /api/meta-ads/campaign-request."}
    camp = spec.get("campaign", {})
    meta = spec.get("meta", {})
    summary = {"campaign": camp.get("name"), "objective": camp.get("objective"),
               "daily_budget": meta.get("approved_budget_daily"), "currency": meta.get("currency"),
               "adsets": [a.get("name") for a in spec.get("adsets", [])], "ads": [a.get("name") for a in spec.get("ads", [])],
               "warnings": dry["validation"].get("warnings", [])}
    ap = Approval(action=CREATE_ACTION, entity_type="meta_ads_campaign", entity_id=None,
                  reason=(f"Crear en Meta EN PAUSA «{summary['campaign']}» · {summary['daily_budget']} "
                          f"{summary['currency'] or ''}/día · {len(summary['ads'])} anuncios. Activar después en Ads Manager."),
                  payload={"spec": spec, "spec_hash": spec_hash(spec), "summary": summary, "requested_by": requested_by,
                           "requests_preview": len(dry.get("requests_preview") or [])})
    session.add(ap)
    session.flush()
    log_run(session, "meta_ads", "campaign_request", entity_type="approval", entity_id=ap.id, decision="queued",
            detail=summary)
    return {"queued": True, "approval_id": ap.id, "status": "PENDIENTE_APROBACION", "summary": summary,
            "validation": dry["validation"]}


def execute_approved(session: Session, ap: Approval) -> dict:
    """Se llama SOLO desde la cola de aprobaciones tras la aprobación de una persona."""
    if ap.action != CREATE_ACTION or ap.status != "approved" or not ap.decided_by:
        raise MetaAdsError("Solo se ejecuta una aprobación humana de creación de campaña")
    payload = dict(ap.payload or {})
    spec = payload.get("spec") or {}
    if spec_hash(spec) != payload.get("spec_hash"):
        raise MetaAdsError("El spec cambió desde que se pidió la aprobación: no se ejecuta")
    approved_name = (payload.get("summary") or {}).get("campaign")

    def approval_callback(req: dict) -> bool:
        # La persona aprobó ESTE spec concreto en la cola; cualquier otro se rechaza
        return req.get("campaign") == approved_name

    res = tools(approval_callback).call("meta_ads_create_paused", {"spec": spec, "execute": True})
    result = {k: res.get(k) for k in ("ok", "status", "campaign_id", "adset_ids", "error", "next_step")}
    if not res.get("ok") or (res.get("status") not in ("CREADO_EN_PAUSA", "ERROR_PARCIAL")):
        # No se creó nada en Meta (sin token, cuenta mal configurada, rechazo...): se deshace la decisión y la
        # aprobación sigue pendiente para reintentarla cuando esté resuelto. Un error parcial sí se registra
        # (hay objetos creados en pausa y reintentar los duplicaría).
        raise MetaAdsError(f"No se creó nada en Meta: {res.get('error') or res.get('status')}")
    payload["result"] = result
    ap.payload = payload  # reasignar para que SQLAlchemy detecte el cambio en el JSON
    log_run(session, "meta_ads", "create_paused", entity_type="approval", entity_id=ap.id,
            decision=result.get("status") or ("error" if not res.get("ok") else "ok"),
            detail={"campaign": approved_name, "error": result.get("error"), "by": ap.decided_by})
    return result


def public_payload(ap: Approval) -> dict:
    """Payload que se muestra en paneles: para campañas, el resumen (el spec completo queda en la base de datos)."""
    p = ap.payload or {}
    if ap.action != CREATE_ACTION:
        return p
    s = p.get("summary") or {}
    out = {"campaña": s.get("campaign"), "objetivo": s.get("objective"),
           "presupuesto diario": f"{s.get('daily_budget')} {s.get('currency') or ''}".strip(),
           "conjuntos": len(s.get("adsets") or []), "anuncios": ", ".join(s.get("ads") or []),
           "estado al crear": "PAUSED (se activa en Ads Manager)", "pedida por": p.get("requested_by")}
    if s.get("warnings"):
        out["avisos"] = " · ".join(s["warnings"][:4])
    if p.get("result"):
        out["resultado"] = p["result"].get("status") or p["result"].get("error")
    return out


def autopilot(session: Session, execute: bool = False, last_days: int = 7) -> dict:
    """Ciclo diario del módulo: medir → pausar perdedores → crear hooks EN PAUSA → proponer escalados.
    Qué puede ejecutar lo decide la sección `autopilot` de la cuenta (configuración humana). En demo nunca ejecuta."""
    demo = is_demo()
    args: dict[str, Any] = {"execute": bool(execute) and not demo, "last_days": last_days}
    if demo:
        rows = _demo_rows()
        args.update({"current": rows["current"], "previous": rows["previous"], "daily": rows["daily"]})
    res = _call("meta_ads_autopilot", args)
    out = {"demo": demo, "executed": res["executed"], "gates": res["gates"], "counts": res["counts"],
           "actions": res["actions"], "note": res["note"]}
    log_run(session, "meta_ads", "autopilot", decision="executed" if res["executed"] else "plan",
            detail={"counts": res["counts"], "demo": demo})
    return out


# ------------------------------------------------------------------ modo plataforma (multiempresa, sin estado)
# La plataforma SaaS guarda la cuenta y el token de cada empresa (cifrados) y gestiona la aprobación humana en
# la bandeja de decisiones de esa empresa. Este servicio no guarda nada de los clientes: debe ser interno
# (red privada) y estar protegido por API_KEY.

def tenant_analyze(tenant: Tenant, payload: dict[str, Any] | None = None) -> dict:
    payload = dict(payload or {})
    if payload.get("current"):
        res = _call("meta_ads_analyze", {**payload, "save_report": False}, tenant=tenant)
    else:
        res = _call("meta_ads_fetch_and_analyze", {"last_days": int(payload.get("last_days") or 7),
                                                   "raw_dir": str(REPORTS_DIR / "tenants" / str(tenant.account["ad_account_id"]) / "raw")},
                    tenant=tenant)
    s = res["summary"]
    counts: dict[str, int] = {}
    for d in s["decisions"]:
        counts[d["decision"]] = counts.get(d["decision"], 0) + 1
    return {"demo": False, "summary": s, "decision_counts": counts}


def tenant_plan_campaign(tenant: Tenant, brief: dict[str, Any]) -> dict:
    """Planifica y audita (simulación, sin escribir en Meta). Devuelve el spec sellado para que la plataforma
    pida la aprobación humana."""
    brief = dict(brief or {})
    acc = tenant.account
    for k in ("offer", "lead_gen_form_id"):
        if acc.get(k) and not brief.get(k):
            brief[k] = acc[k]
    p = _call("meta_ads_plan", {"brief": brief}, tenant=tenant)
    if not p.get("specs"):
        raise MetaAdsError("El planificador no generó ninguna campaña: " + "; ".join(p.get("warnings") or []))
    spec = p["specs"][0]
    dry = _call("meta_ads_create_paused", {"spec": spec, "execute": False}, tenant=tenant)
    camp, meta = spec.get("campaign", {}), spec.get("meta", {})
    summary = {"campaign": camp.get("name"), "objective": camp.get("objective"),
               "daily_budget": meta.get("approved_budget_daily"), "currency": meta.get("currency"),
               "adsets": [a.get("name") for a in spec.get("adsets", [])], "ads": [a.get("name") for a in spec.get("ads", [])],
               "warnings": dry["validation"].get("warnings", [])}
    if dry["status"] == "BLOQUEADO":
        errors = dry["validation"].get("errors", [])
        return {"status": "BLOQUEADO", "validation": dry["validation"], "missing": missing_summary(errors), "summary": summary}
    return {"status": "LISTO", "spec": spec, "spec_hash": spec_hash(spec), "summary": summary, "validation": dry["validation"]}


def tenant_create(tenant: Tenant, spec: dict[str, Any], expected_hash: str, approved_by: str) -> dict:
    """Crea EN PAUSA un spec que una persona aprobó en la plataforma (el hash garantiza que es el mismo)."""
    if not approved_by:
        raise MetaAdsError("Falta quién aprobó la creación")
    if spec_hash(spec) != expected_hash:
        raise MetaAdsError("El spec no coincide con el aprobado: no se ejecuta")
    name = (spec.get("campaign") or {}).get("name")
    res = tools(lambda req: req.get("campaign") == name, tenant).call("meta_ads_create_paused", {"spec": spec, "execute": True})
    if not res.get("ok"):
        raise MetaAdsError(res.get("error") or "No se pudo crear")
    return {k: res.get(k) for k in ("status", "campaign_id", "adset_ids", "error", "next_step", "verification")}


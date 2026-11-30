"""Creación de una campaña completa EN PAUSA desde un campaign spec (usado por la CLI y la app web)."""
from __future__ import annotations

import datetime as dt
import json
from typing import Any

from .api_client import MetaAdsClient, MetaAPIError
from .validation import validate_spec

# Monedas sin decimales en Meta (offset 1). Resto: offset 100. Verifica en la doc de Meta si usas otra.
ZERO_DECIMAL = {"CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"}
CAMPAIGN_FIELDS = {"name", "objective", "status", "special_ad_categories", "special_ad_category_country",
                   "buying_type", "bid_strategy", "end_time", "start_time"}
ADSET_FIELDS = {"name", "status", "optimization_goal", "billing_event", "bid_strategy", "targeting",
                "promoted_object", "start_time", "end_time", "destination_type"}


def to_minor(amount: float, currency: str) -> int:
    return int(round(float(amount) * (1 if currency.upper() in ZERO_DECIMAL else 100)))


def build_creative_payload(spec: dict, c: dict) -> dict:
    link = c["link"]
    cta_value: dict[str, Any] = {"link": link}
    if c.get("lead_gen_form_id"):
        cta_value["lead_gen_form_id"] = str(c["lead_gen_form_id"])   # anuncio de formulario instantáneo
    cta = {"type": str(c["cta"]).upper(), "value": cta_value}
    story: dict[str, Any] = {"page_id": spec.get("page_id", "")}
    if spec.get("instagram_actor_id"):
        story["instagram_user_id"] = spec["instagram_actor_id"]
    if c.get("video_id"):
        vd: dict[str, Any] = {"video_id": c["video_id"], "message": c["primary_text"], "title": c["headline"],
                              "call_to_action": cta}
        if c.get("description"):
            vd["link_description"] = c["description"]
        if c.get("image_hash"):
            vd["image_hash"] = c["image_hash"]
        elif c.get("image_url"):
            vd["image_url"] = c["image_url"]
        story["video_data"] = vd
    else:
        ld: dict[str, Any] = {"link": link, "message": c["primary_text"], "name": c["headline"], "call_to_action": cta}
        if c.get("description"):
            ld["description"] = c["description"]
        if c.get("image_hash"):
            ld["image_hash"] = c["image_hash"]
        elif c.get("image_url"):
            ld["picture"] = c["image_url"]
        story["link_data"] = ld
    payload: dict[str, Any] = {"name": c["name"], "object_story_spec": story}
    if c.get("url_tags"):
        payload["url_tags"] = c["url_tags"]
    return payload


def build_campaign_payload(spec: dict) -> dict:
    cur = spec["meta"]["currency"]
    camp = spec["campaign"]
    p = {k: v for k, v in camp.items() if k in CAMPAIGN_FIELDS}
    for b in ("daily_budget", "lifetime_budget"):
        if camp.get(b):
            p[b] = to_minor(camp[b], cur)
    return p


def build_adset_payload(spec: dict, a: dict, campaign_id: str) -> dict:
    cur = spec["meta"]["currency"]
    p = {k: v for k, v in a.items() if k in ADSET_FIELDS}
    p.setdefault("billing_event", "IMPRESSIONS")
    if a.get("optimization_goal") in ("LEAD_GENERATION", "QUALITY_LEAD"):
        p.setdefault("destination_type", "ON_AD")
        po = dict(p.get("promoted_object") or {})
        po.setdefault("page_id", spec.get("page_id", ""))
        p["promoted_object"] = po
    p["campaign_id"] = campaign_id
    for b in ("daily_budget", "lifetime_budget", "bid_amount"):
        if a.get(b):
            p[b] = to_minor(a[b], cur)
    return p


def create_from_spec(spec: dict, account: dict | None, client: MetaAdsClient, verify: bool = True) -> dict[str, Any]:
    """Valida y crea campaña → ad sets → creatividades → anuncios, todo PAUSED.

    Nunca lanza por errores de Meta a mitad: devuelve un resumen con lo creado y el error, para que el humano
    sepa exactamente qué existe en la cuenta (todo en pausa) y pueda borrarlo o completarlo.
    """
    rep = validate_spec(spec, account)
    summary: dict[str, Any] = {
        "mode": "DRY_RUN" if client.dry_run else "EXECUTE",
        "started_at": dt.datetime.now().isoformat(timespec="seconds"),
        "validation": rep.as_dict(),
        "all_status": "PAUSED",
        "campaign_id": None, "adset_ids": {}, "creative_ids": {}, "ads": [],
        "creatives_without_asset": [], "ads_skipped": [], "error": None, "verification": [],
    }
    if rep.errors:
        summary["error"] = "BLOQUEADO por auditoría"
        return summary

    act = spec["account_id"]
    try:
        summary["campaign_id"] = client.create_campaign(act, build_campaign_payload(spec))["id"]
        for a in spec["adsets"]:
            summary["adset_ids"][a["key"]] = client.create_adset(
                act, build_adset_payload(spec, a, summary["campaign_id"]))["id"]
        for c in spec["creatives"]:
            if not (c.get("image_hash") or c.get("image_url") or c.get("video_id")):
                summary["creatives_without_asset"].append(c["key"])
                continue
            summary["creative_ids"][c["key"]] = client.create_creative(act, build_creative_payload(spec, c))["id"]
        for ad in spec["ads"]:
            cid = summary["creative_ids"].get(ad["creative_key"])
            if not cid:
                summary["ads_skipped"].append({"name": ad["name"], "reason": "creatividad sin asset"})
                continue
            res = client.create_ad(act, {"name": ad["name"], "adset_id": summary["adset_ids"][ad["adset_key"]],
                                         "creative": {"creative_id": cid}, "status": "PAUSED"})
            summary["ads"].append({"name": ad["name"], "id": res["id"]})
    except MetaAPIError as e:
        summary["error"] = f"Meta devolvió un error a mitad de la creación: {e}"
    if verify and not client.dry_run:
        for obj in client.created:
            if obj["kind"] == "creative":
                continue
            try:
                st = client.read_status(obj["id"])
                ok = str(st.get("status", "")).upper() == "PAUSED"
                summary["verification"].append({**obj, "status": st.get("status"),
                                                "effective_status": st.get("effective_status"), "ok": ok})
            except MetaAPIError as e:
                summary["verification"].append({**obj, "ok": False, "error": str(e)})
    summary["created_objects"] = client.created
    summary["requests"] = client.log if client.dry_run else None
    summary["finished_at"] = dt.datetime.now().isoformat(timespec="seconds")
    return summary


def clone_ad_with_new_copy(client: MetaAdsClient, account_id: str, source_ad_id: str, copy: dict[str, str],
                           new_name: str, adset_id: str | None = None) -> dict[str, Any]:
    """Clona un anuncio reutilizando su MISMO asset (video/imagen) con copy nuevo → creatividad + anuncio en PAUSED.

    Es la forma estándar de testear hooks/textos sin producir nuevos videos: el asset ganador se mantiene y solo
    cambia el mensaje. Devuelve {"creative_id", "ad_id", "adset_id"}.
    """
    src = client.get(source_ad_id, fields="id,name,adset_id,creative{object_story_spec,url_tags}")
    creative = src.get("creative") or {}
    story = json.loads(json.dumps(creative.get("object_story_spec") or {}))
    if not story:
        raise MetaAPIError(f"El anuncio {source_ad_id} no tiene object_story_spec clonable (¿anuncio dinámico/catálogo?)")
    if "video_data" in story:
        vd = story["video_data"]
        vd["message"] = copy["primary_text"]
        vd["title"] = copy["headline"]
        if copy.get("description"):
            vd["link_description"] = copy["description"]
    elif "link_data" in story:
        ld = story["link_data"]
        ld["message"] = copy["primary_text"]
        ld["name"] = copy["headline"]
        if copy.get("description"):
            ld["description"] = copy["description"]
    else:
        raise MetaAPIError("Formato de creatividad no soportado para clonar (solo video_data o link_data)")
    payload: dict[str, Any] = {"name": f"{new_name}_CR", "object_story_spec": story}
    if creative.get("url_tags"):
        payload["url_tags"] = creative["url_tags"]
    cid = client.create_creative(account_id, payload)["id"]
    target_adset = adset_id or src.get("adset_id")
    if not target_adset:
        raise MetaAPIError("No se pudo determinar el ad set del anuncio original")
    ad = client.create_ad(account_id, {"name": new_name, "adset_id": target_adset,
                                       "creative": {"creative_id": cid}, "status": "PAUSED"})
    return {"creative_id": cid, "ad_id": ad["id"], "adset_id": target_adset}

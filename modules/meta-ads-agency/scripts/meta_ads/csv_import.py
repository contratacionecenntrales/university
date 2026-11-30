"""Importa exports CSV/TSV de Ads Manager (español o inglés) al formato plano que entiende metrics.normalize.

Ads Manager → Informes → Exportar tabla (.csv). Columnas reconocidas (cualquier idioma soportado):
nombre de campaña / conjunto / anuncio, IDs, importe gastado, impresiones, alcance, frecuencia, clics en el enlace,
compras / clientes potenciales / resultados, valor de conversión, reproducciones de 3 s, ThruPlays, día, entrega.
"""
from __future__ import annotations

import csv
import io
import re
import unicodedata
from typing import Any


def _key(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", "", s)          # quita "(EUR)"
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


# campo destino -> lista de cabeceras normalizadas (se acepta coincidencia exacta o por prefijo)
COLUMN_MAP: dict[str, list[str]] = {
    "campaign_name": ["campaign name", "nombre de la campana", "campana"],
    "adset_name": ["ad set name", "nombre del conjunto de anuncios", "conjunto de anuncios"],
    "ad_name": ["ad name", "nombre del anuncio", "anuncio"],
    "campaign_id": ["campaign id", "identificador de la campana", "id de la campana"],
    "adset_id": ["ad set id", "identificador del conjunto de anuncios", "id del conjunto de anuncios"],
    "ad_id": ["ad id", "identificador del anuncio", "id del anuncio"],
    "spend": ["amount spent", "importe gastado", "importe invertido", "spend"],
    "impressions": ["impressions", "impresiones"],
    "reach": ["reach", "alcance"],
    "frequency": ["frequency", "frecuencia"],
    "link_clicks": ["link clicks", "clics en el enlace", "clics en enlaces"],
    "purchases": ["purchases", "compras", "website purchases", "compras en el sitio web"],
    "purchase_value": ["purchases conversion value", "valor de conversion de compras",
                       "website purchases conversion value", "valor de conversion de las compras"],
    "leads": ["leads", "clientes potenciales", "leads form", "clientes potenciales en el formulario"],
    "results": ["results", "resultados"],
    "video_3s": ["3 second video plays", "reproducciones de video de 3 segundos", "reproducciones de 3 segundos del video",
                 "3 second video views"],
    "thruplays": ["thruplays", "thruplay"],
    "landing_page_views": ["landing page views", "visitas a la pagina de destino", "website landing page views",
                           "visitas a la pagina de destino del sitio web"],
    "add_to_cart": ["adds to cart", "website adds to cart", "articulos anadidos al carrito",
                    "articulos anadidos al carrito en el sitio web", "anadir al carrito"],
    "initiate_checkout": ["checkouts initiated", "website checkouts initiated", "pagos iniciados",
                          "pagos iniciados en el sitio web"],
    "video_p25": ["video plays at 25", "reproducciones de video hasta el 25", "reproducciones del video hasta el 25"],
    "video_p50": ["video plays at 50", "reproducciones de video hasta el 50", "reproducciones del video hasta el 50"],
    "video_p75": ["video plays at 75", "reproducciones de video hasta el 75", "reproducciones del video hasta el 75"],
    "video_p100": ["video plays at 100", "reproducciones de video hasta el 100", "reproducciones del video hasta el 100"],
    "publisher_platform": ["platform", "plataforma"],
    "platform_position": ["placement", "ubicacion"],
    "impression_device": ["impression device", "dispositivo de impresion"],
    "age": ["age", "edad"],
    "gender": ["gender", "sexo", "genero"],
    "country": ["country", "pais"],
    "date_start": ["day", "dia", "reporting starts", "inicio del informe"],
    "date_stop": ["reporting ends", "fin del informe"],
    "effective_status": ["ad delivery", "delivery status", "entrega del anuncio", "entrega", "delivery",
                         "estado de entrega"],
}
COUNT_FIELDS = {"purchases", "leads", "results", "impressions", "reach", "link_clicks", "video_3s", "thruplays",
                "landing_page_views", "add_to_cart", "initiate_checkout", "video_p25", "video_p50", "video_p75", "video_p100"}
EXACT_ONLY = {"platform", "plataforma", "placement", "ubicacion", "age", "edad", "gender", "sexo", "genero",
              "country", "pais", "campana", "anuncio", "entrega", "delivery", "spend", "dia", "day", "thruplay"}
STATUS_MAP = {"active": "ACTIVE", "activo": "ACTIVE", "activa": "ACTIVE", "inactive": "PAUSED",
              "inactivo": "PAUSED", "pausado": "PAUSED", "paused": "PAUSED", "not delivering": "PAUSED",
              "no se esta publicando": "PAUSED", "learning": "ACTIVE_LEARNING", "aprendizaje": "ACTIVE_LEARNING",
              "learning limited": "LEARNING_LIMITED", "aprendizaje limitado": "LEARNING_LIMITED"}


def _match_columns(headers: list[str]) -> dict[str, str]:
    norm = {h: _key(h) for h in headers}
    out: dict[str, str] = {}
    for field, cands in COLUMN_MAP.items():
        # 1) exacta, 2) prefijo (evita "Cost per purchase" → purchases: el prefijo exige empezar igual)
        for h, k in norm.items():
            if k in cands:
                out.setdefault(field, h)
        if field not in out:
            for h, k in norm.items():
                if field in COUNT_FIELDS and any(w in k for w in ("valor", "value", "cost", "coste", "tasa", "rate")):
                    continue
                if any(k.startswith(c) for c in cands if c not in EXACT_ONLY) and not k.startswith(("cost", "coste")):
                    out.setdefault(field, h)
                    break
    return out


def parse_number(s: Any, decimal: str = ".") -> float:
    if s is None:
        return 0.0
    s = str(s).strip().replace(" ", "").replace(" ", "")
    s = re.sub(r"[^\d,.\-]", "", s)
    if not s or s in {"-", ".", ","}:
        return 0.0
    if "," in s and "." in s:
        decimal = "," if s.rfind(",") > s.rfind(".") else "."
    elif s.count(",") > 1 or (decimal == "." and "," in s and len(s.split(",")[-1]) == 3):
        decimal = "."            # 1,234,567 → miles
    elif s.count(".") > 1 or (decimal == "," and "." in s and len(s.split(".")[-1]) == 3):
        decimal = ","            # 1.234.567 → miles
    if decimal == ",":
        s = s.replace(".", "").replace(",", ".")
    else:
        s = s.replace(",", "")
    try:
        return float(s)
    except ValueError:
        return 0.0


def read_csv_text(text: str, conversion_event: str = "purchase") -> list[dict[str, Any]]:
    """Devuelve filas planas listas para metrics.normalize."""
    text = text.lstrip("﻿")
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    reader = csv.DictReader(io.StringIO(text), dialect=dialect)
    headers = reader.fieldnames or []
    cols = _match_columns(headers)
    if "spend" not in cols or "impressions" not in cols:
        raise ValueError("CSV no reconocido: faltan columnas de importe gastado e impresiones. "
                         f"Cabeceras encontradas: {headers[:12]}")
    spanish = any(_key(h).startswith(("importe", "impresiones", "nombre")) for h in headers)
    dec = "," if (spanish and dialect.delimiter == ";") else "."

    conv_field = {"purchase": "purchases", "lead": "leads"}.get(conversion_event, "results")
    rows: list[dict[str, Any]] = []
    for raw in reader:
        if not raw or not any((v or "").strip() for v in raw.values()):
            continue
        get = lambda f: raw.get(cols[f], "") if f in cols else ""  # noqa: E731
        first = (get("campaign_name") or get("ad_name") or "").strip().lower()
        if first in {"total", "totales", "results", "resultados"} or first.startswith(("total ", "resultados de")):
            continue  # fila de totales de Ads Manager
        conv_col = conv_field if conv_field in cols else ("results" if "results" in cols else None)
        row: dict[str, Any] = {
            "spend": parse_number(get("spend"), dec),
            "impressions": parse_number(get("impressions"), dec),
            "reach": parse_number(get("reach"), dec),
            "frequency": parse_number(get("frequency"), dec),
            "link_clicks": parse_number(get("link_clicks"), dec),
            "conversions": parse_number(get(conv_col), dec) if conv_col else 0.0,
            "conversion_value": parse_number(get("purchase_value"), dec) if conversion_event == "purchase" else 0.0,
            "video_3s": parse_number(get("video_3s"), dec),
            "thruplays": parse_number(get("thruplays"), dec),
        }
        for f in ("landing_page_views", "add_to_cart", "initiate_checkout", "video_p25", "video_p50", "video_p75",
                  "video_p100"):
            if f in cols:
                row[f] = parse_number(get(f), dec)
        for f in ("publisher_platform", "platform_position", "impression_device", "age", "gender", "country"):
            if f in cols and (get(f) or "").strip():
                row[f] = get(f).strip().lower() if f in ("publisher_platform", "platform_position", "gender") else get(f).strip()
        for f in ("campaign_name", "adset_name", "ad_name", "campaign_id", "adset_id", "ad_id", "date_start", "date_stop"):
            if f in cols and (get(f) or "").strip():
                row[f] = get(f).strip()
        if "effective_status" in cols:
            st = _key(get("effective_status") or "")
            row["effective_status"] = STATUS_MAP.get(st, (get("effective_status") or "").strip().upper())
        rows.append(row)
    if not rows:
        raise ValueError("El CSV no contiene filas de datos")
    return rows


def load_rows_any(text: str, conversion_event: str = "purchase") -> list[dict[str, Any]]:
    """Acepta JSON (lista, {"data": [...]}) o CSV/TSV. Lanza ValueError con mensaje claro si no es válido."""
    import json
    stripped = text.lstrip("﻿").strip()
    if not stripped:
        raise ValueError("Archivo vacío")
    if stripped[0] in "[{":
        try:
            data = json.loads(stripped)
        except json.JSONDecodeError as e:
            raise ValueError(f"JSON no válido: {e}") from None
        if isinstance(data, dict):
            data = data.get("data", data.get("rows", [data]))
        if not isinstance(data, list) or not all(isinstance(r, dict) for r in data):
            raise ValueError("El JSON debe ser una lista de filas de insights o {\"data\": [...]}")
        return data
    return read_csv_text(stripped, conversion_event)


CRM_COLUMNS = {
    "ad_id": ["ad id", "id del anuncio", "ad_id"],
    "ad_name": ["ad name", "nombre del anuncio", "anuncio", "utm content", "utm_content", "ad"],
    "qualified": ["qualified", "qualified leads", "cualificados", "leads cualificados", "mql", "sql"],
    "sales": ["sales", "ventas", "clientes", "won", "cerrados", "deals won"],
    "revenue": ["revenue", "ingresos", "facturacion", "importe", "valor"],
}


def load_crm_any(text: str) -> list[dict[str, Any]]:
    """Resultados del CRM por anuncio: JSON [{ad_name|ad_id, qualified, sales, revenue}] o CSV con esas columnas
    (español/inglés). Une con Meta por ad_id o por nombre del anuncio (utm_content = {{ad.name}})."""
    import json
    t = text.lstrip("\ufeff").strip()
    if not t:
        raise ValueError("CRM vacío")
    if t[0] in "[{":
        data = json.loads(t)
        data = data.get("data", data) if isinstance(data, dict) else data
        if not isinstance(data, list) or not all(isinstance(x, dict) for x in data):
            raise ValueError("CRM JSON debe ser una lista de objetos")
        rows = data
    else:
        try:
            dialect = csv.Sniffer().sniff(t[:4096], delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        reader = csv.DictReader(io.StringIO(t), dialect=dialect)
        norm = {h: _key(h) for h in reader.fieldnames or []}
        cols = {f: next((h for h, k in norm.items() if k in cands), None) for f, cands in CRM_COLUMNS.items()}
        if not (cols["ad_id"] or cols["ad_name"]):
            raise ValueError("CRM: falta columna de anuncio (ad_name/anuncio/utm_content o ad_id)")
        dec = "," if dialect.delimiter == ";" else "."
        rows = []
        for raw in reader:
            r = {f: (raw.get(c) or "").strip() for f, c in cols.items() if c}
            for f in ("qualified", "sales", "revenue"):
                if f in r:
                    r[f] = parse_number(r[f], dec)
            rows.append(r)
    out = []
    for r in rows:
        key_id, key_name = str(r.get("ad_id") or "").strip(), str(r.get("ad_name") or "").strip()
        if not (key_id or key_name):
            continue
        out.append({"ad_id": key_id, "ad_name": key_name,
                    **{f: float(r.get(f) or 0) for f in ("qualified", "sales", "revenue")}})
    if not out:
        raise ValueError("CRM sin filas válidas")
    return out

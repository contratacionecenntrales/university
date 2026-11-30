"""Cliente mínimo de Meta Marketing API (fallback cuando el MCP oficial no está disponible).

Seguridad por diseño:
  * Toda creación de campañas, ad sets y anuncios fuerza `status=PAUSED`; otro estado lanza SpendSafetyError.
  * No existe ningún método para activar objetos ni para cambiar presupuestos de objetos existentes.
  * `dry_run=True` (por defecto) no envía ninguna escritura: registra las peticiones que se harían.
  * El token nunca se escribe en logs ni en mensajes de error.
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

DEFAULT_GRAPH = "https://graph.facebook.com"
DEFAULT_VERSION = "v24.0"
SAFE_STATUSES = {"PAUSED"}
RATE_LIMIT_CODES = {4, 17, 32, 613, 80000, 80003, 80004, 80014}
TRANSIENT_CODES = {1, 2}
ROOT = Path(__file__).resolve().parents[2]


class SpendSafetyError(RuntimeError):
    """Intento de operación que podría generar gasto sin aprobación."""


class MetaAPIError(RuntimeError):
    def __init__(self, message: str, status: int | None = None, code: int | None = None,
                 subcode: int | None = None, fbtrace: str | None = None):
        super().__init__(message)
        self.status, self.code, self.subcode, self.fbtrace = status, code, subcode, fbtrace


def load_dotenv(path: str | Path | None = None) -> None:
    """Carga variables de .env (raíz del repo por defecto) sin sobrescribir las ya definidas."""
    p = Path(path) if path else ROOT / ".env"
    if not p.exists():
        return
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            v = v.strip().strip('"').strip("'")
            if v:
                os.environ.setdefault(k.strip(), v)


def _redact(text: str) -> str:
    return re.sub(r"access_token=[^&\s\"']+", "access_token=***", text)


class MetaAdsClient:
    def __init__(self, access_token: str | None = None, api_version: str | None = None, dry_run: bool = True,
                 base_url: str | None = None, sleep: Callable[[float], None] = time.sleep, timeout: int = 60):
        load_dotenv()
        self.token = access_token or os.environ.get("META_ACCESS_TOKEN", "")
        self.version = api_version or os.environ.get("META_API_VERSION") or DEFAULT_VERSION
        self.base = (base_url or os.environ.get("META_GRAPH_URL") or DEFAULT_GRAPH).rstrip("/")
        self.dry_run = dry_run
        self.sleep = sleep
        self.timeout = timeout
        self.log: list[dict[str, Any]] = []      # peticiones de escritura (dry-run o reales)
        self.created: list[dict[str, str]] = []  # objetos creados de verdad (para informe/rollback manual)
        if not re.fullmatch(r"v\d+\.\d+", self.version):
            raise MetaAPIError(f"META_API_VERSION no válida: {self.version!r} (formato vNN.N)")
        if not self.token and not dry_run:
            raise MetaAPIError("Falta META_ACCESS_TOKEN (ver config/env.example y docs/fallback-marketing-api.md)")

    # ------------------------------------------------------------------ HTTP
    def _url(self, path: str) -> str:
        return f"{self.base}/{self.version}/{path.lstrip('/')}"

    @staticmethod
    def _encode(params: dict[str, Any]) -> dict[str, str]:
        return {k: (json.dumps(v) if isinstance(v, (dict, list, bool)) else str(v)) for k, v in params.items()
                if v is not None}

    def _open(self, req: urllib.request.Request) -> dict[str, Any]:
        """Ejecuta con reintentos ante rate limit / errores transitorios. Devuelve JSON."""
        last: MetaAPIError | None = None
        for attempt in range(5):
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    body = resp.read().decode()
                    return json.loads(body) if body else {}
            except urllib.error.HTTPError as e:
                body = _redact(e.read().decode(errors="replace"))
                try:
                    err = json.loads(body).get("error", {})
                except ValueError:
                    err = {}
                code, sub = err.get("code"), err.get("error_subcode")
                last = MetaAPIError(f"HTTP {e.code} · {err.get('type', '')} {code}/{sub}: "
                                    f"{err.get('error_user_msg') or err.get('message') or body[:300]}",
                                    e.code, code, sub, err.get("fbtrace_id"))
                retryable = code in RATE_LIMIT_CODES or code in TRANSIENT_CODES or e.code in (429, 500, 502, 503, 504)
                if not retryable or attempt == 4:
                    raise last from None
            except (urllib.error.URLError, TimeoutError) as e:
                last = MetaAPIError(f"Error de red: {_redact(str(getattr(e, 'reason', e)))}")
                if attempt == 4:
                    raise last from None
            self.sleep(min(60, 2 ** attempt * 3))
        raise last or MetaAPIError("Reintentos agotados")

    def _request(self, method: str, path: str, params: dict[str, Any]) -> dict[str, Any]:
        if method == "POST" and self.dry_run:
            self.log.append({"method": method, "path": path, "params": params})
            return {"id": f"DRYRUN_{len(self.log)}", "dry_run": True}
        if not self.token:
            raise MetaAPIError("Falta META_ACCESS_TOKEN")
        enc = self._encode(params)
        enc["access_token"] = self.token
        url = self._url(path)
        if method == "GET":
            req = urllib.request.Request(url + "?" + urllib.parse.urlencode(enc), method="GET")
        else:
            req = urllib.request.Request(url, data=urllib.parse.urlencode(enc).encode(), method=method,
                                         headers={"Content-Type": "application/x-www-form-urlencoded"})
            self.log.append({"method": method, "path": path, "params": params})
        return self._open(req)

    def get(self, path: str, **params: Any) -> dict[str, Any]:
        return self._request("GET", path, params)

    def get_all(self, path: str, max_pages: int = 200, **params: Any) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        res = self.get(path, **params)
        for _ in range(max_pages):
            out.extend(res.get("data", []))
            nxt = (res.get("paging") or {}).get("next")
            if not nxt:
                return out
            # La URL "next" ya incluye el token; solo se aceptan URLs del mismo host (evita fugas del token).
            if urllib.parse.urlparse(nxt).netloc != urllib.parse.urlparse(self.base).netloc:
                raise MetaAPIError("Paginación hacia un host inesperado; abortado")
            res = self._open(urllib.request.Request(nxt, method="GET"))
        raise MetaAPIError(f"Más de {max_pages} páginas: acota el periodo o el nivel")

    # ------------------------------------------------------------------ Lectura
    INSIGHT_FIELDS = [
        "campaign_id", "campaign_name", "adset_id", "adset_name", "ad_id", "ad_name",
        "spend", "impressions", "reach", "frequency", "clicks", "inline_link_clicks", "cpm", "ctr",
        "actions", "action_values", "cost_per_action_type", "purchase_roas",
        "video_play_actions", "video_thruplay_watched_actions",
        "video_p25_watched_actions", "video_p50_watched_actions", "video_p75_watched_actions",
        "video_p100_watched_actions", "date_start", "date_stop",
    ]

    def me_adaccounts(self) -> list[dict[str, Any]]:
        return self.get_all("me/adaccounts", fields="id,name,currency,timezone_name,account_status", limit=100)

    def insights(self, account_id: str, since: str, until: str, level: str = "ad",
                 time_increment: int | str | None = None, breakdowns: str | None = None) -> list[dict[str, Any]]:
        if not re.fullmatch(r"act_\d+", account_id):
            raise MetaAPIError(f"account_id no válido: {account_id!r} (formato act_123)")
        params: dict[str, Any] = {
            "level": level, "fields": ",".join(self.INSIGHT_FIELDS),
            "time_range": {"since": since, "until": until}, "limit": 500,
        }
        if time_increment:
            params["time_increment"] = time_increment
        if breakdowns:
            if not re.fullmatch(r"[a-z_]+(,[a-z_]+)*", breakdowns):
                raise MetaAPIError(f"breakdowns no válido: {breakdowns!r}")
            params["breakdowns"] = breakdowns
        rows = self.get_all(f"{account_id}/insights", **params)
        for r in rows:
            r["level"] = level
        return rows

    def statuses(self, account_id: str, level: str = "ad") -> dict[str, str]:
        edge = {"campaign": "campaigns", "adset": "adsets", "ad": "ads"}[level]
        rows = self.get_all(f"{account_id}/{edge}", fields="id,name,effective_status", limit=500)
        return {r["id"]: r.get("effective_status", "") for r in rows}

    def read_status(self, object_id: str) -> dict[str, Any]:
        return self.get(object_id, fields="id,name,status,effective_status")

    # ------------------------------------------------------------------ Escritura (solo PAUSED)
    @staticmethod
    def _force_paused(payload: dict[str, Any]) -> dict[str, Any]:
        status = str(payload.get("status", "PAUSED")).upper()
        if status not in SAFE_STATUSES:
            raise SpendSafetyError(f"status={status} no permitido. Todo se crea en PAUSED (regla de oro).")
        for k in ("effective_status", "configured_status"):
            if k in payload:
                raise SpendSafetyError(f"Campo {k} no permitido en creación")
        return {**payload, "status": "PAUSED"}

    def _create(self, kind: str, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        res = self._request("POST", path, payload)
        if not res.get("id"):
            raise MetaAPIError(f"Respuesta sin id al crear {kind}: {str(res)[:200]}")
        if not self.dry_run:
            self.created.append({"kind": kind, "id": str(res["id"]), "name": str(payload.get("name", ""))})
        return res

    def create_campaign(self, account_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        p = self._force_paused(payload)
        p.setdefault("special_ad_categories", [])
        if "daily_budget" not in p and "lifetime_budget" not in p:
            # Requerido en versiones recientes cuando el presupuesto vive en los ad sets.
            p.setdefault("is_adset_budget_sharing_enabled", False)
        return self._create("campaign", f"{account_id}/campaigns", p)

    def create_adset(self, account_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self._create("adset", f"{account_id}/adsets", self._force_paused(payload))

    def create_creative(self, account_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        if "status" in payload and str(payload["status"]).upper() != "PAUSED":
            raise SpendSafetyError("Las creatividades no llevan estado activo")
        return self._create("creative", f"{account_id}/adcreatives", payload)

    def create_ad(self, account_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self._create("ad", f"{account_id}/ads", self._force_paused(payload))

    def pause(self, object_id: str) -> dict[str, Any]:
        """Pausar reduce gasto; aun así se registra y en dry-run no se envía."""
        return self._request("POST", object_id, {"status": "PAUSED"})

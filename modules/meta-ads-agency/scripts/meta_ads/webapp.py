"""Meta Ads Command Center — aplicación web local (solo librería estándar).

    python3 scripts/metaads.py serve            → http://127.0.0.1:8765

Seguridad:
  * Escucha solo en 127.0.0.1 por defecto. Cabecera Host validada (anti DNS-rebinding).
  * Todas las peticiones POST exigen el token CSRF de la sesión (cabecera X-CSRF-Token) y JSON.
  * Crear en Meta requiere `execute: true` + frase exacta «CREAR EN PAUSA»; aun así todo se crea en PAUSED.
  * No existe ningún endpoint para activar objetos ni cambiar presupuestos.
"""
from __future__ import annotations

import datetime as dt
import json
import mimetypes
import re
import secrets
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import unquote, urlparse

from . import config
from .api_client import MetaAdsClient, MetaAPIError, SpendSafetyError
from .config import check_account, load_account
from .creator import create_from_spec
from .fetcher import fetch as do_fetch, resolve_period
from .csv_import import load_rows_any
from .planner import PlanError, plan
from .reporting import build_report
from .rules import RulesError, load_rules
from .validation import validate_spec

STATIC = Path(__file__).resolve().parent / "static"
CONFIRM_PHRASE = "CREAR EN PAUSA"
MAX_BODY = 30 * 1024 * 1024
SAFE_NAME = re.compile(r"^[A-Za-z0-9_.\-]+\.(html|md|json)$")


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class App:
    """Estado y lógica de la app (independiente del transporte HTTP para poder testearla)."""

    def __init__(self, reports_dir: Path | None = None, specs_dir: Path | None = None,
                 account_path: Path | None = None, client_factory: Callable[..., MetaAdsClient] | None = None):
        self.reports_dir = Path(reports_dir or config.REPORTS_DIR)
        self.specs_dir = Path(specs_dir or config.SPECS_DIR)
        self.account_path = Path(account_path or config.ACCOUNT_PATH)
        self.client_factory = client_factory or (lambda **kw: MetaAdsClient(**kw))
        self.csrf = secrets.token_urlsafe(32)
        self.lock = threading.Lock()
        self.quiet = False

    # ------------------------------------------------------------------ helpers
    def account(self, override: Any = None) -> dict[str, Any]:
        if isinstance(override, dict) and override:
            problems = check_account(override)
            if problems:
                raise ApiError("Config de cuenta no válida: " + "; ".join(problems))
            return override
        try:
            return load_account(self.account_path)
        except ValueError as e:
            raise ApiError(str(e)) from None

    @staticmethod
    def _rows(text: Any, event: str, label: str, required: bool = False) -> list[dict] | None:
        if text in (None, ""):
            if required:
                raise ApiError(f"Falta el archivo de {label}")
            return None
        if isinstance(text, list):
            return text
        if not isinstance(text, str):
            raise ApiError(f"{label}: formato no válido")
        try:
            return load_rows_any(text, event)
        except ValueError as e:
            raise ApiError(f"{label}: {e}") from None

    def _report_entry(self, html_path: Path) -> dict[str, Any]:
        stem = html_path.name[len("command-center_"):-len(".html")]
        analysis = self.reports_dir / f"analysis_{stem}.json"
        entry: dict[str, Any] = {"name": html_path.name, "url": f"/reports/{html_path.name}",
                                 "created": dt.datetime.fromtimestamp(html_path.stat().st_mtime).isoformat(timespec="seconds")}
        if analysis.exists():
            try:
                a = json.loads(analysis.read_text(encoding="utf-8"))
                entry.update({"account": a["account"].get("account_name") or a["account"].get("ad_account_id"),
                              "period": a["period"], "currency": a["account"].get("currency"),
                              "spend": a["kpis"]["spend"]["value"], "cpa": a["kpis"]["cpa"]["value"],
                              "roas": a["kpis"]["roas"]["value"], "decisions": a["decision_counts"],
                              "md_url": f"/reports/resumen_{stem}.md"})
            except (ValueError, KeyError, OSError):
                pass
        return entry

    # ------------------------------------------------------------------ endpoints (GET)
    def status(self) -> dict[str, Any]:
        probe = self.client_factory(dry_run=True)
        rules_ok, rules_err = True, None
        try:
            load_rules()
        except RulesError as e:
            rules_ok, rules_err = False, str(e)
        try:
            acc = load_account(self.account_path)
            acc_err = None
        except ValueError as e:
            acc, acc_err = {}, str(e)
        return {
            "token_configured": bool(probe.token), "api_version": probe.version,
            "graph_url": probe.base, "account_configured": bool(acc), "account_error": acc_err,
            "account": {k: acc.get(k) for k in ("account_name", "ad_account_id", "currency", "conversion_event", "kpi")},
            "rules_ok": rules_ok, "rules_error": rules_err,
            "reports": len(list(self.reports_dir.glob("command-center_*.html"))) if self.reports_dir.exists() else 0,
            "confirm_phrase": CONFIRM_PHRASE,
        }

    def list_reports(self) -> dict[str, Any]:
        if not self.reports_dir.exists():
            return {"reports": []}
        files = sorted(self.reports_dir.glob("command-center_*.html"), key=lambda p: p.stat().st_mtime, reverse=True)
        return {"reports": [self._report_entry(p) for p in files[:100]]}

    def get_analysis(self, name: str) -> dict[str, Any]:
        """Devuelve el JSON de análisis asociado a un informe (command-center_X.html o analysis_X.json)."""
        stem = re.sub(r"^(command-center_|analysis_|resumen_)", "", name)
        stem = re.sub(r"\.(html|json|md)$", "", stem)
        if not re.fullmatch(r"[A-Za-z0-9_\-]+", stem):
            raise ApiError("Nombre de informe no válido", 404)
        f = self.reports_dir / f"analysis_{stem}.json"
        if not f.is_file():
            raise ApiError("Informe no encontrado", 404)
        a = json.loads(f.read_text(encoding="utf-8"))
        return {"name": name, "html_url": f"/reports/command-center_{stem}.html", "account": a.get("account"),
                "period": a.get("period"), "kpis": a.get("kpis"), "advanced": a.get("advanced"),
                "reference_cpa": a.get("reference_cpa")}

    def get_account(self) -> dict[str, Any]:
        if self.account_path.exists():
            return {"exists": True, "account": json.loads(self.account_path.read_text(encoding="utf-8"))}
        return {"exists": False, "account": json.loads(config.ACCOUNT_EXAMPLE.read_text(encoding="utf-8"))}

    def sample(self) -> dict[str, Any]:
        d = config.SAMPLE_DIR
        return {"current": (d / "insights_current.json").read_text(encoding="utf-8"),
                "previous": (d / "insights_previous.json").read_text(encoding="utf-8"),
                "daily": (d / "insights_daily.json").read_text(encoding="utf-8"),
                "breakdown": (d / "insights_breakdown.json").read_text(encoding="utf-8"),
                "account": json.loads((d / "account_sample.json").read_text(encoding="utf-8")),
                "spec": json.loads((config.ROOT / "templates" / "ejemplo-campaign-spec.json").read_text(encoding="utf-8"))}

    # ------------------------------------------------------------------ endpoints (POST)
    def report(self, body: dict[str, Any]) -> dict[str, Any]:
        acc = self.account(body.get("account"))
        event = acc.get("conversion_event") or "purchase"
        cur = self._rows(body.get("current"), event, "periodo actual", required=True)
        prev = self._rows(body.get("previous"), event, "periodo anterior")
        daily = self._rows(body.get("daily"), event, "serie diaria")
        breakdown = self._rows(body.get("breakdown"), event, "desglose")
        try:
            res = build_report(cur or [], prev, acc, self.reports_dir, daily, tag=str(body.get("tag", "")),
                               breakdown=breakdown)
        except (ValueError, RulesError) as e:
            raise ApiError(str(e)) from None
        a = res["analysis"]
        name = Path(res["paths"]["html"]).name
        return {"url": f"/reports/{name}", "summary": {
            "period": a["period"], "kpis": {k: a["kpis"][k] for k in ("spend", "conversions", "cpa", "roas")},
            "decisions": a["decision_counts"], "alerts": a["alerts"][:8], "currency": a["account"].get("currency")}}

    def fetch(self, body: dict[str, Any]) -> dict[str, Any]:
        acc = self.account()
        account_id = str(body.get("account_id") or acc.get("ad_account_id") or "")
        if not re.fullmatch(r"act_\d+", account_id):
            raise ApiError("Indica una cuenta act_<números> (o configúrala en Configuración)")
        try:
            last = int(body.get("last") or 7)
            since, until = resolve_period(last, None, None)
            client = self.client_factory(dry_run=False)
            paths = do_fetch(client, account_id, since, until, level="ad", compare=True, daily=True,
                             with_status=True, out_dir=config.RAW_DIR, breakdowns=True)
        except (ValueError, MetaAPIError) as e:
            raise ApiError(f"Meta API: {e}", 502) from None
        load = lambda k: json.loads(Path(paths[k]).read_text(encoding="utf-8")) if k in paths else None  # noqa: E731
        return self.report({"current": load("current"), "previous": load("previous"), "daily": load("daily"),
                            "breakdown": load("breakdown"), "tag": account_id})

    def plan(self, body: dict[str, Any]) -> dict[str, Any]:
        acc = self.account()
        brief = dict(body.get("brief") or {})
        for k_brief, k_acc in (("account_id", "ad_account_id"), ("pixel_id", "pixel_id"), ("page_id", "page_id"),
                               ("instagram_actor_id", "instagram_actor_id"), ("currency", "currency")):
            if not brief.get(k_brief) and acc.get(k_acc):
                brief[k_brief] = acc[k_acc]
        try:
            return plan(brief)
        except PlanError as e:
            raise ApiError(str(e)) from None

    @staticmethod
    def _spec(body: dict[str, Any]) -> dict[str, Any]:
        spec = body.get("spec")
        if isinstance(spec, str):
            try:
                spec = json.loads(spec)
            except json.JSONDecodeError as e:
                raise ApiError(f"El spec no es JSON válido (línea {e.lineno}, columna {e.colno}): {e.msg}") from None
        if not isinstance(spec, dict):
            raise ApiError("Falta el spec (objeto JSON)")
        return spec

    def validate(self, body: dict[str, Any]) -> dict[str, Any]:
        return validate_spec(self._spec(body), self.account() or None).as_dict()

    def create(self, body: dict[str, Any]) -> dict[str, Any]:
        spec = self._spec(body)
        execute = body.get("execute") is True
        if execute and body.get("confirm") != CONFIRM_PHRASE:
            raise ApiError(f"Para crear en Meta escribe exactamente «{CONFIRM_PHRASE}»", 403)
        with self.lock:   # una creación a la vez
            try:
                client = self.client_factory(dry_run=not execute)
                summary = create_from_spec(spec, self.account() or None, client)
            except (MetaAPIError, SpendSafetyError) as e:
                raise ApiError(str(e), 502) from None
            stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
            self.specs_dir.mkdir(parents=True, exist_ok=True)
            self.reports_dir.mkdir(parents=True, exist_ok=True)
            if execute:
                (self.specs_dir / f"spec_{stamp}.json").write_text(json.dumps(spec, ensure_ascii=False, indent=2),
                                                                     encoding="utf-8")
            name = f"created_{stamp}_{'execute' if execute else 'dryrun'}.json"
            (self.reports_dir / name).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        summary["log_url"] = f"/reports/{name}"
        return summary

    def save_account(self, body: dict[str, Any]) -> dict[str, Any]:
        acc = body.get("account")
        if isinstance(acc, str):
            try:
                acc = json.loads(acc)
            except json.JSONDecodeError as e:
                raise ApiError(f"JSON no válido: {e.msg} (línea {e.lineno})") from None
        problems = check_account(acc)
        if problems:
            raise ApiError("; ".join(problems))
        if "META_ACCESS_TOKEN" in json.dumps(acc) or re.search(r"EAA[A-Za-z0-9]{20,}", json.dumps(acc)):
            raise ApiError("No guardes tokens en account.json: van en .env (META_ACCESS_TOKEN)")
        self.account_path.parent.mkdir(parents=True, exist_ok=True)
        self.account_path.write_text(json.dumps(acc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return {"saved": True}


def make_handler(app: App, allowed_hosts: set[str]):
    routes_get = {"/api/status": app.status, "/api/reports": app.list_reports, "/api/account": app.get_account,
                  "/api/sample": app.sample}
    routes_post = {"/api/report": app.report, "/api/fetch": app.fetch, "/api/plan": app.plan,
                   "/api/validate": app.validate, "/api/create": app.create, "/api/account": app.save_account}

    class Handler(BaseHTTPRequestHandler):
        server_version = "MetaAdsCommandCenter/1.0"
        sys_version = ""

        def log_message(self, fmt: str, *args: Any) -> None:  # silencioso salvo errores
            if app.quiet:
                return
            if args and str(args[1] if len(args) > 1 else "").startswith(("4", "5")):
                super().log_message(fmt, *args)

        def _send(self, status: int, body: bytes, ctype: str, extra: dict[str, str] | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Frame-Options", "SAMEORIGIN")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status: int, data: Any) -> None:
            self._send(status, json.dumps(data, ensure_ascii=False, default=str).encode(), "application/json; charset=utf-8")

        def _host_ok(self) -> bool:
            return (self.headers.get("Host") or "").lower() in allowed_hosts

        def do_HEAD(self) -> None:
            self.do_GET()

        def do_GET(self) -> None:
            if not self._host_ok():
                return self._json(HTTPStatus.FORBIDDEN, {"error": "Host no permitido"})
            path = urlparse(self.path).path
            try:
                if path in ("/", "/index.html"):
                    html = (STATIC / "app.html").read_text(encoding="utf-8").replace("__CSRF_TOKEN__", app.csrf)
                    return self._send(200, html.encode(), "text/html; charset=utf-8", {
                        "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; "
                                                   "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                                                   "frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'"})
                if path in routes_get:
                    return self._json(200, routes_get[path]())
                if path.startswith("/api/analysis/"):
                    return self._json(200, app.get_analysis(unquote(path[len("/api/analysis/"):])))
                if path.startswith("/reports/"):
                    name = unquote(path[len("/reports/"):])
                    if not SAFE_NAME.match(name):
                        return self._json(404, {"error": "No encontrado"})
                    f = (app.reports_dir / name).resolve()
                    if f.parent != app.reports_dir.resolve() or not f.is_file():
                        return self._json(404, {"error": "No encontrado"})
                    ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
                    if ctype.startswith("text/") or ctype == "application/json":
                        ctype += "; charset=utf-8"
                    return self._send(200, f.read_bytes(), ctype)
                if path == "/favicon.ico":
                    return self._send(204, b"", "image/x-icon")
                return self._json(404, {"error": "No encontrado"})
            except ApiError as e:
                return self._json(e.status, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                self.log_error("GET %s: %r", path, e)
                return self._json(500, {"error": f"Error interno: {type(e).__name__}: {e}"})

        def do_POST(self) -> None:
            if not self._host_ok():
                return self._json(HTTPStatus.FORBIDDEN, {"error": "Host no permitido"})
            path = urlparse(self.path).path
            if path not in routes_post:
                return self._json(404, {"error": "No encontrado"})
            if not secrets.compare_digest(self.headers.get("X-CSRF-Token") or "", app.csrf):
                return self._json(403, {"error": "Token CSRF no válido: recarga la página"})
            if "application/json" not in (self.headers.get("Content-Type") or ""):
                return self._json(415, {"error": "Se espera Content-Type: application/json"})
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                return self._json(400, {"error": "Content-Length no válido"})
            if length <= 0 or length > MAX_BODY:
                return self._json(413, {"error": f"Cuerpo vacío o mayor de {MAX_BODY // 1024 // 1024} MB"})
            try:
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                if not isinstance(body, dict):
                    raise ValueError
            except (ValueError, UnicodeDecodeError):
                return self._json(400, {"error": "El cuerpo debe ser un objeto JSON"})
            try:
                return self._json(200, routes_post[path](body))
            except ApiError as e:
                return self._json(e.status, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                self.log_error("POST %s: %r", path, e)
                return self._json(500, {"error": f"Error interno: {type(e).__name__}: {e}"})

        def do_PUT(self) -> None:
            self._json(405, {"error": "Método no permitido"})

        do_DELETE = do_PATCH = do_PUT

    return Handler


def make_server(host: str = "127.0.0.1", port: int = 8765, app: App | None = None) -> tuple[ThreadingHTTPServer, App]:
    app = app or App()
    srv = ThreadingHTTPServer((host, port), make_handler(app, set()))
    real_port = srv.server_address[1]
    hosts = {f"127.0.0.1:{real_port}", f"localhost:{real_port}"}
    if host not in ("127.0.0.1", "localhost"):
        hosts.add(f"{host}:{real_port}")
    srv.RequestHandlerClass = make_handler(app, hosts)
    srv.daemon_threads = True
    return srv, app


def serve(host: str = "127.0.0.1", port: int = 8765, open_browser: bool = False) -> None:
    srv, _ = make_server(host, port)
    url = f"http://{'127.0.0.1' if host in ('0.0.0.0', '') else host}:{srv.server_address[1]}"
    if host not in ("127.0.0.1", "localhost"):
        print("ATENCIÓN: la app está expuesta fuera de este equipo. Úsala solo en redes de confianza.")
    print(f"Meta Ads Command Center en {url}  (Ctrl+C para salir)", flush=True)
    if open_browser:
        import webbrowser
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nCerrado.")
    finally:
        srv.server_close()

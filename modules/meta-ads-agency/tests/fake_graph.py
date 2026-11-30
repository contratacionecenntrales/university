"""Servidor HTTP que imita la Graph API de Meta para tests de integración (sin red)."""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse


class FakeGraph:
    def __init__(self, token: str = "TEST_TOKEN"):
        self.token = token
        self.posts: list[dict] = []          # (path, params decodificados)
        self.gets: list[str] = []
        self.objects: dict[str, dict] = {}
        self.fail_on_post: int | None = None  # nº de POST (1-based) que devuelve error 400
        self.rate_limit_first: int = 0        # nº de primeras peticiones que devuelven rate limit
        self.override_status: str | None = None  # simula que Meta devuelve otro estado al leer
        self._n = 0
        self._count = 0
        self.lock = threading.Lock()
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)

    def __enter__(self) -> "FakeGraph":
        self.thread.start()
        return self

    def __exit__(self, *a) -> None:
        self.srv.shutdown()
        self.srv.server_close()

    # ------------------------------------------------------------------ datos
    @staticmethod
    def insight_rows(level: str, daily: bool, since: str) -> list[dict]:
        if daily:
            return [{"date_start": f"2026-11-{d:02d}", "date_stop": f"2026-11-{d:02d}", "spend": "100",
                     "impressions": "10000", "reach": "8000", "inline_link_clicks": "150",
                     "actions": [{"action_type": "omni_purchase", "value": "5"}],
                     "action_values": [{"action_type": "omni_purchase", "value": "300"}]} for d in range(1, 8)]
        rows = []
        for i in range(5):
            rows.append({"campaign_id": "c1", "campaign_name": "SALES_TEST_ES_X_20261101",
                         "adset_id": f"s{i % 2}", "adset_name": f"TEST_ES_S{i % 2}",
                         "ad_id": f"a{i}", "ad_name": f"AD_{i}", "date_start": since, "date_stop": since,
                         "spend": str(100 + i * 50), "impressions": str(10000 + i * 3000), "reach": "6000",
                         "inline_link_clicks": str(120 + i * 10),
                         "actions": [{"action_type": "omni_purchase", "value": str(i)}],
                         "action_values": [{"action_type": "omni_purchase", "value": str(i * 60)}]})
        return rows

    def _handler(self):
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _json(self, code: int, data: dict) -> None:
                body = json.dumps(data).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _gate(self, params: dict) -> bool:
                with fake.lock:
                    fake._count += 1
                    if fake._count <= fake.rate_limit_first:
                        self._json(400, {"error": {"message": "User request limit reached", "type": "OAuthException",
                                                   "code": 17, "fbtrace_id": "x"}})
                        return False
                if params.get("access_token") != fake.token:
                    self._json(400, {"error": {"message": "Invalid OAuth access token.", "type": "OAuthException",
                                               "code": 190}})
                    return False
                return True

            def do_GET(self):
                u = urlparse(self.path)
                q = {k: v[0] for k, v in parse_qs(u.query).items()}
                fake.gets.append(self.path)
                if not self._gate(q):
                    return
                parts = u.path.strip("/").split("/")[1:]   # quita versión
                if parts == ["me", "adaccounts"]:
                    return self._json(200, {"data": [{"id": "act_1", "name": "Cuenta Test", "currency": "EUR",
                                                      "timezone_name": "Europe/Madrid", "account_status": 1}]})
                if len(parts) == 2 and parts[1] == "insights":
                    tr = json.loads(q.get("time_range", "{}"))
                    rows = fake.insight_rows(q.get("level", "ad"), bool(q.get("time_increment")), tr.get("since", ""))
                    if q.get("breakdowns"):
                        dims = q["breakdowns"].split(",")
                        vals = {"publisher_platform": ["facebook", "instagram"], "platform_position": ["feed", "reels"],
                                "age": ["25-34", "35-44"], "gender": ["female", "male"]}
                        rows = [dict(r, **{d: vals.get(d, ["x", "y"])[i % 2] for d in dims}, level="account")
                                for i, r in enumerate(fake.insight_rows("account", False, tr.get("since", ""))[:4])]
                    page = int(q.get("after", "0"))
                    chunk = rows[page * 3:(page + 1) * 3]
                    res = {"data": chunk}
                    if (page + 1) * 3 < len(rows):
                        nq = dict(q, after=str(page + 1))
                        from urllib.parse import urlencode
                        res["paging"] = {"next": f"{fake.url}{u.path}?{urlencode(nq)}"}
                    return self._json(200, res)
                if len(parts) == 2 and parts[1] in ("ads", "adsets", "campaigns"):
                    return self._json(200, {"data": [{"id": f"a{i}", "effective_status": "ACTIVE"} for i in range(5)]})
                if len(parts) == 1 and parts[0] not in fake.objects and parts[0].startswith("a") \
                        and "creative" in q.get("fields", ""):
                    i = parts[0][1:]
                    return self._json(200, {"id": parts[0], "name": f"AD_{i}", "adset_id": f"s{int(i or 0) % 2}",
                                            "creative": {"id": f"cr{i}", "url_tags": "utm_source=meta",
                                                         "object_story_spec": {"page_id": "111", "video_data": {
                                                             "video_id": f"v{i}", "message": "viejo", "title": "viejo",
                                                             "call_to_action": {"type": "SIGN_UP",
                                                                                "value": {"lead_gen_form_id": "555"}}}}}})
                if len(parts) == 1 and parts[0] in fake.objects:
                    o = fake.objects[parts[0]]
                    st = fake.override_status or o.get("status", "PAUSED")
                    return self._json(200, {"id": parts[0], "name": o.get("name"), "status": st, "effective_status": st})
                return self._json(404, {"error": {"message": "Unknown path", "code": 803}})

            def do_POST(self):
                u = urlparse(self.path)
                length = int(self.headers.get("Content-Length") or 0)
                q = {k: v[0] for k, v in parse_qs(self.rfile.read(length).decode()).items()}
                if not self._gate(q):
                    return
                with fake.lock:
                    fake._n += 1
                    n = fake._n
                if fake.fail_on_post == n:
                    return self._json(400, {"error": {"message": "Invalid parameter", "type": "OAuthException",
                                                      "code": 100, "error_subcode": 1885183,
                                                      "error_user_msg": "El ad set no es válido"}})
                params = {k: v for k, v in q.items() if k != "access_token"}
                fake.posts.append({"path": u.path, "params": params})
                oid = f"{1000 + n}"
                fake.objects[oid] = params
                return self._json(200, {"id": oid})

        return H

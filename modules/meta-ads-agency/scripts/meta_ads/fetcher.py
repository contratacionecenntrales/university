"""Descarga de insights (solo lectura) y guardado en data/raw/."""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

from .api_client import MetaAdsClient
from .config import RAW_DIR


def resolve_period(last: int | None, since: str | None, until: str | None,
                   today: dt.date | None = None) -> tuple[dt.date, dt.date]:
    today = today or dt.date.today()
    if last:
        if last < 1 or last > 400:
            raise ValueError("--last debe estar entre 1 y 400")
        u = today - dt.timedelta(days=1)
        return u - dt.timedelta(days=last - 1), u
    if since and until:
        s, u = dt.date.fromisoformat(since), dt.date.fromisoformat(until)
        if s > u:
            raise ValueError("--since es posterior a --until")
        if u >= today:
            print("Aviso: el periodo incluye hoy (datos incompletos).", file=sys.stderr)
        return s, u
    raise ValueError("Indica --last N o --since/--until")


def save(rows: list, out_dir: Path, name: str) -> Path:
    out = out_dir / name
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    return out


def fetch(client: MetaAdsClient, account: str, since: dt.date, until: dt.date, level: str = "ad",
          compare: bool = False, daily: bool = False, with_status: bool = False,
          out_dir: Path = RAW_DIR, breakdowns: bool = False) -> dict[str, str]:
    statuses = client.statuses(account, level) if with_status and level != "account" else {}
    paths: dict[str, str] = {}

    def pull(s: dt.date, u: dt.date, key: str, suffix: str = "") -> None:
        rows = client.insights(account, s.isoformat(), u.isoformat(), level=level)
        for r in rows:
            sid = r.get(f"{level}_id")
            if sid in statuses:
                r["effective_status"] = statuses[sid]
        paths[key] = str(save(rows, out_dir, f"{s}_{u}_{account}_{level}{suffix}.json"))

    pull(since, until, "current")
    if compare:
        n = (until - since).days + 1
        pull(since - dt.timedelta(days=n), since - dt.timedelta(days=1), "previous", "_prev")
    if daily:
        rows = client.insights(account, since.isoformat(), until.isoformat(), level="account", time_increment=1)
        paths["daily"] = str(save(rows, out_dir, f"{since}_{until}_{account}_account_daily.json"))
    if breakdowns:
        rows = []
        for bd in ("publisher_platform,platform_position", "age,gender"):
            rows += client.insights(account, since.isoformat(), until.isoformat(), level="account", breakdowns=bd)
        paths["breakdown"] = str(save(rows, out_dir, f"{since}_{until}_{account}_account_breakdown.json"))
    return paths

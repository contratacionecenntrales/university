"""Normalización de filas de insights de Meta y cálculo de métricas.

Acepta tres formas de entrada:
  * Filas de la Marketing API / MCP (`actions` como lista de {action_type, value}).
  * Filas planas (export CSV ya mapeado por csv_import.py: conversions, conversion_value, link_clicks…).
  * Filas mixtas (campos planos de respaldo si no hay `actions`).
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Iterable

# Alias de action_type por evento de conversión. Se toma el PRIMERO presente (no se suman: Meta
# devuelve el mismo evento bajo varios alias y sumarlos duplicaría conversiones).
CONVERSION_ALIASES: dict[str, list[str]] = {
    "purchase": ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"],
    "lead": ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "leadgen_grouped"],
    "complete_registration": ["omni_complete_registration", "complete_registration",
                              "offsite_conversion.fb_pixel_complete_registration"],
    "add_to_cart": ["omni_add_to_cart", "add_to_cart", "offsite_conversion.fb_pixel_add_to_cart"],
    "initiate_checkout": ["omni_initiated_checkout", "initiate_checkout",
                          "offsite_conversion.fb_pixel_initiate_checkout"],
    "messaging": ["onsite_conversion.messaging_conversation_started_7d"],
    "schedule": ["schedule", "offsite_conversion.fb_pixel_custom.schedule"],
}
VIDEO_3S_TYPES = ["video_view"]
# Pasos intermedios del embudo (alias, primero presente gana)
FUNNEL_ALIASES: dict[str, list[str]] = {
    "landing_page_views": ["omni_landing_page_view", "landing_page_view"],
    "add_to_cart": CONVERSION_ALIASES["add_to_cart"],
    "initiate_checkout": CONVERSION_ALIASES["initiate_checkout"],
}
VIDEO_PCT_FIELDS = {"video_p25": "video_p25_watched_actions", "video_p50": "video_p50_watched_actions",
                    "video_p75": "video_p75_watched_actions", "video_p100": "video_p100_watched_actions"}
ADDITIVE = ("spend", "impressions", "reach", "link_clicks", "conversions", "conversion_value",
            "video_3s", "thruplays", "landing_page_views", "add_to_cart", "initiate_checkout",
            "video_p25", "video_p50", "video_p75", "video_p100")
# Dimensiones de desglose de la Marketing API (breakdowns)
BREAKDOWN_KEYS = ("publisher_platform", "platform_position", "impression_device", "device_platform",
                  "age", "gender", "country", "region")


def num(v: Any) -> float:
    """Convierte a float de forma tolerante ('1234.5', 1234, None, '')."""
    if v is None or v == "" or isinstance(v, bool):
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).strip().replace(",", "."))
    except ValueError:
        return 0.0


def _action_map(items: Any) -> dict[str, float]:
    out: dict[str, float] = {}
    if isinstance(items, list):
        for it in items:
            if isinstance(it, dict) and "action_type" in it:
                out[it["action_type"]] = out.get(it["action_type"], 0.0) + num(it.get("value"))
    return out


def _pick(amap: dict[str, float], aliases: Iterable[str]) -> float | None:
    for a in aliases:
        if a in amap:
            return amap[a]
    return None


def _sum_list(items: Any) -> float:
    return sum(num(it.get("value")) for it in items or [] if isinstance(it, dict))


@dataclass
class Row:
    level: str = "ad"
    id: str = ""
    name: str = ""
    campaign_id: str = ""
    campaign_name: str = ""
    adset_id: str = ""
    adset_name: str = ""
    status: str = ""
    date: str = ""
    date_stop: str = ""
    spend: float = 0.0
    impressions: float = 0.0
    reach: float = 0.0
    link_clicks: float = 0.0
    conversions: float = 0.0
    conversion_value: float = 0.0
    video_3s: float = 0.0
    thruplays: float = 0.0
    landing_page_views: float = 0.0
    add_to_cart: float = 0.0
    initiate_checkout: float = 0.0
    video_p25: float = 0.0
    video_p50: float = 0.0
    video_p75: float = 0.0
    video_p100: float = 0.0
    reach_approx: bool = False   # True si el alcance se obtuvo sumando filas (Meta deduplica: se sobreestima)
    days: int = 1
    extra: dict = field(default_factory=dict)

    # ---- métricas derivadas -------------------------------------------------
    @property
    def frequency(self) -> float:
        return self.impressions / self.reach if self.reach else 0.0

    @property
    def cpm(self) -> float:
        return self.spend / self.impressions * 1000 if self.impressions else 0.0

    @property
    def ctr_link(self) -> float:  # %
        return self.link_clicks / self.impressions * 100 if self.impressions else 0.0

    @property
    def cpc_link(self) -> float | None:
        return self.spend / self.link_clicks if self.link_clicks else None

    @property
    def cpa(self) -> float | None:
        return self.spend / self.conversions if self.conversions else None

    @property
    def roas(self) -> float | None:
        return self.conversion_value / self.spend if self.spend and self.conversion_value else None

    @property
    def aov(self) -> float | None:
        return self.conversion_value / self.conversions if self.conversions and self.conversion_value else None

    @property
    def cvr(self) -> float:  # % conversiones / link clicks
        return self.conversions / self.link_clicks * 100 if self.link_clicks else 0.0

    @property
    def hook_rate(self) -> float | None:  # %
        return self.video_3s / self.impressions * 100 if self.video_3s and self.impressions else None

    @property
    def hold_rate(self) -> float | None:  # %
        return self.thruplays / self.video_3s * 100 if self.video_3s and self.thruplays else None

    DERIVED = ("frequency", "cpm", "ctr_link", "cpc_link", "cpa", "roas", "aov", "cvr", "hook_rate", "hold_rate")

    def metrics(self) -> dict[str, Any]:
        d = asdict(self)
        d.pop("extra")
        for k in self.DERIVED:
            v = getattr(self, k)
            d[k] = round(v, 4) if isinstance(v, float) else v
        return d


def detect_level(raw: dict[str, Any]) -> str:
    if raw.get("level"):
        return str(raw["level"])
    if raw.get("ad_id") or raw.get("ad_name"):
        return "ad"
    if raw.get("adset_id") or raw.get("adset_name"):
        return "adset"
    if raw.get("campaign_id") or raw.get("campaign_name"):
        return "campaign"
    return "account"


def normalize(raw: dict[str, Any], conversion_event: str = "purchase", level: str | None = None) -> Row:
    """Convierte una fila cruda de insights (API/MCP/CSV) en Row."""
    if not isinstance(raw, dict):
        raise ValueError(f"Fila de insights no válida (se esperaba objeto): {str(raw)[:80]}")
    aliases = CONVERSION_ALIASES.get(conversion_event, [conversion_event])
    actions = _action_map(raw.get("actions"))
    values = _action_map(raw.get("action_values"))

    lvl = level or detect_level(raw)
    oid = raw.get(f"{lvl}_id") or raw.get("id") or raw.get(f"{lvl}_name") or raw.get("name") or ""
    oname = raw.get(f"{lvl}_name") or raw.get("name") or str(oid)

    conv = _pick(actions, aliases)
    conversions = conv if conv is not None else num(raw.get("conversions"))
    val = _pick(values, aliases)
    conv_value = val if val is not None else num(raw.get("conversion_value"))
    if not conv_value and isinstance(raw.get("purchase_roas"), list) and conversion_event == "purchase":
        roas = _pick(_action_map(raw["purchase_roas"]), aliases) or 0.0
        conv_value = roas * num(raw.get("spend"))

    # action_type "video_view" = reproducciones de 3 s (video_play_actions son arranques: no valen para hook rate).
    v3 = _pick(actions, VIDEO_3S_TYPES)
    video_3s = v3 if v3 is not None else num(raw.get("video_3s"))
    thru_raw = raw.get("video_thruplay_watched_actions")
    thru = _sum_list(thru_raw) if isinstance(thru_raw, list) else num(raw.get("thruplays"))

    funnel: dict[str, float] = {}
    for f, al in FUNNEL_ALIASES.items():
        v = _pick(actions, al)
        funnel[f] = v if v is not None else num(raw.get(f))
    vpct: dict[str, float] = {}
    for f, api_field in VIDEO_PCT_FIELDS.items():
        v = raw.get(api_field)
        vpct[f] = _sum_list(v) if isinstance(v, list) else num(raw.get(f))
    extra = {k: str(raw[k]) for k in BREAKDOWN_KEYS if raw.get(k) not in (None, "")}

    reach = num(raw.get("reach"))
    impressions = num(raw.get("impressions"))
    if not reach and impressions and num(raw.get("frequency")):
        reach = impressions / num(raw.get("frequency"))

    return Row(
        level=lvl, id=str(oid), name=str(oname),
        campaign_id=str(raw.get("campaign_id") or raw.get("campaign_name") or ""),
        campaign_name=str(raw.get("campaign_name") or ""),
        adset_id=str(raw.get("adset_id") or raw.get("adset_name") or ""),
        adset_name=str(raw.get("adset_name") or ""),
        status=str(raw.get("effective_status") or raw.get("status") or ""),
        date=str(raw.get("date_start") or ""), date_stop=str(raw.get("date_stop") or raw.get("date_start") or ""),
        spend=num(raw.get("spend")), impressions=impressions, reach=reach,
        link_clicks=num(raw.get("inline_link_clicks", raw.get("link_clicks"))),
        conversions=conversions, conversion_value=conv_value,
        video_3s=video_3s, thruplays=thru, **funnel, **vpct, extra=extra,
    )


def aggregate(rows: Iterable[Row], key: str = "id") -> list[Row]:
    """Agrega filas (p. ej. diarias) por objeto.

    Si un objeto aparece en varias fechas, su alcance se suma y queda marcado `reach_approx=True`:
    Meta deduplica usuarios entre días, así que la suma SOBREESTIMA el alcance e INFRAVALORA la frecuencia.
    Para decisiones de fatiga pide insights del periodo agregado (sin time_increment).
    """
    acc: dict[str, Row] = {}
    dates: dict[str, set[str]] = {}
    for r in rows:
        k = getattr(r, key)
        if k not in acc:
            acc[k] = Row(level=r.level, id=r.id, name=r.name, campaign_id=r.campaign_id,
                         campaign_name=r.campaign_name, adset_id=r.adset_id, adset_name=r.adset_name,
                         status=r.status, date=r.date)
            dates[k] = set()
        a = acc[k]
        for f in ADDITIVE:
            setattr(a, f, getattr(a, f) + getattr(r, f))
        if r.status:
            a.status = r.status
        dates[k].add(r.date)
        a.reach_approx = a.reach_approx or r.reach_approx
    for k, a in acc.items():
        a.days = max(1, len(dates[k] - {""}))
        if a.days > 1:
            a.reach_approx = True
    return list(acc.values())


def totals(rows: Iterable[Row]) -> Row:
    t = Row(level="account", id="total", name="Total cuenta")
    rows = list(rows)
    for r in rows:
        for f in ADDITIVE:
            setattr(t, f, getattr(t, f) + getattr(r, f))
    t.reach_approx = len(rows) > 1 or any(r.reach_approx for r in rows)
    return t


def pct_change(new: float | None, old: float | None) -> float | None:
    if new is None or old is None or old == 0:
        return None
    return (new - old) / abs(old) * 100

#!/usr/bin/env python3
"""Genera datos de EJEMPLO (ficticios) con el formato de insights de Meta para probar el Command Center.

No representan ninguna cuenta real. Produce, igual que se piden a la API:
  * insights_current.json / insights_previous.json — nivel anuncio, AGREGADOS por periodo (alcance deduplicado)
  * insights_daily.json — nivel cuenta, time_increment=1 (serie diaria de 7 días)
  * insights_breakdown.json — desgloses publisher_platform+platform_position y age+gender
  * account_sample.json — configuración de cuenta de ejemplo
Uso: python3 scripts/make_sample_data.py
"""
from __future__ import annotations

import datetime as dt
import json
import random
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "data" / "sample"
UNTIL = dt.date(2026, 11, 28)
DAYS = 7

# campaign, adset, ad, cpm, ctr%, cvr%, aov, hook%, hold%, gasto/día, frecuencia, fatiga(bool)
ADS = [
    ("SALES_SCALE_ES_GANADORES_20261101", "SCALE_ES_BROAD_ADV", "VID_DOLOR_HOOK1", 9.5, 1.6, 3.9, 62, 34, 14, 120, 1.9, False),
    ("SALES_SCALE_ES_GANADORES_20261101", "SCALE_ES_BROAD_ADV", "UGC_PRUEBA_SOCIAL_V2", 10.2, 1.3, 2.9, 60, 29, 11, 90, 3.4, True),
    ("SALES_TEST_ES_CONCEPTOS_20261115", "TEST_ES_MECANISMO", "IMG_MECANISMO_A", 8.8, 0.6, 1.8, 58, 0, 0, 40, 1.4, False),
    ("SALES_TEST_ES_CONCEPTOS_20261115", "TEST_ES_OBJECION", "VID_OBJECION_PRECIO", 9.1, 1.2, 2.6, 61, 22, 9, 40, 1.3, False),
    ("SALES_TEST_ES_CONCEPTOS_20261115", "TEST_ES_URGENCIA", "CAR_OFERTA_BF", 11.0, 0.9, 0.0, 0, 0, 0, 40, 1.2, False),
    ("SALES_RTG_ES_WARM_20261020", "RTG_ES_VISITANTES_30D", "VID_TESTIMONIO_RTG", 16.5, 1.9, 4.8, 66, 38, 16, 25, 5.1, False),
]
CAMP_IDS = {c: f"23850{i:04d}" for i, c in enumerate(sorted({a[0] for a in ADS}))}
ADSET_IDS = {s: f"23860{i:04d}" for i, s in enumerate(sorted({a[1] for a in ADS}))}


def ad_row(i: int, spec: tuple, since: dt.date, until: dt.date, prev: bool, rnd: random.Random) -> dict:
    camp, adset, ad, cpm, ctr, cvr, aov, hook, hold, daily, freq, fatigued = spec
    if prev and fatigued:              # antes de fatigarse rendía mejor
        cpm, ctr, cvr, hook, freq = cpm * 0.8, ctr * 1.5, cvr * 1.7, hook * 1.4, freq * 0.55
    spend = daily * DAYS * rnd.uniform(0.93, 1.07)
    impr = spend / cpm * 1000
    clicks = impr * ctr / 100 * rnd.uniform(0.95, 1.05)
    conv = round(clicks * cvr / 100 * rnd.uniform(0.9, 1.1))
    row = {
        "campaign_id": CAMP_IDS[camp], "campaign_name": camp, "adset_id": ADSET_IDS[adset], "adset_name": adset,
        "ad_id": f"23870{i:04d}", "ad_name": ad, "date_start": since.isoformat(), "date_stop": until.isoformat(),
        "spend": f"{spend:.2f}", "impressions": str(int(impr)), "reach": str(int(impr / freq)),
        "frequency": f"{freq:.4f}", "inline_link_clicks": str(int(clicks)),
        "actions": [{"action_type": "link_click", "value": str(int(clicks))}], "action_values": [],
        "effective_status": "ACTIVE",
    }
    lpv = int(clicks * rnd.uniform(0.72, 0.85))
    atc = int(max(conv * rnd.uniform(3.2, 4.5), lpv * 0.03))
    ic = int(max(conv * rnd.uniform(1.6, 2.1), atc * 0.3))
    row["actions"] += [{"action_type": "landing_page_view", "value": str(lpv)},
                       {"action_type": "omni_add_to_cart", "value": str(atc)},
                       {"action_type": "omni_initiated_checkout", "value": str(ic)}]
    if conv:
        row["actions"] += [{"action_type": "omni_purchase", "value": str(conv)},
                           {"action_type": "purchase", "value": str(conv)}]   # alias duplicado, como en Meta
        row["action_values"].append({"action_type": "omni_purchase", "value": f"{conv * aov:.2f}"})
    if hook:
        v3 = impr * hook / 100
        row["actions"].append({"action_type": "video_view", "value": str(int(v3))})
        row["video_thruplay_watched_actions"] = [{"action_type": "video_view", "value": str(int(v3 * hold / 100))}]
        for pct, keep in (("25", 0.55), ("50", 0.33), ("75", 0.22), ("100", 0.13)):
            row[f"video_p{pct}_watched_actions"] = [{"action_type": "video_view", "value": str(int(v3 * keep))}]
    return row


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    cur_since = UNTIL - dt.timedelta(days=DAYS - 1)
    prev_until = cur_since - dt.timedelta(days=1)
    prev_since = prev_until - dt.timedelta(days=DAYS - 1)
    current = [ad_row(i, a, cur_since, UNTIL, False, random.Random(100 + i)) for i, a in enumerate(ADS)]
    previous = [ad_row(i, a, prev_since, prev_until, True, random.Random(200 + i)) for i, a in enumerate(ADS)]

    # Serie diaria de cuenta coherente con los totales del periodo actual
    rnd = random.Random(7)
    weights = [rnd.uniform(0.85, 1.15) for _ in range(DAYS)]
    tot = {k: sum(float(r[k]) for r in current) for k in ("spend", "impressions", "inline_link_clicks")}
    conv_tot = sum(next((float(a["value"]) for a in r["actions"] if a["action_type"] == "omni_purchase"), 0) for r in current)
    val_tot = sum(next((float(a["value"]) for a in r["action_values"]), 0) for r in current)
    daily = []
    for d, w in enumerate(weights):
        f = w / sum(weights)
        noise = rnd.uniform(0.75, 1.25)
        day = (cur_since + dt.timedelta(days=d)).isoformat()
        conv = round(conv_tot * f * noise)
        daily.append({
            "date_start": day, "date_stop": day, "spend": f"{tot['spend'] * f:.2f}",
            "impressions": str(int(tot["impressions"] * f)), "reach": str(int(tot["impressions"] * f / 1.3)),
            "inline_link_clicks": str(int(tot["inline_link_clicks"] * f)),
            "actions": [{"action_type": "omni_purchase", "value": str(conv)}],
            "action_values": [{"action_type": "omni_purchase", "value": f"{val_tot * f * noise:.2f}"}],
        })

    # Desglose por plataforma/ubicación y por edad/sexo (como breakdowns de la API), coherente con el total
    placements = [("facebook", "feed", 0.30, 1.00), ("instagram", "feed", 0.18, 0.95), ("instagram", "instagram_reels", 0.27, 0.80),
                  ("instagram", "instagram_stories", 0.12, 1.15), ("audience_network", "classic", 0.05, 2.60),
                  ("facebook", "facebook_reels", 0.08, 0.90)]
    demos = [("18-24", "female", 0.08, 1.40), ("25-34", "female", 0.22, 0.85), ("35-44", "female", 0.20, 0.90),
             ("45-54", "female", 0.10, 1.10), ("25-34", "male", 0.14, 1.05), ("35-44", "male", 0.14, 1.00),
             ("45-54", "male", 0.07, 1.25), ("55-64", "male", 0.05, 1.60)]
    breakdown = []
    for dims, table in ((("publisher_platform", "platform_position"), placements), (("age", "gender"), demos)):
        for a, b, share, cpa_factor in table:
            sp = tot["spend"] * share
            cpm_mult = {"instagram_reels": 1.35, "facebook_reels": 1.4, "classic": 2.2, "instagram_stories": 1.15,
                        "18-24": 1.25, "55-64": 0.85}.get(b if dims[0] == "publisher_platform" else a, 1.0)
            cv = round(conv_tot * share / cpa_factor)
            breakdown.append({dims[0]: a, dims[1]: b, "date_start": cur_since.isoformat(), "date_stop": UNTIL.isoformat(),
                              "spend": f"{sp:.2f}", "impressions": str(int(tot["impressions"] * share * cpm_mult)),
                              "inline_link_clicks": str(int(tot["inline_link_clicks"] * share / cpa_factor ** 0.5)),
                              "actions": [{"action_type": "omni_purchase", "value": str(cv)}],
                              "action_values": [{"action_type": "omni_purchase", "value": f"{cv * 61:.2f}"}]})

    files = {"insights_current.json": current, "insights_breakdown.json": breakdown, "insights_previous.json": previous, "insights_daily.json": daily,
             "account_sample.json": {
                 "_doc": "Cuenta DEMO con datos ficticios", "account_name": "Cuenta DEMO (datos ficticios)",
                 "ad_account_id": "act_000000000", "currency": "EUR", "timezone": "Europe/Madrid",
                 "conversion_event": "purchase", "gross_margin": 0.6,
                 "kpi": {"type": "CPA", "target_cpa": 22.0, "target_roas": 2.8, "breakeven_roas": 1.7},
                 "budget": {"max_daily_account": 400, "max_daily_per_adset": 150}, "decision_rules_overrides": {}}}
    for name, data in files.items():
        (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Datos de ejemplo en {OUT}")


if __name__ == "__main__":
    main()

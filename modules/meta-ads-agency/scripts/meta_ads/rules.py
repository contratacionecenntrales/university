"""Motor de decisión: ESCALAR / MANTENER / ITERAR / PAUSAR / DATOS INSUFICIENTES + detección de fatiga.

Implementa `templates/criterios-decision.md` con los umbrales de `config/decision_rules.json`.
Todas las decisiones son PROPUESTAS: ninguna se ejecuta sin aprobación humana.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .metrics import Row, pct_change

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_RULES_PATH = ROOT / "config" / "decision_rules.json"

SCALE, HOLD, ITERATE, KILL, INSUFFICIENT = "ESCALAR", "MANTENER", "ITERAR", "PAUSAR", "DATOS INSUFICIENTES"
ALL_DECISIONS = (KILL, SCALE, ITERATE, HOLD, INSUFFICIENT)

REQUIRED_KEYS = {
    "min_data": ("spend_multiple_of_target_cpa", "min_impressions", "min_conversions_for_scale"),
    "kill": ("spend_multiple_no_conversion", "cpa_multiple_of_target", "spend_multiple_for_cpa_kill",
             "roas_fraction_of_target"),
    "scale": ("cpa_multiple_of_target", "roas_multiple_of_target", "max_frequency", "budget_step_pct",
              "min_hours_between_steps"),
    "iterate": ("min_ctr_link_pct", "min_hook_rate_pct", "min_hold_rate_pct", "min_cvr_pct"),
    "fatigue": ("frequency_prospecting", "frequency_retargeting", "ctr_drop_pct", "cpm_rise_pct", "cpa_rise_pct",
                "hook_rate_drop_pct", "signals_required"),
}


class RulesError(ValueError):
    pass


def _deep_merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in (over or {}).items():
        out[k] = _deep_merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def validate_rules(rules: dict[str, Any]) -> None:
    for section, keys in REQUIRED_KEYS.items():
        if not isinstance(rules.get(section), dict):
            raise RulesError(f"decision_rules: falta la sección '{section}'")
        for k in keys:
            v = rules[section].get(k)
            if not isinstance(v, (int, float)) or isinstance(v, bool) or v < 0:
                raise RulesError(f"decision_rules.{section}.{k} debe ser un número ≥ 0 (valor: {v!r})")
    if rules["scale"]["cpa_multiple_of_target"] >= rules["kill"]["cpa_multiple_of_target"]:
        raise RulesError("scale.cpa_multiple_of_target debe ser menor que kill.cpa_multiple_of_target")


def load_rules(path: str | Path | None = None, overrides: dict | None = None) -> dict[str, Any]:
    try:
        rules = json.loads(Path(path or DEFAULT_RULES_PATH).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        raise RulesError(f"No se pudo leer decision_rules ({path or DEFAULT_RULES_PATH}): {e}") from None
    rules.pop("_doc", None)
    rules = _deep_merge(rules, overrides or {})
    validate_rules(rules)
    return rules


def reference_cpa(kpi: dict[str, Any], account_aov: float | None = None) -> float | None:
    """CPA de referencia para umbrales de gasto.

    KPI por CPA → target_cpa. KPI por ROAS sin target_cpa → CPA implícito = AOV / ROAS objetivo
    (un pedido medio al ROAS objetivo). Sin datos suficientes → None (las reglas de gasto se desactivan).
    """
    target_cpa = float(kpi.get("target_cpa") or 0)
    if target_cpa > 0:
        return target_cpa
    target_roas = float(kpi.get("target_roas") or 0)
    aov = account_aov or float(kpi.get("aov") or 0)
    if target_roas > 0 and aov and aov > 0:
        return aov / target_roas
    return None


@dataclass
class Decision:
    action: str
    reasons: list[str] = field(default_factory=list)
    fatigue: bool = False
    fatigue_signals: list[str] = field(default_factory=list)
    suggested: str = ""


def detect_fatigue(cur: Row, prev: Row | None, rules: dict, retargeting: bool = False) -> list[str]:
    f = rules["fatigue"]
    signals: list[str] = []
    freq_limit = f["frequency_retargeting"] if retargeting else f["frequency_prospecting"]
    # Con alcance sumado de filas diarias la frecuencia está infravalorada: solo cuenta si aun así supera el límite.
    if cur.frequency >= freq_limit:
        signals.append(f"Frecuencia {cur.frequency:.2f} ≥ {freq_limit}" + (" (aprox.)" if cur.reach_approx else ""))
    if prev is None:
        return signals
    ctr_ch = pct_change(cur.ctr_link, prev.ctr_link)
    if ctr_ch is not None and ctr_ch <= -f["ctr_drop_pct"]:
        signals.append(f"CTR link {ctr_ch:+.0f}% vs. periodo anterior")
    cpm_ch = pct_change(cur.cpm, prev.cpm)
    if cpm_ch is not None and cpm_ch >= f["cpm_rise_pct"]:
        signals.append(f"CPM {cpm_ch:+.0f}%")
    cpa_ch = pct_change(cur.cpa, prev.cpa)
    if cpa_ch is not None and cpa_ch >= f["cpa_rise_pct"]:
        signals.append(f"CPA {cpa_ch:+.0f}%")
    hr_ch = pct_change(cur.hook_rate, prev.hook_rate)
    if hr_ch is not None and hr_ch <= -f["hook_rate_drop_pct"]:
        signals.append(f"Hook rate {hr_ch:+.0f}%")
    return signals


def decide(cur: Row, prev: Row | None, kpi: dict, rules: dict, retargeting: bool = False,
           account_aov: float | None = None) -> Decision:
    """kpi = {"type": "CPA"|"ROAS", "target_cpa": float, "target_roas": float}."""
    target_roas = float(kpi.get("target_roas") or 0)
    use_roas = str(kpi.get("type", "CPA")).upper() == "ROAS" and target_roas > 0
    ref_cpa = reference_cpa(kpi, account_aov)
    md, k, s, it = rules["min_data"], rules["kill"], rules["scale"], rules["iterate"]

    fatigue = detect_fatigue(cur, prev, rules, retargeting)
    is_fatigued = len(fatigue) >= rules["fatigue"]["signals_required"]
    cpa_label = "CPA objetivo" if float(kpi.get("target_cpa") or 0) > 0 else "CPA implícito"

    def out(action: str, reasons: list[str], suggested: str, fat: bool | None = None) -> Decision:
        return Decision(action, reasons, is_fatigued if fat is None else fat, fatigue, suggested)

    # 1) Corte por gasto sin conversión
    if ref_cpa and cur.conversions == 0 and cur.spend >= ref_cpa * k["spend_multiple_no_conversion"]:
        return out(KILL, [f"Gasto {cur.spend:.2f} ≥ {k['spend_multiple_no_conversion']}× {cpa_label} "
                          f"({ref_cpa:.2f}) sin conversiones"],
                   "Pausar y reasignar presupuesto al ganador del mismo ad set/campaña.")

    # 2) Datos insuficientes
    min_spend = ref_cpa * md["spend_multiple_of_target_cpa"] if ref_cpa else 0
    if cur.impressions < md["min_impressions"] or (min_spend and cur.spend < min_spend and cur.conversions < 3):
        return out(INSUFFICIENT, [f"Impresiones {cur.impressions:.0f} / gasto {cur.spend:.2f} por debajo del mínimo"
                                  f" ({md['min_impressions']} impr. o {min_spend:.2f} de gasto)"],
                   "Dejar correr sin editar hasta alcanzar el mínimo de datos.")

    if ref_cpa:
        enough_spend_to_judge = cur.spend >= ref_cpa * k["spend_multiple_for_cpa_kill"]
    else:  # sin CPA de referencia: exige volumen antes de juzgar eficiencia
        enough_spend_to_judge = cur.conversions >= 3 or cur.impressions >= md["min_impressions"] * 5
    # 3) Corte por eficiencia
    if use_roas and enough_spend_to_judge and (cur.roas or 0) < target_roas * k["roas_fraction_of_target"]:
        return out(KILL, [f"ROAS {cur.roas or 0:.2f} < {k['roas_fraction_of_target']:.0%} del objetivo {target_roas}"],
                   "Pausar; si el CTR es bueno, revisar landing/oferta antes de descartar el ángulo.")
    if not use_roas and ref_cpa and cur.cpa and cur.cpa > ref_cpa * k["cpa_multiple_of_target"] \
            and enough_spend_to_judge:
        return out(KILL, [f"CPA {cur.cpa:.2f} > {k['cpa_multiple_of_target']}× {cpa_label} ({ref_cpa:.2f}) "
                          f"tras gastar ≥ {k['spend_multiple_for_cpa_kill']}× CPA"],
                   "Pausar y lanzar nueva iteración del concepto con otro hook.")

    # 4) Escalado
    if use_roas:
        efficient = cur.roas is not None and cur.roas >= target_roas * s["roas_multiple_of_target"]
        eff_txt = f"ROAS {cur.roas or 0:.2f} ≥ {s['roas_multiple_of_target']}× objetivo ({target_roas})"
    else:
        efficient = ref_cpa is not None and cur.cpa is not None and cur.cpa <= ref_cpa * s["cpa_multiple_of_target"]
        eff_txt = f"CPA {cur.cpa or 0:.2f} ≤ {s['cpa_multiple_of_target']}× {cpa_label} ({ref_cpa or 0:.2f})"
    blockers = []
    if efficient:
        if cur.conversions < md["min_conversions_for_scale"]:
            blockers.append(f"solo {cur.conversions:.0f} conversiones (< {md['min_conversions_for_scale']})")
        if is_fatigued:
            blockers.append("fatiga")
        if cur.frequency > s["max_frequency"] and not retargeting:
            blockers.append(f"frecuencia {cur.frequency:.2f} > {s['max_frequency']}")
        if not blockers:
            return out(SCALE, [eff_txt, f"{cur.conversions:.0f} conversiones, frecuencia {cur.frequency:.2f}"],
                       f"Proponer +{s['budget_step_pct']}% de presupuesto (espera ≥ {s['min_hours_between_steps']} h "
                       "entre subidas). Requiere aprobación.", fat=False)

    # 5) Iteración creativa
    reasons: list[str] = []
    if is_fatigued:
        reasons.append("Fatiga: " + "; ".join(fatigue))
    if cur.ctr_link < it["min_ctr_link_pct"]:
        reasons.append(f"CTR link {cur.ctr_link:.2f}% < {it['min_ctr_link_pct']}% (hook/ángulo)")
    if cur.hook_rate is not None and cur.hook_rate < it["min_hook_rate_pct"]:
        reasons.append(f"Hook rate {cur.hook_rate:.1f}% < {it['min_hook_rate_pct']}% (primeros 3 s)")
    if cur.hold_rate is not None and cur.hold_rate < it["min_hold_rate_pct"]:
        reasons.append(f"Hold rate {cur.hold_rate:.1f}% < {it['min_hold_rate_pct']}% (cuerpo del video)")
    if cur.ctr_link >= it["min_ctr_link_pct"] and cur.link_clicks >= 50 and cur.cvr < it["min_cvr_pct"]:
        reasons.append(f"CVR {cur.cvr:.2f}% < {it['min_cvr_pct']}% con CTR sano (landing/oferta/tracking)")
    if reasons:
        return out(ITERATE, reasons,
                   "Crear nuevas variaciones (hook/formato) del concepto; mantener activo hasta que la iteración "
                   "supere al control.")

    hold_reasons = ["Dentro de objetivo, sin señales de fatiga"]
    if efficient and blockers:
        hold_reasons = [eff_txt + " pero no se escala: " + ", ".join(blockers)]
    return out(HOLD, hold_reasons, "Mantener sin cambios; reevaluar en 48–72 h.")

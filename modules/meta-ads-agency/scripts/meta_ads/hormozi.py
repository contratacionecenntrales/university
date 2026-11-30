"""Metodología de oferta y captación inspirada en los marcos PÚBLICOS de Alex Hormozi
(libros «$100M Offers» y «$100M Leads»), reescritos y operacionalizados para Meta Ads.

No reproduce texto de los libros ni habla en nombre del autor: convierte sus marcos en reglas y plantillas
deterministas. Los copies que genera son borradores de respuesta directa que el agente creativo debe pulir
y que el auditor (validation.py) revisa contra las políticas de Meta.

Marcos implementados:
  * Ecuación de Valor: valor = (resultado soñado × probabilidad percibida) / (tiempo de espera × esfuerzo y sacrificio)
  * Oferta Grand Slam: resultado claro + mecanismo + prueba + garantía + bonos + escasez/urgencia REAL + buen nombre
  * Nombres MAGIC: razón Magnética + Avatar + objetivo (Goal) + Intervalo + Contenedor
  * Imanes de leads: revelar un problema · muestra/prueba · un paso de un proceso de varios pasos
  * Anuncios Hook → Retain → Reward (enganchar, retener, recompensar con una llamada a la acción clara)
  * Escalar con More → Better → New (más de lo que funciona, luego mejorarlo, luego lo nuevo)
"""
from __future__ import annotations

import math
import re
from typing import Any

SOURCE = "Marcos públicos de Alex Hormozi ($100M Offers, $100M Leads), adaptados; no es contenido del autor."

# Límites de Meta (ver validation.py)
MAX_HEADLINE = 40
MAX_FIRST_LINE = 125
MAX_DESCRIPTION = 30

CONTAINERS = ["Sistema", "Método", "Programa", "Reto", "Plan", "Blueprint"]
MAGNETIC_REASONS = ["Gratis", "Lanzamiento", "Exprés", "Garantizado", "Intensivo"]


# ------------------------------------------------------------------------------------------------ utilidades
def _clean(s: Any) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()


def _cap(s: str) -> str:
    s = _clean(s)
    return s[:1].upper() + s[1:] if s else s


def _fit(s: str, n: int) -> str:
    """Recorta en límite de palabra sin superar n caracteres."""
    s = _clean(s)
    if len(s) <= n:
        return s
    cut = s[: n - 1].rsplit(" ", 1)[0].rstrip(",.;:-")
    return cut + "…"


def _score(v: Any, default: float = 5.0) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return min(10.0, max(1.0, f))


# ------------------------------------------------------------------------------------------------ ecuación de valor
def value_equation(offer: dict[str, Any]) -> dict[str, Any]:
    """Puntúa cada palanca de 1 a 10. Para tiempo y esfuerzo, 10 = mucho tiempo / mucho esfuerzo (peor)."""
    dream = _score(offer.get("dream_outcome_score"), 6)
    likelihood = _score(offer.get("likelihood_score"), 5)
    time_delay = _score(offer.get("time_delay_score"), 5)
    effort = _score(offer.get("effort_score"), 5)
    raw = (dream * likelihood) / (time_delay * effort)            # 0.01 … 100
    # Escala logarítmica (es un ratio): 0.01 → 0 · 1 → 50 · 100 → 100
    index = round(min(100.0, max(0.0, 50 + 25 * math.log10(raw))), 1)
    levers = {"dream_outcome": dream, "likelihood": likelihood, "time_delay": 11 - time_delay, "effort": 11 - effort}
    weakest = min(levers, key=levers.get)
    fixes = {
        "dream_outcome": "Concreta el resultado soñado con una cifra y un estado final deseable (no el proceso).",
        "likelihood": "Sube la probabilidad percibida: casos con números, testimonios, demostración, garantía fuerte.",
        "time_delay": "Reduce el tiempo hasta el primer resultado: victoria rápida en días, entregable inmediato.",
        "effort": "Reduce esfuerzo y sacrificio: hazlo por ellos, plantillas, sin requisitos previos, sin cambiar hábitos.",
    }
    return {"dream_outcome": dream, "likelihood": likelihood, "time_delay": time_delay, "effort": effort,
            "ratio": round(raw, 3), "value_index": index, "weakest_lever": weakest, "fix": fixes[weakest]}


# ------------------------------------------------------------------------------------------------ oferta grand slam
def offer_audit(offer: dict[str, Any]) -> dict[str, Any]:
    checks = [
        ("dream_outcome", "Resultado soñado concreto", 20),
        ("avatar", "Avatar específico (a quién es y a quién no)", 10),
        ("mechanism", "Mecanismo único (por qué funciona cuando lo demás no)", 10),
        ("proof", "Prueba verificable (casos, cifras, testimonios)", 15),
        ("guarantee", "Garantía que revierte el riesgo", 15),
        ("bonuses", "Bonos que resuelven las siguientes objeciones", 10),
        ("timeframe", "Plazo hasta el resultado", 10),
        ("scarcity", "Escasez o urgencia REAL y demostrable", 5),
        ("lead_magnet", "Imán de leads (para captación en frío)", 5),
    ]
    present, missing, score = [], [], 0
    for key, label, pts in checks:
        v = offer.get(key)
        ok = bool(v) and (not isinstance(v, list) or len(v) > 0)
        (present if ok else missing).append(label)
        score += pts if ok else 0
    ve = value_equation(offer)
    recs = [f"Falta: {m}" for m in missing]
    recs.append(f"Palanca más débil de la Ecuación de Valor: {ve['weakest_lever']} → {ve['fix']}")
    if offer.get("scarcity") and not offer.get("scarcity_is_real", True):
        recs.append("La urgencia debe ser real (fecha o plazas verificables): Meta rechaza urgencia falsa.")
    return {"grand_slam_score": score, "present": present, "missing": missing, "value_equation": ve,
            "names": offer_names(offer), "lead_magnets": lead_magnet_ideas(offer), "recommendations": recs,
            "source": SOURCE}


def offer_names(offer: dict[str, Any], n: int = 5) -> list[str]:
    """Nombres siguiendo MAGIC (razón magnética, avatar, objetivo, intervalo, contenedor)."""
    avatar = _clean(offer.get("avatar_short") or offer.get("avatar") or "")
    goal = _clean(offer.get("goal_short") or offer.get("dream_outcome") or offer.get("product") or "Resultado")
    goal = _fit(goal, 48)
    interval = _clean(offer.get("timeframe") or "")
    names = []
    for i in range(n):
        reason = MAGNETIC_REASONS[i % len(MAGNETIC_REASONS)]
        container = CONTAINERS[i % len(CONTAINERS)]
        parts = [f"{container} {reason}:", _cap(goal)]
        if avatar:
            parts.append(f"para {avatar}")
        if interval:
            parts.append(interval)
        names.append(_clean(" ".join(parts)))
    return names


def lead_magnet_ideas(offer: dict[str, Any]) -> list[dict[str, str]]:
    """Tres tipos de imán de leads: revelar un problema, muestra/prueba, un paso del proceso."""
    goal = _clean(offer.get("dream_outcome") or offer.get("product") or "tu objetivo")
    avatar = _clean(offer.get("avatar") or "tu cliente ideal")
    product = _clean(offer.get("product") or "tu servicio")
    return [
        {"type": "Revelar un problema", "idea": f"Diagnóstico/auditoría gratuita de 10 minutos que muestra qué impide {goal}",
         "format": "Formulario + llamada o informe automático", "why": "Hace visible el coste de no actuar"},
        {"type": "Muestra o prueba", "idea": f"Prueba gratuita o primera sesión de {product} para {avatar}",
         "format": "Prueba limitada / sesión", "why": "Demuestra el resultado antes de pagar"},
        {"type": "Un paso del proceso", "idea": f"Guía/plantilla con el primer paso para {goal}",
         "format": "Plantilla, checklist o mini-curso", "why": "Victoria rápida que genera confianza y reciprocidad"},
    ]


# ------------------------------------------------------------------------------------------------ hooks y copies
# (ángulo, fórmula, campos de la oferta OBLIGATORIOS para usarla: nunca se inventan pruebas, garantías ni regalos)
HOOK_FORMULAS: list[tuple[str, str, tuple[str, ...]]] = [
    ("DESEO", "Cómo {dream} {timeframe} {effort}", ()),
    ("PRUEBA_SOCIAL", "{proof}: así es como lo conseguimos", ("proof",)),
    ("DOLOR", "Si {pain}, esto es para ti", ()),
    ("MECANISMO", "El método para {dream} sin {sacrifice}", ("effort_removed",)),
    ("OBJECION", "{dream}… o no pagas. {guarantee_short}", ("guarantee",)),
    ("URGENCIA_OFERTA", "{magnet_hook}", ("lead_magnet",)),
    ("DOLOR", "3 errores que te impiden {dream}", ()),
    ("DESEO", "Para {avatar} que quieren {dream_3p}", ("avatar",)),
    ("PRUEBA_SOCIAL", "{proof}. El siguiente puedes ser tú", ("proof",)),
    ("MECANISMO", "Por qué {old_way} ya no funciona (y qué hacer en su lugar)", ("old_way",)),
    ("OBJECION", "¿Y si no funciona contigo? {guarantee_short}", ("guarantee",)),
    ("DESEO", "{dream} {timeframe}: te enseñamos cómo", ("timeframe",)),
]


VARIANT_OPENERS = ["Atención, {avatar}: ", "Importante: ", "Dato que pocos conocen: ", "Si te lo estabas preguntando: "]


def _third_person(s: str) -> str:
    """'llenar tu agenda' → 'llenar su agenda' (para frases dirigidas a un avatar en tercera persona)."""
    for a, b in ((r"\btus\b", "sus"), (r"\btu\b", "su"), (r"\bte\b", "se"), (r"\bcontigo\b", "con ellos")):
        s = re.sub(a, b, s, flags=re.I)
    return s


def _fields(offer: dict[str, Any]) -> dict[str, str]:
    dream = _clean(offer.get("dream_outcome") or offer.get("product") or "conseguir resultados")
    dream_l = dream[:1].lower() + dream[1:]
    effort = _clean(offer.get("effort_removed") or "")
    proof = _clean(offer.get("proof") or "")
    guarantee = _clean(offer.get("guarantee") or "")
    magnet = _clean(offer.get("lead_magnet") or "")
    return {
        "dream": dream_l, "dream_3p": _third_person(dream_l), "timeframe": _clean(offer.get("timeframe") or ""),
        "effort": effort, "sacrifice": re.sub(r"^sin\s+", "", effort, flags=re.I) or "complicarte",
        "proof": proof, "proof_short": proof,
        "pain": _clean(offer.get("pain") or f"te cuesta {dream_l}"),
        "guarantee_short": _fit(guarantee, 60) if guarantee else "Garantía total",
        "magnet": magnet,
        "magnet_hook": (f"{_cap(magnet)}: pídela hoy" if re.search(r"grat|free", magnet, re.I) else f"Gratis: {magnet}"),
        "avatar": _clean(offer.get("avatar") or "profesionales"),
        "old_way": _clean(offer.get("old_way") or "lo de siempre"),
    }


def hooks(offer: dict[str, Any], n: int = 10) -> list[dict[str, str]]:
    f = _fields(offer)
    out, seen = [], set()
    for angle, tpl, needs in HOOK_FORMULAS:
        if any(not _clean(offer.get(k)) for k in needs):
            continue
        h = _cap(_fit(re.sub(r"\s+([,.:…])", r"\1", tpl.format(**f)), MAX_FIRST_LINE))
        h = re.sub(r"\s{2,}", " ", h).strip()
        if h.lower() not in seen:
            seen.add(h.lower())
            out.append({"angle": angle, "hook": h})
        if len(out) >= n:
            break
    return out


def ad_copy(offer: dict[str, Any], hook: str, angle: str, lead_ad: bool) -> dict[str, str]:
    """Hook → Retain → Reward en primary text + headline + descripción dentro de los límites de Meta."""
    f = _fields(offer)
    retain = [f"Esto es para {f['avatar']} que quieren {f['dream_3p']}" + (f" {f['effort']}" if f["effort"] else "") + "."]
    if offer.get("mechanism"):
        retain.append(_cap(_clean(offer["mechanism"])) + ".")
    if offer.get("proof"):
        retain.append(_cap(_clean(offer["proof"])) + ".")
    if offer.get("guarantee"):
        retain.append(_cap(_clean(offer["guarantee"])) + ".")
    reward = (f"👉 {_cap(f['magnet'] or 'Más información')}: pulsa «Registrarte» y déjanos tus datos." if lead_ad
              else f"👉 {_cap(offer.get('cta_text') or 'Descubre cómo funciona')}.")
    primary = "\n\n".join([_fit(hook, MAX_FIRST_LINE), " ".join(retain), reward])
    headline_src = offer.get("headline") or ((f["magnet"] or f["dream"]) if lead_ad else f["dream"])
    desc_src = offer.get("description") or (f["timeframe"] or "Sin compromiso")
    return {"hook": _fit(hook, MAX_FIRST_LINE), "primary_text": primary, "headline": _fit(_cap(headline_src), MAX_HEADLINE),
            "description": _fit(_cap(desc_src), MAX_DESCRIPTION), "angle": angle}


def creatives_for(offer: dict[str, Any], angles: list[str], per_angle: int, link: str, lead_form_id: str | None,
                  cta: str, prefix: str = "c") -> list[dict[str, Any]]:
    """Genera creatividades compatibles con el campaign spec: varios hooks por ángulo (hook-tests)."""
    pool = hooks(offer, n=len(HOOK_FORMULAS))
    by_angle: dict[str, list[str]] = {}
    for h in pool:
        by_angle.setdefault(h["angle"], []).append(h["hook"])
    out = []
    for ai, angle in enumerate(angles):
        options = by_angle.get(angle) or [h["hook"] for h in pool]
        for j in range(per_angle):
            hook = options[j % len(options)]
            if j >= len(options):          # misma idea, apertura distinta: sigue siendo un hook-test real
                opener = VARIANT_OPENERS[(j // len(options) - 1) % len(VARIANT_OPENERS)].format(**_fields(offer))
                hook = _fit(opener + hook[:1].lower() + hook[1:], MAX_FIRST_LINE)
            cp = ad_copy(offer, hook, angle, bool(lead_form_id))
            c: dict[str, Any] = {"key": f"{prefix}{ai + 1}_{j + 1}", "name": f"VID_{angle}_H{j + 1}_V1",
                                 "format": "VIDEO_REEL", "angle": angle, "cta": cta, "link": link,
                                 "url_tags": "utm_source=meta&utm_medium=paid_social&utm_campaign={{campaign.name}}"
                                             "&utm_content={{ad.name}}", **{k: cp[k] for k in ("hook", "primary_text", "headline", "description")},
                                 "asset_brief": f"Reel 9:16 · 0-3 s: «{cp['hook']}» en pantalla · 3-20 s: retener con "
                                                f"prueba/mecanismo · cierre: {('imán de leads' if lead_form_id else 'CTA')}."}
            if lead_form_id:
                c["lead_gen_form_id"] = lead_form_id
            out.append(c)
    return out


# ------------------------------------------------------------------------------------------------ escalar
def more_better_new(summary: dict[str, Any]) -> list[dict[str, str]]:
    """Ordena las recomendaciones del análisis según More → Better → New."""
    decisions = summary.get("decisions") or summary.get("items") or []
    winners = [d["name"] for d in decisions if d.get("decision") == "ESCALAR"]
    iterate = [d["name"] for d in decisions if d.get("decision") == "ITERAR"]
    out = []
    if winners:
        out.append({"step": "MORE", "action": f"Más volumen de lo que ya funciona: {', '.join(winners)} "
                                               "(+15–20 % cada 48–72 h, requiere aprobación)"})
    if iterate:
        out.append({"step": "BETTER", "action": f"Mejorar lo que casi funciona: nuevos hooks/formatos para {', '.join(iterate)}"})
    out.append({"step": "NEW", "action": "Solo cuando MORE y BETTER se agoten: nuevos ángulos, públicos o formatos"})
    return out

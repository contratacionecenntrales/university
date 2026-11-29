"""Respuestas simuladas para LLM_ENABLED=false (demo local sin coste) y tests."""

from __future__ import annotations

from .llm import FakeLLM
from .schemas import (AgentReply, ChatAnswer, DailyReview, EmailDraft, ProposedItem, QuoteSummary, Qualification,
                      Recommendation, ReplyAnalysis)


def _qualify(system: str, prompt: str) -> Qualification:
    low = prompt.lower()
    score = 80 if any(w in low for w in ("clínica", "clinica", "despacho", "inmobiliaria", "gestoría", "gestoria")) else 40
    return Qualification(score=score, reason="Sector con alto volumen de llamadas y tareas repetitivas",
                         interested_lines=["voz", "automatizaciones"], angle="Llamadas perdidas fuera de horario")


def _email(system: str, prompt: str) -> EmailDraft:
    return EmailDraft(subject="¿Cuántas llamadas pierden fuera de horario?",
                      body="Buenos días,\n\nTrabajamos con negocios de su sector que pierden citas por llamadas "
                           "no atendidas. Un recepcionista con IA las atiende y agenda 24/7.\n\n"
                           "¿Le encaja una llamada de 15 minutos esta semana?")


def _reply(system: str, prompt: str) -> ReplyAnalysis:
    low = prompt.lower().rsplit("[cliente]", 1)[-1]
    if "no nos interesa" in low or "no estamos interesados" in low:
        return ReplyAnalysis(intent="not_interested", summary="Rechaza", needs="", proposed_items=[], draft_reply="")
    if "precio" in low or "presupuesto" in low:
        return ReplyAnalysis(intent="pricing_question", summary="Pide presupuesto de recepcionista IA",
                             needs="Atender llamadas fuera de horario y agendar citas",
                             proposed_items=[ProposedItem(sku="VOZ-SETUP"), ProposedItem(sku="VOZ-M")],
                             draft_reply="Le preparamos la propuesta.")
    return ReplyAnalysis(intent="interested", summary="Muestra interés", needs="Por concretar", proposed_items=[],
                         draft_reply="Gracias por su respuesta. ¿Qué día le viene bien para una llamada de 15 minutos?")


def demo_fake_llm() -> FakeLLM:
    return FakeLLM({
        "Qualification": _qualify,
        "EmailDraft": _email,
        "ReplyAnalysis": _reply,
        "QuoteSummary": lambda s, p: QuoteSummary(summary="Propuesta para automatizar la atención telefónica."),
        "DailyReview": lambda s, p: DailyReview(
            headline="Muestra aún pequeña", summary="Sin datos suficientes para conclusiones.",
            learnings=["Los sectores con muchas llamadas puntúan mejor"],
            recommendations=[Recommendation(kind="experiment", title="Asunto con pregunta directa",
                                            detail="Probar un asunto más corto", prompt_key="first_email",
                                            candidate_prompt="(candidato) Igual que el activo pero asunto de máx. 5 palabras.")]),
        "AgentReply": lambda s, p: AgentReply(answer="(modo demo) Entendido. Lo aplicaré en mis próximas tareas."),
        "ChatAnswer": lambda s, p: ChatAnswer(answer="(modo demo) Activa LLM_ENABLED=true para respuestas reales."),
    })

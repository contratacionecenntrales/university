"""Salidas estructuradas que devuelve Claude (validadas con Pydantic)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

ServiceLine = Literal["automatizaciones", "voz", "web_crm", "marketing", "oficina_virtual"]

Intent = Literal[
    "interested", "meeting_request", "pricing_question", "not_interested",
    "unsubscribe", "out_of_office", "complaint", "legal", "other",
]


class Qualification(BaseModel):
    score: int = Field(description="0-100: encaje con el cliente ideal")
    reason: str = Field(description="Justificación breve en español")
    interested_lines: list[ServiceLine] = Field(description="Líneas de servicio con más encaje")
    angle: str = Field(description="Ángulo comercial concreto para el primer contacto")


class EmailDraft(BaseModel):
    subject: str
    body: str = Field(description="Cuerpo en texto plano, sin firma legal ni enlace de baja")


class ProposedItem(BaseModel):
    sku: str
    qty: float = 1


class ReplyAnalysis(BaseModel):
    intent: Intent
    summary: str
    needs: str = Field(description="Necesidades detectadas del cliente")
    proposed_items: list[ProposedItem] = Field(
        description="SKUs del catálogo que encajan (vacío si aún no hay info suficiente)")
    draft_reply: str = Field(description="Respuesta propuesta, sin precios inventados")


class QuoteSummary(BaseModel):
    summary: str = Field(description="Resumen ejecutivo de la propuesta para el cliente (3-5 frases)")


class Recommendation(BaseModel):
    kind: Literal["experiment", "alert", "insight", "process"]
    title: str
    detail: str
    prompt_key: str | None = Field(default=None, description="Si kind=experiment: prompt a probar")
    candidate_prompt: str | None = Field(default=None, description="Si kind=experiment: texto del prompt candidato")


class DailyReview(BaseModel):
    headline: str
    summary: str
    learnings: list[str]
    recommendations: list[Recommendation]


class ChatAnswer(BaseModel):
    answer: str


class AgentReply(BaseModel):
    answer: str

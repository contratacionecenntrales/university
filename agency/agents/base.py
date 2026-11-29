from __future__ import annotations

from typing import TypeVar

from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import brain
from ..audit import log_run
from ..guardrails import llm_budget_left
from ..llm import LLMBudgetExceeded, get_llm

T = TypeVar("T", bound=BaseModel)


def call_llm(session: Session, *, agent: str, action: str, system: str, prompt: str, schema: type[T],
             entity_type: str | None = None, entity_id: int | None = None, effort: str = "medium",
             max_tokens: int = 8000, persona: str | None = None) -> T:
    """Llama a Claude respetando el presupuesto diario y deja traza en agent_runs.

    `persona` = slug del empleado virtual: se le inyecta el conocimiento del Shared Brain que le aplica."""
    if llm_budget_left(session) <= 0:
        log_run(session, agent, action, entity_type=entity_type, entity_id=entity_id,
                decision="budget_exceeded")
        raise LLMBudgetExceeded("Presupuesto diario de IA agotado")
    if persona:
        system = system + brain.context_for(session, persona)
    result = get_llm().structured(system=system, prompt=prompt, schema=schema, effort=effort, max_tokens=max_tokens)
    log_run(session, agent, action, entity_type=entity_type, entity_id=entity_id, decision="llm_ok",
            detail={"output": result.output.model_dump()}, usage=result.usage)
    return result.output

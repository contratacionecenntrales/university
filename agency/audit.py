from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from .models import AgentRun


def log_run(session: Session, agent: str, action: str, *, entity_type: str | None = None,
            entity_id: int | None = None, decision: str | None = None,
            detail: dict[str, Any] | None = None, usage: dict[str, Any] | None = None) -> AgentRun:
    usage = usage or {}
    run = AgentRun(
        agent=agent, action=action, entity_type=entity_type, entity_id=entity_id,
        decision=decision, detail=detail or {},
        input_tokens=usage.get("input_tokens", 0), output_tokens=usage.get("output_tokens", 0),
        cost_usd=usage.get("cost_usd", 0.0),
    )
    session.add(run)
    return run

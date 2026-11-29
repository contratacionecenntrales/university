"""Capa de acceso a Claude.

- Todas las respuestas son ESTRUCTURADAS (Pydantic) -> nada de parsear texto libre.
- Se registra el uso de tokens y el coste de cada llamada.
- Fallback en servidor ante rechazos de seguridad (`fallbacks="default"`).
- `FakeLLM` permite desarrollar y testear sin gastar.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Callable, Protocol, TypeVar

import anthropic
from pydantic import BaseModel

from .settings import get_settings

log = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)

# USD por millón de tokens (Claude Opus 5.5). Revisa precios vigentes en la web de Anthropic.
PRICE_IN_PER_MTOK = 4.0
PRICE_OUT_PER_MTOK = 20.0


class LLMRefusal(Exception):
    pass


class LLMBudgetExceeded(Exception):
    pass


@dataclass
class LLMResult:
    output: Any
    usage: dict[str, Any]


class LLMClient(Protocol):
    def structured(self, *, system: str, prompt: str, schema: type[T], effort: str = "medium",
                   max_tokens: int = 8000) -> LLMResult: ...


class ClaudeLLM:
    def __init__(self, model: str | None = None, client: anthropic.Anthropic | None = None):
        self.model = model or get_settings().anthropic_model
        self.client = client or anthropic.Anthropic()  # credenciales desde ANTHROPIC_API_KEY

    def structured(self, *, system: str, prompt: str, schema: type[T], effort: str = "medium",
                   max_tokens: int = 8000) -> LLMResult:
        try:
            response = self.client.beta.messages.parse(
                model=self.model,
                max_tokens=max_tokens,
                system=system,
                messages=[{"role": "user", "content": prompt}],
                output_format=schema,
                output_config={"effort": effort},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        except anthropic.RateLimitError:
            log.warning("Claude: rate limit")
            raise
        except anthropic.APIStatusError as e:
            log.error("Claude API error %s: %s", e.status_code, e.message)
            raise
        except anthropic.APIConnectionError:
            log.error("Claude: error de conexión")
            raise

        if response.stop_reason == "refusal":
            raise LLMRefusal(getattr(response.stop_details, "explanation", None) or "Solicitud rechazada")
        if response.stop_reason == "max_tokens":
            raise RuntimeError("Respuesta truncada (max_tokens)")
        u = response.usage
        in_tok = (u.input_tokens or 0) + (getattr(u, "cache_creation_input_tokens", 0) or 0)
        cached = getattr(u, "cache_read_input_tokens", 0) or 0
        out_tok = u.output_tokens or 0
        cost = (in_tok * PRICE_IN_PER_MTOK + cached * PRICE_IN_PER_MTOK * 0.05
                + out_tok * PRICE_OUT_PER_MTOK) / 1_000_000
        return LLMResult(
            output=response.parsed_output,
            usage={"input_tokens": in_tok + cached, "output_tokens": out_tok,
                   "cost_usd": round(cost, 6), "model": response.model},
        )


Responder = Callable[[str, str], BaseModel]


class FakeLLM:
    """LLM simulado: `responders[NombreSchema](system, prompt) -> instancia`."""

    def __init__(self, responders: dict[str, Responder] | None = None):
        self.responders = responders or {}
        self.calls: list[dict[str, Any]] = []

    def structured(self, *, system: str, prompt: str, schema: type[T], effort: str = "medium",
                   max_tokens: int = 8000) -> LLMResult:
        self.calls.append({"schema": schema.__name__, "system": system, "prompt": prompt})
        fn = self.responders.get(schema.__name__)
        if fn is None:
            raise RuntimeError(f"FakeLLM sin respuesta configurada para {schema.__name__}")
        return LLMResult(output=fn(system, prompt), usage={"input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0})


_default: LLMClient | None = None


def get_llm() -> LLMClient:
    global _default
    if _default is None:
        if get_settings().llm_enabled:
            _default = ClaudeLLM()
        else:
            from .fake_responses import demo_fake_llm

            _default = demo_fake_llm()
    return _default


def set_llm(llm: LLMClient | None) -> None:
    global _default
    _default = llm

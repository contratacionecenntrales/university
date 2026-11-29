import json

import anthropic
import httpx2 as httpx

from agency.llm import ClaudeLLM
from agency.schemas import Qualification


def test_claude_request_shape_and_parsing():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        seen["beta"] = request.headers.get("anthropic-beta")
        payload = {"score": 77, "reason": "ok", "interested_lines": ["voz"], "angle": "llamadas"}
        return httpx.Response(200, json={
            "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
            "content": [{"type": "text", "text": json.dumps(payload)}],
            "stop_reason": "end_turn", "stop_sequence": None,
            "usage": {"input_tokens": 1000, "output_tokens": 100},
        })

    client = anthropic.Anthropic(api_key="test", http_client=httpx.Client(transport=httpx.MockTransport(handler)))
    res = ClaudeLLM(model="claude-opus-5-5", client=client).structured(
        system="s", prompt="p", schema=Qualification, effort="low")

    assert isinstance(res.output, Qualification) and res.output.score == 77
    assert res.usage["cost_usd"] == round((1000 * 4 + 100 * 20) / 1_000_000, 6)
    body = seen["body"]
    assert body["model"] == "claude-opus-5-5"
    assert body["fallbacks"] == "default"
    assert body["output_config"]["effort"] == "low"
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert "server-side-fallback-2026-07-01" in seen["beta"]

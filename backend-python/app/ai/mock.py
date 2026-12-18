"""显式 Mock provider：仅当 AI_PROVIDER=mock 时启用（禁止静默回退 —— AGENTS §4）。

回复确定性；不伪造 usage / cost（None，RULE-06）。
"""

from __future__ import annotations

import time

from app.ai.base import ChatMessage, ChatResult


class MockProvider:
    name = "mock"

    def __init__(self, *, model: str = "mock-model") -> None:
        self._model = model

    async def chat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        tools: list[dict] | None = None,
        json_mode: bool = False,
        timeout_seconds: float | None = None,
        retry_policy=None,
    ) -> ChatResult:
        started = time.perf_counter()
        return ChatResult(
            content=f"[mock] 收到 {len(messages)} 条消息的确定性回复（未调用真实模型）。",
            model=self._model,
            provider=self.name,
            finish_reason="stop",
            usage=None,
            cost_usd=None,
            latency_ms=int((time.perf_counter() - started) * 1000),
        )

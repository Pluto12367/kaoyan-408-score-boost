from __future__ import annotations

import asyncio
import json
import time

import pytest

from app.agents.service import AgentService
from app.ai.base import ChatResult, ToolCall
from app.ai.errors import ModelTimeoutError
from app.core.budget import RequestBudget


class SlowProvider:
    name = "slow"

    def __init__(self, delay: float = 1.0) -> None:
        self.delay = delay
        self.timeouts: list[float | None] = []

    async def chat(
        self,
        messages,
        *,
        temperature=None,
        max_tokens=None,
        tools=None,
        timeout_seconds=None,
        retry_policy=None,
    ):
        self.timeouts.append(timeout_seconds)
        await asyncio.sleep(self.delay)
        return ChatResult(
            content=json.dumps({"summary": "ok", "focusNodes": [], "suggestions": []}),
            model="m",
            provider=self.name,
            finish_reason="stop",
            usage=None,
            cost_usd=None,
            latency_ms=int(self.delay * 1000),
        )


class ToolProvider:
    name = "tool"

    async def chat(
        self,
        messages,
        *,
        temperature=None,
        max_tokens=None,
        tools=None,
        timeout_seconds=None,
        retry_policy=None,
    ):
        return ChatResult(
            content="",
            model="m",
            provider=self.name,
            finish_reason="tool_calls",
            usage=None,
            cost_usd=None,
            latency_ms=1,
            tool_calls=(ToolCall("c1", "search_knowledge", '{"query":"x"}'),),
        )


class FailingProvider:
    name = "failing"

    async def chat(
        self,
        messages,
        *,
        temperature=None,
        max_tokens=None,
        tools=None,
        timeout_seconds=None,
        retry_policy=None,
    ):
        raise ModelTimeoutError("boom")


class FakeRag:
    def __init__(self, delay: float = 0.0) -> None:
        self.delay = delay
        self.calls = 0

    async def search(self, query: str, top_k: int = 5):
        self.calls += 1
        if self.calls == 1:
            await asyncio.sleep(self.delay)

        class _Result:
            hits = []

        return _Result()


async def test_agent_deadline_falls_back_without_waiting_for_provider():
    service = AgentService(
        provider=SlowProvider(delay=1.0),
        rag_service=FakeRag(),
        deadline_seconds=0.1,
        fallback_reserve_seconds=0.05,
    )
    started = time.monotonic()
    result = await service.run("帮我分析")
    elapsed = time.monotonic() - started
    assert elapsed < 0.4
    assert result.mode == "workflow"
    assert result.fallback_reason == "deadline_reached"


async def test_agent_passes_remaining_budget_to_provider():
    provider = SlowProvider(delay=0.0)
    service = AgentService(
        provider=provider,
        rag_service=FakeRag(),
        deadline_seconds=1.0,
        fallback_reserve_seconds=0.1,
    )
    budget = RequestBudget.from_timeout_ms(total_ms=1_000)
    result = await service.run("帮我分析", budget=budget)
    assert result.mode == "llm"
    assert provider.timeouts and provider.timeouts[0] is not None
    assert 0 < provider.timeouts[0] <= 0.9


async def test_agent_tool_timeout_is_recorded():
    service = AgentService(
        provider=ToolProvider(),
        rag_service=FakeRag(delay=1.0),
        max_steps=1,
        deadline_seconds=1.0,
        fallback_reserve_seconds=0.1,
        tool_timeout_seconds=0.05,
    )
    started = time.monotonic()
    result = await service.run("帮我分析")
    assert time.monotonic() - started < 0.3
    assert result.steps and result.steps[0].ok is False
    assert "timeout" in (result.steps[0].error or "").lower()
    assert result.fallback_reason == "max_steps_reached"


async def test_agent_external_cancellation_propagates():
    service = AgentService(
        provider=SlowProvider(delay=1.0),
        rag_service=FakeRag(),
        deadline_seconds=5.0,
        fallback_reserve_seconds=0.1,
    )
    task = asyncio.create_task(service.run("帮我分析"))
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_agent_fallback_timeout_returns_minimal_result():
    service = AgentService(
        provider=FailingProvider(),
        rag_service=FakeRag(delay=1.0),
        deadline_seconds=1.0,
        fallback_reserve_seconds=0.05,
    )
    started = time.monotonic()
    result = await service.run("帮我分析")
    assert time.monotonic() - started < 0.3
    assert result.mode == "workflow"
    assert result.fallback_reason == "fallback_timeout"
    assert result.answer["summary"]

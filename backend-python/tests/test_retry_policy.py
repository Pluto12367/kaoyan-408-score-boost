from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import httpx
import pytest

from app.agents.service import AgentService
from app.ai.base import ChatMessage
from app.ai.errors import ModelQuotaExhaustedError, ModelTimeoutError
from app.ai.retry import RetryPolicy, compute_delay, parse_retry_after
from tests.test_agent_deadline import FailingProvider, FakeRag
from tests.test_ai_provider import OK_RESPONSE, make_provider


def test_parse_retry_after_seconds_and_http_date():
    assert parse_retry_after("120") == 120
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=UTC)
    value = format_datetime(now + timedelta(seconds=30), usegmt=True)
    assert parse_retry_after(value, now=now) == 30
    assert parse_retry_after("not-a-date") is None
    assert parse_retry_after(None) is None


def test_compute_delay_respects_retry_after_and_cap():
    policy = RetryPolicy(
        max_retries=1,
        base_backoff_seconds=0.1,
        max_backoff_seconds=0.5,
    )
    assert compute_delay(1, 2.0, policy, remaining_seconds=10) == 0.5
    assert 0 <= compute_delay(1, None, policy, remaining_seconds=10) <= 0.5


def test_compute_delay_fails_when_budget_is_insufficient():
    policy = RetryPolicy(
        max_retries=1,
        base_backoff_seconds=0.1,
        max_backoff_seconds=30,
    )
    with pytest.raises(ModelTimeoutError):
        compute_delay(1, 1.0, policy, remaining_seconds=0.2)


async def test_provider_honors_numeric_retry_after_with_cap():
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "1"})
        return httpx.Response(200, json=OK_RESPONSE)

    provider = make_provider(handler, max_retries=1)
    policy = RetryPolicy(
        max_retries=1,
        base_backoff_seconds=0.001,
        max_backoff_seconds=0.05,
    )
    started = time.monotonic()
    result = await provider.chat(
        [ChatMessage("user", "hi")],
        retry_policy=policy,
    )
    assert result.content == "hello"
    assert calls["n"] == 2
    assert time.monotonic() - started >= 0.04


async def test_provider_retry_after_larger_than_budget_fails_without_second_call():
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(429, headers={"Retry-After": "1"})

    provider = make_provider(handler, max_retries=3)
    policy = RetryPolicy(
        max_retries=3,
        base_backoff_seconds=0.001,
        max_backoff_seconds=30,
        total_deadline_monotonic=time.monotonic() + 0.02,
    )
    with pytest.raises(ModelTimeoutError):
        await provider.chat(
            [ChatMessage("user", "hi")],
            retry_policy=policy,
        )
    assert calls["n"] == 1


async def test_provider_does_not_retry_quota_exhausted():
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            429,
            json={"error": {"code": "insufficient_quota", "message": "no quota"}},
            headers={"Retry-After": "1"},
        )

    provider = make_provider(handler, max_retries=3)
    with pytest.raises(ModelQuotaExhaustedError):
        await provider.chat(
            [ChatMessage("user", "hi")]
        )
    assert calls["n"] == 1


async def test_agent_passes_strict_retry_policy_to_provider():
    class CapturingProvider(FailingProvider):
        def __init__(self) -> None:
            self.policies = []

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
            self.policies.append(retry_policy)
            raise ModelTimeoutError("boom")

    provider = CapturingProvider()
    service = AgentService(provider=provider, rag_service=FakeRag())
    await service.run("帮我分析")
    assert provider.policies and provider.policies[0] is not None
    assert provider.policies[0].max_retries == 0

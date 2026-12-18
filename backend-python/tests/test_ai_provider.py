"""模型客户端（DeepSeek / Mock）契约测试。

全部用 httpx.MockTransport，不发起真实外呼（真实模型验证需 AI_API_KEY，属 UNVERIFIED）。
"""

from __future__ import annotations

import httpx
import pytest

from app.ai.base import ChatMessage, Usage, compute_cost
from app.ai.deepseek import DeepSeekProvider
from app.ai.errors import (
    ModelAuthError,
    ModelHTTPError,
    ModelInvalidResponseError,
    ModelNetworkError,
    ModelTimeoutError,
)
from app.ai.mock import MockProvider

OK_RESPONSE = {
    "choices": [{"message": {"role": "assistant", "content": "hello"}, "finish_reason": "stop"}],
    "usage": {"prompt_tokens": 1000, "completion_tokens": 500, "total_tokens": 1500},
    "model": "test-model",
}


def make_provider(handler, **overrides) -> DeepSeekProvider:
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(handler), base_url="https://api.test/v1"
    )
    defaults: dict = dict(
        base_url="https://api.test/v1",
        api_key="sk-test",
        model="test-model",
        timeout_seconds=5,
        max_retries=1,
        backoff_seconds=0.001,
        http_client=client,
    )
    defaults.update(overrides)
    return DeepSeekProvider(**defaults)


async def test_success_parses_content_usage_and_cost():
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json=OK_RESPONSE)

    provider = make_provider(handler, price_prompt_per_m=1.0, price_completion_per_m=2.0)
    result = await provider.chat([ChatMessage(role="user", content="hi")])
    assert result.content == "hello"
    assert result.provider == "deepseek"
    assert result.model == "test-model"
    assert result.finish_reason == "stop"
    assert result.usage is not None and result.usage.prompt_tokens == 1000
    # DERIVED：OBSERVED token 数 × 配置单价
    assert result.cost_usd == round(1000 / 1_000_000 * 1.0 + 500 / 1_000_000 * 2.0, 6)
    assert calls[0].headers["Authorization"] == "Bearer sk-test"


async def test_cost_none_when_prices_missing():
    provider = make_provider(lambda request: httpx.Response(200, json=OK_RESPONSE))
    result = await provider.chat([ChatMessage(role="user", content="hi")])
    assert result.usage is not None
    assert result.cost_usd is None


async def test_usage_none_when_response_lacks_usage():
    body = {"choices": [{"message": {"content": "hi"}, "finish_reason": "stop"}]}
    provider = make_provider(lambda request: httpx.Response(200, json=body))
    result = await provider.chat([ChatMessage(role="user", content="hi")])
    assert result.usage is None
    assert result.cost_usd is None


async def test_retry_on_rate_limit_then_success():
    state = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        state["n"] += 1
        if state["n"] == 1:
            return httpx.Response(429, json={"error": {"message": "rate limited"}})
        return httpx.Response(200, json=OK_RESPONSE)

    provider = make_provider(handler, max_retries=2)
    result = await provider.chat([ChatMessage(role="user", content="hi")])
    assert result.content == "hello"
    assert state["n"] == 2


async def test_exhausted_retries_raises_http_error():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": {"message": "boom"}})

    provider = make_provider(handler, max_retries=1)
    with pytest.raises(ModelHTTPError) as excinfo:
        await provider.chat([ChatMessage(role="user", content="hi")])
    assert excinfo.value.retryable is True


async def test_auth_error_not_retried():
    state = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        state["n"] += 1
        return httpx.Response(401, json={"error": {"message": "bad key"}})

    provider = make_provider(handler, max_retries=3)
    with pytest.raises(ModelAuthError):
        await provider.chat([ChatMessage(role="user", content="hi")])
    assert state["n"] == 1


async def test_timeout_wrapped():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out")

    provider = make_provider(handler, max_retries=0)
    with pytest.raises(ModelTimeoutError):
        await provider.chat([ChatMessage(role="user", content="hi")])


async def test_network_error_wrapped():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    provider = make_provider(handler, max_retries=0)
    with pytest.raises(ModelNetworkError):
        await provider.chat([ChatMessage(role="user", content="hi")])


async def test_invalid_response_missing_choices():
    provider = make_provider(lambda request: httpx.Response(200, json={"object": "list"}))
    with pytest.raises(ModelInvalidResponseError):
        await provider.chat([ChatMessage(role="user", content="hi")])


def test_compute_cost_requires_usage_and_both_prices():
    usage = Usage(prompt_tokens=1, completion_tokens=1, total_tokens=2)
    assert compute_cost(None, 1.0, 2.0) is None
    assert compute_cost(usage, None, 2.0) is None
    assert compute_cost(usage, 1.0, None) is None
    assert compute_cost(usage, 1.0, 2.0) == round(3 / 1_000_000, 6)


async def test_mock_provider_is_explicit_and_honest():
    provider = MockProvider()
    result = await provider.chat([ChatMessage(role="user", content="hi")])
    assert result.provider == "mock"
    # Mock 不伪造用量/成本（RULE-06：缺失就是缺失）
    assert result.usage is None
    assert result.cost_usd is None

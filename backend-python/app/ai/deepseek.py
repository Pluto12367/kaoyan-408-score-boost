"""OpenAI 兼容 /chat/completions 客户端（DeepSeek 及同类）。

- 重试策略（参考 OpenAI rate-limit 指南）：指数退避 + 随机抖动；仅重试
  超时 / 网络 / 429 / 5xx；429 优先遵循 Retry-After 头。认证与余额类错误不重试。
- 用量为 OBSERVED（来自响应 usage），缺失 = None；成本仅双侧单价齐备时派生（DERIVED）。
- 绝不记录或暴露 api_key。
"""

from __future__ import annotations

import asyncio
import time

import httpx

from app.ai.base import ChatMessage, ChatResult, ToolCall, Usage, compute_cost
from app.ai.errors import (
    ModelAuthError,
    ModelHTTPError,
    ModelInvalidResponseError,
    ModelNetworkError,
    ModelQuotaExhaustedError,
    ModelRateLimitError,
    ModelTimeoutError,
)
from app.ai.retry import RetryPolicy, compute_delay, parse_retry_after, remaining_budget_seconds
from app.core.tracing import trace_span


class DeepSeekProvider:
    name = "deepseek"

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        timeout_seconds: float = 30.0,
        max_retries: int = 2,
        backoff_seconds: float = 0.5,
        price_prompt_per_m: float | None = None,
        price_completion_per_m: float | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._model = model
        self._timeout_seconds = timeout_seconds
        self._max_retries = max_retries
        self._backoff = backoff_seconds
        self._price_prompt = price_prompt_per_m
        self._price_completion = price_completion_per_m
        self._client = http_client or httpx.AsyncClient(
            base_url=base_url, timeout=timeout_seconds
        )
        self._headers = {"Authorization": f"Bearer {api_key}"}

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
        msgs = []
        for m in messages:
            entry: dict = {"role": m.role, "content": m.content}
            if m.tool_calls:
                entry["tool_calls"] = [
                    {
                        "id": tc.call_id,
                        "type": "function",
                        "function": {"name": tc.name, "arguments": tc.arguments},
                    }
                    for tc in m.tool_calls
                ]
            if m.tool_call_id:
                entry["tool_call_id"] = m.tool_call_id
            msgs.append(entry)
        payload: dict = {"model": self._model, "messages": msgs}
        if temperature is not None:
            payload["temperature"] = temperature
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        if json_mode:
            payload["response_format"] = {"type": "json_object"}

        started = time.perf_counter()
        policy = retry_policy or RetryPolicy(
            max_retries=self._max_retries,
            base_backoff_seconds=self._backoff,
            max_backoff_seconds=30.0,
        )
        last_error: Exception | None = None
        last_retry_after: float | None = None
        for attempt in range(policy.max_retries + 1):
            remaining = remaining_budget_seconds(policy)
            if remaining is not None and remaining <= 0:
                raise ModelTimeoutError("model request budget exhausted")
            if attempt > 0:
                delay = compute_delay(
                    attempt,
                    last_retry_after,
                    policy,
                    remaining_seconds=remaining,
                )
                await asyncio.sleep(delay)
            attempt_timeout = timeout_seconds or self._timeout_seconds
            if remaining is not None:
                attempt_timeout = min(attempt_timeout, remaining)
            try:
                async with asyncio.timeout(attempt_timeout):
                    async with trace_span(
                        "llm.request",
                        kind="llm",
                        model=self._model,
                        attempt=attempt + 1,
                    ):
                        resp = await self._client.post(
                            "/chat/completions", json=payload, headers=self._headers
                        )
            except TimeoutError as exc:
                last_error = ModelTimeoutError(f"model request timed out: {exc}")
                last_retry_after = None
                continue
            except httpx.TimeoutException as exc:
                last_error = ModelTimeoutError(f"model request timed out: {exc}")
                last_retry_after = None
                continue
            except httpx.TransportError as exc:
                last_error = ModelNetworkError(f"model network error: {exc}")
                last_retry_after = None
                continue

            if resp.status_code in (429, 503):
                retry_after = parse_retry_after(resp.headers.get("retry-after"))
                if resp.status_code == 429 and self._is_quota_exhausted(resp):
                    raise ModelQuotaExhaustedError("model quota exhausted")
                if resp.status_code == 429:
                    err = ModelRateLimitError("model rate limited (429)")
                else:
                    err = ModelHTTPError(503, "model service unavailable (503)")
                err.retry_after_seconds = retry_after
                last_error = err
                last_retry_after = retry_after
                continue
            if resp.status_code in (401, 403):
                raise ModelAuthError(f"model auth failed ({resp.status_code})")
            if resp.status_code >= 400:
                err = ModelHTTPError(resp.status_code, f"model http {resp.status_code}")
                if err.retryable:
                    last_error = err
                    last_retry_after = parse_retry_after(resp.headers.get("retry-after"))
                    continue
                raise err

            return self._parse(resp, started)

        assert last_error is not None  # 重试耗尽必然携带最后一次错误
        raise last_error

    @staticmethod
    def _is_quota_exhausted(resp: httpx.Response) -> bool:
        try:
            body = resp.json()
        except ValueError:
            return False
        if not isinstance(body, dict):
            return False
        error = body.get("error")
        code = error.get("code") if isinstance(error, dict) else body.get("code")
        return code in {"insufficient_quota", "credit_balance_exhausted", "quota_exhausted"}

    def _parse(self, resp: httpx.Response, started: float) -> ChatResult:
        try:
            data = resp.json()
        except ValueError as exc:
            raise ModelInvalidResponseError(f"model response is not JSON: {exc}") from exc
        choices = data.get("choices") or []
        message = choices[0].get("message", {}) if choices else {}
        raw_calls = message.get("tool_calls") or []
        if not isinstance(message.get("content"), str) and not raw_calls:
            raise ModelInvalidResponseError("model response missing choices/content")
        tool_calls: tuple[ToolCall, ...] | None = None
        if raw_calls:
            try:
                tool_calls = tuple(
                    ToolCall(
                        call_id=tc["id"],
                        name=tc["function"]["name"],
                        arguments=tc["function"].get("arguments", "{}"),
                    )
                    for tc in raw_calls
                )
            except (KeyError, TypeError) as exc:
                raise ModelInvalidResponseError(
                    f"tool_calls malformed: {exc}"
                ) from exc
        usage: Usage | None = None
        raw_usage = data.get("usage")
        if isinstance(raw_usage, dict):
            try:
                usage = Usage(
                    prompt_tokens=int(raw_usage["prompt_tokens"]),
                    completion_tokens=int(raw_usage["completion_tokens"]),
                    total_tokens=int(raw_usage["total_tokens"]),
                )
            except (KeyError, TypeError, ValueError):
                usage = None
        return ChatResult(
            content=message.get("content") or "",
            model=str(data.get("model", self._model)),
            provider=self.name,
            finish_reason=choices[0].get("finish_reason"),
            usage=usage,
            cost_usd=compute_cost(usage, self._price_prompt, self._price_completion),
            latency_ms=int((time.perf_counter() - started) * 1000),
            tool_calls=tool_calls,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

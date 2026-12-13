"""模型层核心类型与 provider 协议。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class ToolCall:
    """上游返回的原始工具调用（arguments 保持原样字符串，由调用方解析）。"""

    call_id: str
    name: str
    arguments: str


@dataclass(frozen=True)
class ChatMessage:
    role: str
    content: str
    tool_calls: tuple[ToolCall, ...] | None = None
    tool_call_id: str | None = None


@dataclass(frozen=True)
class Usage:
    """OBSERVED：来自上游响应的 token 计量。缺失 = None（不伪造）。"""

    prompt_tokens: int
    completion_tokens: int
    total_tokens: int


@dataclass(frozen=True)
class ChatResult:
    content: str
    model: str
    provider: str
    finish_reason: str | None
    usage: Usage | None
    cost_usd: float | None
    latency_ms: int
    tool_calls: tuple[ToolCall, ...] | None = None


def compute_cost(
    usage: Usage | None,
    price_prompt_per_m: float | None,
    price_completion_per_m: float | None,
) -> float | None:
    """DERIVED：OBSERVED token 数 × 配置单价（USD / 1M tokens）。

    用量或任一单价缺失 → None（UNAVAILABLE 语义，绝不伪造 0 —— RULE-06）。
    """
    if usage is None or price_prompt_per_m is None or price_completion_per_m is None:
        return None
    cost = usage.prompt_tokens / 1_000_000 * price_prompt_per_m
    cost += usage.completion_tokens / 1_000_000 * price_completion_per_m
    return round(cost, 6)


class ModelProvider(Protocol):
    """模型提供方协议。实现可额外提供 aclose()。"""

    name: str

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
    ) -> ChatResult: ...

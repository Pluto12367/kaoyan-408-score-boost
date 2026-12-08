"""AI 端点请求契约（camelCase 兼容）。"""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.health import CamelModel


class ToolFunctionIn(CamelModel):
    name: str = Field(min_length=1)
    arguments: str = "{}"


class ToolCallIn(CamelModel):
    """OpenAI 形状的 assistant tool_call（NestJS Agent 透传）。"""

    id: str = Field(min_length=1)
    type: Literal["function"] = "function"
    function: ToolFunctionIn


class ChatMessageIn(CamelModel):
    role: Literal["system", "user", "assistant", "tool"]
    # tool_calls 消息允许空 content；普通消息仍由调用方保证有内容。
    content: str = ""
    tool_calls: list[ToolCallIn] | None = None
    tool_call_id: str | None = None


class ChatCompletionRequest(CamelModel):
    messages: list[ChatMessageIn] = Field(min_length=1)
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1)
    # 对应 OpenAI response_format=json_object；NestJS 侧 AiTutor/AiVariant 依赖 JSON 输出。
    json_mode: bool = False
    # OpenAI 兼容工具定义；NestJS Agent 的 tool calling 依赖它。
    tools: list[dict] | None = None

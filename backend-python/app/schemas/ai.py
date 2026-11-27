"""AI 端点请求契约（camelCase 兼容）。"""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.health import CamelModel


class ChatMessageIn(CamelModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1)


class ChatCompletionRequest(CamelModel):
    messages: list[ChatMessageIn] = Field(min_length=1)
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1)
    # 对应 OpenAI response_format=json_object；NestJS 侧 AiTutor/AiVariant 依赖 JSON 输出。
    json_mode: bool = False

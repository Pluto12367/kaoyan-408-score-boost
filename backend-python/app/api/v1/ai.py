"""AI 内部端点（阶段 4 P0）。

认证规则（06 文档 §4）：业务端点在 SERVICE_TOKEN 未配置时 503 not_configured
（显式失败，不静默放行）；token 错误 401；AI 未配置 503；模型上游错误 502。
"""

from __future__ import annotations

import secrets

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.ai.base import ChatMessage
from app.ai.errors import ModelError
from app.core.errors import ApiError, NotConfiguredError
from app.core.responses import envelope, error_response
from app.schemas.ai import ChatCompletionRequest

router = APIRouter(prefix="/ai", tags=["ai"])


async def require_service_token(request: Request) -> None:
    settings = request.app.state.settings
    if not settings.service_token:
        raise NotConfiguredError("SERVICE_TOKEN")
    auth = request.headers.get("authorization", "")
    provided = auth[len("Bearer ") :] if auth.startswith("Bearer ") else ""
    if not provided or not secrets.compare_digest(provided, settings.service_token):
        raise ApiError(
            "invalid service token", status_code=401, code="invalid_service_token"
        )


@router.post("/chat/completions", dependencies=[Depends(require_service_token)])
async def chat_completions(request: Request, body: ChatCompletionRequest) -> JSONResponse:
    provider = request.app.state.model_service
    if provider is None:
        raise NotConfiguredError("AI model")
    messages = [ChatMessage(role=m.role, content=m.content) for m in body.messages]
    try:
        result = await provider.chat(
            messages, temperature=body.temperature, max_tokens=body.max_tokens
        )
    except ModelError as exc:
        return error_response(
            502,
            f"model upstream error: {exc.kind}",
            code="model_error",
            details={"kind": exc.kind, "provider": provider.name},
        )
    usage = None
    if result.usage is not None:
        usage = {
            "promptTokens": result.usage.prompt_tokens,
            "completionTokens": result.usage.completion_tokens,
            "totalTokens": result.usage.total_tokens,
        }
    payload = {
        "content": result.content,
        "provider": result.provider,
        "model": result.model,
        "finishReason": result.finish_reason,
        "usage": usage,
        "costUsd": result.cost_usd,
        "latencyMs": result.latency_ms,
    }
    return JSONResponse(content=envelope(payload))

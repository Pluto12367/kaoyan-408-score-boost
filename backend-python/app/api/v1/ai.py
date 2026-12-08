"""AI 内部端点（阶段 4 P0）。

认证规则（06 文档 §4）：业务端点在 SERVICE_TOKEN 未配置时 503 not_configured
（显式失败，不静默放行）；token 错误 401；AI 未配置 503；模型上游错误 502。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.ai.base import ChatMessage, ToolCall
from app.ai.errors import ModelError
from app.api.v1.deps import require_service_token
from app.core.errors import NotConfiguredError
from app.core.responses import envelope, error_response
from app.schemas.ai import ChatCompletionRequest

router = APIRouter(prefix="/ai", tags=["ai"])


@router.post("/chat/completions", dependencies=[Depends(require_service_token)])
async def chat_completions(request: Request, body: ChatCompletionRequest) -> JSONResponse:
    provider = request.app.state.model_service
    if provider is None:
        raise NotConfiguredError("AI model")
    messages = [
        ChatMessage(
            role=m.role,
            content=m.content,
            tool_calls=(
                tuple(
                    ToolCall(
                        call_id=tc.id,
                        name=tc.function.name,
                        arguments=tc.function.arguments,
                    )
                    for tc in m.tool_calls
                )
                if m.tool_calls
                else None
            ),
            tool_call_id=m.tool_call_id,
        )
        for m in body.messages
    ]
    try:
        result = await provider.chat(
            messages,
            temperature=body.temperature,
            max_tokens=body.max_tokens,
            tools=body.tools,
            json_mode=body.json_mode,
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
    if result.tool_calls:
        payload["toolCalls"] = [
            {"id": tc.call_id, "name": tc.name, "arguments": tc.arguments}
            for tc in result.tool_calls
        ]
    return JSONResponse(content=envelope(payload))

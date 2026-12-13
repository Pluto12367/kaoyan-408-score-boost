"""Agent 端点（阶段 4 P3）：POST /api/v1/agent/run。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import Field

from app.api.v1.deps import require_service_token
from app.auth.user_context import UserContext, require_user_context
from app.core.errors import NotConfiguredError
from app.core.responses import envelope
from app.core.tracing import trace_span
from app.schemas.health import CamelModel

router = APIRouter(prefix="/agent", tags=["agent"])


class AgentRunRequest(CamelModel):
    message: str = Field(min_length=1)


@router.post("/run", dependencies=[Depends(require_service_token)])
async def agent_run(
    request: Request,
    body: AgentRunRequest,
    user: UserContext = Depends(require_user_context),  # noqa: B008
) -> JSONResponse:
    service = request.app.state.agent_service
    if service is None:
        raise NotConfiguredError("Agent service (AI not configured)")
    async with trace_span("agent.run", kind="agent"):
        result = await service.run(body.message, user_id=user.user_id)
    return JSONResponse(
        content=envelope(
            {
                "mode": result.mode,
                "steps": [
                    {
                        "step": step.step,
                        "tool": step.tool,
                        "ok": step.ok,
                        "durationMs": step.duration_ms,
                        "summary": step.summary,
                        "error": step.error,
                    }
                    for step in result.steps
                ],
                "answer": result.answer,
                "fallbackReason": result.fallback_reason,
            }
        )
    )

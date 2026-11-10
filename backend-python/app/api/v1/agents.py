"""Agent 端点（阶段 4 P3）：POST /api/v1/agent/run。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import Field

from app.api.v1.deps import require_service_token
from app.core.errors import NotConfiguredError
from app.core.responses import envelope
from app.schemas.health import CamelModel

router = APIRouter(prefix="/agent", tags=["agent"])


class AgentRunRequest(CamelModel):
    message: str = Field(min_length=1)
    user_id: str | None = None


@router.post("/run", dependencies=[Depends(require_service_token)])
async def agent_run(request: Request, body: AgentRunRequest) -> JSONResponse:
    service = request.app.state.agent_service
    if service is None:
        raise NotConfiguredError("Agent service (AI not configured)")
    result = await service.run(body.message, user_id=body.user_id)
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

"""Coach 端点（阶段 4 P2）：POST /api/v1/coach/explain。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import Field

from app.api.v1.deps import require_service_token
from app.core.errors import NotConfiguredError
from app.core.responses import envelope
from app.schemas.health import CamelModel

router = APIRouter(prefix="/coach", tags=["coach"])


class CoachExplainRequest(CamelModel):
    stem: str = Field(min_length=1)
    options: str | None = None
    answer: str | None = None
    analysis: str | None = None
    selected_answer: str | None = None


@router.post("/explain", dependencies=[Depends(require_service_token)])
async def coach_explain(request: Request, body: CoachExplainRequest) -> JSONResponse:
    service = request.app.state.coach_service
    if service is None:
        raise NotConfiguredError("Coach service (AI not configured)")
    result = await service.explain(
        stem=body.stem,
        options=body.options,
        answer=body.answer,
        analysis=body.analysis,
        selected=body.selected_answer,
    )
    return JSONResponse(
        content=envelope(
            {
                "content": result.content,
                "citations": result.citations,
                "source": "llm+rag",
                "usage": result.usage,
                "latencyMs": result.latency_ms,
            }
        )
    )

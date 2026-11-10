"""RAG 检索端点（阶段 4 P1 第一迭代）。

- POST /api/v1/rag/search：{query(≥1), topK?(1-20)}；SERVICE_TOKEN 认证。
- 语料来自只读 DB（KnowledgeNode/Question/QuestionKnowledgeNodeTag），
  进程内索引（TTL 重建），未配置 DATABASE_URL → 503 not_configured。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import Field

from app.api.v1.deps import require_service_token
from app.core.errors import NotConfiguredError
from app.core.responses import envelope
from app.schemas.health import CamelModel

router = APIRouter(prefix="/rag", tags=["rag"])


class RagSearchRequest(CamelModel):
    query: str = Field(min_length=1)
    top_k: int | None = Field(default=None, ge=1, le=20)


@router.post("/search", dependencies=[Depends(require_service_token)])
async def rag_search(request: Request, body: RagSearchRequest) -> JSONResponse:
    service = request.app.state.rag_service
    if service is None:
        raise NotConfiguredError("RAG service")
    result = await service.search(body.query, top_k=body.top_k or 5)
    payload = {
        "results": [
            {
                "nodeId": hit.node_id,
                "title": hit.title,
                "score": round(hit.score, 6),
                "chunks": [
                    {"source": c.source, "text": c.text, "score": round(c.score, 6)}
                    for c in hit.chunks
                ],
            }
            for hit in result.hits
        ],
        "embedding": result.embedding,
        "latencyMs": result.latency_ms,
    }
    return JSONResponse(content=envelope(payload))

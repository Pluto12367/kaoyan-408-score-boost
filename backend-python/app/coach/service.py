"""AI Coach（阶段 4 P2）：错题/知识点解释，RAG 增强回答 + 引用。"""

from __future__ import annotations

import time
from dataclasses import dataclass

from app.ai.base import ChatMessage, ModelProvider

SYSTEM_PROMPT = (
    "你是408考研错题解析教练。只做解释、提醒与建议；"
    "不得声称修改计划、任务、掌握度或复习安排（执行动词禁止）；"
    "不得编造检索内容；引用只能来自提供的知识上下文；用简洁中文回答。"
)


@dataclass(frozen=True)
class CoachResult:
    content: str
    citations: list[dict]
    usage: dict | None
    latency_ms: int


class CoachService:
    def __init__(self, *, provider: ModelProvider, rag_service) -> None:
        self._provider = provider
        self._rag = rag_service

    async def explain(
        self,
        *,
        stem: str,
        options: str | None = None,
        answer: str | None = None,
        analysis: str | None = None,
        selected: str | None = None,
    ) -> CoachResult:
        rag = await self._rag.search(stem, top_k=3)
        citations = [
            {"nodeId": hit.node_id, "title": hit.title, "score": round(hit.score, 4)}
            for hit in rag.hits
        ]
        context_block = "\n".join(
            f"- {hit.title}: {(hit.chunks[0].text if hit.chunks else '')[:160]}"
            for hit in rag.hits
        ) or "（无检索结果）"
        parts = [f"题目：{stem}"]
        if options:
            parts.append(f"选项：{options}")
        if answer:
            parts.append(f"正确答案：{answer}")
        if analysis:
            parts.append(f"标准解析：{analysis}")
        if selected:
            parts.append(f"学生选择：{selected}")
        parts.append(f"\n知识上下文（引用来源）：\n{context_block}")
        parts.append("请解释本题考点、常见错误原因与下一步建议。")
        started = time.perf_counter()
        result = await self._provider.chat(
            [
                ChatMessage(role="system", content=SYSTEM_PROMPT),
                ChatMessage(role="user", content="\n".join(parts)),
            ]
        )
        usage = None
        if result.usage is not None:
            usage = {
                "promptTokens": result.usage.prompt_tokens,
                "completionTokens": result.usage.completion_tokens,
                "totalTokens": result.usage.total_tokens,
            }
        return CoachResult(
            content=result.content,
            citations=citations,
            usage=usage,
            latency_ms=int((time.perf_counter() - started) * 1000),
        )

"""Agent 只读工具集（镜像 NestJS agent-tools.ts 的读工具；**无写工具**）。

写路径边界（docs/migration/07_DATABASE_OWNERSHIP.md）：Python Agent 只能"建议"，
StudyTask/计划写方仍是 NestJS（RecommendationService canonical 路径）。
"""

from __future__ import annotations

import json

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

TOOL_SCHEMAS: list[dict] = [
    {
        "type": "function",
        "function": {
            "name": "search_knowledge",
            "description": "按主题检索 408 知识点与相关题目解析，返回节点与引用",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "检索关键词"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_student_profile",
            "description": "读取学生档案：目标分/当前分/考试日期/掌握度概览",
            "parameters": {
                "type": "object",
                "properties": {"userId": {"type": "string"}},
                "required": ["userId"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_weak_nodes",
            "description": "列出该学生掌握度最弱的 5 个知识点",
            "parameters": {
                "type": "object",
                "properties": {"userId": {"type": "string"}},
                "required": ["userId"],
            },
        },
    },
]


async def search_knowledge(rag_service, arguments: dict) -> dict:
    query = str(arguments.get("query") or "").strip()
    if not query:
        raise ValueError("query is required")
    result = await rag_service.search(query, top_k=3)
    return {
        "results": [
            {
                "nodeId": hit.node_id,
                "title": hit.title,
                "score": round(hit.score, 4),
            }
            for hit in result.hits
        ]
    }


async def get_student_profile(engine: AsyncEngine | None, user_id: str | None) -> dict:
    if not user_id:
        raise ValueError("userId is required")
    if engine is None:
        raise ValueError("database not configured")
    async with engine.connect() as conn:
        user = (
            await conn.execute(
                text(
                    'SELECT "targetScore", "currentScore", "examDate" '
                    'FROM "User" WHERE id = :uid'
                ),
                {"uid": user_id},
            )
        ).mappings().first()
        mastery = (
            await conn.execute(
                text(
                    'SELECT count(*) AS nodes, avg(mastery) AS avg_mastery '
                    'FROM "UserKnowledgeMastery" WHERE "userId" = :uid'
                ),
                {"uid": user_id},
            )
        ).mappings().first()
    if user is None:
        raise ValueError("user not found")
    avg = mastery["avg_mastery"]
    return {
        "userId": user_id,
        "targetScore": user["targetScore"],
        "currentScore": user["currentScore"],
        "examDate": str(user["examDate"]) if user["examDate"] else None,
        # mastery 是 PROXY（RULE-05）；缺失 = None，不伪造
        "mastery": {
            "nodes": mastery["nodes"],
            "avgMastery": float(avg) if avg is not None else None,
        },
    }


async def list_weak_nodes(engine: AsyncEngine | None, user_id: str | None) -> dict:
    if not user_id:
        raise ValueError("userId is required")
    if engine is None:
        raise ValueError("database not configured")
    async with engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    'SELECT m."knowledgeNodeId" AS nid, m.mastery AS mastery, n.name AS name '
                    'FROM "UserKnowledgeMastery" m '
                    'LEFT JOIN "KnowledgeNode" n ON n.id = m."knowledgeNodeId" '
                    'WHERE m."userId" = :uid ORDER BY m.mastery ASC LIMIT 5'
                ),
                {"uid": user_id},
            )
        ).mappings().all()
    return {
        "weakNodes": [
            {"nodeId": r["nid"], "name": r["name"], "mastery": float(r["mastery"])}
            for r in rows
        ]
    }


def truncate_result(payload: dict, limit: int = 4000) -> str:
    """工具结果回填截断（镜像 NestJS 4000 字符上限）。"""
    return json.dumps(payload, ensure_ascii=False)[:limit]

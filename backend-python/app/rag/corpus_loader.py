"""语料与金标准集加载（只读既有表；无 @@map → PascalCase 表名 + camelCase 列名加引号）。

语料来源镜像 NestJS knowledge-corpus.loader.ts:34-96：
- KnowledgeNode（isActive）含父链 chapterPath（[祖父, 父]，同 NestJS 顺序）；
- Question（isCurrent，LIMIT 2000，有 analysis）+ QuestionKnowledgeNodeTag 标注。
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.rag.evaluation import EvalCase


@dataclass(frozen=True)
class RagChunk:
    chunk_id: str
    text: str
    node_ids: tuple[str, ...]
    source: str  # "knowledge_node" | "question"


@dataclass(frozen=True)
class RagCorpus:
    chunks: list[RagChunk]
    node_titles: dict[str, str]


async def load_corpus(
    engine: AsyncEngine,
    *,
    question_limit: int = 2000,
    exclude_question_ids: set[str] | None = None,
) -> RagCorpus:
    async with engine.connect() as conn:
        node_rows = (
            await conn.execute(
                text(
                    'SELECT id, "parentId", name, subject, "nodeType", "isActive" '
                    'FROM "KnowledgeNode"'
                )
            )
        ).mappings().all()
        question_rows = (
            await conn.execute(
                text(
                    'SELECT id, stem, analysis FROM "Question" '
                    'WHERE "isCurrent" = true LIMIT :limit'
                ),
                {"limit": question_limit},
            )
        ).mappings().all()
        tag_rows = (
            await conn.execute(
                text(
                    'SELECT "questionId", "knowledgeNodeId" FROM "QuestionKnowledgeNodeTag"'
                )
            )
        ).mappings().all()

    name_by_id = {r["id"]: r["name"] for r in node_rows}
    parent_by_id = {r["id"]: r["parentId"] for r in node_rows}

    def chapter_path(node_id: str) -> list[str]:
        pid = parent_by_id.get(node_id)
        gpid = parent_by_id.get(pid) if pid else None
        parts: list[str] = []
        if gpid and gpid in name_by_id:
            parts.append(name_by_id[gpid])
        if pid and pid in name_by_id:
            parts.append(name_by_id[pid])
        return parts  # [祖父, 父]，同 NestJS chapterPath 顺序

    chunks: list[RagChunk] = []
    node_titles: dict[str, str] = {}
    for r in node_rows:
        if not r["isActive"]:
            continue
        path = chapter_path(r["id"])
        display = r["name"] + (f"（{' > '.join(path)}）" if path else "")
        node_titles[r["id"]] = display
        chunks.append(
            RagChunk(
                chunk_id=f"node:{r['id']}",
                text=f"{display} [{r['subject']}/{r['nodeType']}]",
                node_ids=(r["id"],),
                source="knowledge_node",
            )
        )

    tags_by_question: dict[str, list[str]] = {}
    for t in tag_rows:
        tags_by_question.setdefault(t["questionId"], []).append(t["knowledgeNodeId"])

    for r in question_rows:
        if exclude_question_ids and r["id"] in exclude_question_ids:
            continue
        analysis = (r["analysis"] or "").strip()
        if not analysis:
            continue
        chunks.append(
            RagChunk(
                chunk_id=f"question:{r['id']}",
                text=f"{r['stem']}\n解析：{analysis}",
                node_ids=tuple(tags_by_question.get(r["id"], [])),
                source="question",
            )
        )
    return RagCorpus(chunks=chunks, node_titles=node_titles)


async def load_eval_cases(
    engine: AsyncEngine, *, limit: int = 500
) -> list[EvalCase]:
    sql = text(
        'WITH picked AS ('
        '  SELECT id, stem FROM "Question" WHERE "isCurrent" = true '
        '  AND stem IS NOT NULL ORDER BY id LIMIT :limit'
        ') '
        'SELECT p.id AS id, p.stem AS stem, t."knowledgeNodeId" AS nid '
        'FROM picked p JOIN "QuestionKnowledgeNodeTag" t ON t."questionId" = p.id'
    )
    async with engine.connect() as conn:
        rows = (await conn.execute(sql, {"limit": limit})).mappings().all()
    grouped: dict[str, dict] = {}
    for row in rows:
        entry = grouped.setdefault(
            row["id"], {"stem": row["stem"], "nodes": set()}
        )
        entry["nodes"].add(row["nid"])
    return [
        EvalCase(question_id, entry["stem"], frozenset(entry["nodes"]), "index")
        for question_id, entry in grouped.items()
    ]


async def load_gold_set(
    engine: AsyncEngine, *, limit: int = 100
) -> list[tuple[str, set[str]]]:
    """金标准集：当前真题的节点标注；查询=题干，相关=标注节点。"""
    sql = text(
        'WITH picked AS ('
        '  SELECT id, stem FROM "Question" WHERE "isCurrent" = true '
        '  AND stem IS NOT NULL ORDER BY id LIMIT :limit'
        ') '
        'SELECT p.stem AS stem, t."knowledgeNodeId" AS nid '
        'FROM picked p JOIN "QuestionKnowledgeNodeTag" t ON t."questionId" = p.id'
    )
    async with engine.connect() as conn:
        rows = (await conn.execute(sql, {"limit": limit})).mappings().all()
    grouped: dict[str, set[str]] = {}
    for r in rows:
        grouped.setdefault(r["stem"], set()).add(r["nid"])
    return [(stem, node_ids) for stem, node_ids in grouped.items()]

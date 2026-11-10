"""RAG 评测 harness（真实库语料 + 金标准集 → hit@k / MRR）。

用法（backend-python 目录下）：
  DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test \
    .venv/Scripts/python.exe scripts/eval_rag.py --limit 100 --top-k 5

金标准定义：当前真题的节点标注（QuestionKnowledgeNodeTag），查询=题干，相关=标注节点。
已知偏差（诚实披露）：标注题本身在语料内 → 分数为"自检索"上界，仅作相对比较；
样本 < 30 时 metrics 属 indicative（见 notes.insufficient_data）。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.config import Settings  # noqa: E402
from app.database.session import Database  # noqa: E402
from app.rag.corpus_loader import load_corpus, load_gold_set  # noqa: E402
from app.rag.metrics import evaluate  # noqa: E402
from app.rag.service import RagService  # noqa: E402


async def run(url: str, limit: int, top_k: int) -> dict:
    settings = Settings(database_url=url)
    db = Database(settings.database_url)  # Settings 负责规范化为 asyncpg 驱动 URL
    assert db.engine is not None

    corpus = await load_corpus(db.engine, question_limit=settings.rag_corpus_question_limit)
    gold = await load_gold_set(db.engine, limit=limit)

    service = RagService(settings, corpus=corpus)
    ranked: list[list[str]] = []
    relevant: list[set[str]] = []
    latencies: list[int] = []
    for stem, node_ids in gold:
        result = await service.search(stem, top_k=top_k)
        ranked.append([hit.node_id for hit in result.hits])
        relevant.append(node_ids)
        latencies.append(result.latency_ms)

    report = evaluate(
        ranked=ranked,
        relevant=relevant,
        k=top_k,
        latencies=latencies,
        embedding_meta=service.embedding_meta,
    )
    report["corpus"] = {
        "chunks": len(corpus.chunks),
        "knowledgeNodeChunks": sum(
            1 for c in corpus.chunks if c.source == "knowledge_node"
        ),
        "questionChunks": sum(1 for c in corpus.chunks if c.source == "question"),
    }
    report["knownBias"] = "gold items are part of the corpus (self-retrieval upper bound)"
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="RAG evaluation harness")
    parser.add_argument("--limit", type=int, default=100, help="金标准题数上限")
    parser.add_argument("--top-k", type=int, default=5)
    parser.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    args = parser.parse_args()
    if not args.database_url:
        print(json.dumps({"error": "DATABASE_URL not configured"}, ensure_ascii=False))
        raise SystemExit(1)
    report = asyncio.run(run(args.database_url, args.limit, args.top_k))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

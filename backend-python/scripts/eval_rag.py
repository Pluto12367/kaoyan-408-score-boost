"""RAG 评测 harness：self-retrieval 对照与 holdout 隔离评测。

用法（backend-python 目录下）：
  DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test \
    .venv/Scripts/python.exe scripts/eval_rag.py --mode holdout --limit 500 --top-k 5

self-retrieval：金标准题本身在语料内，仅作相对比较，knownBias 必须保留。
holdout：金标准题 chunk 不进入索引，近重复查询保持同片；样本不足拒答。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.config import Settings  # noqa: E402
from app.database.session import Database  # noqa: E402
from app.rag.corpus_loader import load_corpus, load_eval_cases, load_gold_set  # noqa: E402
from app.rag.evaluation import build_holdout_report, split_holdout  # noqa: E402
from app.rag.metrics import evaluate  # noqa: E402
from app.rag.service import RagService  # noqa: E402


async def run_self_retrieval(db: Database, settings: Settings, limit: int, top_k: int) -> dict:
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
        "knowledgeNodeChunks": sum(1 for c in corpus.chunks if c.source == "knowledge_node"),
        "questionChunks": sum(1 for c in corpus.chunks if c.source == "question"),
    }
    report["knownBias"] = "gold items are part of the corpus (self-retrieval upper bound)"
    return report


async def run_holdout(
    db: Database,
    settings: Settings,
    *,
    limit: int,
    top_k: int,
    holdout_ratio: float,
    seed: int,
    min_sample: int,
) -> dict:
    cases = await load_eval_cases(db.engine, limit=limit)
    index_cases, holdout_cases = split_holdout(cases, ratio=holdout_ratio, seed=seed)
    holdout_ids = {case.question_id for case in holdout_cases}
    corpus = await load_corpus(
        db.engine,
        question_limit=settings.rag_corpus_question_limit,
        exclude_question_ids=holdout_ids,
    )
    service = RagService(settings, corpus=corpus)
    ranked: list[list[str]] = []
    relevant: list[set[str]] = []
    retrieved_chunk_nodes: list[list[set[str]]] = []
    latencies: list[int] = []
    for case in holdout_cases:
        result = await service.search(case.query, top_k=top_k)
        ranked.append([hit.node_id for hit in result.hits])
        relevant.append(set(case.relevant_node_ids))
        retrieved_chunk_nodes.append(
            [set(chunk.node_ids) for hit in result.hits for chunk in hit.chunks]
        )
        latencies.append(result.latency_ms)
    report = build_holdout_report(
        ranked=ranked,
        relevant=relevant,
        retrieved_chunk_nodes=retrieved_chunk_nodes,
        latencies=latencies,
        k=top_k,
        min_sample=min_sample,
        embedding_meta=service.embedding_meta,
        corpus={
            "chunks": len(corpus.chunks),
            "knowledgeNodeChunks": sum(1 for c in corpus.chunks if c.source == "knowledge_node"),
            "questionChunks": sum(1 for c in corpus.chunks if c.source == "question"),
            "excludedQuestionChunks": len(holdout_ids),
        },
    )
    report["split"] = {
        "seed": seed,
        "ratio": holdout_ratio,
        "indexCount": len(index_cases),
        "holdoutCount": len(holdout_cases),
        "minSample": min_sample,
    }
    return report


async def run(
    url: str,
    limit: int,
    top_k: int,
    *,
    mode: str = "self-retrieval",
    holdout_ratio: float = 0.2,
    seed: int = 42,
    min_sample: int = 30,
) -> dict:
    settings = Settings(database_url=url)
    db = Database(settings.database_url)
    assert db.engine is not None
    if mode == "holdout":
        return await run_holdout(
            db,
            settings,
            limit=limit,
            top_k=top_k,
            holdout_ratio=holdout_ratio,
            seed=seed,
            min_sample=min_sample,
        )
    return await run_self_retrieval(db, settings, limit, top_k)


def main() -> None:
    parser = argparse.ArgumentParser(description="RAG evaluation harness")
    parser.add_argument("--mode", choices=["self-retrieval", "holdout"], default="self-retrieval")
    parser.add_argument("--limit", type=int, default=500, help="候选金标准题数上限")
    parser.add_argument("--top-k", type=int, default=5)
    parser.add_argument("--holdout-ratio", type=float, default=0.2)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--min-sample", type=int, default=30)
    parser.add_argument("--output")
    parser.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    args = parser.parse_args()
    if not args.database_url:
        print(json.dumps({"error": "DATABASE_URL not configured"}, ensure_ascii=False))
        raise SystemExit(1)
    report = asyncio.run(
        run(
            args.database_url,
            args.limit,
            args.top_k,
            mode=args.mode,
            holdout_ratio=args.holdout_ratio,
            seed=args.seed,
            min_sample=args.min_sample,
        )
    )
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        output = Path(args.output)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(text + "\n", encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()

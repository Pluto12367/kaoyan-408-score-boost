"""RAG 评测指标（纯函数；样本不足在 notes 中显式声明，不冒充结论）。"""

from __future__ import annotations

from collections.abc import Sequence

INSUFFICIENT_SAMPLE_THRESHOLD = 30


def hit_at_k(
    ranked: Sequence[Sequence[str]],
    relevant: Sequence[set[str]],
    k: int,
) -> float:
    if not ranked:
        return 0.0
    hits = sum(
        1
        for node_ids, rel in zip(ranked, relevant, strict=False)
        if rel and any(node_id in rel for node_id in list(node_ids)[:k])
    )
    return hits / len(ranked)


def mrr(
    ranked: Sequence[Sequence[str]],
    relevant: Sequence[set[str]],
) -> float:
    total = 0.0
    count = 0
    for node_ids, rel in zip(ranked, relevant, strict=False):
        if not rel:
            continue
        count += 1
        for rank, node_id in enumerate(node_ids, start=1):
            if node_id in rel:
                total += 1.0 / rank
                break
    return total / count if count else 0.0


def evaluate(
    *,
    ranked: Sequence[Sequence[str]],
    relevant: Sequence[set[str]],
    k: int,
    latencies: Sequence[int],
    embedding_meta: dict,
) -> dict:
    pairs = [(r, rel) for r, rel in zip(ranked, relevant, strict=False) if rel]
    skipped = len(ranked) - len(pairs)
    r_list = [p[0] for p in pairs]
    rel_list = [p[1] for p in pairs]
    notes: list[str] = []
    if skipped:
        notes.append(f"skipped {skipped} queries with empty relevant set")
    if len(r_list) < INSUFFICIENT_SAMPLE_THRESHOLD:
        notes.append(
            f"insufficient_data: sample={len(r_list)} < {INSUFFICIENT_SAMPLE_THRESHOLD}, "
            "metrics are indicative only"
        )
    return {
        "sampleSize": len(r_list),
        "k": k,
        "hitAtK": hit_at_k(r_list, rel_list, k),
        "mrr": mrr(r_list, rel_list),
        "avgLatencyMs": round(sum(latencies) / len(latencies)) if latencies else 0,
        "embedding": embedding_meta,
        "notes": notes,
    }

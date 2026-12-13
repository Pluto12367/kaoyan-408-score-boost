"""RAG holdout 切分与评测报告（离线、只读）。"""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass

from app.rag.metrics import evaluate


@dataclass(frozen=True)
class EvalCase:
    question_id: str
    query: str
    relevant_node_ids: frozenset[str]
    split: str = "index"


def _normalize_query(value: str) -> str:
    return re.sub(r"\W+", "", value.lower())


def _ngrams(value: str, size: int = 3) -> set[str]:
    normalized = _normalize_query(value)
    if len(normalized) <= size:
        return {normalized} if normalized else set()
    return {normalized[i : i + size] for i in range(len(normalized) - size + 1)}


def _near_duplicate(left: str, right: str, threshold: float = 0.9) -> bool:
    a = _ngrams(left)
    b = _ngrams(right)
    if not a or not b:
        return False
    union = a | b
    return len(a & b) / len(union) >= threshold


def _bucket(question_id: str, seed: int) -> int:
    digest = hashlib.sha256(f"{seed}:{question_id}".encode()).hexdigest()
    return int(digest[:8], 16) % 10_000


def split_holdout(
    cases: list[EvalCase],
    *,
    ratio: float = 0.2,
    seed: int = 42,
) -> tuple[list[EvalCase], list[EvalCase]]:
    if not 0 < ratio < 1:
        raise ValueError("ratio must be between 0 and 1")
    parent = list(range(len(cases)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i: int, j: int) -> None:
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[rj] = ri

    for i in range(len(cases)):
        for j in range(i + 1, len(cases)):
            if _near_duplicate(cases[i].query, cases[j].query):
                union(i, j)

    groups: dict[int, list[int]] = {}
    for i in range(len(cases)):
        groups.setdefault(find(i), []).append(i)

    split_by_index: dict[int, str] = {}
    moves = 0
    for members in groups.values():
        group_bucket = min(_bucket(cases[i].question_id, seed) for i in members)
        split = "holdout" if group_bucket < ratio * 10_000 else "index"
        for i in members:
            split_by_index[i] = split
            moves += split != cases[i].split

    index_cases = [
        EvalCase(c.question_id, c.query, c.relevant_node_ids, "index")
        for i, c in enumerate(cases)
        if split_by_index[i] == "index"
    ]
    holdout_cases = [
        EvalCase(c.question_id, c.query, c.relevant_node_ids, "holdout")
        for i, c in enumerate(cases)
        if split_by_index[i] == "holdout"
    ]
    index_cases.sort(key=lambda c: c.question_id)
    holdout_cases.sort(key=lambda c: c.question_id)
    return index_cases, holdout_cases


def _percentile(values: list[int], percentile: float) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * percentile
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return ordered[lower]
    value = ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower)
    return round(value)


def build_holdout_report(
    *,
    ranked: list[list[str]],
    relevant: list[set[str]],
    retrieved_chunk_nodes: list[list[set[str]]],
    latencies: list[int],
    k: int,
    min_sample: int,
    embedding_meta: dict,
    corpus: dict,
) -> dict:
    sample_size = len(ranked)
    sufficient = sample_size >= min_sample
    base = evaluate(
        ranked=ranked,
        relevant=relevant,
        k=k,
        latencies=latencies,
        embedding_meta=embedding_meta,
    )
    citation_hits = 0
    citation_total = 0
    recall_scores: list[float] = []
    for ranked_nodes, relevant_nodes, chunk_nodes in zip(
        ranked, relevant, retrieved_chunk_nodes, strict=False
    ):
        retrieved = [node for node in ranked_nodes[:k]]
        if relevant_nodes:
            recall_scores.append(len(set(retrieved) & relevant_nodes) / len(relevant_nodes))
        flat = [node for group in chunk_nodes for node in group]
        citation_total += len(flat)
        citation_hits += len(set(flat) & relevant_nodes)

    return {
        "evaluationMode": "holdout",
        "sampleSize": sample_size,
        "k": k,
        "confidence": "sufficient" if sufficient else "insufficient_data",
        "hitAtK": base["hitAtK"] if sufficient else None,
        "mrr": base["mrr"] if sufficient else None,
        "recallAtK": (
            (sum(recall_scores) / len(recall_scores) if recall_scores else None)
            if sufficient
            else None
        ),
        "citationPrecision": (
            (citation_hits / citation_total if citation_total else None)
            if sufficient
            else None
        ),
        "avgLatencyMs": base["avgLatencyMs"] if latencies else None,
        "p50LatencyMs": _percentile(latencies, 0.50),
        "p95LatencyMs": _percentile(latencies, 0.95),
        "embedding": embedding_meta,
        "corpus": corpus,
        "knownBias": (
            "holdout question chunks excluded from index; "
            "near-duplicate queries kept in same split"
        ),
        "notes": base["notes"] if not sufficient else [],
    }

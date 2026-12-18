from __future__ import annotations

import pytest

from app.rag.corpus_loader import load_corpus
from app.rag.evaluation import build_holdout_report, split_holdout


def case(question_id: str, query: str, nodes: tuple[str, ...] = ("n1",)):
    from app.rag.evaluation import EvalCase

    return EvalCase(question_id, query, frozenset(nodes), "index")


def test_holdout_split_is_deterministic_and_disjoint():
    cases = [case(f"q{i}", f"题目 {i}") for i in range(100)]
    first_index, first_holdout = split_holdout(cases, ratio=0.2, seed=42)
    second_index, second_holdout = split_holdout(cases, ratio=0.2, seed=42)
    assert [c.question_id for c in first_index] == [c.question_id for c in second_index]
    assert [c.question_id for c in first_holdout] == [c.question_id for c in second_holdout]
    assert {c.question_id for c in first_index}.isdisjoint({c.question_id for c in first_holdout})
    assert 10 <= len(first_holdout) <= 30


def test_near_duplicate_queries_stay_in_same_split():
    cases = [
        case("q1", "TCP 三次握手建立连接"),
        case("q2", "TCP三次握手建立连接"),
        case("q3", "进程调度与死锁"),
    ]
    _index, holdout = split_holdout(cases, ratio=0.5, seed=42)
    holdout_ids = {c.question_id for c in holdout}
    assert ("q1" in holdout_ids) == ("q2" in holdout_ids)


class FakeResult:
    def __init__(self, rows):
        self._rows = rows

    def mappings(self):
        return self

    def all(self):
        return self._rows


class FakeConn:
    async def execute(self, statement, params=None):
        sql = str(statement)
        if 'FROM "KnowledgeNode"' in sql:
            return FakeResult(
                [
                    {
                        "id": "n1",
                        "parentId": None,
                        "name": "传输层",
                        "subject": "net",
                        "nodeType": "atomicPoint",
                        "isActive": True,
                    }
                ]
            )
        if 'FROM "Question"' in sql:
            return FakeResult(
                [
                    {"id": "q1", "stem": "题一", "analysis": "解析一"},
                    {"id": "q2", "stem": "题二", "analysis": "解析二"},
                ]
            )
        if 'FROM "QuestionKnowledgeNodeTag"' in sql:
            return FakeResult(
                [
                    {"questionId": "q1", "knowledgeNodeId": "n1"},
                    {"questionId": "q2", "knowledgeNodeId": "n1"},
                ]
            )
        raise AssertionError(sql)


class FakeCtx:
    async def __aenter__(self):
        return FakeConn()

    async def __aexit__(self, exc_type, exc, tb):
        return False


class FakeEngine:
    def connect(self):
        return FakeCtx()


async def test_load_corpus_excludes_holdout_question_chunks():
    corpus = await load_corpus(FakeEngine(), exclude_question_ids={"q2"})
    chunk_ids = {chunk.chunk_id for chunk in corpus.chunks}
    assert "question:q1" in chunk_ids
    assert "question:q2" not in chunk_ids


def test_holdout_report_refuses_conclusion_below_min_sample():
    report = build_holdout_report(
        ranked=[["n1"]],
        relevant=[{"n1"}],
        retrieved_chunk_nodes=[[{"n1"}]],
        latencies=[10],
        k=5,
        min_sample=30,
        embedding_meta={"provider": "local", "dimensions": 512},
        corpus={"chunks": 1},
    )
    assert report["confidence"] == "insufficient_data"
    assert report["hitAtK"] is None
    assert report["mrr"] is None
    assert report["citationPrecision"] is None


def test_holdout_report_computes_metrics_when_sufficient():
    ranked = [["n1"], ["n2"]]
    relevant = [{"n1"}, {"n3"}]
    report = build_holdout_report(
        ranked=ranked,
        relevant=relevant,
        retrieved_chunk_nodes=[[{"n1"}, {"n2"}], [{"n2"}]],
        latencies=[10, 30],
        k=5,
        min_sample=2,
        embedding_meta={"provider": "local", "dimensions": 512},
        corpus={"chunks": 2},
    )
    assert report["confidence"] == "sufficient"
    assert report["hitAtK"] == 0.5
    assert report["mrr"] == 0.5
    assert report["citationPrecision"] == pytest.approx(1 / 3)
    assert report["p50LatencyMs"] == 20
    assert report["p95LatencyMs"] == 29

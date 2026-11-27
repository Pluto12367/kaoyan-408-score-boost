"""RAG 核心（embedding parity / 索引 / BM25 / 融合检索 / 评测指标）测试。

embedding parity 锚点来自 TS 原实现（apps/api/src/rag/embedding-provider.ts）逐函数
移植的 node 参考输出（node -e 全量重算，未截断）：中文"操作系统"= 7 token →
7 个 slot [96,140,154,159,219,408,494]，权重 1/sqrt(7)。
（初版参考曾截断为前 6 个 slot，导致假失败；已用完整重算修正期望值。）
"""

from __future__ import annotations

import math

from app.rag.corpus_loader import RagChunk, RagCorpus
from app.rag.embedding import (
    DeterministicEmbedder,
    extract_ngrams,
    normalize_text,
)
from app.rag.metrics import evaluate, hit_at_k, mrr
from app.rag.service import RagService
from tests.conftest import make_settings

INV_SQRT7 = 1.0 / math.sqrt(7)


# ---------- deterministic embedder parity ----------

def test_chinese_embedding_parity_with_ts_reference():
    embedder = DeterministicEmbedder()
    vec = embedder.embed(["操作系统"])[0]
    assert embedder.name == "local-deterministic-v1"
    assert embedder.dimensions == 512
    nonzero = [(i, round(v, 6)) for i, v in enumerate(vec) if v != 0]
    assert [i for i, _ in nonzero] == [96, 140, 154, 159, 219, 408, 494]
    for _, v in nonzero:
        assert abs(v - INV_SQRT7) < 1e-4


def test_english_only_text_is_embedded_after_td05():
    # TD-05：英文/数字 token 不再被静默丢弃（旧 TS /g 正则 quirk 已双端修正）。
    embedder = DeterministicEmbedder()
    vec = embedder.embed(["hello world"])[0]
    assert any(v != 0 for v in vec)
    vec2 = embedder.embed(["TCP three-way handshake"])[0]
    assert any(v != 0 for v in vec2)


def test_empty_text_zero_vector():
    embedder = DeterministicEmbedder()
    for text in ["", "   "]:
        assert all(v == 0 for v in embedder.embed([text])[0])


def test_determinism_and_l2_norm():
    embedder = DeterministicEmbedder()
    a = embedder.embed(["TCP 三次握手建立连接"])[0]
    b = embedder.embed(["TCP 三次握手建立连接"])[0]
    assert a == b
    assert abs(sum(v * v for v in a) - 1.0) < 1e-9


def test_ngrams_mixed_language():
    tokens = extract_ngrams(normalize_text("TCP 三次握手 handshake"))
    assert tokens == [
        "tcp",
        "三",
        "次",
        "三次",
        "握",
        "次握",
        "手",
        "握手",
        "handshake",
        "握手handshake",
    ]


def test_batch_embedding_shapes():
    embedder = DeterministicEmbedder()
    vectors = embedder.embed(["数据库索引", ""])
    assert len(vectors) == 2 and all(len(v) == 512 for v in vectors)


# ---------- metrics ----------

def test_hit_at_k():
    ranked = [["n-a", "n-b"], ["n-c", "n-d"]]
    relevant = [{"n-a"}, {"n-e"}]
    assert hit_at_k(ranked, relevant, k=2) == 0.5
    assert hit_at_k(ranked, relevant, k=1) == 0.5
    assert hit_at_k([], [], k=5) == 0.0


def test_mrr():
    ranked = [["n-a", "n-b"], ["n-c", "n-d"]]
    relevant = [{"n-b"}, {"n-d"}]
    # 第 1 条首相关排第 2（1/2），第 2 条首相关排第 2（1/2）
    assert mrr(ranked, relevant) == 0.5


def test_evaluate_report_shape():
    report = evaluate(
        ranked=[["n-a"], ["n-x"]],
        relevant=[{"n-a"}, {"n-x"}],
        k=5,
        latencies=[10, 20],
        embedding_meta={"provider": "local-deterministic-v1", "dimensions": 512},
    )
    assert report["sampleSize"] == 2
    assert report["hitAtK"] == 1.0
    assert report["mrr"] == 1.0
    assert report["avgLatencyMs"] == 15
    assert report["embedding"]["provider"] == "local-deterministic-v1"


# ---------- hybrid search service ----------

def make_corpus() -> RagCorpus:
    return RagCorpus(
        chunks=[
            RagChunk("c1", "数据库索引 B+树原理与查询优化", ("node-db",), "knowledge_node"),
            RagChunk("c2", "TCP 三次握手建立连接", ("node-net",), "knowledge_node"),
            RagChunk("c3", "TCP 三次握手的连接建立过程与确认机制", ("node-net",), "question"),
        ],
        node_titles={"node-db": "索引", "node-net": "传输层连接管理"},
    )


async def test_search_ranks_matching_node_first():
    service = RagService(make_settings(), corpus=make_corpus())
    result = await service.search("三次握手", top_k=2)
    assert result.hits[0].node_id == "node-net"
    assert result.hits[0].title == "传输层连接管理"
    assert result.hits[0].chunks, "引用必须包含 chunk 明细"
    assert result.embedding["provider"] == "local-deterministic-v1"
    assert result.latency_ms >= 0


async def test_search_aggregates_chunks_per_node():
    service = RagService(make_settings(), corpus=make_corpus())
    result = await service.search("三次握手", top_k=5)
    net_hits = [h for h in result.hits if h.node_id == "node-net"]
    assert len(net_hits) == 1, "同一节点的多个 chunk 必须聚合为一条 hit"


async def test_search_respects_top_k():
    service = RagService(make_settings(), corpus=make_corpus())
    result = await service.search("握手", top_k=1)
    assert len(result.hits) <= 1


async def test_search_no_overlap_returns_finite_result():
    service = RagService(make_settings(), corpus=make_corpus())
    result = await service.search("量子计算", top_k=2)
    assert len(result.hits) <= 2
    assert all(math.isfinite(h.score) for h in result.hits)

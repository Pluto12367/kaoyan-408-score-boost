"""RAG 服务韧性测试：异步 embedder 适配、TTL 过期刷新、并发 single-flight。

对应 TECH_DEBT TD-03：
- 远程 OpenAI 兼容 embedder 是 async，旧代码同步调用会返回 coroutine 并崩溃；
- TTL 过期后旧实现因 ``_corpus`` 非 None 永不重新加载语料；
- 冷启动无锁，并发请求会重复构建索引并击穿 PG。
"""

from __future__ import annotations

import asyncio

from app.rag.corpus_loader import RagChunk, RagCorpus
from app.rag.embedding import DeterministicEmbedder
from app.rag.service import RagService
from tests.conftest import make_settings


class AsyncEmbedder:
    """模拟 OpenAICompatibleEmbedder：embed 为 async def。"""

    name = "async-fake"
    dimensions = 512

    def __init__(self) -> None:
        self._sync = DeterministicEmbedder()

    async def embed(self, texts: list[str]) -> list[list[float]]:
        return self._sync.embed(texts)


class FakeDatabase:
    """仅需非 None 的 engine；load_corpus 会被 monkeypatch。"""

    engine = object()


def make_corpus(marker: str, node_id: str) -> RagCorpus:
    return RagCorpus(
        chunks=[RagChunk("c1", f"数据库索引 {marker}", (node_id,), "knowledge_node")],
        node_titles={node_id: marker},
    )


async def test_search_awaits_async_embedder_without_crashing():
    service = RagService(
        make_settings(),
        corpus=make_corpus("B+树", "node-db"),
        embedder=AsyncEmbedder(),
    )
    result = await service.search("数据库索引", top_k=2)
    assert result.hits, "async embedder 必须被正确 await 并产出命中"
    assert result.hits[0].node_id == "node-db"
    assert result.embedding["provider"] == "async-fake"


async def test_index_reloads_corpus_after_ttl(monkeypatch):
    calls: list[int] = []
    corpora = [
        make_corpus("旧语料", "node-old"),
        make_corpus("新语料", "node-new"),
    ]

    async def fake_load(engine, *, question_limit=2000):
        index = min(len(calls), len(corpora) - 1)
        calls.append(index)
        return corpora[index]

    monkeypatch.setattr("app.rag.service.load_corpus", fake_load)

    # TTL=0 → 每次访问都视为过期，必须重新加载
    service = RagService(
        make_settings(rag_index_ttl_seconds=0.0), database=FakeDatabase()
    )

    await service.search("旧语料")
    assert len(calls) == 1

    await service.search("新语料")
    assert len(calls) == 2, "TTL 过期后必须重新 load_corpus（旧实现永不刷新）"


async def test_concurrent_first_search_builds_index_once(monkeypatch):
    calls: list[int] = []

    async def fake_load(engine, *, question_limit=2000):
        calls.append(1)
        await asyncio.sleep(0.01)  # 放大并发窗口
        return make_corpus("三次握手", "node-net")

    monkeypatch.setattr("app.rag.service.load_corpus", fake_load)

    service = RagService(
        make_settings(rag_index_ttl_seconds=3600), database=FakeDatabase()
    )

    await asyncio.gather(*[service.search("三次握手") for _ in range(5)])

    assert len(calls) == 1, "single-flight 锁必须让并发首次构建只加载一次语料"

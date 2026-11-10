"""混合检索服务：向量（cosine）+ BM25 归一融合 → 按节点聚合 → 引用明细。

融合权重为 Python v1 自有定义（0.7/0.3，候选= topK×4），
与 NestJS V2 管线的语义对齐点：多检索器融合 + 按节点聚合（chunk 取最高分）。
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

from app.core.config import Settings
from app.core.errors import NotConfiguredError
from app.rag.corpus_loader import RagCorpus, load_corpus
from app.rag.embedding import (
    EmbeddingProvider,
    build_embedder,
    extract_ngrams,
    normalize_text,
)
from app.rag.store import BM25Index, VectorIndex

VEC_WEIGHT = 0.7
BM25_WEIGHT = 0.3
CANDIDATE_MULTIPLIER = 4


@dataclass(frozen=True)
class ChunkCitation:
    source: str
    text: str
    score: float


@dataclass(frozen=True)
class SearchHit:
    node_id: str
    title: str
    score: float
    chunks: list[ChunkCitation] = field(default_factory=list)


@dataclass(frozen=True)
class SearchResult:
    hits: list[SearchHit]
    embedding: dict
    latency_ms: int


class RagService:
    def __init__(
        self,
        settings: Settings,
        *,
        database=None,
        corpus: RagCorpus | None = None,
        embedder: EmbeddingProvider | None = None,
    ) -> None:
        self._settings = settings
        self._database = database
        self._corpus = corpus
        self._static = corpus is not None
        self._embedder = embedder or build_embedder(settings)
        self._vector: VectorIndex | None = None
        self._bm25: BM25Index | None = None
        self._built_at = 0.0

    @property
    def embedding_meta(self) -> dict:
        return {"provider": self._embedder.name, "dimensions": self._embedder.dimensions}

    async def _ensure_index(self) -> RagCorpus:
        if self._vector is not None:
            if self._static or (
                time.monotonic() - self._built_at < self._settings.rag_index_ttl_seconds
            ):
                return self._corpus  # type: ignore[return-value]
        if self._corpus is None:
            if self._database is None or self._database.engine is None:
                raise NotConfiguredError("RAG corpus (DATABASE_URL)")
            self._corpus = await load_corpus(
                self._database.engine,
                question_limit=self._settings.rag_corpus_question_limit,
            )
        self._build_index(self._corpus)
        return self._corpus

    def _build_index(self, corpus: RagCorpus) -> None:
        vectors = self._embedder.embed([c.text for c in corpus.chunks])
        vector_index = VectorIndex()
        vector_index.add_many(vectors)
        bm25 = BM25Index(
            [extract_ngrams(normalize_text(c.text)) for c in corpus.chunks]
        )
        self._vector = vector_index
        self._bm25 = bm25
        self._built_at = time.monotonic()

    async def search(self, query: str, top_k: int = 5) -> SearchResult:
        started = time.perf_counter()
        corpus = await self._ensure_index()
        if not corpus.chunks:
            return SearchResult(hits=[], embedding=self.embedding_meta, latency_ms=0)
        query_vec = self._embedder.embed([query])[0]
        query_tokens = extract_ngrams(normalize_text(query))
        n_candidates = max(top_k * CANDIDATE_MULTIPLIER, 1)

        vec_hits = self._vector.search(query_vec, n_candidates)  # type: ignore[union-attr]
        bm_hits = self._bm25.search(query_tokens, n_candidates)  # type: ignore[union-attr]
        max_vec = max((s for _, s in vec_hits), default=0.0) or 1.0
        max_bm = max((s for _, s in bm_hits), default=0.0) or 1.0

        fused: dict[int, float] = {}
        for idx, score in vec_hits:
            fused[idx] = fused.get(idx, 0.0) + VEC_WEIGHT * (score / max_vec)
        for idx, score in bm_hits:
            fused[idx] = fused.get(idx, 0.0) + BM25_WEIGHT * (score / max_bm)

        ordered = sorted(fused.items(), key=lambda kv: kv[1], reverse=True)[
            :n_candidates
        ]
        agg: dict[str, dict] = {}
        for idx, score in ordered:
            chunk = corpus.chunks[idx]
            for node_id in chunk.node_ids:
                entry = agg.setdefault(node_id, {"score": 0.0, "chunks": []})
                entry["score"] = max(entry["score"], score)
                entry["chunks"].append(ChunkCitation(chunk.source, chunk.text, score))
        hits = [
            SearchHit(
                node_id=node_id,
                title=corpus.node_titles.get(node_id, node_id),
                score=entry["score"],
                chunks=sorted(entry["chunks"], key=lambda c: c.score, reverse=True)[:2],
            )
            for node_id, entry in agg.items()
        ]
        hits.sort(key=lambda h: h.score, reverse=True)
        return SearchResult(
            hits=hits[:top_k],
            embedding=self.embedding_meta,
            latency_ms=int((time.perf_counter() - started) * 1000),
        )

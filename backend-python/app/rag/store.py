"""检索索引：暴力余弦向量库（<10K chunk 设计，镜像 NestJS InMemoryVectorStore）+ BM25。"""

from __future__ import annotations

import math
from collections import Counter


class VectorIndex:
    def __init__(self) -> None:
        self._vectors: list[list[float]] = []

    def add_many(self, vectors: list[list[float]]) -> None:
        self._vectors.extend(vectors)

    def search(self, query_vec: list[float], k: int) -> list[tuple[int, float]]:
        scores = [
            (
                idx,
                sum(q * v for q, v in zip(query_vec, vec, strict=False)),
            )
            for idx, vec in enumerate(self._vectors)
        ]
        scores.sort(key=lambda pair: pair[1], reverse=True)
        return scores[:k]


class BM25Index:
    def __init__(self, token_lists: list[list[str]], *, k1: float = 1.5, b: float = 0.75) -> None:
        self._k1 = k1
        self._b = b
        self._docs = token_lists
        self._tf = [Counter(tokens) for tokens in token_lists]
        self._doc_lens = [len(tokens) for tokens in token_lists]
        self._avgdl = (sum(self._doc_lens) / len(self._doc_lens)) if self._doc_lens else 0.0
        df: Counter[str] = Counter()
        for tokens in token_lists:
            df.update(set(tokens))
        self._df = df

    def _idf(self, term: str) -> float:
        df = self._df.get(term, 0)
        return math.log(1 + (len(self._docs) - df + 0.5) / (df + 0.5))

    def search(self, query_tokens: list[str], k: int) -> list[tuple[int, float]]:
        scores: list[tuple[int, float]] = []
        for idx, tf in enumerate(self._tf):
            dl = self._doc_lens[idx]
            score = 0.0
            for term in set(query_tokens):
                f = tf.get(term, 0)
                if f == 0:
                    continue
                score += self._idf(term) * (f * (self._k1 + 1)) / (
                    f + self._k1 * (1 - self._b + self._b * dl / self._avgdl)
                )
            if score > 0:
                scores.append((idx, score))
        scores.sort(key=lambda pair: pair[1], reverse=True)
        return scores[:k]

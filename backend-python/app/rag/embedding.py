"""Embedding 层：本地确定性 embedder（与 NestJS local-deterministic-v1 逐位 parity）
+ OpenAI 兼容 embedder（配 EMBEDDING_API_KEY 时启用）。

parity 关键事实（tests/test_rag_core.py 有跨语言锚点）：
- normalize：小写 + JS \\s 与控制符/全角标点折叠为空格；
- 分词：中文 unigram + 相邻中文 bigram；英文/数字按连续 ASCII 词提取（TD-05 修复，
  与 TS 锚定正则 `^[a-zA-Z0-9]+` 对齐）。此前 TS 带 `/g` 导致 `match().index`
  恒为 undefined，英文/数字 token 被静默丢弃；双端已同步修正并重跑对齐测试。
- 哈希：FNV-1a 32bit（按 UTF-16 code unit，与 JS charCodeAt 对齐）→ slot = hash % 512。
"""

from __future__ import annotations

import math
import re
from typing import Protocol

from app.ai.errors import (
    ModelHTTPError,
    ModelInvalidResponseError,
    ModelNetworkError,
    ModelRateLimitError,
)
from app.core.config import Settings

DIMS = 512

_JS_WS = {
    0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680,
    0x2028, 0x2029, 0x202F, 0x205F, 0xFEFF,
}


def _is_ignored(code: int) -> bool:
    return (
        code in _JS_WS
        or code <= 0x1F
        or 0x7F <= code <= 0x9F
        or code == 0xAD
        or 0x2000 <= code <= 0x2FFF
        or 0x3000 <= code <= 0x303F
        or 0xFF00 <= code <= 0xFFEF
    )


def _is_cjk(ch: str) -> bool:
    return "\u4e00" <= ch <= "\u9fa5"


def normalize_text(text: str) -> str:
    if not text:
        return ""
    lowered = text.lower()
    return "".join(" " if _is_ignored(ord(ch)) else ch for ch in lowered).strip()


_WORD_REGEX = re.compile(r"[a-zA-Z0-9]+")
_WS_REGEX = re.compile(r"\s")


def extract_ngrams(text: str) -> list[str]:
    tokens: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if _is_cjk(ch):
            tokens.append(ch)
            if i > 0 and _is_cjk(text[i - 1]):
                tokens.append(text[i - 1 : i + 1])
            i += 1
        else:
            # 锚定当前位置：只提取从 i 开始的连续 ASCII 词（与 TS `^[a-zA-Z0-9]+` 对齐），
            # 避免跳过中间的中文。
            match = _WORD_REGEX.match(text, i)
            if match:
                word = match.group(0)
                tokens.append(word)
                if len(tokens) > 1 and tokens[-1] == word:
                    prev = tokens[-2]
                    if not _WS_REGEX.search(prev) and not _WS_REGEX.search(word):
                        tokens.append(prev + word)
                i = match.end()
            else:
                i += 1
    return tokens


def fnv1a32(s: str) -> int:
    data = s.encode("utf-16-le")  # UTF-16 code units，与 JS charCodeAt 对齐
    h = 2166136261
    for i in range(0, len(data), 2):
        h ^= data[i] | (data[i + 1] << 8)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def l2_normalize(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if norm == 0:
        return [0.0] * len(vector)
    return [v / norm for v in vector]


class EmbeddingProvider(Protocol):
    name: str
    dimensions: int

    def embed(self, texts: list[str]) -> list[list[float]]: ...


class DeterministicEmbedder:
    name = "local-deterministic-v1"
    dimensions = DIMS

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [self._one(text) for text in texts]

    def _one(self, text: str) -> list[float]:
        normalized = normalize_text(text)
        if not normalized:
            return [0.0] * DIMS
        vector = [0.0] * DIMS
        for token in extract_ngrams(normalized):
            vector[fnv1a32(token) % DIMS] += 1.0
        return l2_normalize(vector)


class OpenAICompatibleEmbedder:
    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        model: str,
        timeout_seconds: float = 30.0,
        batch_size: int = 64,
        dimensions: int = 1536,
        http_client=None,
    ) -> None:
        import httpx

        self.name = f"openai-compatible:{model}"
        self.dimensions = dimensions
        self._model = model
        self._batch_size = batch_size
        self._client = http_client or httpx.AsyncClient(
            base_url=base_url.rstrip("/"), timeout=timeout_seconds
        )
        self._headers = {"Authorization": f"Bearer {api_key}"}

    async def embed(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        results: list[list[float]] = []
        for start in range(0, len(texts), self._batch_size):
            batch = texts[start : start + self._batch_size]
            results.extend(await self._embed_batch(batch))
        return results

    async def _embed_batch(self, batch: list[str]) -> list[list[float]]:
        try:
            resp = await self._client.post(
                "/embeddings",
                json={"model": self._model, "input": batch},
                headers=self._headers,
            )
        except Exception as exc:  # noqa: BLE001
            raise ModelNetworkError(f"embedding request failed: {exc}") from exc
        if resp.status_code == 429:
            raise ModelRateLimitError("embedding rate limited (429)")
        if resp.status_code >= 400:
            raise ModelHTTPError(resp.status_code, f"embedding http {resp.status_code}")
        try:
            data = resp.json()["data"]
        except (ValueError, KeyError, TypeError) as exc:
            raise ModelInvalidResponseError(f"embedding response malformed: {exc}") from exc
        if not isinstance(data, list) or len(data) != len(batch):
            got = 0 if not isinstance(data, list) else len(data)
            raise ModelInvalidResponseError(
                f"embedding count mismatch: {got} != {len(batch)}"
            )
        try:
            return [item["embedding"] for item in sorted(data, key=lambda d: d["index"])]
        except (KeyError, TypeError) as exc:
            raise ModelInvalidResponseError(f"embedding vector malformed: {exc}") from exc

    async def aclose(self) -> None:
        await self._client.aclose()


def build_embedder(settings: Settings) -> EmbeddingProvider:
    """EMBEDDING_API_KEY 未配置 → 本地确定性 embedder（与 NestJS 工厂语义一致）。"""
    if settings.embedding_api_key:
        return OpenAICompatibleEmbedder(
            api_key=settings.embedding_api_key,
            base_url=settings.embedding_base_url or "https://api.openai.com/v1",
            model=settings.embedding_model or "text-embedding-3-small",
            timeout_seconds=settings.embedding_timeout_seconds,
        )
    return DeterministicEmbedder()

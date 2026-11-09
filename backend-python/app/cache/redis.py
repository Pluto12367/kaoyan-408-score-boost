"""Redis 惰性客户端与探活。"""

from __future__ import annotations

import time

import redis.asyncio as aioredis

from app.database.session import DependencyHealth


class Redis:
    def __init__(self, redis_url: str | None) -> None:
        self._url = redis_url
        self._client = aioredis.from_url(redis_url) if redis_url else None

    @property
    def client(self):
        return self._client

    @property
    def configured(self) -> bool:
        return bool(self._url)

    async def check(self) -> DependencyHealth:
        if not self._client:
            return DependencyHealth(status="unconfigured")
        started = time.perf_counter()
        try:
            await self._client.ping()
        except Exception as exc:  # noqa: BLE001
            return DependencyHealth(status="down", error=f"{type(exc).__name__}: {exc}")
        latency = int((time.perf_counter() - started) * 1000)
        return DependencyHealth(status="up", latency_ms=latency)

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

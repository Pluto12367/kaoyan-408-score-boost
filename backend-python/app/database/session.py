"""异步数据库引擎与连接探活。"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine


@dataclass
class DependencyHealth:
    """单个依赖的健康状态。unconfigured = 未配置（非 down）。"""

    status: str  # "up" | "down" | "unconfigured"
    latency_ms: int | None = None
    error: str | None = None


class Database:
    """惰性引擎容器：未配置 URL 时保持 inactive，不建立任何连接。"""

    def __init__(self, database_url: str | None) -> None:
        self._url = database_url
        self._engine: AsyncEngine | None = None
        if database_url:
            self._engine = create_async_engine(
                database_url,
                pool_pre_ping=True,
                pool_size=5,
                max_overflow=5,
                pool_recycle=1800,
            )

    @property
    def engine(self) -> AsyncEngine | None:
        return self._engine

    @property
    def configured(self) -> bool:
        return bool(self._url)

    async def check(self) -> DependencyHealth:
        if not self._engine:
            return DependencyHealth(status="unconfigured")
        started = time.perf_counter()
        try:
            async with self._engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
        except Exception as exc:  # noqa: BLE001 —— 探活必须吞掉一切并如实报告
            return DependencyHealth(
                status="down",
                error=f"{type(exc).__name__}: {exc}",
            )
        latency = int((time.perf_counter() - started) * 1000)
        return DependencyHealth(status="up", latency_ms=latency)

    async def close(self) -> None:
        if self._engine is not None:
            await self._engine.dispose()
            self._engine = None


def _unused(*_args: Any) -> None:  # pragma: no cover
    """占位：阶段 4+ 的仓储层将复用 Database.engine。"""

"""pytest 夹具。

注意：这里的 FakeChecker 只用于 HTTP 层单元测试，不是真实数据库证据
（真实栈证据属于集成/E2E 门禁，见 docs/development/verification-gates.md）。
"""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient

from app.cache.redis import Redis
from app.core.config import Settings
from app.database.session import Database, DependencyHealth
from app.main import create_app


class FakeChecker:
    """固定返回的探活替身。"""

    def __init__(self, health: DependencyHealth) -> None:
        self._health = health

    async def check(self) -> DependencyHealth:
        return self._health


def make_settings(**overrides) -> Settings:
    """显式构造 Settings（init 参数优先于环境变量，测试确定性）。"""
    defaults: dict = dict(
        app_env="local",
        debug=False,
        log_level="WARNING",
        database_url=None,
        redis_url=None,
        ai_api_base=None,
        ai_api_key=None,
        ai_model=None,
        service_token=None,
    )
    defaults.update(overrides)
    # _env_file=None：单测密闭，不受工作目录 .env 影响（.env 现为真实存在文件）
    return Settings(_env_file=None, **defaults)


def build_app(**overrides):
    settings = make_settings(**{
        k: v for k, v in overrides.items() if k in Settings.model_fields
    })
    database = overrides.get("database") or Database(settings.database_url)
    redis = overrides.get("redis") or Redis(settings.redis_url)
    if "db_health" in overrides:
        database = overrides["db_health"]
    if "redis_health" in overrides:
        redis = overrides["redis_health"]
    return create_app(
        settings,
        database=database,
        redis=redis,
        rag_service=overrides.get("rag_service"),
        coach_service=overrides.get("coach_service"),
        agent_service=overrides.get("agent_service"),
    )


@pytest.fixture
async def client():
    """无任何依赖配置的应用客户端（全部 unconfigured）。"""
    test_app = build_app()
    async with AsyncClient(
        transport=ASGITransport(app=test_app), base_url="http://test"
    ) as c:
        yield c

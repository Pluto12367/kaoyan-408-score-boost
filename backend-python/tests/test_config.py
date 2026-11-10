"""配置层测试：URL 规范化、可选依赖的 UNAVAILABLE 语义。"""

from __future__ import annotations

from app.core.config import Settings, normalize_database_url


def test_normalize_none_stays_none():
    assert normalize_database_url(None) is None


def test_normalize_prisma_style_url():
    assert (
        normalize_database_url("postgresql://u:p@127.0.0.1:5432/db")
        == "postgresql+asyncpg://u:p@127.0.0.1:5432/db"
    )


def test_normalize_legacy_postgres_scheme():
    assert (
        normalize_database_url("postgres://u:p@h/db")
        == "postgresql+asyncpg://u:p@h/db"
    )


def test_normalize_already_asyncpg_untouched():
    url = "postgresql+asyncpg://u:p@h/db"
    assert normalize_database_url(url) == url


def test_normalize_strips_prisma_only_params():
    """实测 bug 回归：Prisma 风格 ?schema=public 会让 asyncpg connect TypeError。"""
    url = normalize_database_url(
        "postgresql://u:p@127.0.0.1:5432/db?schema=public&connection_limit=5&sslmode=require"
    )
    assert url == "postgresql+asyncpg://u:p@127.0.0.1:5432/db?sslmode=require"


def test_normalize_keeps_unknown_params():
    url = normalize_database_url("postgresql://u:p@h/db?application_name=ai408")
    assert url == "postgresql+asyncpg://u:p@h/db?application_name=ai408"


def test_defaults_are_unconfigured():
    s = Settings(
        _env_file=None,  # 密闭：不读工作目录 .env
        app_env="local",
        database_url=None,
        redis_url=None,
        ai_api_base=None,
        ai_api_key=None,
        ai_model=None,
        service_token=None,
    )
    assert s.port == 8100
    assert s.database_configured is False
    assert s.redis_configured is False
    assert s.ai_configured is False
    assert s.service_auth_configured is False


def test_database_url_normalized_in_settings():
    s = Settings(database_url="postgresql://u:p@127.0.0.1:5432/db")
    assert s.database_url == "postgresql+asyncpg://u:p@127.0.0.1:5432/db"
    assert s.database_configured is True


def test_ai_configured_requires_all_three():
    base = {"ai_api_base": "https://api.example.com", "ai_api_key": "k", "ai_model": "m"}
    assert Settings(_env_file=None, **base).ai_configured is True
    assert Settings(_env_file=None, **{**base, "ai_model": None}).ai_configured is False
    assert Settings(_env_file=None, **{"ai_api_key": "k"}).ai_configured is False

"""应用配置（Pydantic Settings）。

约定：
- 只读 backend-python/.env，不自动加载仓库根 .env（避免误用 NestJS API 的 PORT=3000 等）。
- 数据库 / Redis / AI 模型均为可选项：缺失 = 未配置（UNAVAILABLE 语义），
  绝不伪造默认连接串或默认模型（RULE-06：null != 0）。
- field 名与环境变量名一一对应（大小写不敏感），无别名魔法。
"""

from __future__ import annotations

from functools import lru_cache
from typing import Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def normalize_database_url(url: str | None) -> str | None:
    """把 Prisma 风格 postgresql:// URL 规范化为 SQLAlchemy asyncpg 驱动 URL。

    额外剥离 Prisma 专属查询参数（asyncpg.connect 不认识，会 TypeError）：
    - schema=public：Prisma 的默认 search_path 约定，SQLAlchemy 侧无对应概念；
    - connection_limit / pool_timeout / connect_timeout：Prisma 连接池参数，
      SQLAlchemy 引擎池由 app.database.session 统一配置。
    其余参数原样保留；asyncpg 若仍不认识会由健康探活如实报告（不静默吞掉）。
    非 postgres 协议（sqlite / mysql 等）原样返回，由 SQLAlchemy 自行报错。
    """
    if url is None:
        return None
    if url.startswith("postgresql+asyncpg://"):
        return url
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+asyncpg://", 1)
    elif url.startswith("postgres://"):
        url = url.replace("postgres://", "postgresql+asyncpg://", 1)
    else:
        return url

    parsed = urlsplit(url)
    kept = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=True)
        if k not in _PRISMA_ONLY_QUERY_PARAMS
    ]
    return urlunsplit(parsed._replace(query=urlencode(kept)))


_PRISMA_ONLY_QUERY_PARAMS = {"schema", "connection_limit", "pool_timeout", "connect_timeout"}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "kaoyan408-ai-service"
    service_name: str = "ai-service"
    app_env: Literal["local", "development", "staging", "production"] = "local"
    debug: bool = False
    log_level: str = "INFO"
    port: int = 8100

    # ---- 可选基础设施（None = 未配置）----
    database_url: str | None = None
    redis_url: str | None = None

    # ---- AI 模型（阶段 4 P0）----
    # ai_provider: "auto" = 已配 key 时用真实 provider，否则 None（端点 503）；
    #             "mock" = 显式启用 Mock（禁止静默回退 —— AGENTS §4）
    ai_provider: Literal["auto", "mock"] = "auto"
    ai_api_base: str | None = None
    ai_api_key: str | None = None
    ai_model: str | None = None
    ai_timeout_seconds: float = 30.0
    ai_request_timeout_ms: int = 25_000
    ai_max_request_timeout_ms: int = 60_000
    ai_max_retries: int = 2
    ai_retry_backoff_seconds: float = 0.5
    # 单价（USD / 1M tokens）：双侧齐备才派生成本，否则 cost=None（UNAVAILABLE）
    ai_price_prompt_per_m: float | None = None
    ai_price_completion_per_m: float | None = None

    # ---- Embedding（RAG；未配 key → 本地确定性 embedder，语义同 NestJS）----
    embedding_api_key: str | None = None
    embedding_base_url: str | None = None
    embedding_model: str | None = None
    embedding_timeout_seconds: float = 30.0

    # ---- RAG ----
    rag_corpus_question_limit: int = 2000
    rag_index_ttl_seconds: float = 3600.0

    # ---- Trace（默认关闭；打开后写 JSONL/stdout）----
    trace_enabled: bool = False
    trace_log_path: str | None = None

    # ---- 服务间认证（阶段 6 NestJS→Python）----
    service_token: str | None = None

    @field_validator("database_url")
    @classmethod
    def _normalize_db_url(cls, v: str | None) -> str | None:
        return normalize_database_url(v)

    @property
    def database_configured(self) -> bool:
        return bool(self.database_url)

    @property
    def redis_configured(self) -> bool:
        return bool(self.redis_url)

    @property
    def ai_configured(self) -> bool:
        return bool(self.ai_api_base and self.ai_api_key and self.ai_model)

    @property
    def service_auth_configured(self) -> bool:
        return bool(self.service_token)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """进程级单例配置（测试中直接构造 Settings(...)，不经过缓存）。"""
    return Settings()

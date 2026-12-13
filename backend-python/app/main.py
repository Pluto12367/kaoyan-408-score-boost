"""应用入口（app factory，便于测试注入配置与探活实现）。"""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse

from app.agents.service import AgentService
from app.ai.service import build_model_service
from app.api.v1.router import api_router
from app.cache.redis import Redis
from app.coach.service import CoachService
from app.core.budget import RequestBudgetMiddleware
from app.core.config import Settings, get_settings
from app.core.logging import setup_logging
from app.core.request_context import RequestIdMiddleware
from app.core.responses import register_exception_handlers
from app.core.tracing import JsonlTraceSink, TraceMiddleware
from app.database.session import Database
from app.rag.service import RagService


def create_app(
    settings: Settings | None = None,
    *,
    database: Database | None = None,
    redis: Redis | None = None,
    model_service=None,
    rag_service=None,
    coach_service=None,
    agent_service=None,
) -> FastAPI:
    settings = settings or get_settings()
    setup_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(fastapi: FastAPI):
        # 依赖容器在 create_app 时构造；lifespan 只负责关闭，不在启动时
        # 建立长连接（探活按需连接），避免"配置了但库挂了"导致服务无法启动。
        yield
        await fastapi.state.database.close()
        await fastapi.state.redis.close()
        provider = fastapi.state.model_service
        if provider is not None and hasattr(provider, "aclose"):
            await provider.aclose()

    fastapi = FastAPI(
        title="408 AI Service",
        version=app_version(),
        lifespan=lifespan,
    )
    fastapi.state.settings = settings
    fastapi.state.database = database or Database(settings.database_url)
    fastapi.state.redis = redis or Redis(settings.redis_url)
    fastapi.state.model_service = model_service or build_model_service(settings)
    fastapi.state.rag_service = rag_service or RagService(
        settings, database=fastapi.state.database
    )
    if coach_service is not None:
        fastapi.state.coach_service = coach_service
    elif fastapi.state.model_service is not None:
        fastapi.state.coach_service = CoachService(
            provider=fastapi.state.model_service, rag_service=fastapi.state.rag_service
        )
    else:
        fastapi.state.coach_service = None
    if agent_service is not None:
        fastapi.state.agent_service = agent_service
    elif fastapi.state.model_service is not None:
        fastapi.state.agent_service = AgentService(
            provider=fastapi.state.model_service,
            rag_service=fastapi.state.rag_service,
            database=fastapi.state.database,
        )
    else:
        fastapi.state.agent_service = None

    fastapi.add_middleware(
        RequestBudgetMiddleware,
        default_timeout_ms=settings.ai_request_timeout_ms,
        max_timeout_ms=settings.ai_max_request_timeout_ms,
    )
    fastapi.add_middleware(
        TraceMiddleware,
        enabled=settings.trace_enabled,
        sink=JsonlTraceSink(settings.trace_log_path),
    )
    fastapi.add_middleware(RequestIdMiddleware)
    register_exception_handlers(fastapi)
    fastapi.include_router(api_router)

    @fastapi.get("/health", include_in_schema=False)
    async def liveness() -> JSONResponse:
        # liveness 探针：只证明进程活着，不探测依赖（依赖状态见 /api/v1/health）
        return JSONResponse({"status": "ok"})

    return fastapi


def app_version() -> str:
    import app as app_module

    return app_module.__version__


# 模块级实例：供 `uvicorn app.main:app` 使用
app = create_app()

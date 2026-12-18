"""健康检查与信息端点。

- GET /api/v1/health：区分"服务存活"与"依赖可用"。任一**已配置**依赖 down
  → overall=degraded 且 HTTP 503；全部 up（或仅未配置）→ 200。
  未配置的依赖如实报 unconfigured（UNAVAILABLE 语义，不伪造）。
- GET /api/v1/info：版本与环境信息；只暴露布尔型 feature flags，绝不暴露
  连接串 / 密钥。
"""

from __future__ import annotations

import sys

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

import app
from app.core.responses import envelope
from app.database.session import DependencyHealth
from app.schemas.health import FeatureFlags, ServiceInfo

router = APIRouter(tags=["health"])


def _overall(dependencies: dict[str, DependencyHealth]) -> str:
    configured = [d for d in dependencies.values() if d.status != "unconfigured"]
    return "ok" if all(d.status == "up" for d in configured) else "degraded"


@router.get("/health")
async def api_v1_health(request: Request) -> JSONResponse:
    db: DependencyHealth = await request.app.state.database.check()
    cache: DependencyHealth = await request.app.state.redis.check()
    dependencies = {"database": db, "redis": cache}
    overall = _overall(dependencies)
    payload = {
        "status": overall,
        "service": request.app.state.settings.service_name,
        "environment": request.app.state.settings.app_env,
        "dependencies": {
            name: {
                "status": dep.status,
                "latencyMs": dep.latency_ms,
                "error": dep.error,
            }
            for name, dep in dependencies.items()
        },
    }
    return JSONResponse(
        status_code=200 if overall == "ok" else 503,
        content=envelope(payload),
    )


@router.get("/info")
async def api_v1_info(request: Request) -> JSONResponse:
    settings = request.app.state.settings
    info = ServiceInfo(
        service=settings.service_name,
        environment=settings.app_env,
        version=app.__version__,
        python_version=sys.version.split()[0],
    )
    flags = FeatureFlags(
        database_configured=settings.database_configured,
        redis_configured=settings.redis_configured,
        ai_configured=settings.ai_configured,
        service_auth_configured=bool(settings.service_token),
    )
    return JSONResponse(
        content=envelope(
            {
                "service": info.model_dump(by_alias=True),
                "features": flags.model_dump(by_alias=True),
            }
        )
    )

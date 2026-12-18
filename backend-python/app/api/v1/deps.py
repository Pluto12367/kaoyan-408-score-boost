"""共享路由依赖（服务间认证；规则见 docs/migration/06_API_CONTRACTS.md §4）。"""

from __future__ import annotations

import secrets

from fastapi import Request

from app.core.errors import ApiError, NotConfiguredError


async def require_service_token(request: Request) -> None:
    settings = request.app.state.settings
    if not settings.service_token:
        raise NotConfiguredError("SERVICE_TOKEN")
    auth = request.headers.get("authorization", "")
    provided = auth[len("Bearer ") :] if auth.startswith("Bearer ") else ""
    if not provided or not secrets.compare_digest(provided, settings.service_token):
        raise ApiError(
            "invalid service token", status_code=401, code="invalid_service_token"
        )

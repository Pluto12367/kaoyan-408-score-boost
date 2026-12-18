"""统一 API 响应信封。

成功：{"code": 0, "message": "ok", "data": <payload>, "requestId": "..."}
失败：{"code": <非0>, "message": <错误>, "data": null, "requestId": "...",
       "details": <可选>}

字段为 camelCase，与 NestJS API 的 TS 命名习惯对齐（见 06_API_CONTRACTS.md）。
/health（liveness 探针）刻意不走信封，返回裸 {"status": "ok"}。
"""

from __future__ import annotations

from typing import Any

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.errors import ApiError
from app.core.request_context import current_request_id


def envelope(
    data: Any = None,
    *,
    code: int | str = 0,
    message: str = "ok",
    details: Any = None,
) -> dict:
    payload: dict[str, Any] = {
        "code": code,
        "message": message,
        "data": data,
        "requestId": current_request_id(),
    }
    if details is not None:
        payload["details"] = details
    return payload


def error_response(
    status_code: int,
    message: str,
    *,
    code: int | str,
    details: Any = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=envelope(None, code=code, message=message, details=details),
    )


def register_exception_handlers(app) -> None:
    @app.exception_handler(ApiError)
    async def _api_error_handler(request: Request, exc: ApiError) -> JSONResponse:
        return error_response(
            exc.status_code, exc.message, code=exc.code, details=exc.details
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_handler(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return error_response(
            422,
            "request validation failed",
            code=422,
            details={"errors": exc.errors()},
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http_error_handler(
        request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        return error_response(exc.status_code, str(exc.detail), code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unhandled_handler(request: Request, exc: Exception) -> JSONResponse:
        # 不向客户端泄漏内部错误细节；details 由日志承载
        return error_response(500, "internal server error", code=500)

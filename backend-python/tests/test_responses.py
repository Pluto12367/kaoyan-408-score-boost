"""统一响应信封与异常处理契约测试。"""

from __future__ import annotations

from httpx import ASGITransport, AsyncClient

from app.core.errors import ApiError
from app.core.responses import envelope
from tests.conftest import build_app


async def get_client(test_app):
    # raise_app_exceptions=False：Starlette 的 500 处理器生成响应后会按框架设计
    # 重抛异常（供服务器日志）；测试只关心响应体本身。
    return AsyncClient(
        transport=ASGITransport(app=test_app, raise_app_exceptions=False),
        base_url="http://test",
    )


def test_envelope_shape_camel_case():
    body = envelope({"a": 1}, code=0, message="ok")
    assert set(body.keys()) == {"code", "message", "data", "requestId"}
    assert body["code"] == 0 and body["data"] == {"a": 1}


async def test_unknown_route_returns_404_envelope(client):
    resp = await client.get("/api/v1/definitely-not-here")
    assert resp.status_code == 404
    body = resp.json()
    assert body["code"] == 404
    assert body["data"] is None
    assert body["message"]


async def test_api_error_handler_maps_status_and_code():
    app = build_app()

    @app.get("/api/v1/_probe/error")
    async def probe():
        raise ApiError("kaputt", status_code=418, code="teapot", details={"x": 1})

    async with await get_client(app) as c:
        resp = await c.get("/api/v1/_probe/error")
    assert resp.status_code == 418
    body = resp.json()
    assert body["code"] == "teapot"
    assert body["message"] == "kaputt"
    assert body["details"] == {"x": 1}
    assert body["data"] is None


async def test_unhandled_exception_returns_500_without_leak():
    app = build_app()

    @app.get("/api/v1/_probe/boom")
    async def boom():
        raise RuntimeError("boom-secret-internal")

    async with await get_client(app) as c:
        resp = await c.get("/api/v1/_probe/boom")
    assert resp.status_code == 500
    body = resp.json()
    assert body["code"] == 500
    assert body["message"] == "internal server error"
    # 内部细节不进响应体
    assert "boom-secret-internal" not in resp.text

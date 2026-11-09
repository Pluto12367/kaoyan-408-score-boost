"""健康检查契约测试（HTTP 层；依赖用探活替身，非真实 DB 证据）。"""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient

from app.database.session import DependencyHealth
from tests.conftest import FakeChecker, build_app


async def get_client(test_app):
    return AsyncClient(transport=ASGITransport(app=test_app), base_url="http://test")


async def test_liveness_plain_ok():
    app = build_app()
    async with await get_client(app) as c:
        resp = await c.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_health_unconfigured_deps_reported_not_fabricated(client):
    resp = await client.get("/api/v1/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 0
    assert body["data"]["status"] == "ok"
    deps = body["data"]["dependencies"]
    assert deps["database"]["status"] == "unconfigured"
    assert deps["database"]["latencyMs"] is None
    assert deps["redis"]["status"] == "unconfigured"
    # requestId 存在且非空
    assert body["requestId"]


async def test_health_db_down_is_degraded_503():
    app = build_app(db_health=FakeChecker(DependencyHealth(status="down", error="boom")))
    async with await get_client(app) as c:
        resp = await c.get("/api/v1/health")
    assert resp.status_code == 503
    body = resp.json()
    assert body["data"]["status"] == "degraded"
    assert body["data"]["dependencies"]["database"]["status"] == "down"
    assert body["data"]["dependencies"]["database"]["error"] == "boom"


async def test_health_all_up_is_ok():
    app = build_app(
        db_health=FakeChecker(DependencyHealth(status="up", latency_ms=3)),
        redis_health=FakeChecker(DependencyHealth(status="up", latency_ms=1)),
    )
    async with await get_client(app) as c:
        resp = await c.get("/api/v1/health")
    assert resp.status_code == 200
    deps = resp.json()["data"]["dependencies"]
    assert deps["database"]["status"] == "up"
    assert deps["database"]["latencyMs"] == 3
    assert deps["redis"]["latencyMs"] == 1


async def test_info_exposes_flags_not_secrets():
    app = build_app(database_url="postgresql://user:secret@127.0.0.1:5432/db")
    async with await get_client(app) as c:
        resp = await c.get("/api/v1/info")
    assert resp.status_code == 200
    body = resp.json()["data"]
    assert body["features"]["databaseConfigured"] is True
    assert body["features"]["redisConfigured"] is False
    # 绝不泄漏连接串
    assert "secret" not in resp.text
    assert "postgresql://" not in resp.text


async def test_request_id_echoed():
    app = build_app()
    async with await get_client(app) as c:
        resp = await c.get("/health", headers={"X-Request-ID": "rid-123"})
    assert resp.headers["X-Request-ID"] == "rid-123"


async def test_request_id_generated_when_absent(client):
    resp = await client.get("/health")
    rid = resp.headers["X-Request-ID"]
    assert rid and rid != "-" and len(rid) >= 16


@pytest.mark.parametrize("payload,status", [
    ({"status": "up", "latency_ms": 2}, 200),
    ({"status": "down", "error": "x"}, 503),
])
async def test_redis_dependency_moves_overall(payload, status):
    app = build_app(redis_health=FakeChecker(DependencyHealth(**payload)))
    async with await get_client(app) as c:
        resp = await c.get("/api/v1/health")
    assert resp.status_code == status

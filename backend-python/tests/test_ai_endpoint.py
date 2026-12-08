"""/api/v1/ai 端点契约测试：服务间认证 + provider 选择 + 统一信封。"""

from __future__ import annotations

from httpx import ASGITransport, AsyncClient

from tests.conftest import build_app


async def get_client(test_app) -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=test_app, raise_app_exceptions=False),
        base_url="http://test",
    )


async def post_chat(client: AsyncClient, token: str | None = None, json: dict | None = None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return await client.post(
        "/api/v1/ai/chat/completions",
        json=json or {"messages": [{"role": "user", "content": "你好"}]},
        headers=headers,
    )


async def test_rejects_when_service_token_unconfigured():
    app = build_app(ai_provider="mock")
    async with await get_client(app) as client:
        resp = await post_chat(client)
    assert resp.status_code == 503
    assert resp.json()["code"] == "not_configured"


async def test_rejects_wrong_token():
    app = build_app(ai_provider="mock", service_token="tok")
    async with await get_client(app) as client:
        resp = await post_chat(client, token="wrong")
    assert resp.status_code == 401
    assert resp.json()["code"] == "invalid_service_token"


async def test_mock_chat_roundtrip():
    app = build_app(ai_provider="mock", service_token="tok")
    async with await get_client(app) as client:
        resp = await post_chat(client, token="tok")
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 0
    assert body["data"]["provider"] == "mock"
    assert isinstance(body["data"]["content"], str) and body["data"]["content"]
    assert body["data"]["usage"] is None
    assert body["data"]["costUsd"] is None
    assert "latencyMs" in body["data"]


async def test_503_when_ai_not_configured():
    app = build_app(service_token="tok")  # ai_provider=auto 且未配 key
    async with await get_client(app) as client:
        resp = await post_chat(client, token="tok")
    assert resp.status_code == 503
    assert resp.json()["code"] == "not_configured"
    assert "AI model" in resp.json()["message"]


async def test_validation_error_on_empty_messages():
    app = build_app(ai_provider="mock", service_token="tok")
    async with await get_client(app) as client:
        resp = await post_chat(client, token="tok", json={"messages": []})
    assert resp.status_code == 422
    assert resp.json()["code"] == 422


async def test_rejects_unknown_role():
    app = build_app(ai_provider="mock", service_token="tok")
    async with await get_client(app) as client:
        # "tool" 已是合法 role（Agent tool calling）；这里用真正的未知 role。
        resp = await post_chat(
            client, token="tok", json={"messages": [{"role": "function", "content": "x"}]}
        )
    assert resp.status_code == 422

"""/api/v1/rag 端点契约测试（索引用注入替身；真实库评测见 scripts/eval_rag.py）。"""

from __future__ import annotations

from dataclasses import dataclass, field

from httpx import ASGITransport, AsyncClient

from tests.conftest import build_app


@dataclass
class FakeChunk:
    source: str
    text: str
    score: float


@dataclass
class FakeHit:
    node_id: str
    title: str
    score: float
    chunks: list[FakeChunk] = field(default_factory=list)


@dataclass
class FakeSearchResult:
    hits: list[FakeHit]
    embedding: dict
    latency_ms: int


class FakeRagService:
    async def search(self, query: str, top_k: int = 5) -> FakeSearchResult:
        return FakeSearchResult(
            hits=[
                FakeHit(
                    node_id="node-1",
                    title="测试节点",
                    score=0.8,
                    chunks=[FakeChunk(source="knowledge_node", text="测试文本", score=0.8)],
                )
            ],
            embedding={"provider": "local-deterministic-v1", "dimensions": 512},
            latency_ms=3,
        )


async def get_client(test_app) -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=test_app, raise_app_exceptions=False),
        base_url="http://test",
    )


async def post_search(client: AsyncClient, token: str | None = None, json: dict | None = None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return await client.post(
        "/api/v1/rag/search",
        json=json or {"query": "三次握手"},
        headers=headers,
    )


async def test_rejects_when_service_token_unconfigured():
    app = build_app(rag_service=FakeRagService())
    async with await get_client(app) as client:
        resp = await post_search(client)
    assert resp.status_code == 503
    assert resp.json()["code"] == "not_configured"


async def test_rejects_wrong_token():
    app = build_app(rag_service=FakeRagService(), service_token="tok")
    async with await get_client(app) as client:
        resp = await post_search(client, token="bad")
    assert resp.status_code == 401


async def test_search_roundtrip():
    app = build_app(rag_service=FakeRagService(), service_token="tok")
    async with await get_client(app) as client:
        resp = await post_search(client, token="tok", json={"query": "三次握手", "topK": 3})
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 0
    assert body["data"]["results"][0]["nodeId"] == "node-1"
    assert body["data"]["results"][0]["chunks"][0]["text"] == "测试文本"
    assert body["data"]["embedding"]["provider"] == "local-deterministic-v1"


async def test_503_when_rag_not_configured():
    app = build_app(service_token="tok")  # 无 DATABASE_URL 且未注入 corpus → not_configured
    async with await get_client(app) as client:
        resp = await post_search(client, token="tok")
    assert resp.status_code == 503
    assert resp.json()["code"] == "not_configured"


async def test_validation_error_on_empty_query():
    app = build_app(rag_service=FakeRagService(), service_token="tok")
    async with await get_client(app) as client:
        resp = await post_search(client, token="tok", json={"query": ""})
    assert resp.status_code == 422

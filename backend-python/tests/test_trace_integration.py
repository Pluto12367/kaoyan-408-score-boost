from __future__ import annotations

import json

from httpx import ASGITransport, AsyncClient

from app.main import create_app
from app.rag.corpus_loader import RagChunk, RagCorpus
from app.rag.service import RagService
from tests.conftest import make_settings


async def test_trace_middleware_records_rag_span_tree_without_content(tmp_path):
    trace_path = tmp_path / "trace.jsonl"
    settings = make_settings(
        service_token="tok",
        trace_enabled=True,
        trace_log_path=str(trace_path),
    )
    corpus = RagCorpus(
        chunks=[RagChunk("c1", "TCP 三次握手", ("n1",), "knowledge_node")],
        node_titles={"n1": "传输层"},
    )
    app = create_app(settings, rag_service=RagService(settings, corpus=corpus))
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/api/v1/rag/search",
            json={"query": "secret-query", "topK": 3},
            headers={
                "Authorization": "Bearer tok",
                "X-Request-ID": "r-trace",
            },
        )
    assert response.status_code == 200
    text = trace_path.read_text(encoding="utf-8")
    rows = [json.loads(line) for line in text.splitlines() if line.strip()]
    names = {row["name"] for row in rows}
    assert "http.request" in names
    assert "rag.search" in names
    assert all(row["requestId"] == "r-trace" for row in rows)
    assert "secret-query" not in text

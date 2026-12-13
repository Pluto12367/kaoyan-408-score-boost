from __future__ import annotations

import json

from app.core.trace_replay import format_timeline, load_trace


def test_load_trace_filters_request_and_formats_tree(tmp_path):
    path = tmp_path / "trace.jsonl"
    rows = [
        {
            "spanId": "child",
            "parentSpanId": "root",
            "requestId": "r-1",
            "name": "rag.search",
            "kind": "rag",
            "durationMs": 5,
            "status": "ok",
            "errorKind": None,
            "attributes": {},
            "startedAt": 1002,
        },
        {
            "spanId": "root",
            "parentSpanId": None,
            "requestId": "r-1",
            "name": "http.request",
            "kind": "http",
            "durationMs": 10,
            "status": "ok",
            "errorKind": None,
            "attributes": {},
            "startedAt": 1000,
        },
        {
            "spanId": "other",
            "parentSpanId": None,
            "requestId": "r-2",
            "name": "other",
            "kind": "http",
            "durationMs": 1,
            "status": "ok",
            "errorKind": None,
            "attributes": {},
            "startedAt": 1000,
        },
    ]
    path.write_text("\n".join(json.dumps(row) for row in rows) + "\n", encoding="utf-8")
    loaded = load_trace(str(path), "r-1")
    assert [row["name"] for row in loaded] == ["http.request", "rag.search"]
    timeline = format_timeline(loaded)
    assert "http.request" in timeline
    assert "rag.search" in timeline
    assert "10ms" in timeline and "5ms" in timeline

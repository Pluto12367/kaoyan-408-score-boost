from __future__ import annotations

import asyncio
import json

import pytest

from app.core.tracing import (
    TraceCollector,
    reset_trace_collector,
    set_trace_collector,
    trace_span,
)


class MemorySink:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def write(self, row: dict) -> None:
        self.rows.append(json.loads(json.dumps(row, ensure_ascii=False)))


@pytest.fixture
def collector():
    sink = MemorySink()
    return TraceCollector(sink=sink), sink


async def test_nested_spans_keep_parentage_and_request_id(collector):
    trace, sink = collector
    token = set_trace_collector(trace)
    try:
        async with trace_span("http.request", request_id="r-1"):
            async with trace_span("llm.chat", model="deepseek-flash", attempt=1):
                pass
    finally:
        reset_trace_collector(token)

    assert len(sink.rows) == 2
    root = next(row for row in sink.rows if row["name"] == "http.request")
    child = next(row for row in sink.rows if row["name"] == "llm.chat")
    assert root["parentSpanId"] is None
    assert child["parentSpanId"] == root["spanId"]
    assert root["requestId"] == child["requestId"] == "r-1"
    assert child["attributes"]["model"] == "deepseek-flash"
    assert child["attributes"]["attempt"] == 1


async def test_trace_context_propagates_across_async_tasks(collector):
    trace, sink = collector
    token = set_trace_collector(trace)

    async def worker(name: str):
        async with trace_span(name):
            await asyncio.sleep(0)

    try:
        async with trace_span("root", request_id="r-2"):
            await asyncio.gather(worker("a"), worker("b"))
    finally:
        reset_trace_collector(token)

    assert len(sink.rows) == 3
    children = [row for row in sink.rows if row["name"] in {"a", "b"}]
    assert {row["parentSpanId"] for row in children} == {
        next(row["spanId"] for row in sink.rows if row["name"] == "root")
    }


async def test_span_records_error_and_redacts_sensitive_attributes(collector):
    trace, sink = collector
    token = set_trace_collector(trace)
    try:
        with pytest.raises(RuntimeError):
            async with trace_span(
                "llm.chat",
                request_id="r-3",
                model="m",
                prompt="secret prompt",
                answer="secret answer",
                api_key="sk-secret",
                user_id="u-1",
            ):
                raise RuntimeError("boom")
    finally:
        reset_trace_collector(token)

    row = sink.rows[0]
    assert row["status"] == "error"
    assert row["errorKind"] == "RuntimeError"
    assert row["attributes"] == {"model": "m"}

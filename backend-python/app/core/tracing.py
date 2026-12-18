"""轻量结构化 Trace：contextvars 传播 span，默认不记录内容与敏感字段。"""

from __future__ import annotations

import json
import sys
import threading
import time
import uuid
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.request_context import current_request_id


class TraceSink(Protocol):
    def write(self, row: dict) -> None: ...


@dataclass
class TraceCollector:
    sink: TraceSink

    def emit(self, row: dict) -> None:
        self.sink.write(row)


class JsonlTraceSink:
    def __init__(self, path: str | None = None) -> None:
        self._path = path
        if path:
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def write(self, row: dict) -> None:
        line = json.dumps(row, ensure_ascii=False, separators=(",", ":"))
        with self._lock:
            if self._path:
                with open(self._path, "a", encoding="utf-8") as handle:
                    handle.write(line + "\n")
            else:
                print(line, file=sys.stdout, flush=True)


_trace_collector_ctx: ContextVar[TraceCollector | None] = ContextVar(
    "trace_collector", default=None
)
_current_span_ctx: ContextVar[str | None] = ContextVar("current_span", default=None)
_current_request_id_ctx: ContextVar[str | None] = ContextVar(
    "trace_request_id", default=None
)

_ALLOWED_ATTRIBUTES = {
    "model",
    "provider",
    "tool",
    "node_ids",
    "attempt",
    "usage",
    "degraded",
    "fallback_reason",
    "error_kind",
    "source",
    "finish_reason",
    "top_k",
    "chunks",
}


def set_trace_collector(collector: TraceCollector | None):
    return _trace_collector_ctx.set(collector)


def reset_trace_collector(token) -> None:
    _trace_collector_ctx.reset(token)


def current_trace_collector() -> TraceCollector | None:
    return _trace_collector_ctx.get()


def _safe_attributes(attributes: dict) -> dict:
    return {key: value for key, value in attributes.items() if key in _ALLOWED_ATTRIBUTES}


@asynccontextmanager
async def trace_span(name: str, *, kind: str = "internal", **attributes):
    collector = current_trace_collector()
    if collector is None:
        yield None
        return

    parent_span_id = _current_span_ctx.get()
    request_id = _current_request_id_ctx.get() or attributes.pop("request_id", None)
    span_id = uuid.uuid4().hex
    started_at = int(time.time() * 1000)
    started = time.perf_counter()
    status = "ok"
    error_kind: str | None = None
    span_token = _current_span_ctx.set(span_id)
    request_token = _current_request_id_ctx.set(request_id)
    try:
        yield span_id
    except BaseException as exc:
        status = "error"
        error_kind = type(exc).__name__
        raise
    finally:
        duration_ms = int((time.perf_counter() - started) * 1000)
        _current_request_id_ctx.reset(request_token)
        _current_span_ctx.reset(span_token)
        collector.emit(
            {
                "spanId": span_id,
                "parentSpanId": parent_span_id,
                "requestId": request_id,
                "name": name,
                "kind": kind,
                "startedAt": started_at,
                "durationMs": duration_ms,
                "status": status,
                "errorKind": error_kind,
                "attributes": _safe_attributes(attributes),
            }
        )


class TraceMiddleware(BaseHTTPMiddleware):
    def __init__(
        self,
        app,
        *,
        enabled: bool = False,
        sink: TraceSink | None = None,
    ) -> None:
        super().__init__(app)
        self._enabled = enabled
        self._sink = sink or JsonlTraceSink()

    async def dispatch(self, request: Request, call_next) -> Response:
        if not self._enabled:
            return await call_next(request)
        collector = TraceCollector(sink=self._sink)
        token = set_trace_collector(collector)
        try:
            async with trace_span(
                "http.request",
                kind="http",
                request_id=current_request_id(),
            ):
                return await call_next(request)
        finally:
            reset_trace_collector(token)

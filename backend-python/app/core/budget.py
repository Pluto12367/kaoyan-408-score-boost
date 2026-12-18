"""HTTP 请求总预算：monotonic deadline + contextvars 透传。"""

from __future__ import annotations

import time
from contextvars import ContextVar
from dataclasses import dataclass

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.responses import error_response


@dataclass(frozen=True)
class RequestBudget:
    deadline_monotonic: float
    total_ms: int

    @classmethod
    def from_timeout_ms(cls, *, total_ms: int, max_ms: int | None = None) -> RequestBudget:
        if not isinstance(total_ms, int) or total_ms <= 0:
            raise ValueError("total_ms must be a positive integer")
        if max_ms is not None:
            if not isinstance(max_ms, int) or max_ms <= 0:
                raise ValueError("max_ms must be a positive integer")
            total_ms = min(total_ms, max_ms)
        return cls(deadline_monotonic=time.monotonic() + total_ms / 1000, total_ms=total_ms)

    def remaining_seconds(self) -> float:
        return max(0.0, self.deadline_monotonic - time.monotonic())

    def expired(self) -> bool:
        return self.remaining_seconds() <= 0

    def child_timeout(self, cap_seconds: float) -> float:
        if cap_seconds <= 0:
            raise ValueError("cap_seconds must be positive")
        return max(0.0, min(cap_seconds, self.remaining_seconds()))


_request_budget_ctx: ContextVar[RequestBudget | None] = ContextVar(
    "request_budget", default=None
)


def current_request_budget() -> RequestBudget | None:
    return _request_budget_ctx.get()


def set_request_budget(budget: RequestBudget | None):
    return _request_budget_ctx.set(budget)


def reset_request_budget(token) -> None:
    _request_budget_ctx.reset(token)


class RequestBudgetMiddleware(BaseHTTPMiddleware):
    def __init__(
        self,
        app,
        *,
        default_timeout_ms: int = 25_000,
        max_timeout_ms: int = 60_000,
    ) -> None:
        super().__init__(app)
        self._default_timeout_ms = default_timeout_ms
        self._max_timeout_ms = max_timeout_ms

    async def dispatch(self, request: Request, call_next) -> Response:
        raw = request.headers.get("x-timeout-ms")
        if raw is None:
            total_ms = self._default_timeout_ms
        else:
            try:
                total_ms = int(raw)
            except ValueError:
                return error_response(
                    400,
                    "X-Timeout-Ms must be a positive integer",
                    code="invalid_request_budget",
                )
            if total_ms <= 0:
                return error_response(
                    400,
                    "X-Timeout-Ms must be a positive integer",
                    code="invalid_request_budget",
                )
        budget = RequestBudget.from_timeout_ms(
            total_ms=total_ms, max_ms=self._max_timeout_ms
        )
        token = set_request_budget(budget)
        try:
            return await call_next(request)
        finally:
            reset_request_budget(token)

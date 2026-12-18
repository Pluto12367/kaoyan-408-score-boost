from __future__ import annotations

import time

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.core.budget import (
    RequestBudget,
    RequestBudgetMiddleware,
    current_request_budget,
)


def test_request_budget_clamps_and_reports_remaining_time():
    budget = RequestBudget.from_timeout_ms(total_ms=1_000, max_ms=2_000)
    assert budget.total_ms == 1_000
    assert 0 < budget.remaining_seconds() <= 1.0
    assert budget.child_timeout(5.0) <= 1.0
    time.sleep(0.01)
    assert budget.remaining_seconds() < 1.0


def test_request_budget_rejects_invalid_values():
    with pytest.raises(ValueError):
        RequestBudget.from_timeout_ms(total_ms=0)
    with pytest.raises(ValueError):
        RequestBudget.from_timeout_ms(total_ms=-1)
    assert RequestBudget.from_timeout_ms(total_ms=5_000, max_ms=2_000).total_ms == 2_000


async def test_budget_middleware_sets_context_and_rejects_invalid_header():
    app = FastAPI()
    app.add_middleware(RequestBudgetMiddleware, default_timeout_ms=1_000, max_timeout_ms=2_000)

    @app.get("/budget")
    async def budget_route():
        budget = current_request_budget()
        return {"totalMs": budget.total_ms, "remainingMs": int(budget.remaining_seconds() * 1000)}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        ok = await client.get("/budget", headers={"X-Timeout-Ms": "1500"})
        assert ok.status_code == 200
        assert ok.json()["totalMs"] == 1500
        assert 0 < ok.json()["remainingMs"] <= 1500

        default = await client.get("/budget")
        assert default.status_code == 200
        assert default.json()["totalMs"] == 1000

        invalid = await client.get("/budget", headers={"X-Timeout-Ms": "not-a-number"})
        assert invalid.status_code == 400
        assert invalid.json()["code"] == "invalid_request_budget"

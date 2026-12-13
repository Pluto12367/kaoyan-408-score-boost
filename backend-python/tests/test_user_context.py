from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

import pytest
from httpx import ASGITransport, AsyncClient

from app.agents.service import AgentResult
from tests.conftest import build_app


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def make_assertion(*, user_id: str, request_id: str, exp: int, secret: str = "tok") -> str:
    payload = b64url(
        json.dumps(
            {"sub": user_id, "requestId": request_id, "exp": exp},
            separators=(",", ":"),
        ).encode("utf-8")
    )
    signature = b64url(
        hmac.new(secret.encode("utf-8"), payload.encode("ascii"), hashlib.sha256).digest()
    )
    return f"{payload}.{signature}"


class CapturingAgent:
    def __init__(self) -> None:
        self.user_ids: list[str | None] = []

    async def run(self, message: str, user_id: str | None = None):
        self.user_ids.append(user_id)
        return AgentResult(
            mode="workflow",
            answer={"summary": "ok", "focusNodes": [], "suggestions": []},
            fallback_reason="test",
        )


async def get_client(app):
    return AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    )


async def post_agent(client, *, assertion=None, request_id="r-1", body=None):
    headers = {"Authorization": "Bearer tok", "X-Request-ID": request_id}
    if assertion is not None:
        headers["X-User-Assertion"] = assertion
    return await client.post(
        "/api/v1/agent/run",
        json=body or {"message": "帮我分析"},
        headers=headers,
    )


async def test_agent_requires_valid_user_assertion():
    agent = CapturingAgent()
    app = build_app(service_token="tok", agent_service=agent)
    now = int(time.time())
    assertion = make_assertion(user_id="u-1", request_id="r-1", exp=now + 60)
    async with await get_client(app) as client:
        response = await post_agent(
            client,
            assertion=assertion,
            body={"message": "帮我分析", "userId": "attacker"},
        )
    assert response.status_code == 200
    assert agent.user_ids == ["u-1"]


@pytest.mark.parametrize("kind", ["missing", "bad_signature", "expired", "request_mismatch"])
async def test_agent_rejects_invalid_user_assertion(kind: str):
    agent = CapturingAgent()
    app = build_app(service_token="tok", agent_service=agent)
    now = int(time.time())
    assertion = None
    request_id = "r-1"
    if kind == "bad_signature":
        assertion = make_assertion(
            user_id="u-1", request_id=request_id, exp=now + 60, secret="wrong"
        )
    elif kind == "expired":
        assertion = make_assertion(user_id="u-1", request_id=request_id, exp=now - 1)
    elif kind == "request_mismatch":
        assertion = make_assertion(user_id="u-1", request_id="other", exp=now + 60)
    async with await get_client(app) as client:
        response = await post_agent(client, assertion=assertion, request_id=request_id)
    assert response.status_code == 401
    assert agent.user_ids == []

"""Agent 安全护栏测试（TECH_DEBT TD-02）。

钉死两条安全语义：
1. 工具参数里的 ``userId`` 不得覆盖服务端认证透传的身份（防 Prompt Injection IDOR）；
2. LLM 降级路径必须复用认证 ``user_id``，修复旧实现固定传 None 被静默吞掉的死代码。
"""

from __future__ import annotations

from app.agents.service import AgentService
from app.agents.tools import TOOL_SCHEMAS
from app.ai.errors import ModelTimeoutError


class FailingProvider:
    name = "failing"

    async def chat(
        self,
        messages,
        *,
        temperature=None,
        max_tokens=None,
        tools=None,
        timeout_seconds=None,
        retry_policy=None,
    ):
        raise ModelTimeoutError("boom")


class _Hit:
    def __init__(self, title: str) -> None:
        self.title = title


class FakeRag:
    async def search(self, query: str, top_k: int = 5):
        class _Result:
            hits = [_Hit("传输层连接管理")]

        return _Result()


class FakeDatabase:
    engine = object()


def make_service(database=None) -> AgentService:
    return AgentService(
        provider=FailingProvider(),
        rag_service=FakeRag(),
        database=database,
    )


async def test_dispatch_ignores_llm_supplied_user_id(monkeypatch):
    captured: dict[str, str | None] = {}

    async def fake_get(engine, uid):
        captured["get"] = uid
        return {"ok": True}

    async def fake_list(engine, uid):
        captured["list"] = uid
        return {"ok": True}

    monkeypatch.setattr("app.agents.service.get_student_profile", fake_get)
    monkeypatch.setattr("app.agents.service.list_weak_nodes", fake_list)

    service = make_service()

    # LLM 试图用工具参数 userId 冒充他人 → 必须被忽略，只认 victim
    await service._dispatch("get_student_profile", '{"userId": "attacker"}', "victim")
    assert captured["get"] == "victim"

    await service._dispatch("list_weak_nodes", '{"userId": "attacker"}', "victim")
    assert captured["list"] == "victim"


async def test_workflow_fallback_reuses_authenticated_user_id(monkeypatch):
    captured: dict[str, str | None] = {}

    async def fake_list(engine, uid):
        captured["uid"] = uid
        return {"weakNodes": [{"nodeId": "n1", "name": "Cache 映射", "mastery": 0.1}]}

    monkeypatch.setattr("app.agents.service.list_weak_nodes", fake_list)

    service = make_service(database=FakeDatabase())
    result = await service.run("帮我分析", user_id="u-1")

    assert result.mode == "workflow"
    assert captured["uid"] == "u-1", "降级路径必须传认证 user_id（旧实现传 None 被吞）"
    assert "Cache 映射" in result.answer["focusNodes"]


async def test_workflow_fallback_without_user_degrades_gracefully(monkeypatch):
    called: dict[str, str | None] = {}

    async def fake_list(engine, uid):
        called["uid"] = uid
        raise ValueError("userId is required")

    monkeypatch.setattr("app.agents.service.list_weak_nodes", fake_list)

    service = make_service(database=FakeDatabase())
    result = await service.run("帮我分析")  # 未认证用户

    assert result.mode == "workflow"
    assert called["uid"] is None
    assert "传输层连接管理" in result.answer["focusNodes"], "RAG focus 仍应可用"
    assert result.answer["suggestions"]


def test_tool_schemas_do_not_expose_userid_parameter():
    by_name = {item["function"]["name"]: item["function"]["parameters"] for item in TOOL_SCHEMAS}
    for protected_tool in ("get_student_profile", "list_weak_nodes"):
        params = by_name[protected_tool]
        assert "userId" not in params.get("properties", {})
        assert "userId" not in params.get("required", [])

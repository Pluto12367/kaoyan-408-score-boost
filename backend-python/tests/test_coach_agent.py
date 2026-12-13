"""M4-P2 Coach / M4-P3 Agent 契约测试。

- Provider 层 tool_calls 解析用 httpx.MockTransport（真实外呼 UNVERIFIED，已有单独真实验证）。
- Agent/Coach 服务层用 ScriptedProvider（脚本化 ChatResult 序列），不发起网络请求。
"""

from __future__ import annotations

import json
import time

import httpx

from app.ai.base import ChatMessage, ChatResult, ToolCall
from app.ai.errors import ModelTimeoutError
from app.api.v1.rag import router as _rag_router  # noqa: F401 —— 确保路由可导入
from tests.conftest import build_app
from tests.test_ai_provider import OK_RESPONSE, make_provider
from tests.test_rag_endpoint import FakeHit, FakeSearchResult
from tests.test_user_context import make_assertion


class ScriptedProvider:
    """按队列返回预设 ChatResult，并记录每次调用入参。"""

    name = "scripted"

    def __init__(self, results: list[ChatResult], *, error: Exception | None = None):
        self._results = list(results)
        self._error = error
        self.calls: list[dict] = []

    async def chat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        tools: list[dict] | None = None,
        timeout_seconds: float | None = None,
        retry_policy=None,
    ) -> ChatResult:
        self.calls.append({"messages": list(messages), "tools": tools})
        if self._error is not None:
            self._results = []  # 持续失败
            raise self._error
        return self._results.pop(0)


class FakeRag:
    async def search(self, query: str, top_k: int = 5) -> FakeSearchResult:
        return FakeSearchResult(
            hits=[
                FakeHit(
                    node_id="node-net",
                    title="传输层连接管理",
                    score=0.9,
                )
            ],
            embedding={"provider": "local-deterministic-v1", "dimensions": 512},
            latency_ms=2,
        )


def tool_call(name: str = "search_knowledge", args: str = '{"query": "三次握手"}') -> ToolCall:
    return ToolCall(call_id="c1", name=name, arguments=args)


def final_result(content: str) -> ChatResult:
    return ChatResult(
        content=content,
        model="m",
        provider="scripted",
        finish_reason="stop",
        usage=None,
        cost_usd=None,
        latency_ms=1,
    )


def tool_call_result(content: str | None = None) -> ChatResult:
    return ChatResult(
        content=content or "",
        model="m",
        provider="scripted",
        finish_reason="tool_calls",
        usage=None,
        cost_usd=None,
        latency_ms=1,
        tool_calls=(tool_call(),),
    )


# ---------- provider tool-calling 解析（真实 DeepSeek 形状） ----------

async def test_deepseek_tool_calls_parsed_and_tools_sent():
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["payload"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": "c1",
                                    "type": "function",
                                    "function": {
                                        "name": "search_knowledge",
                                        "arguments": '{"query": "三次握手"}',
                                    },
                                }
                            ],
                        },
                        "finish_reason": "tool_calls",
                    }
                ],
                "usage": OK_RESPONSE["usage"],
                "model": "m",
            },
        )

    provider = make_provider(handler)
    result = await provider.chat(
        [ChatMessage(role="user", content="q")],
        tools=[{"type": "function", "function": {"name": "search_knowledge"}}],
    )
    assert result.tool_calls is not None
    assert result.tool_calls[0].name == "search_knowledge"
    assert result.tool_calls[0].arguments == '{"query": "三次握手"}'
    assert captured["payload"]["tools"][0]["function"]["name"] == "search_knowledge"
    assert captured["payload"]["tool_choice"] == "auto"


# ---------- Agent 服务层 ----------

async def test_agent_llm_tool_loop_and_final_answer():
    provider = ScriptedProvider(
        [
            tool_call_result(),
            final_result('{"summary": "S", "focusNodes": ["n"], "suggestions": ["a"]}'),
        ]
    )
    from app.agents.service import AgentService

    service = AgentService(provider=provider, rag_service=FakeRag(), max_steps=6)
    result = await service.run("帮我分析三次握手", user_id="u-1")
    assert result.mode == "llm"
    assert result.fallback_reason is None
    assert result.steps[0].tool == "search_knowledge" and result.steps[0].ok
    assert result.answer["summary"] == "S"
    # 工具结果回填：第二次 LLM 调用包含 role=tool 且 tool_call_id 对齐
    second = provider.calls[1]["messages"]
    assert any(m.role == "tool" and m.tool_call_id == "c1" for m in second)


async def test_agent_workflow_fallback_on_llm_error():
    provider = ScriptedProvider([], error=ModelTimeoutError("timed out"))
    from app.agents.service import AgentService

    service = AgentService(provider=provider, rag_service=FakeRag(), max_steps=6)
    result = await service.run("三次握手")
    assert result.mode == "workflow"
    assert result.fallback_reason and result.fallback_reason.startswith("llm_error")
    assert "传输层连接管理" in result.answer["focusNodes"]


async def test_agent_max_steps_reached_falls_back():
    provider = ScriptedProvider([tool_call_result(), tool_call_result(), tool_call_result()])
    from app.agents.service import AgentService

    service = AgentService(provider=provider, rag_service=FakeRag(), max_steps=2)
    result = await service.run("三次握手")
    assert result.mode == "workflow"
    assert result.fallback_reason == "max_steps_reached"


async def test_agent_unknown_tool_marked_failed_then_recovers():
    provider = ScriptedProvider(
        [
            ChatResult(
                content="",
                model="m",
                provider="scripted",
                finish_reason="tool_calls",
                usage=None,
                cost_usd=None,
                latency_ms=1,
                tool_calls=(tool_call(name="nonexistent_tool"),),
            ),
            final_result('{"summary": "ok"}'),
        ]
    )
    from app.agents.service import AgentService

    service = AgentService(provider=provider, rag_service=FakeRag(), max_steps=6)
    result = await service.run("分析", user_id="u-1")
    failed = [s for s in result.steps if not s.ok]
    assert failed and "unknown tool" in failed[0].error
    assert result.mode == "llm"


# ---------- Coach 服务层 ----------

async def test_coach_builds_guarded_prompt_with_rag_context():
    provider = ScriptedProvider([final_result("这道题考查滑动窗口。")])
    from app.coach.service import CoachService

    service = CoachService(provider=provider, rag_service=FakeRag())
    result = await service.explain(stem="TCP 滑动窗口的作用是？", answer="B", selected="C")
    assert "这道题考查滑动窗口。" in result.content
    assert result.citations[0]["nodeId"] == "node-net"
    prompt = provider.calls[0]["messages"][1].content
    assert "TCP 滑动窗口的作用是？" in prompt
    assert "传输层连接管理" in prompt  # RAG 上下文注入
    assert "学生选择：C" in prompt
    system = provider.calls[0]["messages"][0].content
    assert "不得声称修改" in system  # guardrail


# ---------- 端点 ----------

class FakeAgentService:
    async def run(self, message: str, user_id: str | None = None):
        from app.agents.service import AgentResult, AgentStep

        return AgentResult(
            mode="llm",
            steps=[AgentStep(1, "search_knowledge", True, 5, "[]")],
            answer={"summary": "ok", "focusNodes": [], "suggestions": []},
            fallback_reason=None,
        )


class FakeCoachService:
    async def explain(self, **kwargs):
        from app.coach.service import CoachResult

        return CoachResult(
            content="解释", citations=[{"nodeId": "n", "title": "t", "score": 0.9}],
            usage=None, latency_ms=3,
        )


async def get_client(test_app):
    from httpx import ASGITransport, AsyncClient

    return AsyncClient(
        transport=ASGITransport(app=test_app, raise_app_exceptions=False),
        base_url="http://test",
    )


async def test_agent_endpoint_503_when_not_configured():
    app = build_app()  # 无 AI 配置 → services None
    async with await get_client(app) as client:
        resp = await client.post(
            "/api/v1/agent/run",
            json={"message": "x"},
            headers={"Authorization": "Bearer tok"},
        )
    assert resp.status_code == 503


async def test_agent_endpoint_roundtrip():
    app = build_app(agent_service=FakeAgentService(), service_token="tok")
    request_id = "r-agent"
    assertion = make_assertion(
        user_id="u-1", request_id=request_id, exp=int(time.time()) + 60
    )
    async with await get_client(app) as client:
        resp = await client.post(
            "/api/v1/agent/run",
            json={"message": "分析"},
            headers={
                "Authorization": "Bearer tok",
                "X-Request-ID": request_id,
                "X-User-Assertion": assertion,
            },
        )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["mode"] == "llm"
    assert data["steps"][0]["tool"] == "search_knowledge"
    assert data["answer"]["summary"] == "ok"


async def test_agent_endpoint_rejects_wrong_token():
    app = build_app(agent_service=FakeAgentService(), service_token="tok")
    async with await get_client(app) as client:
        resp = await client.post(
            "/api/v1/agent/run",
            json={"message": "x"},
            headers={"Authorization": "Bearer bad"},
        )
    assert resp.status_code == 401


async def test_coach_endpoint_roundtrip():
    app = build_app(coach_service=FakeCoachService(), service_token="tok")
    async with await get_client(app) as client:
        resp = await client.post(
            "/api/v1/coach/explain",
            json={"stem": "题目", "answer": "A", "selectedAnswer": "B"},
            headers={"Authorization": "Bearer tok"},
        )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["content"] == "解释"
    assert data["source"] == "llm+rag"
    assert data["citations"][0]["nodeId"] == "n"


async def test_coach_endpoint_503_when_not_configured():
    app = build_app(service_token="tok")
    async with await get_client(app) as client:
        resp = await client.post(
            "/api/v1/coach/explain",
            json={"stem": "题目"},
            headers={"Authorization": "Bearer tok"},
        )
    assert resp.status_code == 503

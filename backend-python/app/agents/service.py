"""Agent 工作流：受控 function-calling 循环（第一迭代，镜像 NestJS study-agent 设计）。

- 工具白名单（只读 3 项，见 tools.py）；无写工具 —— 建议类输出经业务侧人工/规则确认。
- 步数上限（默认 6）+ 运行时限（默认 60s）+ 步骤审计日志（steps）。
- LLM 失败/步数耗尽 → 确定性 workflow 兜底（fallback_reason 显式标注，不静默）。
"""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass, field

from app.agents.tools import (
    TOOL_SCHEMAS,
    get_student_profile,
    list_weak_nodes,
    search_knowledge,
    truncate_result,
)
from app.ai.base import ChatMessage, ChatResult, ModelProvider
from app.ai.errors import ModelError
from app.ai.retry import RetryPolicy
from app.core.budget import RequestBudget
from app.core.tracing import trace_span

SYSTEM_PROMPT = (
    "你是408考研学习分析 Agent。职责：分析学习情况、解释知识点、给出学习建议。\n"
    "护栏：只能分析与建议；不得声称已修改计划、任务、掌握度或复习安排；"
    "不得编造工具结果；最终答案必须输出 JSON："
    '{"summary": "一句话总结", "focusNodes": ["知识点"], "suggestions": ["建议"]}'
)


@dataclass(frozen=True)
class AgentStep:
    step: int
    tool: str
    ok: bool
    duration_ms: int
    summary: str
    error: str | None = None


@dataclass(frozen=True)
class AgentResult:
    mode: str  # "llm" | "workflow"
    steps: list[AgentStep] = field(default_factory=list)
    answer: dict = field(default_factory=dict)
    fallback_reason: str | None = None


class AgentService:
    def __init__(
        self,
        *,
        provider: ModelProvider,
        rag_service,
        database=None,
        max_steps: int = 6,
        deadline_seconds: float = 60.0,
        fallback_reserve_seconds: float = 5.0,
        tool_timeout_seconds: float = 5.0,
    ) -> None:
        self._provider = provider
        self._rag = rag_service
        self._database = database
        self._max_steps = max_steps
        self._deadline = deadline_seconds
        self._fallback_reserve = fallback_reserve_seconds
        self._tool_timeout = tool_timeout_seconds

    async def run(
        self,
        message: str,
        user_id: str | None = None,
        budget: RequestBudget | None = None,
    ) -> AgentResult:
        budget = budget or RequestBudget.from_timeout_ms(
            total_ms=int(self._deadline * 1000)
        )
        llm_deadline = budget.deadline_monotonic - self._fallback_reserve
        steps: list[AgentStep] = []
        messages: list[ChatMessage] = [
            ChatMessage(role="system", content=SYSTEM_PROMPT),
            ChatMessage(role="user", content=message),
        ]
        fallback_reason = "max_steps_reached"
        agent_retry_policy = RetryPolicy(
            max_retries=0,
            base_backoff_seconds=0.0,
            max_backoff_seconds=0.0,
            total_deadline_monotonic=llm_deadline,
        )
        try:
            async with asyncio.timeout_at(llm_deadline):
                for step_no in range(1, self._max_steps + 1):
                    remaining = max(0.001, llm_deadline - time.monotonic())
                    result = await self._provider.chat(
                        messages,
                        tools=TOOL_SCHEMAS,
                        timeout_seconds=min(remaining, budget.remaining_seconds()),
                        retry_policy=agent_retry_policy,
                    )
                    if not result.tool_calls:
                        return self._finalize_llm(steps, result)
                    messages.append(
                        ChatMessage(
                            role="assistant",
                            content=result.content,
                            tool_calls=result.tool_calls,
                        )
                    )
                    for tc in result.tool_calls:
                        started = time.perf_counter()
                        try:
                            async with asyncio.timeout(
                                budget.child_timeout(self._tool_timeout)
                            ):
                                async with trace_span(
                                    f"tool.{tc.name}", kind="tool", tool=tc.name
                                ):
                                    payload = await self._dispatch(
                                        tc.name, tc.arguments, user_id
                                    )
                            duration = int((time.perf_counter() - started) * 1000)
                            steps.append(
                                AgentStep(
                                    step_no,
                                    tc.name,
                                    True,
                                    duration,
                                    truncate_result(payload, 120),
                                )
                            )
                            messages.append(
                                ChatMessage(
                                    role="tool",
                                    content=truncate_result(payload),
                                    tool_call_id=tc.call_id,
                                )
                            )
                        except TimeoutError:
                            duration = int((time.perf_counter() - started) * 1000)
                            error = "tool_timeout"
                            steps.append(
                                AgentStep(
                                    step_no,
                                    tc.name,
                                    False,
                                    duration,
                                    "tool failed",
                                    error,
                                )
                            )
                            messages.append(
                                ChatMessage(
                                    role="tool",
                                    content=json.dumps(
                                        {"error": error}, ensure_ascii=False
                                    ),
                                    tool_call_id=tc.call_id,
                                )
                            )
                        except Exception as exc:  # noqa: BLE001 —— 工具失败回填错误继续循环
                            duration = int((time.perf_counter() - started) * 1000)
                            error = f"{type(exc).__name__}: {exc}"
                            steps.append(
                                AgentStep(
                                    step_no,
                                    tc.name,
                                    False,
                                    duration,
                                    "tool failed",
                                    error,
                                )
                            )
                            messages.append(
                                ChatMessage(
                                    role="tool",
                                    content=json.dumps(
                                        {"error": error}, ensure_ascii=False
                                    ),
                                    tool_call_id=tc.call_id,
                                )
                            )
        except TimeoutError:
            fallback_reason = "deadline_reached"
        except ModelError as exc:
            fallback_reason = f"llm_error:{exc.kind}"

        return await self._workflow_fallback(
            message,
            steps,
            fallback_reason,
            user_id,
            fallback_timeout_seconds=budget.child_timeout(self._fallback_reserve),
        )

    async def _dispatch(self, name: str, arguments: str, user_id: str | None) -> dict:
        if name == "search_knowledge":
            return await search_knowledge(self._rag, json.loads(arguments or "{}"))
        if name in ("get_student_profile", "list_weak_nodes"):
            # 安全：忽略工具参数中的 userId，只使用服务端认证透传的身份。
            # 旧实现 args.get("userId") or user_id 允许 LLM 经 Prompt Injection
            # 横向读取他人数据（IDOR，TECH_DEBT TD-02）。
            engine = self._database.engine if self._database else None
            if name == "get_student_profile":
                return await get_student_profile(engine, user_id)
            return await list_weak_nodes(engine, user_id)
        raise ValueError(f"unknown tool: {name}")

    def _finalize_llm(self, steps: list[AgentStep], result: ChatResult) -> AgentResult:
        try:
            answer = json.loads(result.content)
            summary = str(answer.get("summary") or "")
            focus = [str(x) for x in (answer.get("focusNodes") or [])][:5]
            suggestions = [str(x) for x in (answer.get("suggestions") or [])][:5]
        except (ValueError, AttributeError):
            # 模型输出非 JSON：内容降级为 summary（不丢弃，不伪造结构）
            summary = result.content
            focus, suggestions = [], []
        return AgentResult(
            mode="llm",
            steps=steps,
            answer={"summary": summary, "focusNodes": focus, "suggestions": suggestions},
            fallback_reason=None,
        )

    async def _workflow_fallback(
        self,
        message: str,
        steps: list[AgentStep],
        reason: str,
        user_id: str | None,
        *,
        fallback_timeout_seconds: float | None = None,
    ) -> AgentResult:
        try:
            if fallback_timeout_seconds is not None:
                async with asyncio.timeout(fallback_timeout_seconds):
                    async with trace_span(
                        "agent.fallback",
                        kind="workflow",
                        fallback_reason=reason,
                    ):
                        return await self._build_workflow(message, steps, reason, user_id)
            async with trace_span(
                "agent.fallback",
                kind="workflow",
                fallback_reason=reason,
            ):
                return await self._build_workflow(message, steps, reason, user_id)
        except TimeoutError:
            return AgentResult(
                mode="workflow",
                steps=steps,
                answer={
                    "summary": "（降级超时）系统未能在预算内生成学习建议。",
                    "focusNodes": [],
                    "suggestions": ["请稍后重试，或先完成已安排的学习任务"],
                },
                fallback_reason="fallback_timeout",
            )

    async def _build_workflow(
        self,
        message: str,
        steps: list[AgentStep],
        reason: str,
        user_id: str | None,
    ) -> AgentResult:
        focus: list[str] = []
        suggestions: list[str] = []
        try:
            rag = await self._rag.search(message, top_k=3)
            focus = [hit.title for hit in rag.hits]
        except Exception:  # noqa: BLE001 —— 兜底路径永不抛
            pass
        if self._database is not None and self._database.engine is not None:
            try:
                # 旧实现固定传 None，必抛 ValueError 后被静默吞掉（降级死代码）。
                weak = await list_weak_nodes(self._database.engine, user_id)
                focus.extend(w["name"] or w["nodeId"] for w in weak["weakNodes"])
            except Exception:  # noqa: BLE001 —— 无 user_id / DB 失败时优雅降级
                pass
        if not suggestions:
            suggestions = ["先完成上述薄弱知识点的章节练习，再重做相关错题"]
        return AgentResult(
            mode="workflow",
            steps=steps,
            answer={
                "summary": "（LLM 不可用，确定性工作流）基于检索与掌握度弱项生成的建议。",
                "focusNodes": focus[:5],
                "suggestions": suggestions,
            },
            fallback_reason=reason,
        )

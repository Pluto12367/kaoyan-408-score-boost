# 10 P3 续收益评估：SSE 流式与 LangGraph（2026-11-10）

> 任务要求：先写收益评估再决定是否引入，不堆依赖。
> 结论先行：**两者本迭代均不引入**（DEFERRED / NOT INTRODUCED），理由如下；
> 这是 Agent 在任务授权内的技术决策，Owner 可推翻（推翻后按 06 文档契约流程补设计）。

## 1. SSE 流式

### 收益（真实但当前无兑现路径）

- 首字延迟体验：Coach/Agent 长回答（实测 coach 327 tokens / 2.8s）流式可将感知延迟从
  "整段返回"降到"首 token 到达"。
- 面试叙事价值。

### 成本与阻塞

1. **无消费者**（决定性）：05 文档 §1 冻结——前端阶段 6 之前不直连 Python；
   NestJS→Python 调用层属 M6（另立任务 + Owner 批准），且 NestJS 侧
   `deepseek-client.ts` 现状为**非流式** JSON 调用。现在实现 SSE = 零真实调用方的死代码。
2. 契约分叉：06 文档统一信封 `{code,message,data,requestId}` 为单响应 JSON；
   SSE 需要新 media type、新错误语义（流中断）、requestId/X-Request-ID 的透传设计，
   属破坏性契约扩展（06 §6：文档先行 + Owner 知情）。
3. 测试成本：httpx ASGI 流式断言、中断/超时路径、guardrail 中途拦截语义需重新设计。

### 决策

**DEFERRED 到 M6**：与 NestJS→Python 集成任务同设计（透传流式 + 降级路径一起定），
避免返工。若 Owner 需要近期 demo，可另批一个最小分支
（`/api/v1/ai/chat/completions` 增加 `stream=true` 的独立端点，不动既有契约）。

## 2. LangGraph

### 收益（当前无对应需求）

- 状态机 / checkpoint / 多轮记忆 / human-in-the-loop / 时间旅行调试。

### 成本与风险

1. **依赖树重**：langgraph 拉 langchain-core 等传递依赖（约 10+ 包），违反本任务
   "无明确需求不堆砌依赖"原则（05 §3 已将 LangGraph 列为"按需后置"）。
2. **当前 Agent 形态不匹配**：`/api/v1/agent/run` 为单请求 function-calling 循环
   （3 只读工具 + 步数/时限护栏 + 审计日志），无跨请求持久状态；
   07 文档允许的 Redis 状态（TTL ≤24h、可丢失重跑）至今无真实用途。
   LangGraph 的核心价值（checkpoint 持久化、图编排）在此形态下无用武之地。
3. **Python 3.14 兼容风险**：本仓 venv 为 Python 3.14，LangGraph 轮子兼容性未验证，
   引入即新增回归面（asyncpg 轮子风险已在账本登记过同类问题）。
4. 可解释性优势：裸循环的每一步（工具调用/回填/披露）在审计日志中显式可见，
   交接文档 §7.5 已实证 RULE-06 纪律可经 prompt 传导到模型输出。

### 决策

**NOT INTRODUCED**。触发重评条件（满足其一时再评估，属 Owner 决策）：
- 出现真实的跨请求多轮会话记忆需求（会话恢复/审计回放）；
- Agent 工具数或编排复杂度显著增长（>6 工具或出现条件分支图）。

## 3. 门禁结论（RULE-15）

| 项 | 结果 |
|---|---|
| SSE 流式 | **DEFERRED**（收益评估完成，实现 SKIPPED：无消费者，推迟至 M6 同设计） |
| LangGraph | **NOT INTRODUCED**（评估完成，不引入；零依赖变更） |
| 依赖树影响 | **PASS**（requirements.txt / pyproject.toml 本迭代零改动） |
| 回归 | pytest 191 passed / ruff 0 错误（见 09 文档 §4） |

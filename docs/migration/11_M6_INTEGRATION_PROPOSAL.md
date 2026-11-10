# 11 M6 服务间集成设计提案（NestJS → Python，待 Owner 批准）

> 状态：**DESIGN PROPOSAL — 未实施**。本文不改动任何 NestJS 代码；
> 实施需 Owner 批准并另立任务（03 文档映射表 #10 / 05 文档 §5）。
> 所有现有行为引用均经 path:line 实证（2026-11-10 审计）。

## 1. 目标与非目标

**目标**：NestJS 通过受控 HTTP 调用 Python AI 服务（模型代理 / RAG / Coach），
获得独立扩缩容、检索评测与成本核算能力；降级路径显式可观测。

**非目标**：
- 不迁移 StudyAgent 写路径（`createStudyTask` 写方永远在 NestJS，07 文档铁律）；
- 不让前端直连 Python（05 §1）；
- 不引入第二套 Mastery SoT（Python mastery 仅 Shadow，09 文档）；
- 不在本提案内强制切换流量——默认零行为变更（见 §4 功能开关）。

## 2. 现状事实（审计依据）

| 事实 | 证据 |
|---|---|
| NestJS AI 客户端用 `globalThis.fetch` 直连 DeepSeek，env 含 `AI_BASE_URL/AI_MODEL/AI_TIMEOUT_MS/AI_MAX_TOKENS` | `apps/api/src/study/deepseek-client.ts:68-89` |
| 429 重试 + 错误分类（timeout/network/http）已存在，但**无成本统计、无 RAG、无独立扩缩容** | `deepseek-client.ts:91-163` |
| Agent LLM 开关：`AI_API_KEY` 缺失 → `createAgentLlmFromEnv()` 返回 null → 确定性 workflow（非静默 mock） | `apps/api/src/agent/agent-llm.ts:67-70`；`agent.module.ts:68-76` |
| env 可选声明惯例在 startup-validation（AI_API_KEY 缺失 → 显式 warning，不阻断启动） | `apps/api/src/operations/startup-validation.ts:17-20, 51-61` |
| Agent 写路径受控：仅 `execute: true` 时落库 | `apps/api/src/agent/study-planner.service.ts:107-123` |
| Python 侧 SERVICE_TOKEN 门禁已实现（未配置 503 / 错误 401） | `backend-python/app/api/v1/deps.py:12-20` |
| 前端 AI 消费为普通异步请求（`requestTutorReply`），**全仓无 SSE/EventSource 代码** | `apps/web/src/App.tsx:1004-1021` |

## 3. 架构：NestJS 侧新增 `ai-bridge` 模块（实施时的任务范围）

```
前端 ──▶ NestJS（现有端点，契约零变更）
           ├─ AI_BACKEND=local   → DeepSeekClient 直连（现状，默认）
           └─ AI_BACKEND=python  → AiBridgeService ──HTTP──▶ Python FastAPI
                                     （Bearer SERVICE_TOKEN，超时≤AI_TIMEOUT_SECONDS）
```

- `AiBridgeService`：沿用 `globalThis.fetch` 惯例（与 deepseek-client 一致，不引入 axios）；
  每请求注入 `X-Request-ID`（透传上游 requestId 形成调用链）。
- 重试策略（06 §4 已立规则）：仅幂等端点（rag/search）≤2 次指数退避；
  chat/coach 不自动重试（避免重复计费与重复生成）。
- 幂等：AI 端点请求体携带 `idempotencyKey`（06 §4，与 AnswerReceipt 风格一致）。

## 4. 功能开关与灰度（Owner Gate 项）

- 新增 env：`AI_BACKEND=local|python`（**默认 local，零行为变更**）+ `PYTHON_AI_BASE_URL` + `SERVICE_TOKEN`。
- `AI_BACKEND=python` 属生产行为变更 → 切换前必须 Owner 批准 + 预发验证（RULE-13/14）。
- `PYTHON_AI_BASE_URL` 未配置而开关为 python → 启动校验报错（沿用 startup-validation 惯例）。

## 5. 降级路径（显式，不静默）

| Python 侧响应 | NestJS 行为 |
|---|---|
| 超时 / 连接拒绝 | 回退本地 DeepSeek 直连路径（`deepseek-client.ts`），响应标注 `source: "local-fallback"` + `degraded: true`，前端可见降级提示 |
| 503 not_configured（Python 未配 key/token） | 同上回退，并记 warning 日志（**禁止血流回退**，按 AGENTS §4 显式展示） |
| 502 model_error（上游模型失败） | 不重试，回退模板路径（与现有 AI_API_KEY 缺失路径同一条），标注来源 |
| 401 invalid_service_token | **不回退**（配置错误必须暴露）：启动时预检 + 运行时报错，防止带着错 token 静默降级 |
| 422 校验失败 | 调用方 bug：抛出并告警，不回退 |

降级事件计入 NestJS 侧 metrics（复用 ai-metrics 模式），可观测回退率。

## 6. SSE 透传设计（06 §4 补充契约，实施前定稿）

- 前提事实：前端当前**无任何流式消费代码**（App.tsx 全异步）→ SSE 的首个消费者
  就是本模块透传链，必须与降级路径同设计（10 文档 §1 决策）。
- Python 侧新增 `POST /api/v1/ai/chat/completions/stream`（**新端点，不动既有契约**，
  06 §6 文档先行）：`text/event-stream`，事件序列
  `meta`（requestId/model）→ `delta`（content 增量）→ `done`（usage/costUsd）或 `error`。
- NestJS 透传：同一 MIME 透传 + 每事件校验信封；流中断 → 发 `error` 事件并降级为
  非流式补齐（或直接终止并提示，二选一在实施时定稿）。
- Coach 流式后置（guardrail 中途拦截语义更复杂，一期只做模型代理流式）。

## 7. 认证与 Key 管理

- `AI_API_KEY`（DeepSeek）**只存在于 Python**；local 模式下仍按现状留在 NestJS——
  切换 python 模式后可从 NestJS 环境移除（Owner 操作）。
- `SERVICE_TOKEN`：共享密钥，双方从环境变量注入；不落前端、不落日志（Python 侧已有测试钉死，NestJS 侧实施时同标准）。

## 8. 数据所有权不变式（实施中不可破坏）

1. Python 对 PostgreSQL 只读；Prisma 唯一 Schema 管理者（07 铁律，无 Alembic）。
2. `UserKnowledgeMastery` 唯一写方 = NestJS `ScoreCenterService`（OCC version）。
3. Agent 工具白名单：Python 侧仅 3 只读工具；`createStudyTask` 写路径留在 NestJS
   （`study-planner.service.ts:107-123` 受控语义原样保留）。
4. 量级纪律：透传的 `usage`=OBSERVED、`costUsd`=DERIVED（双侧单价齐备才非 null）。

## 9. 测试计划（实施任务的门禁，RULE-03）

必须包含真实 HTTP + 真实 PostgreSQL 的 E2E，且至少含以下**拒绝/降级路径断言**：

1. SERVICE_TOKEN 错误 → 401，且 NestJS 不静默回退；
2. Python 进程 kill → 超时/连接拒绝 → 回退成功且响应带 `degraded: true`；
3. `idempotencyKey` 重复提交 → 不重复调用模型；
4. 现有 `npm test` 全绿 + `test:integration:postgres`（除账本预存失败外零新增回归）；
5. Python 侧契约测试同步扩展（新 stream 端点）。

## 10. 分阶段落地与回滚

| 阶段 | 内容 | 回滚 |
|---|---|---|
| M6-a | ai-bridge 模块 + 开关（默认 local）+ E2E | 删除模块即回滚，零行为影响 |
| M6-b | 预发切 `AI_BACKEND=python`（Owner 批准） | 改回 env 即回滚 |
| M6-c | SSE 透传（新端点 + 前端消费另立前端任务） | 前端不接即无影响 |
| M6-d | 生产切换 + 观测回退率（Owner 执行，RULE-13） | env 一键回 local |

## 11. Owner 审批清单（STOP 项，逐项勾选后才能开工）

- [ ] 批准新建 NestJS `ai-bridge` 模块（本提案 §3 范围）
- [ ] 批准新增 env：`AI_BACKEND` / `PYTHON_AI_BASE_URL` / `SERVICE_TOKEN`
- [ ] 批准 Python 侧新增 stream 端点（06 契约扩展，文档先行）
- [ ] 预发/生产切换时间点（RULE-13，Owner 执行）
- [ ] （可选）SSE 一期范围是否含 coach 流式

# 06 API 契约（Python AI 服务）

> 状态：Design Gate 产物。已实现端点以代码为准（`backend-python/app/api/v1/`）；
> 规划端点明确标注"规划"，未实现前不得被任何调用方依赖。

## 1. 已实现端点（阶段 3，代码即契约）

### GET /health（liveness 探针）

- 用途：容器/负载均衡存活探测。**不探测依赖**。
- 响应：`200 {"status": "ok"}`（裸 JSON，刻意不走信封）。

### GET /api/v1/health（readiness / 依赖探测）

- 统一信封。`data.status`：`ok`（所有**已配置**依赖 up，或全部未配置）/
  `degraded`（任一已配置依赖 down → HTTP 503）。
- `data.dependencies.<name>`：`{status: up|down|unconfigured, latencyMs, error}`。
- **语义规则**：未配置 ≠ down ≠ up（RULE-06：缺失就是缺失，不伪造为 0/正常）。

### GET /api/v1/info

- `data.service`：`{service, environment, version, pythonVersion}`。
- `data.features`：布尔型 `{databaseConfigured, redisConfigured, aiConfigured, serviceAuthConfigured}`。
- **永不**暴露连接串 / 密钥（有测试钉死）。

## 2. 统一响应信封（全部 /api/v1/* 端点）

```json
{ "code": 0, "message": "ok", "data": {}, "requestId": "hex32" }
```

- 字段 camelCase，与 NestJS TS 命名习惯对齐。
- 失败：`code` 非 0（HTTP 层错误 = HTTP 状态码数字；业务错误码后续注册于此）、
  `message` 为可展示信息、可选 `details`、`data: null`。
- 未知路由 → 404 信封；校验失败 → 422 信封（`details.errors`）；
  未处理异常 → 500 信封且**不泄漏内部细节**（有测试钉死）。
- 每个响应带 `X-Request-ID`（透传上游或生成 uuid4），日志自动携带。

## 3. 端点清单

### 3.1 已实现（阶段 3 + 4-P0）

| 端点 | 认证 | 说明 |
|---|---|---|
| GET /health | 无 | liveness |
| GET /api/v1/health | 无 | readiness（依赖三态） |
| GET /api/v1/info | 无 | 版本 + 布尔 flags |
| POST /api/v1/ai/chat/completions | Bearer SERVICE_TOKEN | 模型代理（P0） |
| POST /api/v1/rag/search | Bearer SERVICE_TOKEN | 混合检索（P1 第一迭代） |
| POST /api/v1/coach/explain | Bearer SERVICE_TOKEN | 错题解释（P2） |
| POST /api/v1/agent/run | Bearer SERVICE_TOKEN | 工作流（P3 第一迭代） |

**POST /api/v1/ai/chat/completions 契约**（实现：`backend-python/app/api/v1/ai.py`）：

- 请求：`{messages: [{role: system|user|assistant, content}](≥1), temperature?(0-2), maxTokens?(≥1)}`。
- 成功 `data`：`{content, provider, model, finishReason, usage: {promptTokens, completionTokens, totalTokens}|null, costUsd: number|null, latencyMs}`。
- 语义：`usage` 为 OBSERVED（上游缺失=null）；`costUsd` 仅双侧单价配置时为 DERIVED，否则 null（不伪造 0）。
- 失败：`SERVICE_TOKEN` 未配置 → 503 `not_configured`；token 错误 → 401 `invalid_service_token`；
  AI 未配置 → 503 `not_configured`；上游模型错误 → 502 `model_error`（details.kind: timeout/network/
  rate_limited/http/auth/invalid_response）；校验失败 → 422。
- 重试策略（provider 内部）：指数退避+抖动，仅 timeout/network/429/5xx，429 遵循 Retry-After。

### 3.2 已实现（续）：POST /api/v1/rag/search（P1 第一迭代）

- 请求：`{query: string(≥1), topK?: int(1-20，默认 5)}`。
- 成功 `data`：`{results: [{nodeId, title, score, chunks: [{source, text, score}]}], embedding: {provider, dimensions}, latencyMs}`。
- 检索：向量（cosine，local-deterministic-v1 与 NestJS 逐位 parity）+ BM25 归一融合（0.7/0.3），
  候选 = topK×4，按节点聚合（chunk 取最高分），每 hit 附 ≤2 条引用 chunk。
- 语料：只读 `KnowledgeNode`(isActive)/`Question`(isCurrent, ≤2000 带解析)/`QuestionKnowledgeNodeTag`，
  进程内索引 TTL 重建（`RAG_INDEX_TTL_SECONDS` 默认 3600）。未配置 DATABASE_URL → 503。

### 3.3 规划（实现前不得依赖）

| 端点 | 阶段 | 说明 |
|---|---|---|
| POST /api/v1/rag/search | M4-P1 | 混合检索 + 引用来源 + 评测指标 |
| POST /api/v1/coach/explain | M4-P2 | 错题解释/学习建议（RAG 增强） |
| POST /api/v1/agent/run | M4-P3 | 受控工具工作流 + 审计日志 |
| GET /api/v1/mastery/shadow-compare | M5 | 算法对照（Shadow，只读比较报告） |

## 4. 服务间认证（阶段 6 规划，先立规则）

> **M6-a 实施记录（2026-11-10）**：NestJS 侧 `apps/api/src/ai-bridge/` 已实现本节规则的
> 调用方一侧——`AI_BACKEND=local|python` 开关（默认 local 零行为变更）、
> `PYTHON_AI_BASE_URL`/`SERVICE_TOKEN` env（startup-validation 校验，python 模式缺失即
> 启动报错）、Bearer 认证、X-Request-ID 透传、超时 ≤ AI_TIMEOUT_MS、重试仅 rag/search
> ≤2 次退避、`idempotencyKey` 随请求体发送、降级矩阵（401/422 不回退；502→模板路径；
> timeout/network/503→本地回退 `degraded:true`）。**服务端 idempotencyKey 重放去重尚未
> 实现**（本节规则的 server 侧），属后续 Python 侧行为变更。消费点迁移与流量切换=M6-b
> （Owner 批准）。

- NestJS → Python：`Authorization: Bearer <SERVICE_TOKEN>`（共享密钥，双方从环境变量注入）。
- 未配置 `SERVICE_TOKEN` 时，Python 的**业务**端点返回 503 `not_configured`（显式失败，不静默放行）；
  健康检查类端点（/health、/api/v1/health、/api/v1/info）不需要认证（运维可达性优先）。
- 超时/重试：调用方（NestJS）侧 httpx/axios 超时 ≤ AI_TIMEOUT_SECONDS；重试仅幂等端点，指数退避 ≤2 次。
- 防重复提交：AI 端点请求体携带 `idempotencyKey`（与现有 AnswerReceipt 幂等风格一致）。
- 降级：Python 不可达时 NestJS 走既有模板回退路径（与 AI_API_KEY 未配置时同一路径），并向用户显式标注来源降级，不静默。

## 5. 模型 Key 安全

- `AI_API_KEY` 只存在于 Python 服务环境变量；前端与 NestJS 均不持有。
- 前端永远不直接调用模型厂商 API。

## 6. 兼容性承诺（AGENTS §5）

- 本文档所列已实现契约受 pytest 契约测试钉死（`backend-python/tests/`）。
- 破坏性契约变更 = 文档先行 + Owner 知情；不得静默改字段。

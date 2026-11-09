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

## 3. 规划端点（阶段 4-6，实现前不得依赖）

| 端点 | 阶段 | 说明 |
|---|---|---|
| POST /api/v1/ai/chat/completions（内部代理） | M4-P0 | 统一模型客户端：超时/重试/用量日志 |
| POST /api/v1/rag/search | M4-P1 | 混合检索 + 引用来源 |
| POST /api/v1/coach/explain | M4-P2 | 错题解释/学习建议（RAG 增强） |
| POST /api/v1/agent/run | M4-P3 | 受控工具工作流 + 审计日志 |
| GET /api/v1/mastery/shadow-compare | M5 | 算法对照（Shadow，只读比较报告） |

## 4. 服务间认证（阶段 6 规划，先立规则）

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

# Python AI 服务可靠性设计：五个真实问题

> 状态：**IMPLEMENTED / AWAITING OWNER REVIEW**（2026-12-13 实施提交，未部署）  
> 日期：2026-12-08（设计）／2026-12-13（实施）  
> 任务分类：`CODE-BEHAVIOR`  
> 分支：`feature/python-ai-service`  
> 设计基线 HEAD：`a646b975`；实施基线 HEAD：`4c3b5ac1`（设计 §1.2 的 STOP 条件已按方案 A 解决：在途批次先提交）

## 0. 设计边界

### 0.1 目标

修复五个当前代码中真实存在的可靠性、安全性与评测问题：

1. Agent 总时限只在循环顶部检查，无法取消单次耗时调用。
2. `/agent/run` 的 `userId` 来自请求体，服务间认证不等于终端用户认证。
3. 模型客户端解析了 `Retry-After` 却不使用，重试没有总预算。
4. RAG 评测集与索引重叠，得到的是自检索上界。
5. Agent / RAG / 模型调用缺少可回放的结构化 Trace。

### 0.2 非目标

- 不重写 NestJS 业务后端。
- 不引入 LangGraph、LlamaIndex、OpenTelemetry Collector 或向量数据库。
- 不修改 Prisma Schema，不新增数据库表，不新增第二套 SoT。
- 不改变 Score / Mastery / Evidence 语义。
- 不部署生产，不执行 Git 写操作。
- 不把工程可靠性提升表述为 Verified Score Gain。

### 0.3 产品问题回答

这五个改动**不直接移动任何已验证的提分杠杆**，因为 Gate V9 不存在，PRIMARY 校准样本为 0。它们移动的是提分系统的工程前置条件：

- 减少 AI 请求超时、悬挂和不可解释降级；
- 收紧用户身份边界，降低越权风险；
- 让检索效果可被可信评测；
- 让失败可定位、可回放、可回归。

可测指标：超时率、fallback 率、错误分类分布、Trace 覆盖率、身份拒绝测试、holdout hit@k / MRR / 引用精度。不得把这些指标称为分数提升。

## 1. Preflight 与在途冲突

### 1.1 当前工作区

- 20 个已修改未提交文件，分三批：
  - AI_BRIDGE 打通 Agent tool-calling；
  - Python 工具 schema 与 tool-calling 契约；
  - Auth Fail-Closed（TD-08）。
- 未跟踪文件：
  - `apps/api/src/auth/auth-environment.ts`
  - `test/auth-fail-closed-security.test.js`
  - 简历与面试材料
  - `.qoder-credits/`

### 1.2 本设计涉及的文件与在途文件重叠

| 文件 | 当前状态 | 影响 |
|---|---|---|
| `apps/api/src/ai-bridge/ai-bridge-client.ts` | 在途修改 | 需要增加预算头与重试预算 |
| `apps/api/src/ai-bridge/ai-bridge.service.ts` | 在途修改 | 需要透传预算与用户断言 |
| `apps/api/src/agent/agent-llm.ts` | 在途修改 | Agent 调用需要传预算/身份 |
| `backend-python/app/api/v1/ai.py` | 在途修改 | 模型端点需要接预算上下文 |
| `backend-python/app/schemas/ai.py` | 在途修改 | 需要保持 tool-calling 契约兼容 |
| `backend-python/app/agents/tools.py` | 在途修改 | 身份设计与 schema 加固相邻 |
| `backend-python/tests/test_agent_security.py` | 在途修改 | 需要追加身份断言测试 |
| `backend-python/tests/test_ai_endpoint.py` | 在途修改 | 需要追加预算/重试契约测试 |
| `test/study-agent-workflow.test.js` | 在途修改 | 需要追加桥接预算测试 |

**STOP CONDITION（实施前必须解决）**

```text
STOP CONDITION
Evidence: 本设计需要修改的多个文件属于尚未提交的 M6-b / TD-08 在途批次。
Risk: 直接编辑会混合两个工作流，可能覆盖其他 Agent/Owner 的改动，违反 RULE-12。
Decision Required: Owner 选择：
  A. 先提交在途批次，再在本设计上实施；
  B. 明确授权在在途改动之上分层实施，并保留原批次边界；
  C. 先实施不冲突的 Python-only 子集（Trace、holdout eval、deadline/retry 内部模块），TS 桥接与身份契约等在途批次收尾后再做。
```

## 2. Read-only Audit 证据

| 问题 | 当前事实 | 证据 |
|---|---|---|
| Agent deadline | `run()` 只在每轮循环顶部比较 `time.monotonic()`；单次 `provider.chat` 与工具调用没有 deadline | `backend-python/app/agents/service.py:66-79`、`:89-121` |
| 用户身份 | 请求体含 `user_id`，端点直接传给 `AgentService.run`；SERVICE_TOKEN 只验证调用方 | `backend-python/app/api/v1/agents.py:17-27`、`app/api/v1/deps.py:12-21` |
| Retry-After | 429 解析数字写入 `retry_after_seconds`，但退避公式不读取；HTTP-date 不支持 | `backend-python/app/ai/deepseek.py:91-112` |
| 重试预算 | 每次 HTTP post 使用固定 30s；最坏可超过 Agent 60s 与 TS 25s | `app/ai/deepseek.py:49-51`、`:91-99`、`apps/api/src/ai-bridge/ai-bridge-client.ts:91`、`:163` |
| RAG 评测 | 金标准题本身在 corpus 中，报告主动标注 self-retrieval upper bound | `backend-python/scripts/eval_rag.py:7-9`、`:34-61`、`app/rag/corpus_loader.py:106-123` |
| 指标诚实性 | 样本 <30 只写 note，仍返回 hit@k/MRR；无延迟时 avgLatencyMs 回退 0 | `backend-python/app/rag/metrics.py:57-67` |
| Trace | 只有 requestId 与步骤摘要，没有跨 Agent/RAG/LLM 的 span 树与回放入口 | `app/core/request_context.py:12-30`、`app/agents/service.py:32-47` |

## 3. 开源参考检查

| 参考 | 采用的思想 | 本项目落点 |
|---|---|---|
| [Python asyncio 官方文档](https://docs.python.org/3/library/asyncio-task.html) | 用 `asyncio.timeout/timeout_at` 管理预算；取消必须传播并清理资源 | Agent 总 deadline、工具 timeout、provider per-attempt timeout |
| [MDN Retry-After](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After) | 支持秒数与 HTTP-date；尊重服务端退避并限制等待 | `parse_retry_after`、预算内退避 |
| [Microsoft Retry-After 指南](https://learn.microsoft.com/en-us/microsoft-cloud/dev/dev-proxy/concepts/retry-after-header) | 两种格式、上限、抖动、配额耗尽不重试 | 429/503 策略与 quota exhausted 分类 |
| [OpenTelemetry Python  tracing 实践](https://learn.microsoft.com/zh-cn/azure/foundry-classic/how-to/develop/trace-application) | span 捕获逻辑工作单元；异步上下文用 contextvars | 轻量 Trace 先做结构化 span，不引入 Collector |
| [Promptfoo holdout 评测指南](https://www.promptfoo.dev/docs/guides/llm-as-a-judge/) | 固定 holdout 不用于调参；检索评测同时看 query/context/answer | RAG holdout 分片与回归门禁 |

不复制实现；只采用 API 形状、失败语义和测试方法。

## 4. 总体架构

```text
NestJS AiBridgeClient
  │  Authorization: Bearer SERVICE_TOKEN
  │  X-Request-ID
  │  X-Timeout-Ms          ← 新增：本次请求剩余预算
  │  X-User-Assertion      ← 新增：仅 Agent，短期签名用户上下文
  ▼
FastAPI Middleware
  ├─ RequestIdMiddleware
  ├─ RequestBudgetMiddleware   ← 新增
  ├─ UserAssertionMiddleware   ← 新增（仅受保护路由）
  └─ TraceMiddleware           ← 新增
       │
       ▼
AgentService ── RAG Service ── ModelProvider
       │              │              │
       └──────────────┴──────────────┘
                 Trace spans
                      │
                      ▼
             JSONL / stdout sink
```

### 4.1 数据来源与写入

- 读取：PostgreSQL 只读（知识节点、题目、标签、用户掌握度）。
- 写入：
  - 运行时只写 Trace JSONL/stdout（运维数据，不是业务 SoT）；
  - RAG holdout 只生成评测报告文件；
  - 不写数据库，不写 Score/Mastery/Evidence。
- 唯一写方边界不变。

## 5. 跨请求契约

### 5.1 `X-Timeout-Ms`

- 类型：正整数，单位毫秒。
- 默认：Python 侧 `AI_REQUEST_TIMEOUT_MS`，建议 25000，与 TS 默认一致。
- 上限：`AI_MAX_REQUEST_TIMEOUT_MS`，建议 60000。
- 语义：整个 HTTP 请求的剩余总预算，不是单次重试预算。
- 非法值：400 `invalid_request_budget`，不静默忽略。
- TS `AiBridgeClient`：
  - `BridgeChatInput` / `BridgeRagSearchInput` 增加 `budgetMs?: number`；
  - 每次发送 `x-timeout-ms`；
  - RAG 重试共享同一总预算，每次重试传剩余时间；
  - AbortController 使用 `min(配置超时, budgetMs)`。

### 5.2 `X-User-Assertion`

仅用于 `/api/v1/agent/run`。

```text
base64url(JSON({sub, requestId, exp})) + "." + base64url(HMAC-SHA256(serviceToken, payload))
```

- `sub`：NestJS 认证后的用户 ID。
- `requestId`：必须与 `X-Request-ID` 一致。
- `exp`：建议 60 秒，防止重放。
- 签名密钥复用 `SERVICE_TOKEN`，不新增 secret。
- Python 常量时间比较签名，校验 exp、requestId、sub。
- `/agent/run` 请求体移除 `user_id`；服务端只使用断言中的身份。
- 仓库内当前没有 NestJS 调用方，因此可直接要求断言；若存在仓库外调用方，需 Owner 决定兼容窗口。

### 5.3 Trace 上下文

- `requestId` 继续使用现有 `X-Request-ID`。
- 新增 `spanId`、`parentSpanId`，通过 contextvars 在异步调用间传播。
- 默认不记录 prompt、答案、API key、用户 PII；只记录模型名、工具名、节点 ID、耗时、token、错误分类、是否降级。

## 6. 问题一：Agent deadline 与取消传播

### 6.1 新模块

`backend-python/app/core/budget.py`

```python
@dataclass(frozen=True)
class RequestBudget:
    deadline_monotonic: float
    total_ms: int

    def remaining_seconds(self) -> float: ...
    def expired(self) -> bool: ...
    def child_timeout(self, cap_seconds: float) -> float: ...
```

- 时间源统一 `time.monotonic()`。
- `RequestBudgetMiddleware` 从 header 创建预算并放入 contextvar。
- 未传 header 时使用配置默认值。

### 6.2 Agent 执行模型

`AgentService.run(message, user_context, budget)`：

1. 创建总预算 `T`。
2. 预留 fallback 预算 `F`（默认 5 秒）。
3. LLM 阶段 deadline = `T - F`。
4. 用 `asyncio.timeout_at(llm_deadline)` 包住整个 function-calling 循环。
5. 每次 `provider.chat` 传入 `timeout_seconds = min(AI_TIMEOUT_SECONDS, remaining)`。
6. 每次工具调用使用 `asyncio.timeout(min(TOOL_TIMEOUT_SECONDS, remaining))`。
7. 超时后进入确定性 workflow fallback，`fallback_reason="deadline_reached"`。
8. fallback 自身使用 `asyncio.timeout(F)`；若仍超时，返回最小安全结果与 `fallback_reason="fallback_timeout"`。
9. 外部 `CancelledError` 必须重新抛出，不伪装成业务 fallback。

### 6.3 错误与结果语义

| 情况 | 结果 |
|---|---|
| LLM 正常返回 | 现有 `mode="llm"` |
| deadline 到期 | `mode="workflow"`，`fallback_reason="deadline_reached"` |
| 工具超时 | 该工具 step 记录 `tool_timeout`，继续循环；预算不足则整体 fallback |
| fallback 超时 | 最小安全结果，`fallback_reason="fallback_timeout"` |
| 外部取消 | 向上传播 `CancelledError` |

### 6.4 测试

- provider 永久 sleep：总耗时接近预算，且不执行下一步。
- 第一个工具超时：记录错误并继续，不悬挂。
- deadline 前完成：行为与现状一致。
- fallback 也超时：返回最小结果，不无限等待。
- 外部 cancel：任务取消，不被 fallback 吞掉。

## 7. 问题二：用户身份边界

### 7.1 新模块

- Python：`app/auth/user_context.py`
- TS：`apps/api/src/ai-bridge/user-assertion.ts`

职责：

- TS 在 NestJS 已认证的上下文中签发断言。
- Python 校验断言并返回 `UserContext`。
- `/agent/run` 不再读取 body 中的 userId。

### 7.2 FastAPI 依赖

```python
async def require_user_context(request: Request) -> UserContext:
    assertion = request.headers.get("x-user-assertion")
    return verify_user_assertion(
        assertion,
        service_token=request.app.state.settings.service_token,
        expected_request_id=current_request_id(),
        now=time.time(),
    )
```

### 7.3 拒绝路径

| 情况 | HTTP |
|---|---|
| 缺断言 | 401 `invalid_user_context` |
| 签名错误 | 401 `invalid_user_context` |
| 过期 | 401 `expired_user_context` |
| requestId 不匹配 | 401 `request_id_mismatch` |
| sub 为空 | 401 `invalid_user_context` |
| body 仍传 userId | 忽略；不参与身份解析 |

### 7.4 测试

- 有效断言：工具与 fallback 都使用断言中的用户。
- 伪造 body userId：无效。
- 过期、错签名、错 requestId：401。
- 重放：过期后拒绝。
- 现有 4 条 Agent 安全测试保留，不弱化。

## 8. 问题三：模型重试协议

### 8.1 新模块

`backend-python/app/ai/retry.py`

```python
@dataclass(frozen=True)
class RetryPolicy:
    max_retries: int
    base_backoff_seconds: float
    max_backoff_seconds: float
    total_deadline: float | None = None
    respect_retry_after: bool = True
```

函数：

- `parse_retry_after(value: str | None, now: datetime) -> float | None`
  - 非负整数秒；
  - HTTP-date（GMT/UTC）；
  - 非法值返回 None。
- `compute_delay(attempt, retry_after, policy, remaining) -> float`
  - 有 Retry-After：至少等待该值，但不超过最大退避与剩余预算；
  - 无 Retry-After：指数退避 + full jitter；
  - 等待时间 >= 剩余预算：直接抛 timeout，不睡眠。

### 8.2 Provider 契约

`ModelProvider.chat` 增加可选关键字：

```python
retry_policy: RetryPolicy | None = None
timeout_seconds: float | None = None
```

- 默认值保持现有配置，避免破坏其他调用方。
- Agent 显式传 `max_retries=0`：每个 LLM step 非幂等，失败直接走 workflow，避免重复计费。
- RAG embedding 等幂等操作可使用有限重试。
- 每次 HTTP post 使用 `asyncio.timeout(min(配置超时, remaining))`。

### 8.3 429 / 503 策略

- 429：解析 Retry-After，按预算等待。
- 配额耗尽（如 `insufficient_quota` / `credit_balance_exhausted`）：不重试，归类为不可恢复错误。
- 401/403：不重试。
- 5xx：仅在预算内有限重试。
- 非幂等 chat：默认不自动重试；是否保留 legacy 行为由 Owner 决定。

### 8.4 测试

- 429 数字 Retry-After：等待指定时间。
- 429 HTTP-date：正确换算。
- Retry-After 超过剩余预算：快速失败，不超时。
- 429 配额耗尽：只调用一次。
- 401：只调用一次。
- 5xx：有限重试且总耗时受预算限制。
- usage 缺失仍为 None，不回退 0。

## 9. 问题四：RAG holdout 评测

### 9.1 数据切分

新增 `backend-python/app/rag/evaluation.py`：

```python
@dataclass(frozen=True)
class EvalCase:
    question_id: str
    query: str
    relevant_node_ids: frozenset[str]
    split: str  # "index" | "holdout"
```

- 从现有 `QuestionKnowledgeNodeTag` 生成候选案例。
- 使用 `sha256(seed + ":" + question_id)` 确定性分片，默认 80% index / 20% holdout。
- 标准化题干后去重；近似重复（字符 n-gram Jaccard > 0.9）保持同片或剔除，避免泄漏。
- holdout 有效样本 <30：报告 `confidence="insufficient_data"`，不输出结论性指标。

### 9.2 索引隔离

- `load_corpus(..., exclude_question_ids=holdout_ids)`。
- holdout 题目 chunk 不进入索引。
- 知识节点 chunk 保留。
- 报告记录 `excludedQuestionChunks` 与 `nearDuplicateMoves`。

### 9.3 指标

- `hit@k`
- `MRR`
- `recall@k`
- `citationPrecision`：检索到的 chunk 中，node_ids 与金标准相交的比例
- `avgLatencyMs` / `p50LatencyMs` / `p95LatencyMs`
- `sampleSize`、`confidence`、`knownBias`、`notes`

`ChunkCitation` 内部增加 `chunk_id` 与 `node_ids`，API 序列化保持现有字段不变，避免破坏契约。

### 9.4 CLI

```bash
python scripts/eval_rag.py \
  --mode holdout \
  --holdout-ratio 0.2 \
  --seed 42 \
  --min-sample 30 \
  --top-k 5 \
  --output var/rag-eval/holdout-2026-12-08.json
```

保留 `--mode self-retrieval` 作为兼容对照，但报告必须标注 `knownBias`。

### 9.5 测试

- 同一 seed 分片稳定。
- holdout 题不出现在 index corpus。
- 近似重复不会跨片。
- 样本不足输出 insufficient_data。
- citationPrecision 计算正确。
- 空相关集被跳过并记录，不伪造 0%。

## 10. 问题五：Trace 与失败回放

### 10.1 新模块

`backend-python/app/core/tracing.py`

```python
@dataclass(frozen=True)
class Span:
    span_id: str
    parent_span_id: str | None
    request_id: str
    name: str
    kind: str
    duration_ms: int
    status: str
    error_kind: str | None
    attributes: dict
```

- contextvars 保存当前 span 与根 span。
- `span(name, kind, **attributes)` 异步上下文管理器。
- `JsonlTraceSink` 写 JSONL 或 stdout。
- 属性白名单：model、tool、node_ids、attempt、usage、degraded、fallback_reason、error_kind。
- 禁止记录 prompt、answer、api_key、email、完整 userId。

### 10.2 埋点位置

| 位置 | Span |
|---|---|
| HTTP 入口 | `http.request` |
| Agent 主流程 | `agent.run` |
| 每次模型调用 | `llm.chat` |
| 每次工具调用 | `tool.<name>` |
| workflow fallback | `agent.fallback` |
| RAG 主流程 | `rag.search` |
| 索引重建 | `rag.ensure_index` |
| embedding | `rag.embed` |
| 向量/BM25 | `rag.vector_search` / `rag.bm25_search` |

### 10.3 回放 CLI

`backend-python/scripts/replay_trace.py`

```bash
python scripts/replay_trace.py --request-id <id> --path var/trace/ai.jsonl
```

输出按开始时间排序的 span 树，显示耗时、状态、错误分类与关键属性。

### 10.4 测试

- span 父子关系正确。
- 跨 await 的 contextvar 不串请求。
- 异常记录 error_kind 后继续传播。
- 敏感字段不进入日志。
- 同一 requestId 可回放完整时间线。

## 11. TS 侧最小改动

### 11.1 `AiBridgeClient`

- 增加 `budgetMs` 输入与 `x-timeout-ms` 头。
- RAG 重试使用总预算，不再每次重新计满超时。
- `AiBridgeError` 增加 `retryAfterMs?: number`，读取 Python 错误信封中的可选字段。
- chat 仍不自动重试，避免重复计费。

### 11.2 `AiBridgeService`

- 透传 `budgetMs`。
- 保持现有降级矩阵不变：
  - 401/422 抛错；
  - 502 返回 null；
  - timeout/network/503 回退本地并标 degraded。

### 11.3 Agent 调用

- NestJS 完成认证后生成 `X-User-Assertion`。
- Agent LLM step 使用严格重试策略（不重试）与剩余预算。
- 现有 tool-calling 在途改动保持兼容，不覆盖。

## 12. 配置项

| 配置 | 默认 | 说明 |
|---|---|---|
| `AI_REQUEST_TIMEOUT_MS` | 25000 | HTTP 默认总预算 |
| `AI_MAX_REQUEST_TIMEOUT_MS` | 60000 | 预算上限 |
| `AGENT_DEADLINE_SECONDS` | 60 | Agent 总时限 |
| `AGENT_FALLBACK_RESERVE_SECONDS` | 5 | fallback 预留 |
| `AGENT_TOOL_TIMEOUT_SECONDS` | 5 | 单工具时限 |
| `AI_RETRY_MODE` | `legacy` | `legacy` / `strict`，默认保持现状 |
| `AI_MAX_RETRY_AFTER_SECONDS` | 30 | Retry-After 等待上限 |
| `TRACE_ENABLED` | `false` | 打开后写 JSONL/stdout |
| `TRACE_LOG_PATH` | 空 | 空 = stdout |
| `RAG_HOLDOUT_RATIO` | 0.2 | 离线评测切分比例 |
| `RAG_HOLDOUT_SEED` | 42 | 确定性 seed |

生产行为与 feature flag 变更需要 Owner 批准。

## 13. TDD 计划

| 阶段 | 先写的失败测试 | 预期 RED 原因 |
|---|---|---|
| Budget | `test_request_budget.py` | 模块/中间件不存在 |
| Deadline | `test_agent_deadline.py` | provider sleep 时当前实现会超预算 |
| Identity | `test_user_context.py` | 断言校验不存在 |
| Retry | `test_retry_policy.py` | Retry-After 未生效 |
| Holdout | `test_rag_holdout.py` | 切分/隔离逻辑不存在 |
| Trace | `test_tracing.py` | span 树与回放不存在 |
| TS bridge | `test/ai-bridge-budget.test.js` | 请求头与总预算不存在 |

禁止先写实现再补测试；禁止弱化既有安全测试。

## 14. 集成与真实 E2E

### 14.1 集成

- Python：`pytest` 全量，保留 MockTransport/ASGITransport 测试。
- RAG holdout：真实 PostgreSQL 测试库运行，确认 holdout 题未进索引。
- TS：`npm test`、`npm run build:api`。

### 14.2 真实 E2E（RULE-03）

必须使用真实 PostgreSQL + 真实 HTTP，至少覆盖：

1. NestJS → Python `/agent/run` 正常路径，requestId 全程一致。
2. 无效 SERVICE_TOKEN → 401，不降级。
3. 无效/过期用户断言 → 401，不读取任何用户数据。
4. body 伪造 userId → 不影响工具读取的用户。
5. provider 超时 → 在预算内返回 workflow fallback。
6. RAG holdout 报告样本不足 → `insufficient_data`。

### 14.3 回归基线

当前基线：`npm test` 2764 / 2762 通过 / 0 失败 / 2 跳过，exit 0（2026-12-08，含在途改动）。实施后必须报告 `NEW REGRESSION = n`。

## 15. 里程碑

| 里程碑 | 内容 | 可独立交付 |
|---|---|---|
| M0 | Owner 批准设计 + 解决在途文件冲突 | 是 |
| M1 | RequestBudget + Trace 骨架 | 是 |
| M2 | Agent deadline + 工具取消 | 是 |
| M3 | RetryPolicy + Retry-After + 总预算 | 是 |
| M4 | 用户断言 + `/agent/run` 身份收紧 | 是 |
| M5 | RAG holdout 评测 | 是 |
| M6 | Trace 回放 + 真实 E2E + 回归 | 是 |

建议顺序：M0 → M1 → M2 → M3 → M4 → M5 → M6。若时间紧，M1/M2/M5 可先做 Python-only 子集。

## 16. 回滚与上线

- 所有运行时改动通过配置开关逐步启用：
  - `AI_REQUEST_BUDGET_ENFORCEMENT`
  - `AGENT_REQUIRE_USER_ASSERTION`
  - `AI_RETRY_MODE`
  - `TRACE_ENABLED`
- 默认值保持当前行为，验证后再由 Owner 批准切换。
- 无 Schema 变更，回滚不需要数据迁移。
- RAG holdout 是离线工具，不影响线上请求。
- 部署状态只能由 Owner 执行；本设计不授权生产操作。

## 17. 风险

| 风险 | 缓解 |
|---|---|
| 在途文件被覆盖 | M0 先解决工作流归属 |
| 用户断言破坏外部调用方 | 先确认调用方；必要时保留短期 legacy 模式 |
| 严格重试改变成功率 | 默认 legacy，灰度观察后再切 strict |
| Trace 记录敏感数据 | 属性白名单 + 脱敏测试 |
| holdout 样本不足 | 明确 insufficient_data，不强行出指标 |
| deadline 与 TS 超时仍不一致 | 统一 `X-Timeout-Ms` 总预算契约 |
| fallback 也超时 | 预留独立预算 + 最小安全结果 |

## 18. Owner Decision 清单

1. 在途文件冲突选择 A / B / C。**已选 A**：在途批次已提交为 `4c3b5ac1`。
2. `/agent/run` 是否直接要求用户断言，还是保留兼容窗口。**已选：直接强制断言**。
3. 模型 chat 重试默认保持 legacy，还是切换 strict（不自动重试）。**已选：legacy 默认 + Agent strict**。
4. Trace 首版使用 JSONL/stdout，还是直接接 OpenTelemetry。**已选：JSONL/stdout**。
5. RAG holdout 默认比例 0.2、seed 42、最小样本 30 是否批准。**已选：批准**。
6. 生产开关与上线顺序由 Owner 审批。**待实施完成后提交 Owner 审批；默认开关保持关闭**。

## 19. 验收清单

- [ ] Agent 总耗时有明确上限，单次调用可取消。
- [ ] fallback 有独立预算，不会无限等待。
- [ ] `/agent/run` 不再信任 body userId。
- [ ] Retry-After 两种格式生效，且有总预算。
- [ ] 配额耗尽与认证错误不重试。
- [ ] RAG holdout 与索引隔离，样本不足拒答。
- [ ] Trace 可跨 Agent/RAG/LLM 回放，且不含敏感内容。
- [ ] 真实 PostgreSQL + HTTP E2E 覆盖拒绝路径。
- [ ] `npm test` 与 pytest 无新增回归。
- [ ] 未修改 Score/Mastery/Evidence 语义，未新增 SoT。

---

**STOP. Awaiting implementation approval.**

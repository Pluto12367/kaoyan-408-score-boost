# 08 迁移进度（Migration Progress）

> 滚动更新；每阶段完成后由当值 Agent 更新。上次更新：2026-11-10（阶段 0-3）。

## 总览

| 阶段 | 状态 | 完成日期 | 备注 |
|---|---|---|---|
| 0 基线与隔离 | **DONE** | 2026-11-10 | 分支 `feature/python-ai-service`（自 1cf04d34）；基线 00_BASELINE.md |
| 1 全面审计 | **DONE** | 2026-11-10 | 01/02/03/04 文档；4 路代码调研 + path:line 实证 |
| 2 目标架构设计 | **DONE** | 2026-11-10 | 05/06/07 文档（Design Gate 产物；Owner 任务书即批准依据） |
| 3 Python 工程 | **DONE** | 2026-11-10 | backend-python 落地 + 22 测试 + 实启动验证 |
| 4 AI 模块（P0-P3） | **P0-P3 第一迭代全部 DONE + 真实栈验证**（2026-11-10）；P3 续（SSE/LangGraph）未开始 | — | 见 docs/handoff/2026-11-10-python-ai-service-handoff.md |
| 5 算法 Shadow 对照 | NOT STARTED | — | 对照测试集提取计划见 03 文档 §4 |
| 6 服务间集成 | NOT STARTED | — | 需触碰 NestJS 侧（新模块）→ 单独任务 + Owner 批准 |
| 7 自动化测试完善 | PARTIAL | 2026-11-10 | Python 侧 22 项已跑；契约/并发/安全测试随阶段 4-6 扩展 |
| 8 最终交付 | PARTIAL | 2026-11-10 | 01-08 文档齐；09-11 待阶段 4-8 完成后出具 |

## 阶段 3 交付明细（本阶段实际产出）

### 代码（backend-python/，全部新建）

- 应用骨架：`app/main.py`（app factory + lifespan）、`app/core/{config,logging,errors,responses,request_context}.py`、
  `app/database/session.py`（惰性引擎 + 探活）、`app/cache/redis.py`、`app/api/v1/{router,health}.py`、
  `app/schemas/health.py`。
- 端点：`GET /health`（liveness）、`GET /api/v1/health`（readiness，依赖 up/down/unconfigured 区分）、
  `GET /api/v1/info`（版本 + 布尔 feature flags，无秘密）。
- 工程件：pyproject.toml、requirements.txt、.env.example、.gitignore（局部）、Dockerfile、README.md。
- 测试：tests/{conftest,test_health,test_responses,test_config}.py。

### 验证记录（OBSERVED，2026-11-10）

| 检查 | 命令 | 结果 |
|---|---|---|
| 单元/契约测试 | `.venv/Scripts/python.exe -m pytest -q` | **22 passed** |
| Lint | `.venv/Scripts/python.exe -m ruff check app tests` | All checks passed |
| 实启动（无 DB） | `uvicorn app.main:app` + curl | /health 200 `{"status":"ok"}`；/api/v1/health 200（deps 全 unconfigured）；/api/v1/info flags 正确；未知路由 404 信封；/docs 200 |
| 实启动（dev 库未运行） | DATABASE_URL=dev URL | database=`down`（真实 ConnectionRefused）→ overall=degraded、HTTP **503** |
| 实启动（测试库运行中） | DATABASE_URL=compose.test.yml 凭据（127.0.0.1:55432） | **database=`up`，latencyMs=170，overall=ok，HTTP 200**（真实 PostgreSQL 16 容器 + 真实 HTTP） |
| 实测发现并修复的 bug | — | ① Prisma `?schema=public` 致 asyncpg TypeError → normalize_database_url 剥离 Prisma 专属参数（回归测试钉死）；② 密码错误时如实报 down（DBAPIError 脱敏呈现），验证负路径 |
| 健康语义覆盖 | — | 共 4 种真实状态实测：unconfigured / down(连接拒绝) / down(认证失败) / up(170ms) |

### Node 侧回归（OBSERVED）

- 基线：`npm test` 2730/2732/0/2 exit 0（2026-11-10，改动前）。
- 改动后串行复跑：**2730/2732/0/2 exit 0，NEW REGRESSION = 0**（基线即本次实测值，HEAD 1cf04d34 工作树）。
- V3 集成（`npm run test:integration:postgres`，Docker 测试库 55432 实跑）：多数真实 HTTP E2E 步骤通过后，
  于 `scripts/integration-postgres.mjs:3175` 断言失败"review scheduler regression requires three
  target-date tasks" → **FAIL，PRE-EXISTING 归因核实**：与 current-sprint §8（2026-09-07 V10-1 登记
  :1254/assert :3168）完全一致，本任务零 Node 改动，非本迁移引入。
- 执行注意（新地雷）：`build:api` 会清空 `apps/api/dist`，与 `npm test` 并行会令后者读到缺失模块
  （本次实测踩中，串行重跑即可）——门禁必须串行执行。

## 已实现契约（详见 06 文档）

- 统一信封 `{code, message, data, requestId}` + X-Request-ID 透传/生成。
- 健康语义：未配置=unconfigured（UNAVAILABLE），down=真实错误（脱敏到类型+消息），up=含延迟。
- 500 不泄漏内部细节、422 校验信封、404 信封——均有测试钉死。

## 阻塞与待 Owner 事项

1. **AI_API_KEY**：阶段 4 真实模型调用验证需要；缺失期间相关验证记 UNVERIFIED（Mock 可先行）。
2. **新表需求**（远期：模型调用日志/检索评测表）= RULE-14 Owner Gate，未申请。
3. **NestJS→Python 调用模块**（阶段 6）触碰 Node 侧 → 届时按任务单独立项。

## 阶段 4-P0 交付明细（2026-11-10）

- `app/ai/`：`base.py`（ChatMessage/Usage/ChatResult/compute_cost/ModelProvider 协议）、
  `deepseek.py`（OpenAI 兼容客户端：指数退避+抖动，仅重试 timeout/network/429/5xx，429 遵循
  Retry-After，auth 不重试）、`mock.py`（显式 Mock，AI_PROVIDER=mock 才启用）、
  `errors.py`（六类错误分类）、`service.py`（工厂，未配置返回 None → 503）。
- `app/api/v1/ai.py`：`POST /api/v1/ai/chat/completions`——SERVICE_TOKEN 认证
  （未配置 503 / 错误 401）、AI 未配置 503、上游错误 502（details.kind）。
- `app/schemas/ai.py` 请求契约；`config.py` 新增 ai_provider/重试/单价配置。
- 用量=OBSERVED（缺失 null）；costUsd 仅双侧单价齐备时 DERIVED，否则 null（RULE-06）。

验证（OBSERVED）：

- TDD：RED（`ModuleNotFoundError: app.ai`）→ GREEN，**pytest 39 passed**（22 旧 + 17 新），ruff 0 错误。
- 实启动（AI_PROVIDER=mock + SERVICE_TOKEN）：正路径 200 信封（provider=mock、usage/cost null）、
  错误 token 401、无 token 401、空 messages 422。
- 真实 DeepSeek 调用：**UNVERIFIED**（等待 AI_API_KEY；Mock 路径不替代真实验证）。

## 阶段 4-P1 第一迭代交付（2026-11-10）

- `app/rag/`：`embedding.py`（**DeterministicEmbedder 与 NestJS local-deterministic-v1 逐位 parity**，
  node -e 跨语言锚点钉死；发现并镜像 TS 上游 quirk——英文单词不产出 token/零向量，改进建议已单列
  不混入迁移）、`store.py`（暴力余弦 VectorIndex + BM25Index）、`service.py`（混合融合 0.7/0.3 +
  按节点聚合 + 引用明细 + TTL 重建）、`corpus_loader.py`（只读三表加载 + 金标准集提取）、
  `metrics.py`（hit@k / MRR / evaluate，样本<30 显式 insufficient_data）。
- 端点 `POST /api/v1/rag/search`（SERVICE_TOKEN 认证）；`scripts/eval_rag.py` 评测 harness。
- 上游发现登记：TS `extractNgrams` 的 `/g` 正则 quirk（embedding-provider.ts:209-241）→
  纯英文文本 embedding 为零向量。Python 按 parity 镜像；若 Owner 批准改分词，属算法变更另立任务。

验证（OBSERVED）：

- pytest **57 passed**（新增 18），ruff 0 错误；parity 锚点 [96,140,154,159,219,408,494]=7 slot、1/√7。
- 评测 harness 在真实 PostgreSQL（测试库）E2E 跑通：语料 6 chunks（1 节点+5 题）→ 索引 → 检索 → 指标。
- 金标准集 = 0（测试库无 `QuestionKnowledgeNodeTag` 行）→ 如实输出 `insufficient_data: sample=0`；
  **真实 hit@5/MRR 数字需在带标注语料上运行**（dev 库 846 真题有标签）——harness 已就绪，命令见脚本头。
- 一次测试修正记录（RULE-02）：初版 parity 参考被 node 脚本截断为前 6 个 slot 造成假失败，
  已用全量重算修正期望值（7 slot），实现未动。

## 真实模型调用验证（2026-11-10，Owner 提供 DeepSeek key 后）

- 配置：`backend-python/.env`（AI_PROVIDER=auto / AI_API_BASE=deepseek / AI_MODEL=deepseek-chat）。
  插曲：Owner 误将根目录 NestJS 模板复制为 `.env - 副本.env`，已由 Agent 移正为
  `backend-python/.env`（移动未读内容，key 零回显）。
- **真实调用 PASS**（真实 HTTP → Python 服务 → DeepSeek API）：
  provider=deepseek、model=deepseek-flash、finishReason=stop、
  usage=24/184/208 tokens（OBSERVED）、latency=2913ms、中文 408 问题真实解答。
- costUsd=None：单价未配置 → UNAVAILABLE 语义如实呈现（不伪造 0，RULE-06）；
  Owner 填 `AI_PRICE_PROMPT_PER_M` / `AI_PRICE_COMPLETION_PER_M` 后即出成本。
- **仍未验证**：EMBEDDING（DeepSeek 无 /embeddings 端点；需另配 provider key）；
  RAG 金标准指标（dev 库 localhost:5432 未运行 → BLOCKED，待 Owner 启动开发库）。

## RAG 金标准评测（2026-11-10，dev 库真实语料）

- 前置：dev 库容器 `kaoyan408-dev-pg`（宿主端口 **55433**，非交接文档所记 5432）已启动。
  语料量级（OBSERVED，psql count）：`QuestionKnowledgeNodeTag`=2322、`Question`=1457、
  `KnowledgeNode`=1296、当前真题带解析=846。Python 侧全程只读 SELECT。
- 命令：`DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55433/kaoyan408
  .venv/Scripts/python.exe -I scripts/eval_rag.py --limit 100 --top-k 5`
- 结果（**OBSERVED**，n=100 ≥ 30，非 insufficient_data）：

| 指标 | 值 | 量级类别 |
|---|---|---|
| hit@5 | **0.99**（99/100） | OBSERVED（确定性检索，可复算） |
| MRR | **0.985** | OBSERVED（同上） |
| 平均检索延迟 | 226 ms | OBSERVED |
| 语料 chunks | 2142（节点 1296 + 题 846） | OBSERVED |
| embedding | local-deterministic-v1 / 512 维 | —（非真实向量） |

- **已知偏差（诚实披露）**：金标准题本身在语料内 → 数字是"自检索上界"，仅作相对比较基线；
  embedding 为确定性哈希近似而非语义向量（EMBEDDING_API_KEY 未配置，UNAVAILABLE）。
  不得将 0.99/0.985 表述为生产检索质量。
- 门禁结论：RAG 金标准评测 **PASS**（harness 真实库 E2E，样本量充足）。

## 阶段 5 M5 Shadow 对照（2026-11-10，本会话）

- 金标准 fixture **127 案例**（`tests/fixtures/m5_golden.json`，由
  `scripts/extract_m5_golden.mjs` 从重建后的 shared dist 真实输出生成）。
- Python 影子实现 `app/mastery/`（mastery_ema / plan / fsrs，纯函数、零 I/O）。
- 对照结果：**108 位级一致 + 13 ULP 平台差异（仅 `confidence` 字段，V8/CPython exp
  1-ULP）+ 0 语义失败**。详见 `09_M5_SHADOW_COMPARISON.md`（设计 + 归因 + 门禁）。
- 门禁：pytest **191 passed**（+123）/ ruff **0 错误** / packages/shared 与 Node 侧零改动。

## P3 续收益评估（2026-11-10）

- SSE 流式：**DEFERRED 到 M6**（无真实消费者；契约分叉需文档先行）。
- LangGraph：**NOT INTRODUCED**（依赖树重、无持久状态需求、Python 3.14 轮子风险）。
- 详见 `10_P3_SSE_LANGGRAPH_EVALUATION.md`。依赖清单零改动。

## 阶段 6 M6-a 交付（2026-11-10，Owner 已批准 11 文档 §11 清单 1-3）

- **范围**：NestJS 侧 `ai-bridge` 模块 + `AI_BACKEND=local|python` 开关（默认 local，
  零行为变更）+ E2E。消费点迁移（ai-tutor 等 4 处 DeepSeekClient 直连）**不在本阶段**，
  属 M6-b 流量切换（Owner 批准 + 预发验证后才可切）。
- **新增代码**：
  - `apps/api/src/ai-bridge/ai-bridge-client.ts`：fetch 客户端（Bearer SERVICE_TOKEN、
    X-Request-ID 透传/生成、AbortController 超时、信封解析、错误分类
    timeout/network/http/invalid-response）；重试仅幂等端点（rag/search）≤2 次指数退避+抖动，
    chat 不自动重试。
  - `apps/api/src/ai-bridge/ai-bridge.service.ts`：降级矩阵（§11 文档 §5）——
    timeout/network/503 → 本地 DeepSeek 回退并标 `source:"local-fallback"` + `degraded:true`；
    **401/422 → 抛出不回退**；502 → 返回 null 走模板路径；`onFallback` 观测钩子；
    env 工厂 `createAiBridgeFromEnv`（仿 agent-llm：local 无 key → null）。
  - `apps/api/src/ai-bridge/ai-bridge.module.ts`：`AI_BRIDGE` provider，已注册 AppModule。
  - `startup-validation.ts`：新增 `AI_BACKEND`（非法值→error）、python 模式下
    `PYTHON_AI_BASE_URL`/`SERVICE_TOKEN` 缺失或占位符→error；返回值新增 `aiBackend` 字段。
  - `test/ai-bridge.test.js`：22 测试（含 401 不回退 / degraded / 幂等 key 稳定三条拒绝路径）。
- **Python 侧零改动**（191 passed + ruff 干净不变）。
- **门禁（RULE-15，OBSERVED 2026-11-10）**：
  - `npm run build:api`：PASS
  - `npm test`：PASS（**2752/2754/0/2**，exit 0；基线 2730 + 新增 22，NEW REGRESSION=0）
  - Python pytest：PASS（191 passed, 5 skipped）；ruff：PASS
  - `test:integration:postgres`：**FAIL（PRE-EXISTING）**——`integration-postgres.mjs:3175`
    review scheduler 断言，与交接文档 §6 / 账本登记一致，非本任务引入
  - **真实栈 E2E（真实 uvicorn + 真实 HTTP）**：PASS——① 错 token → 401
    `invalid_service_token` 显式抛出（服务端日志佐证）；② Python 不可达 → `AiBridgeError`
    kind=network 显式失败（无本地 key 时不静默降级）；③ 真 token 小额真实模型调用 →
    `deepseek-flash`，usage={12,32,44} OBSERVED，`costUsd=null`（未配 AI_PRICE_*，
    RULE-06 不伪造 0），latencyMs=1134
- **已知边界**：idempotencyKey 当前为**客户端发送 + body 稳定**（服务端去重缓存未实现，
  06 契约 §4 仅立规则）；server-side 幂等重放属后续阶段，需 Python 侧行为变更（Owner 知情）。
- **Owner 可选配置**（未配不影响 M6-a）：`AI_PRICE_*` 出 costUsd；`AI_BACKEND=python` +
  `PYTHON_AI_BASE_URL` + `SERVICE_TOKEN` 启用桥接（M6-b 预发切换仍需单独批准）。

## 下一步（按序）

1. M6-b：预发切 `AI_BACKEND=python` + 消费点迁移（Owner 批准后实施）。
2. Owner 可选：补 `AI_PRICE_*` 单价出成本；配 EMBEDDING_API_KEY 启用真实向量检索并复测 RAG。
3. M7 测试扩展：契约 fuzz / 并发 / 安全。
4. MCP server（生态加分项，Owner 批准后）。

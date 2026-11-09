# 08 迁移进度（Migration Progress）

> 滚动更新；每阶段完成后由当值 Agent 更新。上次更新：2026-11-10（阶段 0-3）。

## 总览

| 阶段 | 状态 | 完成日期 | 备注 |
|---|---|---|---|
| 0 基线与隔离 | **DONE** | 2026-11-10 | 分支 `feature/python-ai-service`（自 1cf04d34）；基线 00_BASELINE.md |
| 1 全面审计 | **DONE** | 2026-11-10 | 01/02/03/04 文档；4 路代码调研 + path:line 实证 |
| 2 目标架构设计 | **DONE** | 2026-11-10 | 05/06/07 文档（Design Gate 产物；Owner 任务书即批准依据） |
| 3 Python 工程 | **DONE** | 2026-11-10 | backend-python 落地 + 22 测试 + 实启动验证 |
| 4 AI 模块（P0-P3） | **P0 DONE**（2026-11-10）；P1-P3 未开始 | — | 真实模型验证需 AI_API_KEY（UNVERIFIED）；Mock 路径已全覆盖 |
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

## 下一步（按序）

1. **M4-P1 RAG v2 + 评测 harness**（面试价值最高）：pgvector / 混合检索 / rerank / 引用；
   从真题库提取 ~100 条金标准集 → hit@5 / MRR / 忠实度。
2. M4-P2 Coach（依赖 P0+P1）；M4-P3 Agent 工程化（LangGraph + SSE + 人工确认门）。
3. Owner 事项：AI_API_KEY 配置后补真实调用验证。

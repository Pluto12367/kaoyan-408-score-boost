# 408 智能提分系统 — 模块完成度评估矩阵（MODULE_COMPLETENESS）

- **审计基准**：`2026-11-27`｜`feature/python-ai-service` @ `729e120d`
- **分类标准**（严格对应 Prompt §4.2 六档，不依注释/文档猜想，全部对照源码与真实测试现状）：
  1. `已完成且有测试验证`
  2. `已完成但缺乏充分测试`
  3. `部分实现`
  4. `仅有接口或占位代码`
  5. `尚未实现`
  6. `实现存在缺陷`

---

## 一、核心提分闭环与业务域（NestJS + Shared + Web）

| 模块 | 当前状态判定 | 核心路径与事实依据 | 测试验证情况 / 缺口说明 |
|---|---|---|---|
| **认证与账户管理**（JWT/Refresh/邀请码/改密/角色鉴权） | **已完成且有测试验证**（存在安全负默认待收敛） | `apps/api/src/auth/{auth,invitation,account-admin}.service.ts`、`role.guard.ts` | 拥有独立单测与 E2E；但 `role.guard.ts:21` 缺省放行与 `auth.service.ts:244` 硬编码开发 fallback 需收敛 |
| **题库浏览与官方真题/自编题导入**（18 年 846 真题 + CSV/XLSX/PDF 管道） | **已完成且有测试验证**（沙箱端口受限外） | `apps/api/src/questions/`、`import/`、`scripts/import-*.mjs` | `question-import-*.test.js` 与集成脚本完备；**注意**：本轮沙箱运行 `test/question-import-http.test.js` 因环回连接 `EACCES 127.0.0.1:53684` 失败 4 条，PDF split 用例无 `qpdf/Poppler` 跳过 |
| **初始诊断与 7 天学习计划生成**（Advisory Lock + 前置约束） | **已完成且有测试验证** | `apps/api/src/study/onboarding-plan.repository.ts`、`packages/shared/src/score-center/plan.ts` | 单测覆盖；并发集成测试在 `npm test` 无 `TEST_DATABASE_URL` 时跳过 (`# SKIP`) |
| **练习会话、交卷、判题与错题本**（ExamSession / 自动保存 / OCC revision） | **实现存在缺陷** | `study.service.ts:3483-3500`, `learning-session.repository.ts`, `wrong-question-*.ts` | 会话主链可用且多测覆盖；但 ①自评 `selfScore/maxScore>=0.6` 进入掌握度（`study.service.ts:3483-3485`）；②多知识点兼容性下 `buildPracticeRecord` 仍取首点或依赖旧字段；③`this.records` 内存复习资源检索漏 `userId` (`:3113-3121`) |
| **ScoreCenter 掌握度单一写方引擎**（EMA / `UserKnowledgeMastery.version` OCC） | **实现存在缺陷** | `apps/api/src/score-center/{service,repository}.ts`, `packages/shared/src/score-center/{mastery,priority}.ts` | `score-center` 结构与单测扎实；但 ①`applyReview` 硬编码 `retention=1` (`service.ts:195`)；②冷启动默认 `0.5`/`0.55` 被计入薄弱 (`repository.ts:34-42`, `priority.ts:53-60`)；③`P2034` 事务并发重试尚未实施 (`repository.ts:215`) |
| **推荐引擎 & 今日行动处方 (`TodayActions`)** | **实现存在缺陷** | `apps/api/src/study/recommendation*.ts`, `training-prescription.service.ts`, `daily-brief.controller.ts` | 纯函数单测齐全；但 `getRecommendedPracticeSetFromState` (`study.service.ts:2945-2952`) 题库不足时无区分兜底补题且不更新原因串；冷启动样本不足仍用默认 55 率 |
| **间隔复习 (`ReviewSchedule`) & 记忆卡 (`MemoryCard`)** | **已完成且有测试验证**（FSRS 未全量接线） | `apps/api/src/study/review-schedule.repository.ts`, `memory-card.service.ts`, `packages/shared/src/score-center/{fsrs-scheduler,memory-card}.ts` | 记忆卡全链含 26 步集成脚本与 168 张实库内容；但主 `ReviewSchedule` 仍走阶梯周期，FSRS 处于 Shadow 对比与局部验证态 |
| **分值中心、失分账本与效果校准 (`ScoreAnchor` / `Effectiveness`)** | **部分实现** | `apps/api/src/score-anchor/`, `apps/api/src/effectiveness/`, `apps/api/src/transfer-probe/` | 代码与 `OBSERVED/PROXY` 字段分列已建成；但 `Verified Score Gain / 30d` 因 `PRIMARY` 实测校准样本 `= 0` 未激活，`TRANSFER_PROBE_ENABLED` 在生产默认 `false`（题池 0 题） |
| **大题分级评分与 AI 估分 (`LargeQuestion`)** | **已完成但缺乏充分测试** | `apps/api/src/study/large-question.service.ts`, `packages/shared/src/score-center/ai-estimate.ts` | 日限额采用进程内 `aiQuotaByUser` Map (`:96-97`)，重启清零；多实例无共享；无真实 PG+LLM E2E 在无外部 Key 环境可执行 |
| **教师端班级分析 & 管理员驾驶舱** | **部分实现** | `apps/web/src/features/teacher/TeacherWorkspace.tsx`, `apps/api/src/study/beta-metrics.service.ts` | 学情分析与记忆卡/导入管理可用；教师导航“AI 辅助”为诚实占位页 |

---

## 二、AI / RAG / Agent 与 Python 迁移模块（TS + Python）

| 模块 | 当前状态判定 | 核心路径与事实依据 | 测试验证情况 / 缺口说明 |
|---|---|---|---|
| **NestJS RAG 模块** (`RagModule`) | **部分实现（存在检索质量缺陷）** | `apps/api/src/rag/{embedding-provider,knowledge-corpus,knowledge-corpus.loader,vector-store,learning-rag}.ts` | 纯内存暴力余弦检索 (<10K chunks)；**致命缺陷**：`embedding-provider.ts:198,224-225` `match(WORD_REGEX)` 搭配 `g` 标志致所有英文/数字术语（`TCP`/`LRU`/`B+`）Token 被丢弃；未接真实 pgvector 与外部 Reranker；缺乏离线真实库留出评估基准 |
| **NestJS 上下文教练 (`ContextualCoach`)** | **已完成且有测试验证** | `apps/api/src/study/contextual-coach*.ts` | 组装 `StudentContext` + `LearningSignal` + 注入防线；唯一性能债为重复调用 `getSnapshot` |
| **NestJS 旧版 AI 答疑 (`AiTutorService` / `createTutorReply`)** | **实现存在缺陷** | `apps/api/src/study/ai-tutor.service.ts:52,88-96`, `study.service.ts:4083,4136-4161` | ①未走 `RagModule`，查旧 `KnowledgePoint` 原始记录；②硬编码 `mistakeReason: null`；③未上报 `AiMetricsService`；④默认模型 `deepseek-v4-flash` 无效且无自动重试 |
| **NestJS Study Agent (`AgentModule`)** | **部分实现** | `apps/api/src/agent/{study-agent.service,agent-tools,agent-guard,agent-llm}.ts`, `agent.controller.ts` | 单轮 Tool Calling 循环 + 步数上限 + Prompt 注入检测 + 节点引用校验已实现；但无跨请求长期记忆与真正 LangGraph 级恢复；默认模型名同样受 `deepseek-v4-flash` 影响 |
| **NestJS `AiBridgeModule` (`AI_BACKEND` 开关，M6-a)** | **仅有接口或占位代码** | `apps/api/src/ai-bridge/` (`ai-bridge-client.ts`, `ai-bridge.service.ts`) | Commit `729e120d` 已创建客户端与开关，但全仓 **0 个业务服务注入使用** |
| **Python AI 核心传输层 (`/api/v1/ai`, M3)** | **已完成且有测试验证**（缺真实 Key 联调与跨进程测试） | `backend-python/app/ai/{deepseek,mock,service,base,errors}.py`, `api/v1/ai.py` | 含 `max_retries=2`、指数退避+抖动、`429 Retry-After`、token 计费推导；异步 `httpx.MockTransport` 测试在本轮沙箱因 `asyncio.run` 卡死未能本地复跑 |
| **Python RAG 服务 (`/api/v1/rag`, M4)** | **实现存在缺陷** | `backend-python/app/rag/{service,embedding,corpus_loader,store,metrics}.py` | ①当设置 `EMBEDDING_API_KEY` 切换远程 Embedder 时，`rag/service.py:89,104` **同步调用 `async def embed()` 直接报错/返回协程对象**；②TTL 过期后 `if self._corpus is None:` 跳过 DB 重载（`:72-86`）；③镜像 TS 的英文 Token 零向量 Bug (`embedding.py:57-65`)；④`VectorStore` 不支持 `subject` 过滤 |
| **Python Coach 服务 (`/api/v1/coach`, M4)** | **部分实现** | `backend-python/app/coach/service.py:30-38`, `api/v1/coach.py` | 仅调 `RAG.search(stem)` + Prompt 防护，**未读取学生掌握度/薄弱点等 PostgreSQL 上下文**，且无 `idempotencyKey` 去重 |
| **Python Agent 服务 (`/api/v1/agent/run`, M4)** | **实现存在缺陷（高危越权）** | `backend-python/app/agents/service.py:127-138,170-172`, `tools.py:113` | ①**IDOR 越权**：工具执行直接用 `args.get("userId") or user_id` 允许大模型/提示词注入读取任意用户档案；②**降级路径坏死**：`list_weak_nodes(..., None)` 在 `:170` 必抛 `ValueError("userId is required")` 并被 `:172` 静默吞掉 |
| **Python Mastery M5 Shadow 对照 (`app/mastery/`)** | **已完成且有测试验证**（仅内存纯函数对齐） | `backend-python/app/mastery/{mastery_ema,plan,fsrs}.py`, `tests/test_m5_shadow_*.py` | 127 金标准案例在本轮 **100% 同步运行通过**（132 passed, 5 intentionally skipped replay markers）；不参与写库 |
| **Redis 缓存 / 限流 / 异步队列** | **仅有接口或占位代码** | `backend-python/app/cache/redis.py`, `backend-python/app/api/v1/health.py` | 仅做健康探测；`apps/api` 完全没有 Redis 客户端；生产容器未启动 Redis |
| **CI/CD & Lint 质量门禁** | **实现存在缺陷** | `.github/workflows/deploy-pages.yml:6`, `package.json`, `backend-python/pyproject.toml` | GitHub Actions 仅在废弃分支触发；TS/Web **无 ESLint/Prettier**；Python `ruff check backend-python/app backend-python/tests` 当前失败（9 处测试文件 `I001`） |

# 408 智能提分系统 — 项目全景概览（PROJECT_OVERVIEW）

- **审计基准**：`2026-11-27`｜分支 `feature/python-ai-service` @ `729e120dbdf1bacb4e727c03ba9ca82cad874937`（`feat(api): M6-a ai-bridge module with AI_BACKEND switch (default local, zero behavior change)`）
- **审计性质**：Phase 1 全仓只读审计（遵循 `AGENTS.md` §1/§11；零应用代码、Schema、配置及 Git 写操作）
- **事实口径**：下文所有文件计数、行数、模型/路由实现与门禁状态均来自本仓源码、配置与本轮实测命令输出；数值分级严格遵循 RULE-05（`OBSERVED` / `DERIVED` / `PROXY` / `UNAVAILABLE`）。

---

## 1. 仓库真实全貌与定量统计（OBSERVED）

虽然本仓历史上从 React + NestJS 全栈起步，但截至本次审计 HEAD，仓库**已经存在活跃的 Python FastAPI AI 子服务与迁移工程体系**（对应 `docs/migration/` 的 M0–M6-a 成果）：

| 维度 | 实测规模 / 事实 | 验证依据 |
|---|---|---|
| Schema 与迁移 | **54** 个 Prisma model（1327 行）、**41** 个线性迁移目录 | `prisma/schema.prisma`, `prisma/migrations/` |
| Shared 共享域 | **67** 个 `.ts` 纯模块与类型（`score-center/` 占 33 个、FSRS/EMA/推荐/计划/错因/Rubric） | `packages/shared/src/` |
| 主后端 `apps/api` | **278** 个 `.ts` 文件（**12** 个 `*.module.ts`、**15** 个 `*.controller.ts`、**103** 个 `*.service.ts`）；`StudyService` 单体 **5664** 行、`StudyController` **1043** 行 | `apps/api/src/` |
| 前端 `apps/web` | **233** 个源码文件（`.ts`/`.tsx`/`.css`）；`App.tsx` **1854** 行（单页 section 状态切换，无前端路由/状态库） | `apps/web/src/` |
| Python AI 服务 `backend-python` | **45** 个 `.py` 应用文件（FastAPI 5 个 v1 路由组：health/ai/rag/coach/agents + `app/mastery/` Shadow 算法）；**11** 个 `test_*.py`（196 个 pytest 用例） | `backend-python/app/`, `backend-python/tests/` |
| Node 测试与集成脚本 | **411** 个测试文件（403 `.test.js` + 8 `.test.mjs`，实跑 2754 用例）；**84** 个运维/评测/集成 `.mjs` 脚本（含 **32** 个 `integration-*.mjs`） | `test/`, `scripts/` |
| 部署拓扑 | 腾讯云单机 Docker Compose（`compose.production.yml`：PostgreSQL `320M` + App `640M` + Nginx `32M` + Backup），`backend-python` 与 Redis **尚未接入**生产编排 | `compose.production.yml`, `deploy/tencent-ip/` |

---

## 2. 技术栈核验矩阵（真实使用状态）

| 层级 | 技术栈 | 真实运行状态（`OBSERVED`） |
|---|---|---|
| 前端 | React 18.3 + TypeScript 5.5 + Vite 5.4 + Lucide + Framer Motion + KaTeX (`katex@0.16.47`) | 生产可用；`npm run build:web` `PASS`（2277 modules）；`apps/web/src/api/env.ts` 在 prod 禁 mock，静态页/DEV 允许受控回退 |
| Node 主后端 | NestJS 10.4 + CommonJS TypeScript + Prisma 5.18 + 自研 HMAC-SHA256 JWT + scrypt + `@nestjs/throttler` | 当前**唯一在线服务**；`npm run build:api` `PASS`；15 个控制器承接认证、题库/导入、练习、错题、记忆卡、分值中心、AI/RAG/Agent 等全部流量 |
| Python AI 子服务 | Python 3.14 (`venv`) + FastAPI >=0.115 + Pydantic v2 + SQLAlchemy 2.0 (`asyncpg`) + `httpx` + `redis>=5.2` | **M0–M5 代码与离线合同已落地**，但对 `prisma` 数据库只读、尚未进入生产 `compose.production.yml`，NestJS M6-a `AI_BRIDGE` 目前无任何业务调用方（`UNVERIFIED` 真实库在线联调） |
| PostgreSQL | PostgreSQL 16 + Prisma Migrate | 唯一 Schema 管理者；本地测试容器端口 (`55432`/`55433`/`5432`) 未启动，Docker 引擎在沙箱无权限连接（PG 集成 `BLOCKED`） |
| Redis | `redis>=5.2` (`backend-python/app/cache/redis.py`) | **生产几乎未用**：`apps/api/src/` 对 `REDIS_URL` 零引用；`compose.production.yml` 无 redis 服务；Python 侧仅在 `/api/v1/health` 做探活（`redis:unconfigured`） |
| AI / LLM | DeepSeek Chat Completions API（OpenAI 兼容格式） | **真实实现但默认模型名配置失效**：多处默认 `deepseek-v4-flash`（见 `deepseek-client.ts:85`、`agent-llm.ts:17`、`compose.production.yml:97`），线上曾因此出现全 503/超时，实测账号仅支持 `deepseek-flash` / `deepseek-chat`（`docs/current-sprint.md:14`） |

---

## 3. 核心业务模型与闭环核验（对照 §3.2 / §3.4）

### 3.1 核心实体真实命名与职责校验
1. **`PracticeRecord`**（`prisma/schema.prisma`）：记录单题/会话作答结果、耗时、`knowledgePointId` 及后续迁移增加的 `knowledgePointIds[]` 快照与 `gradingMode`。
2. **`UserKnowledgeMastery`**（`prisma/schema.prisma:1111`）：**知识点掌握度核心事实来源（SoT）**，包含 `version Int @default(0)` 用于乐观并发控制（OCC），由 `ScoreCenterService` 唯一写入。
3. **`UserMasterySnapshot`**（`prisma/schema.prisma:1139`）：每日掌握度派生快照（注意：Prompt 中提及的 `StudentStateSnapshot` **在 Schema 中不存在实体表**，而是内存/运行时只读投影 `StudentStateProjectionService` 的产物 `student-state.snapshot.ts`）。
4. **`WrongQuestionReview` & `ReviewSchedule`**：分别承载错题复习状态与间隔复习计划（1/3/7/14 天，`ReviewSchedule` + `ReviewAttempt`），均以 `(userId, questionId)` 为唯一键。
5. **`StudyPlan` & `StudyTask`**：承载 7 天学习计划与任务（`OnboardingPlanRepository` 通过 PG advisory lock + 事务创建），由 `Recommendation` / `TodayActions` 桥接消费。

### 3.2 核心提分闭环 8 问核验结论

| 核验问题（Prompt §3.4） | 当前真实判定 | 代码依据与关键断点 |
|---|---|---|
| 1. 能否准确记录学生练习行为？ | **已实现，有语义污染与旧单点兼容隐患** | `PracticeRecordRepository`、`AnswerReceipt` 幂等和 `LearningSession` 快照已落地；但综合题 `selfScore / maxScore >= 0.6` 直接按 `correct=true` 写入掌握度（`study.service.ts:3483-3485`），且单点兜底仍依赖 `question.knowledgePointIds[0]`（`:3500`） |
| 2. 能否识别薄弱知识点？ | **实现存在冷启动误判缺陷** | 存在新旧两套评估：`ScoreCenter` 对无作答节点设冷启动中性先验 `mastery=0.5 / recentAccuracy=0.55`（`repository.ts:34-42`），恰好触发薄弱与推荐分（`priority.ts:53-60`），违反 `null ≠ 0` |
| 3. 掌握度更新是否有合理数据依据？ | **部分合理，两项关键路径存在偏差** | `updateMasteryAfterAttempt` 按 `PRIMARY(0.18)`/`SECONDARY(0.07)` EMA 更新并带时间衰减函数 `estimateRetention`；但 `applyReview` 硬编码 `const retention = 1;` 未调用 `estimateRetention`（`score-center/service.ts:195`），且低掌握度答错目标值 `~0.38` 可能推高极低节点 |
| 4. 推荐结果是否真正与学生状态相关？ | **核心模型相关，降级回退逻辑有漏洞** | `priority.ts` 综合考频/薄弱/遗忘/难度/趋势/置顶 6 维；但 `study.service.ts:2945-2952` 题组回退可能补入无关题且不改写 `reason`；`getRecommendedReviewResourcesFromState` (`:3113-3121`) 甚至未过滤 `userId` 造成跨用户准确率串扰 |
| 5. 推荐能否转化为实际学习任务？ | **已打通并持续收敛中** | `RecommendationAction`、`StudyTask` 与 `today-actions`（处方/复习/错题三源排序 + `memory_due`）已衔接前端行动卡 |
| 6. 学习反馈能否影响后续推荐？ | **已形成闭环基础，FSRS 尚未实装主调度** | 作答/复习触发 `ScoreCenter` 与 `ReviewMasteryIntegration`；但 `fsrs-scheduler.ts` 目前主要在 Shadow 对比与记忆卡侧验证，`ReviewSchedule` 主流仍为固定阶梯+乘数 |
| 7. 能否通过测评验证学习效果？ | **基础设施在位，Verified 效果尚未成立** | `ScoreLossItem`、`buildScoreRecovery`、`TransferProbe` 已建立分层账本，但规范明确 `Verified Score Gain / 30d = UNAVAILABLE`（PRIMARY 校准样本数为 `0`，`TRANSFER_PROBE_ENABLED` 生产默认 `false`） |
| 8. AI 是否真正利用学生上下文？ | **路径割裂（新链路扎实，旧答疑与 Python Coach 割裂）** | NestJS `ContextualCoachContextAssembler` 注入 `StudentContext` + `LearningSignal` + RAG + 注入防御；但旧 `createTutorReply`（`study.service.ts:4083,4136-4161`）仍用粗粒度 `KnowledgePoint` 原始正确率、硬编码 `mistakeReason: null` 且绕过 RAG；Python `CoachService.explain` 完全不读学生上下文与数据库 |

---

## 4. 文档与代码不一致清单（依据 `AGENTS.md` §1）

1. **`docs/PROJECT_CONTEXT.md:91-93` vs 同文档 `§4` & 实际仓库**：`§10` 仍保留过时基线 **"28 个 model，20 个迁移，35 个测试文件"**，与同文件 `§4`（`54 model / 41 迁移 / 411 测试`）及仓库实测自相矛盾，且完全未登记 `backend-python/` 目录。
2. **`docs/ARCHITECTURE.md` 多处滞后**：`:41` 称 `StudyService` 为 `3655 行`（实测 **5664** 行）；`:21` 称 `App.tsx 1300+ 行`（实测 **1854** 行）；`:75` 称 `AiTutorLog（零写入）`（实测已被 `AiTutorService` 和 `AiVariantService` 写入）；架构图未涵盖 `backend-python/`、`ai-bridge/`、`score-center/`、`rag/`、`agent/`、`effectiveness/` 等后建模块。
3. **`docs/ROADMAP.md:109`**：记录的历史行数为 `App.tsx 1458 行 / StudyService 3850 行`，且将部分已由 `v13`/`v14` 和 Python 迁移覆盖的事项停留在 2026-08 描述。
4. **`docs/migration/09_M5_SHADOW_COMPARISON.md:95` & `10_P3_SSE_LANGGRAPH_EVALUATION.md:63` vs 当前实测**：两文宣称 `ruff` **0 错误**，但在当前 HEAD 运行 `ruff check --config backend-python/pyproject.toml backend-python/app backend-python/tests` 实测返回 `RUFF_EXIT=1`，在 `tests/` 目录下存在 **9 个 `I001` import 排序错误**（仅单独检查 `backend-python/app` 时返回 `0` 错误）。
5. **迁移文档命名引用偏差**：迁移文档索引/记录中曾提及 `07_EXECUTION_ROADMAP.md` 与 `11_M6_INTEGRATION_DESIGN.md`，仓库实际文件名为 `docs/migration/07_DATABASE_OWNERSHIP.md` 与 `docs/migration/11_M6_INTEGRATION_PROPOSAL.md`。
6. **根目录文档冗余与未跟踪在途物**：根目录存在 `project_understanding.md`、多份 `THEME_OPTIMIZATION_*.md` 以及工作区脏文件/未跟踪文件（`.workbuddy/`、`.zcode/`、`recommendation-exposure` 在途改动等），审计与后续开发必须严格 `AGENTS.md` RULE-12 精确操作。

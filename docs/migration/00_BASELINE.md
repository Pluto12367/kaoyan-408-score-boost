# 00 迁移前基线报告（Migration Baseline）

> 采集时间：2026-11-10；分支 `feature/v3-product-refactor`（迁移分支 `feature/python-ai-service` 自 `1cf04d34` 建立）。
> 本报告只记录**直接运行得到的事实**（OBSERVED），未运行项如实标注。

## 1. Git / 工作区基线

- HEAD：`1cf04d34`（feat: experience fixes batch）
- 在途修改（属其他工作线，本迁移**不触碰**）：
  - `M .gitignore`
  - `M apps/api/src/study/recommendation-exposure.service.ts`
  - `M docs/current-sprint.md`
  - `M test/recommendation-exposure-service.test.js`
- 未跟踪（归属不明，一律不碰）：`.workbuddy/`、`.zcode/`、`apps/web/vite.config.inspect.mjs`、
  `docs/audit/*`（5 项）、`docs/development/dsh-development-workflow.md`、
  `docs/v14-differentiation-roadmap-design.md`、`project_understanding.md`、
  `test/fsrs-hard-question-interval.test.js`、`.worktrees/`、`408-codex-handoff/` 等。

## 2. 环境基线（OBSERVED）

| 组件 | 版本 | 备注 |
|---|---|---|
| Node | v24.9.0 | 满足构建 |
| npm | 11.6.0 | workspaces |
| Python | 3.14.6（E:\Anaconda\python.exe） | backend-python 使用独立 venv |
| Docker | 29.2.0（client） | **daemon 未运行** → PostgreSQL 集成门禁 BLOCKED（除非拉起 Docker Desktop） |

## 3. 验证门禁基线（OBSERVED，命令实跑）

| 门禁 | 命令 | 结果 |
|---|---|---|
| V1 构建 | `npm run build:api` | PASS（exit 0，链式含 build:shared） |
| V2 单测 | `npm test` | **PASS：2730 / 2732 / 0 / 2，exit 0**（2 skip 为预存跳过） |
| V1 构建 | `npm run build:web` | PASS（exit 0，17.62s；chunk 体积告警为预存） |
| V3 集成 | `npm run test:integration:postgres` | **BLOCKED**：Docker daemon 未运行（环境原因，非产品原因） |

- 上述 2730 为当前工作树（含其他工作线在途修改）的实测值；账本（current-sprint §9）最近记录为
  `2661/2659/0/2`（2026-09-26）与 `2463/2461/0/2`（2026-09-12），本实测值更新且兼容（测试数随提交增长）。
- **回归判定口径**：本迁移任务结束时重跑 `npm test`，新增失败必须为 0（相对本基线）。

## 4. 现有架构事实（摘要，详见 01/02 文档）

- Monorepo：`apps/web`（React 18 + Vite，17 个 section）、`apps/api`（NestJS 10，13 个模块目录），
  `packages/shared`（共享纯函数域逻辑），Prisma Schema **54 model / 41 迁移**。
- StudyController **84 个端点**（全 API 最大迁移面）；daily-brief 31 个端点。
- 核心表唯一写方（grep 实证）：
  - `UserKnowledgeMastery` → `apps/api/src/score-center/repository.ts`（OCC `version`，:171-175）
  - `UserMasterySnapshot` → 同文件 upsert（:229）
  - `PracticeRecord` → `study/practice-record.repository.ts`
  - `LearningSession` → `study/learning-session.repository.ts`
  - `AnswerReceipt` → `study/answer-receipt.repository.ts`（幂等收据）
  - `ReviewSchedule`/`ReviewAttempt` → `study/review-schedule.repository.ts`
  - 分数账本四表 → `score-anchor/score-anchor.service.ts`；`ScoreLossItem` → `score-anchor/score-loss.service.ts:161`
- AI 现状：DeepSeek 真实调用（`AI_API_KEY`），`EMBEDDING_API_KEY` 缺失时本地确定性 embedding；
  Redis **未被实际使用**（仅 startup-validation 提及）。

## 5. 对迁移的直接影响

1. Python 服务阶段 3 不依赖 Redis 即可交付（Redis 在现系统中无真实消费者）。
2. PostgreSQL 集成证据需要 Docker Desktop 运行；当前 BLOCKED 记录在案。
3. 迁移不触碰 Node 侧任何文件 → 回归风险主要来自"未提交文件误入提交"，用精确 `git add` 控制。

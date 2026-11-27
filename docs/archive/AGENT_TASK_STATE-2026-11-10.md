> **HISTORICAL（2026-11-25 归档）**：本文记录 2026-11-10 Python AI 迁移的会话状态，已被 `docs/migration/08_MIGRATION_PROGRESS.md` 超越。保留作历史证据，不作为当前状态入口。

# AGENT_TASK_STATE.md — Python AI 架构升级与自主迁移（会话恢复状态文件）

> 依据任务书 §十二 创建。每完成一个重要步骤即更新。最近更新：2026-11-10。

## 1. 总体目标

在保留 NestJS 核心业务与 React 前端的前提下，渐进式建立 Python FastAPI AI 服务
（AI / RAG / Agent / 模型评测 / 算法对照），通过明确 API 契约与现有系统协作，
最终通过任务书 §十三 全部验收标准。

## 2. 关键约束（本任务与仓库规则的合成）

- **初始阶段 Python 服务对 PostgreSQL 只读**，不引入 Alembic 管理既有 Schema
  （Prisma 是唯一 Schema 管理者）。任何新表 / Schema 变更 = STOP，等 Owner。
- **不新建第二套 Mastery SoT**：`UserKnowledgeMastery` 唯一写方仍是 NestJS
  `ScoreCenterService.applyAttempts/applyReview`；Python 算法实现先做对照 + Shadow Mode。
- 生产部署（RULE-13）、真实 AI API Key 外呼验证、破坏性操作 = STOP。
- 工作区在途文件（recommendation-exposure.service.ts 等 4 个修改 + 未跟踪文档、
  .workbuddy/、.zcode/、project_understanding.md 等）属于其他工作线，禁止触碰。

## 3. 阶段进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| 0 | 工作区/Git 基线 + 隔离分支 `feature/python-ai-service`（自 1cf04d34） | DONE |
| 1 | 全面审计 → docs/migration 01-04（4 路代码调研 + path:line 实证） | DONE |
| 2 | 目标架构设计 → docs/migration 05-07 | DONE |
| 3 | Python 工程（FastAPI 骨架 + 健康检查 + 22 pytest + ruff + uvicorn 实启动 4 态验证） | DONE |
| 4 | AI 模块迁移（P0 客户端 → P1 RAG → P2 Coach → P3 Agent） | **P0-P3 第一迭代全部 DONE + 真实栈验证**（68 测试；P3 续 SSE/LangGraph 评估完成：均不引入，见 docs/migration/10） |
| 5 | 算法迁移（Mastery/推荐/FSRS Shadow 对照） | **DONE（Shadow 对照 PASS）**：127 金标准案例，0 语义差异（13 ULP 平台差异已归因）；见 docs/migration/09 |
| 6 | 服务间集成（认证、超时、降级；触碰 NestJS 侧需另立任务） | **M6-a DONE**（Owner 已批准；ai-bridge 模块 + AI_BACKEND 开关默认 local + 22 node:test + 真实栈 E2E 三路径 PASS；见 docs/migration/08 M6-a 节。M6-b 流量切换待 Owner） |
| 7 | 自动化测试扩展（契约/并发/安全） | PENDING |
| 8 | 最终交付（09-11 文档 + 部署验证） | PENDING |

## 4. 已完成（本文件创建时）

- 环境基线：Node 24.9.0 / npm 11.6.0 / Python 3.14.6（E:\Anaconda） / Docker 29.2.0（daemon 未运行）。
- Startup Contract 文档全部读取（AGENTS / current-sprint 顶部账本+§1-§9 / PROJECT_CONTEXT / ARCHITECTURE / development-protocol / verification-gates / score-mastery-evidence-semantics / observed-derived-proxy）。
- 基线验证链（npm build:api && npm test && build:web）后台执行中。
- 分支 `feature/python-ai-service` 已建立。
- backend-python/ FastAPI 骨架（健康检查 / 统一响应 / 配置 / 日志 / pytest）。

## 5. 正在执行

- 阶段 1 审计（4 路并行调研，其中 2 路因并发额度失败待重跑）。
- 阶段 3 Python 工程骨架（venv + 依赖安装 + 实启动验证）。

## 6. 尚未执行

- docs/migration/01-11 全部文档；算法对照测试集；RAG/Coach/Agent 实现；集成与部署。

## 7. Git 状态

- 分支：`feature/python-ai-service`（基于 `1cf04d34`）。
- 已提交检查点：
  - `eefbcc66` feat(python): FastAPI AI service skeleton（阶段 3，29 文件）
  - `affcc518` docs(migration): phase 0-3 audit/design/progress（10 文件，amend 后哈希）
  - M4-P0 模型客户端检查点（本次会话第三次提交，哈希见 `git log --oneline -3`）
- 未推送（本地提交，等待 Owner 审查；推送需 Owner 指示）。
- 其他工作线在途文件（.gitignore / recommendation-exposure.service.ts / current-sprint.md /
  recommendation-exposure 测试 / 各未跟踪文档）一律未触碰。

## 8. 最近测试结果

- **基线链（Node 侧，OBSERVED 2026-11-10）**：`npm run build:api` PASS；`npm test` **2730/2732/0/2 exit 0**；`npm run build:web` PASS（17.62s）。详见 `docs/migration/00_BASELINE.md`。
- Python 侧：pytest **191 passed, 5 skipped**；ruff 0 错误（OBSERVED 2026-11-10，M5 后）。
- M6-a 后 Node 侧：`npm test` **2752/2754/0/2 exit 0**（+22 ai-bridge 测试，NEW REGRESSION=0）；
  `build:api` PASS；`test:integration:postgres` FAIL（PRE-EXISTING `:3175`，非本任务引入）。
- M6-a 真实栈 E2E（真实 uvicorn + 真实 HTTP）：401 错 token 显式抛出 / Python 不可达
  network 显式失败 / 真模型调用 usage={12,32,44} OBSERVED，costUsd=null（未配单价）。
- RAG 金标准（OBSERVED，dev 库 `kaoyan408-dev-pg` 端口 **55433**）：hit@5=0.99 / MRR=0.985
  （n=100，自检索上界，见 08 文档）。
- M5 Shadow（OBSERVED）：127 金标准案例，108 位级一致 + 13 ULP（confidence 字段）
  + 0 语义失败。

## 9. 已知 Bug / 阻塞

- Docker daemon 未运行 → `npm run test:integration:postgres` 预计 BLOCKED（除非拉起 Docker Desktop）。
- 账本预存债务：`scripts/integration-postgres.mjs:1254` 断言失败属 HEAD 预存（current-sprint §8 已登记），非本任务引入。
- 沙箱并发额度限制：后台审计 agent 曾失败 2/4，需择机重跑。
- Python 3.14 wheel 兼容性风险：asyncpg/sqlalchemy 轮子若缺失需降级方案（psycopg3 或版本 pin）。

## 10. 下一步具体执行命令

```bash
# Python 依赖安装（backend-python/ 下）
python -m venv .venv && .venv/Scripts/python.exe -m pip install -r requirements.txt
# 单元测试
.venv/Scripts/python.exe -m pytest -q
# 实启动验证
.venv/Scripts/python.exe -m uvicorn app.main:app --port 8100   # 然后 curl http://127.0.0.1:8100/health
```

## 11. 当前进度与验收状态

- 总体验收：**PARTIALLY_COMPLETED**（阶段 0 完成；阶段 1/3 进行中；4-8 未开始）。
- 最终状态只能是 DONE_AND_VERIFIED / PARTIALLY_COMPLETED / BLOCKED，禁止虚报。

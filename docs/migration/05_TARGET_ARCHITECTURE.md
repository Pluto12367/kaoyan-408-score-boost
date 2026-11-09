# 05 目标架构（Target Architecture）

> 状态：Design Gate 产物（阶段 2）。批准依据 = Owner 任务书《408 Python AI 架构升级与自主迁移》
> （明确授权渐进式建立 Python AI 服务、保留 NestJS、算法迁移走对照+Shadow）。
> 本文不得引入任务书之外的语义变更；任何 Schema 变更仍是 Owner Gate（RULE-14）。

## 1. 目标拓扑

```
                    ┌────────────────────────────┐
  React 18 + Vite   │  NestJS API (:3000)         │   Python FastAPI AI 服务 (:8100)
  apps/web ────────▶│  核心业务 / 判题 / 掌握度     │◀──┐ backend-python
  （保持现状）        │  = SoT 唯一写方              │   │  AI / RAG / Agent / 评测
                    └──────────┬─────────────────┘   │  算法对照(Shadow)
                               │                     │
                    ┌──────────▼─────────────────────▼──┐
                    │        PostgreSQL 16（唯一事实库）   │
                    │  Prisma = 唯一 Schema 管理者        │
                    └───────────────────────────────────┘
                          （Redis：可选，见 07 文档）
```

- 前端只认识 NestJS（阶段 6 之前不直连 Python；未来直连也要经网关，Key 不落前端）。
- NestJS ↔ Python 通过明确的 HTTP API 契约（06 文档）+ 服务间 token 认证。
- PostgreSQL 为唯一事实来源；Python 初始阶段**只读**。

## 2. 目录结构（已按此落地 backend-python/）

```
backend-python/
  app/
    api/v1/        # 路由（health 已实现；后续 ai/rag/agents）
    core/          # config(Spydantic Settings) / logging / errors / responses / request_context
    database/      # SQLAlchemy 2.0 async 引擎（只读策略）+ 探活
    cache/         # Redis（可选预留）
    schemas/       # 对外契约模型（camelCase）
    ai/            # 阶段 4 P0：模型客户端封装（规划）
    rag/           # 阶段 4 P1：检索（规划）
    agents/        # 阶段 4 P3：工作流（规划）
    mastery/       # 阶段 5：算法对照实现（规划，Shadow-only）
  tests/           # pytest（HTTP 层契约测试已落地）
  pyproject.toml / requirements.txt / Dockerfile / .env.example
```

## 3. 技术栈与选型理由

| 组件 | 选择 | 理由 |
|---|---|---|
| Web 框架 | FastAPI 0.115+ | 任务书指定；OpenAPI 文档免费获得 |
| 配置 | pydantic-settings | 类型安全；可选依赖显式 None（RULE-06） |
| ORM | SQLAlchemy 2.0 async + asyncpg | 任务书指定；只读起步不需要 Alembic |
| Redis | redis-py asyncio | 预留（现系统无真实消费者，见 07） |
| 测试 | pytest + pytest-asyncio + httpx(ASGI) | 零浏览器依赖可跑 CI |
| Alembic | **暂不引入** | Prisma 是唯一 Schema 管理者；Python 需要新表时走 Owner Gate 再引入 |
| LangGraph / sklearn / PyTorch | **按需后置** | 任务书原则：无明确需求不堆砌依赖 |

## 4. 架构原则（与任务书 §四.7 逐条对应）

1. React 前端保持现状 —— 本任务零前端改动。
2. NestJS 继续承担成熟核心业务 —— 本任务零 Node 侧改动。
3. Python 优先承担 AI / RAG / Agent / 模型评测。
4. 双后端经 06 文档契约通信；契约变更须更新文档。
5. PostgreSQL 为核心；Python 只读起步。
6. Redis 用途与生命周期见 07 文档（当前：无强制用途）。
7. 禁止双后端无约束写同一业务记录 —— 见 07 所有权矩阵。
8. 每张表有唯一写方（07 文档矩阵，全部经 grep 实证）。
9. Prisma 唯一 Schema 管理者；Python 不建表不改表。
10. 不修改既有核心数据语义（Score/Mastery/Evidence 语义文档冻结）。

## 5. 分阶段里程碑（对应任务书 §六-§八）

| 里程碑 | 交付物 | 本文件状态 |
|---|---|---|
| M3 工程骨架 | FastAPI + 健康检查 + pytest | 已实现（见 08 进度） |
| M4-P0 模型客户端 | provider 封装/超时重试/用量日志 | 规划 |
| M4-P1 RAG | 检索管道 + 评测 | 规划 |
| M4-P2 AI Coach | 状态读取 + RAG 增强回答 | 规划 |
| M4-P3 Agent | 工具型工作流 + 审计日志 | 规划 |
| M5 算法对照 | Mastery/推荐 Python 影子实现 + 差异报告 | 规划 |
| M6 集成 | 服务间认证 + NestJS→Python 调用 + 降级 | 规划 |
| M7/M8 测试与交付 | 契约/并发/安全测试 + 部署文档 | 规划 |

## 6. 回滚方案

Python 服务为**纯增量**：任何阶段删除 `backend-python/` 目录 + 迁移分支即完全回滚；
NestJS / Prisma / 前端零改动，不存在数据回滚问题（Python 阶段只读）。

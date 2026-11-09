# backend-python — 408 AI 服务（FastAPI）

NestJS 核心业务之外的 Python AI 服务（AI / RAG / Agent / 算法对照）。
当前状态：**阶段 3 工程骨架**（健康检查 / 统一响应 / 配置 / 日志 / pytest）。
架构与边界见 `docs/migration/05_TARGET_ARCHITECTURE.md`、`06_API_CONTRACTS.md`、`07_DATABASE_OWNERSHIP.md`。

## 本地运行

```bash
cd backend-python
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt   # Windows
# Linux/macOS: .venv/bin/python -m pip install -r requirements.txt

cp .env.example .env          # 按需填写 DATABASE_URL / AI_API_KEY 等（.env 不入库）

.venv/Scripts/python.exe -m uvicorn app.main:app --port 8100
# 探活：curl http://127.0.0.1:8100/health            → {"status":"ok"}
# 依赖：curl http://127.0.0.1:8100/api/v1/health     → 信封 + 各依赖 up/down/unconfigured
# 信息：curl http://127.0.0.1:8100/api/v1/info       → 版本与 feature flags（无秘密）
# 文档：http://127.0.0.1:8100/docs（OpenAPI）
```

## 测试与质量

```bash
.venv/Scripts/python.exe -m pytest -q          # 单元/契约测试（HTTP 层用探活替身）
.venv/Scripts/python.exe -m ruff check app tests
```

## 环境变量

见 `.env.example`。要点：

- `DATABASE_URL` 可选；`postgresql://` 会自动规范化为 `postgresql+asyncpg://`。
- 所有依赖**未配置 = unconfigured**（健康检查如实报告，绝不伪造默认值）。
- `AI_API_KEY` 只进本机 `.env`，禁止提交 Git；前端与 NestJS 不持有模型 Key。

## 目录

```
app/
  api/v1/     路由（health / info / ai；后续 rag / agents）
  ai/         模型层：provider 抽象、DeepSeek 客户端（重试/超时/用量/成本）、显式 Mock
  core/       config / logging / errors / responses / request_context
  database/   SQLAlchemy 2.0 async 引擎（初始阶段只读）+ 探活
  cache/      Redis（可选预留）
  schemas/    对外契约模型（camelCase）
tests/        pytest 契约测试
```

## 边界（务必遵守）

1. Prisma 是唯一 Schema 管理者：本项目**不建表、不改表、不用 Alembic 管 Schema**。
2. `UserKnowledgeMastery` 唯一写方是 NestJS `ScoreCenterService`；Python 算法实现仅 Shadow 对照。
3. 生产部署由 Owner 执行（RULE-13）。

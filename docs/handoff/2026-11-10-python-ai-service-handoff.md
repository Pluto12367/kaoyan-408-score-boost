# Python AI 服务交接文档（2026-11-10）

> 交接人：Python AI 迁移 Agent；接收人：下一个 Agent / Owner。
> 恢复入口：本文档 + `AGENT_TASK_STATE.md` + `docs/migration/08_MIGRATION_PROGRESS.md`。
> 事实来源优先级：代码 > 本文档 > 其他叙述。所有门禁结论按 RULE-15 五词标注。

## 1. 交接范围与当前状态

**任务**：《408 Python AI 架构升级与自主迁移》（任务书 §一~§十四）。

| 阶段 | 状态 | 说明 |
|---|---|---|
| 0 基线与隔离分支 | DONE | `feature/python-ai-service`（自 `1cf04d34`） |
| 1 全面审计 | DONE | `docs/migration/01-04`（path:line 实证） |
| 2 目标架构设计 | DONE | `docs/migration/05-07` |
| 3 Python 工程骨架 | DONE | FastAPI + 健康检查 + 契约测试 |
| 4-P0 模型客户端 | DONE + 真实验证 | DeepSeek 真实调用 PASS（usage OBSERVED） |
| 4-P1 RAG（第一迭代） | DONE | 混合检索 + parity embedder + 评测 harness；金标准数字**待带标注语料** |
| 4-P2 AI Coach | DONE + 真实验证 | `/api/v1/coach/explain`（RAG 增强 + guardrail） |
| 4-P3 Agent（第一迭代） | DONE + 真实验证 | `/api/v1/agent/run`（function-calling 循环） |
| 5 算法 Shadow 对照 | NOT STARTED | 对照测试集提取计划见 `03_MODULE_MAPPING.md §4` |
| 6 服务间集成 | NOT STARTED | 需改 NestJS 侧 → 另立任务 + Owner 批准 |
| 7 测试扩展 | PARTIAL | 68 pytest；并发/安全/契约 fuzz 未做 |
| 8 最终交付 | PARTIAL | 交接文档=本文；09-11 号文档待 M5-M8 后出具 |

**总体验收：PARTIALLY_COMPLETED**（不虚报完成）。

## 2. 分支与检查点（恢复方法）

```bash
git checkout feature/python-ai-service
git log --oneline -7
# eefbcc66 → affcc518 → ee195595 → 28c72c50 → 758d1842 → 8d966bc2（HEAD 附近，以实际为准）
# 全部本地提交，未推送（推送需 Owner 指示）
```

## 3. 架构与核心不变式（接收人必须遵守）

1. **Python 服务对 PostgreSQL 只读**；Prisma 是唯一 Schema 管理者（无 Alembic、零建表）。
2. `UserKnowledgeMastery` 唯一写方 = NestJS `ScoreCenterService`（OCC version）；**Python 无任何写路径**。
3. Agent 工具白名单只读 3 项（search_knowledge / get_student_profile / list_weak_nodes），
   **无写工具**；StudyTask 写方仍在 NestJS（07 文档 §1）。
4. 所有数字保留量级类别（RULE-05）：mastery=PROXY、usage=OBSERVED、costUsd=DERIVED（单价双侧齐备才算）、
   缺失=null+原因（不伪造 0）；"Verified Score Gain" 禁用（RULE-11）。
5. Mock/降级必须显式：`AI_PROVIDER=mock` 才启用 Mock；未配置依赖 → 503 `not_configured`（不静默回退）。
6. SERVICE_TOKEN 门禁：`/api/v1/ai|rag|coach|agent/*` 全部需要；未配置 token → 503；错误 → 401。

## 4. 端点清单（代码即契约，详见 06 文档）

| 端点 | 说明 |
|---|---|
| GET /health | liveness（裸 `{"status":"ok"}`） |
| GET /api/v1/health | readiness：依赖 up/down/unconfigured 三态；任一已配置依赖 down → 503 |
| GET /api/v1/info | 版本 + 布尔 feature flags（无秘密） |
| POST /api/v1/ai/chat/completions | 模型代理：{messages, temperature?, maxTokens?} → {content, usage, costUsd…} |
| POST /api/v1/rag/search | 混合检索：{query, topK?} → {results[{nodeId,title,score,chunks[]}]} |
| POST /api/v1/coach/explain | 错题解释：{stem, options?, answer?, analysis?, selectedAnswer?} → {content, citations[], source:"llm+rag"} |
| POST /api/v1/agent/run | 工作流：{message, userId?} → {mode: llm|workflow, steps[], answer{summary,focusNodes,suggestions}, fallbackReason} |

统一信封：`{code, message, data, requestId}`（camelCase）；`/health` 例外。

## 5. 如何运行与测试

```bash
cd backend-python
# 单元/契约测试（密闭，不读 .env、不连库）
.venv/Scripts/python.exe -m pytest -q          # 68 passed
.venv/Scripts/python.exe -m ruff check app tests scripts

# 启动（读取 backend-python/.env：AI_API_KEY 已由 Owner 配置）
SERVICE_TOKEN=local-dev-token .venv/Scripts/python.exe -m uvicorn app.main:app --port 8100
# OpenAPI 文档：http://127.0.0.1:8100/docs

# RAG 评测 harness（金标准 = QuestionKnowledgeNodeTag 标注题）
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test \
  .venv/Scripts/python.exe -I scripts/eval_rag.py --limit 100 --top-k 5
```

真实调用示例（httpx，避免 Git Bash 中文 body 编码问题）见 `08_MIGRATION_PROGRESS.md` 真实验证节。

## 6. 门禁记录（RULE-15）

| 门禁 | 结果 |
|---|---|
| Node 侧 build:shared/api/web + npm test | PASS（2730/2732/0/2，NEW REGRESSION=0；本任务零 Node 改动） |
| `test:integration:postgres` | **FAIL（PRE-EXISTING）**——`scripts/integration-postgres.mjs:3175` 断言失败，与账本 2026-09-07 登记一致 |
| Python pytest | PASS（68 passed） |
| ruff | PASS（0 错误） |
| 真实 DeepSeek 模型调用 | PASS（coach 327 tokens/2.8s；agent mode=llm + 3 工具调用） |
| 真实 PostgreSQL 探活 | PASS（四态：unconfigured/连接拒绝/认证失败/up-170ms） |
| RAG 金标准 hit@5/MRR | **UNAVAILABLE**——测试库无 `QuestionKnowledgeNodeTag` 行（insufficient_data: sample=0，harness 已就绪） |
| 真实向量 embedding | **UNVERIFIED**——DeepSeek 无 /embeddings 端点，需另配 EMBEDDING_API_KEY |
| Python Dockerfile 构建 | **UNVERIFIED**——未执行 docker build |
| LangGraph/SSE 流式 | **NOT STARTED**（P3 续） |

## 7. 重要发现与决策记录

1. **TS embedding 上游 quirk**：`embedding-provider.ts:209-241` 的 `/g` 正则使英文单词永不分词
   （纯英文文本→零向量）。Python **按 parity 镜像**（跨语言 node -e 锚点钉死：7 slot、1/√7）；
   改进属算法变更，须 Owner 单独决策。
2. **无 LangGraph 决策（P3 第一迭代）**：裸 function-calling 循环 + 步数/时限/审计日志，
   镜像 NestJS agent 设计；可解释性强、零新依赖。LangGraph（状态机/checkpoint）与 SSE 流式留给 P3 续。
3. **真实 .env 污染单测**：Owner 配 key 后 `backend-python/.env` 真实存在（PORT=3000 等），
   Settings 默认读 .env 导致 2 个 config 测试回归失败 → 测试改用 `Settings(_env_file=None)` 密闭（hermetic）。
4. **`build:api` 清空 dist 地雷**：与 `npm test` 并行会假失败 → 门禁必须串行（已实测踩中）。
5. **Agent 诚实语义实证**：工具失败回填后，真实 LLM 在答案中主动披露证据缺口
   （"未能读取学生档案（用户不存在）……基于通用知识框架"），RULE-06 纪律经 prompt+回填传导到模型输出。
6. env 文件插曲：Owner 曾把根目录模板复制为 `.env - 副本.env`，已移正（key 零回显）。

## 8. 阻塞与待 Owner 事项

1. **dev 数据库（localhost:5432）未运行** → RAG 金标准指标 BLOCKED；启动后跑 §5 评测命令即出真实 hit@5/MRR。
2. **EMBEDDING_API_KEY**（可选）：启用真实向量检索（DeepSeek 不提供）。
3. **AI_PRICE_* 单价**（可选）：costUsd 出数字。
4. **推送与合并**：全部检查点未 push；合回 `feature/v3-product-refactor` 由 Owner 决定。
5. `docs/current-sprint.md` 账本更新被在途修改占用，本任务未触碰；冻结解除后需补记。

## 9. 下一步路线（按面试价值排序）

1. **RAG 评测真实数字**（dev 库启动后 10 分钟）→ README 贴 hit@5/MRR。
2. **P3 续**：SSE 流式 + LangGraph 状态机/checkpoint + 多轮记忆。
3. **M5 算法 Shadow 对照**：mastery EMA / classifyAction / composeDailyPlan / FSRS 的 Python 实现
   + 金标准 deepEqual（提取计划见 03 文档 §4）——工程素养差异化叙事。
4. **MCP server**：把学习系统工具暴露为 MCP（生态加分项）。
5. **M6 集成**（需 Owner 批准的新 NestJS 任务）：NestJS→Python 调用模块 + 降级路径。

## 10. 文件归属保护（在途文件零触碰）

- 其他工作线在途：`.gitignore`、`apps/api/src/study/recommendation-exposure.service.ts`、
  `docs/current-sprint.md`、`test/recommendation-exposure-service.test.js` + 全部未跟踪文件
  （`.workbuddy/`、`.zcode/`、`docs/audit/*`、`project_understanding.md`、`test/fsrs-*.test.js` 等）。
- 本任务只新增：`backend-python/**`、`docs/migration/**`、`docs/handoff/2026-11-10-python-ai-service-handoff.md`、
  `AGENT_TASK_STATE.md`。提交一律按清单精确 `git add`。

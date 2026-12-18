# 408 智能提分系统 — AI / RAG / Agent / 推荐专项审计报告（AI_MODULE_AUDIT）

- **审计基准**：`2026-11-27`｜`feature/python-ai-service` @ `729e120d`
- **核验范围**：严格对照 Prompt §4.4 逐项检查双端实现（NestJS `apps/api/src/` 与 FastAPI `backend-python/app/`）。核心结论：**基础工程防护优于平均 AI 演示项目（防注入、白名单工具、诚实降级、四层指标口径约束皆有真代码），但存在 3 个高危缺陷与 2 个闭环断裂。**

---

## 1. RAG 检索增强生成专项审计

| 环节 | NestJS 实现现状 (`apps/api/src/rag/`) | Python 实现现状 (`backend-python/app/rag/`) | 审计判定与核心问题 |
|---|---|---|---|
| **文档加载与解析** | `knowledge-corpus.loader.ts` 加载活跃 `KnowledgeNode`（含二级 `chapterPath`）、`KnowledgeRelation` 及带 `analysis` 的当前 `Question`（`take: 2000`） | `corpus_loader.py` 直连 PG 只读 SQL 加载完全对齐的 3 类实体与金标准集 `load_gold_set` | **真实可用**（注意：`knowledge-corpus.loader.ts:78` 对题库截取前 2000 条，随题库膨胀需注意分页/全量筛选） |
| **Chunk 切分策略** | `knowledge-corpus.ts` 按结构化实体自然分块：`node_overview`（路径+标题+重要性/难度）、`node_relations`（前置/关联网络）、`question_analysis`（题干+解析） | `corpus_loader.py` 生成同构 `RagChunk`（`source`, `node_id`, `subject`, `text`） | **合理且符合知识图谱场景**；尚未覆盖长文档/教材 PDF 章节级滑动窗口切片 |
| **Embedding 向量化** | `embedding-provider.ts` 支持本地确定性 512 维特征哈希 (`LocalDeterministicEmbeddingProvider`) 与外部 OpenAI 兼容远程 Provider；**P0 Bug**：`WORD_REGEX` 配 `g` 标志致 `.match()` 永远漏掉 `.index`，**全部英文/数字 Token 被忽略** | `embedding.py` 的 `DeterministicEmbedder` 明确注释镜像 TS 这一 bug (`# 非中文字符：镜像 TS quirk`)；`RemoteEmbedder.embed` 定义为 **`async def`** | **严重缺陷**：①`rag/service.py:89,104` **同步调用 `self._embedder.embed(...)` 漏掉 `await`**，开启 `EMBEDDING_API_KEY` 必崩溃；②中文 bigram/unigram 尚可，**英文缩写 (`TCP`/`LRU`/`OS`/`CPU`/`SQL`) 全退化为零向量** |
| **向量存储与索引生命周期** | `vector-store.ts` (`InMemoryVectorStore`) 用 `Map` + L2 归一化余弦点积暴力 Top-K，注释注明 `<10K chunks` 可用、未来迁 `pgvector`；`learning-rag.ts` 增加术语词表 Query Rewrite + 1-hop `KnowledgeRelation` 图扩展 + 掌握度重加权 | `store.py` 使用纯 Python `VectorIndex` + `BM25Index` 并由 `service.py` 按 `0.7 / 0.3` 归一化加权混合融合；`service.py:72-86` TTL 过期判定有缺陷：**TTL 过期后 `if self._corpus is None:` 跳过重新从数据库拉取新语料**，且无 `asyncio.Lock` 防并发冷构建 | **混合检索原型已在位但有明显落差与缺陷**：Python TTL 重载失效且缺少 TS 端的 Query Rewrite/图扩展与并发锁；双方均未迁入持久化 `pgvector` |
| **Metadata Filter** | `VectorSearchOptions` 支持 `subject` 过滤 (`vector-store.ts:29,66`) | `store.py` / `rag.py` **未支持按 `subject`、`nodeType` 过滤** | 相比 TS 端出现功能倒退 |
| **Reranking（重排）** | `learning-rag.ts` 仅基于余弦+n-gram关键词融合与掌握度/1-hop 关系做规则重加权，无 Cross-Encoder/LLM Reranker | `service.py:108-121` 仅作向量(`0.7`)+BM25(`0.3`) 线性归一化融合与节点最大分归并 | **无深度学习/Cross-Encoder 精排**（后续可在双路召回之上引入 RRF 与轻量 Reranker，并先补 Python 端图扩展与 `subject` 过滤） |
| **Context Assembly 与引用溯源** | 检索结果携带 `nodeId`/`title`/`chapterPath`/`chunk.kind`，供给 `ContextualCoach` 和 `StudyAgent` 引用并接受 `validateKnowledgeCitations` 校验 | `/api/v1/rag/search` 返回 `nodeId`/`title`/`chunks`/`score` | **较扎实**，节点级溯源清晰，无“假引用”路径 |
| **检索质量评测** | 暂无独立自动化离线评测脚本 | `backend-python/scripts/eval_rag.py` + `metrics.py` 实现了 `Hit@K`、`MRR`、`p50/p95 latency` 与 `insufficient_data` 诚实披露 | **设计规范但缺乏实跑基准**：`eval_rag.py` 题干自检索所属题目解析（源码注释已诚实说明属 self-retrieval 上界偏差），且本仓无 `DATABASE_URL` 运行输出基线记录 |

---

## 2. Agent 智能体专项审计

| 能力项 | NestJS 实现 (`apps/api/src/agent/`) | Python 实现 (`backend-python/app/agents/`) | 审计判定与核心问题 |
|---|---|---|---|
| **Agent Loop & Planning** | `study-agent.service.ts` 自定义多轮 Tool Calling 循环（结合 `supervisor.service.ts` 与 `plan-validator.ts`） | `agents/service.py` 纯异步 `for step in range(max_steps)`（默认 `max_steps=4`）OpenAI tool-calling 循环；文档 `10_P3` 明确决策暂不引入 LangGraph | **务实简洁**，可控性高，避免为简历堆依赖引入重型编排框架 |
| **Tool Calling 与权限隔离** | **白名单只读 工具**（`get_student_profile`, `list_weak_nodes`, `search_knowledge` 等）；`agent-tools.ts:140,146` **强制使用上下文认证 `userId`**，控制器拒绝请求体传 `userId` (`agent.controller.ts:37`) | 同名 3 个只读工具，但 **存在严重 IDOR 越权 Bug**：`agents/service.py:127-138` 执行 `args.get("userId") or user_id` 允许 LLM 工具参数劫持查询他人数据！ | **TS 合规，Python P0 高危越权** |
| **Memory & State** | `learning-memory.service.ts` 提取持久侧学情摘要 | 仅单请求内消息数组 `messages`，无跨请求记忆与 Redis checkpoint | Python 无会话状态记忆（在当前“规划助手”定位下可接受，但面试中须讲清区别） |
| **Error Recovery &护栏** | `agent-guard.ts` 完整实现输入长度/控制字符清洗、10 条中英文 Prompt Injection 正则检测、防御前缀包裹、节点 ID 引用合规校验、未知降级；超出步数/超时触发规则化工作流 fallback | 有步骤上限 `max_steps` 兜底与故障工作流 fallback，但 **降级代码崩溃并被吞异常**：`:170` 调用 `list_weak_nodes(engine, None)` 触发 `tools.py:113` `ValueError` 后被 `except Exception: pass` 静默忽略 | **Python 端降级路径失效（P0 级故障）** |
| **超时、重试与限流** | TS `DeepSeekClient` **无自动退避重试**；前端依赖 Nest 全局 `ThrottlerGuard` (60/min) | Python `DeepSeekProvider` 支持 `max_retries=2`、指数退避+随机抖动、`429 Retry-After` 尊重、结构化错误分类 (`ModelTimeoutError` 等) | Python LLM 底层传输可靠性明显优于 TS |

---

## 3. Recommendation Engine（推荐引擎）专项审计

- **输入特征与公式（`packages/shared/src/score-center/priority.ts`）**：
  - 6 维加权评分：`examValue (0.37) + weakness (0.32) + forgetting (0.16) + difficulty (0.07) + trend (0.05) + pinned (0.03)`；
  - 考前天数三阶段动态乘子：`daysToExam <= 45` 强化考频(`1.18`)与薄弱(`1.12`)，`<= 150` 轻微加权，`> 150` 适度偏重难度与学习扩展；
  - 行动分类 `classifyAction` (`plan.ts:36-43`)：`WRONG_QUESTION`（近错≥2）> `REVIEW`（forgetting≥0.55）> `LEARN`（mastery<0.45）> `MOCK`（冲刺且已掌握≥0.75）> `PRACTICE`；支持前置依赖替换、36h 冷却抑制（`COOLDOWN_SCORE_FACTOR = 0.55`）及学科配额。
- **核心缺陷（直接关联 P0 提分可信度）**：
  1. **冷启动“无数据被误判为薄弱”**：`repository.ts:34-42` `NEUTRAL_MASTERY` 设 `mastery=0.5, recentAccuracy=0.55`；`priority.ts:53-60` 直接将其折入 `weakness`；`recommendation.service.ts:259` 对 0 作答输出默认整体正确率 `55`。
  2. **遗忘组件与主更新脱节**：`score-center/service.ts:195` 在 `applyReview` 硬编码 `const retention = 1;` 而非调用真实 `estimateRetention`。
  3. **老引擎补题失真**：`study.service.ts:2945-2952` `getRecommendedPracticeSetFromState` 推荐题数不足时随机/顺序补全无关题目却不修正原因文案。
  4. **推荐效果离线/在线评测未形成观测闭环**：虽已建 `RecommendationExposureService` 与 `Verified Score Gain` 字段架构，但 PRIMARY 真实提分校准样本为 `0`，效果只能停留在曝光/点击（Proxy/Activity）层面。

---

## 4. AI Coach / Tutor / Large-Question Estimator 专项审计

| 功能面 | 真实能力核验 | 事实依据与关键缺口 |
|---|---|---|
| **NestJS `ContextualCoachService`（新版情境教练）** | **唯一真正闭环融合全上下文的 AI 服务**：消费 `StudentContext` + `LearningSignal` + prompt 边界防线 + schema 严格校验 + 模板保底 + `AiMetrics` 上报 | `contextual-coach-context-assembler.service.ts:32-35` 存在两次调 `getSnapshot` 的重复查询；`DEFAULT MODEL` 受全局环境配置影响 |
| **NestJS `AiTutorService` / `createTutorReply`（单题答疑）** | 四层模板+追问+落库 `AiTutorLog`，**但能力割裂** | `study.service.ts:4083,4136-4161` 查旧 `KnowledgePoint`、绕过 `RagModule`、硬编码 `mistakeReason: null`；`ai-tutor.service.ts:88-96` 未记录 `AiMetricsService`，异常直接抛 503 |
| **NestJS `LargeQuestionService`（AI 大题逐点估分）** | **Prompt 数据块防注入隔离 + Rubric 确定性算分**（LLM 只判点是否命中 boolean，总分由 rubric 计算），学生确认后写 `ai_assisted_self` 记入 `PROXY` 层 | `aiQuotaByUser` 用进程内内存 `Map` (`large-question.service.ts:96-97`) 限额，未持久化或入 Redis；真实高可用待切至统一可靠 LLM 客户端 |
| **Python `CoachService` (`/api/v1/coach/explain`)** | 具备 `AgentGuard` 风格的输入清理与 RAG 检索拼接 | **未达到可接替 TS 的完备度**：不读 PG 学情（无 `StudentContext`）、不支持多轮追踪上下文、未实现 `idempotencyKey` 幂等重放 (`coach/service.py:30-38`) |
| **输出质量评测** | `apps/api/src/ai-metrics/` 提供延迟/token/降级率/成功率指标记录；Python 侧新增了按配置单价精确计算 `costUsd` | **缺乏自动化 LLM-as-a-Judge 或固定金标准题集评测回归脚本**（目前只能靠 Mock Transport 单测结构与容错，真实 DeepSeek 输出效果 `UNVERIFIED`） |

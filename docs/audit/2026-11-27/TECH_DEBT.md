# 408 智能提分系统 — 技术债务清单（TECH_DEBT）

- **审计基准**：`2026-11-27`｜`feature/python-ai-service` @ `729e120d`
- **排序原则**：严格按 §5.2 优先级：**P0（安全漏洞与闭环正确性阻断）> P1（核心工程可靠性、AI 可用性与阻塞型债务）> P2（AI 质量增强与模块化拆解）> P3（求职锦上添花、文档卫生与工程规范）**。
- **格式**：每条均包含 §4.5 规定的 7 项元数据。

---

## P0 级技术债务（必须优先修复，严禁绕过）

### TD-01 · 内存版复习资源推荐未校验 `userId` 导致跨用户数据串扰
- **问题描述**：`getRecommendedReviewResourcesFromState` 在遍历 `this.records` 计算某知识点历史正确率时，缺少 `record.userId === userId` 条件。
- **证据**：`apps/api/src/study/study.service.ts:3113-3121`
- **影响**：A 用户的错题/低正确率会直接污染 B 用户的复习资源推荐与掌握度展示，属于直接的租户数据隔离 Bug。
- **优先级**：**P0**
- **推荐解决方案**：为过滤条件补全 `record.userId === userId`；同时编写跨用户负向单测钉死（User A 答错不得影响 User B 推荐）。
- **预计工作量**：0.5 天
- **对面试价值的影响**：高（对象级访问控制 IDOR / 隐私边界实战）

### TD-02 · Python Agent 存在越权参数覆盖（IDOR）与故障降级死代码
- **问题描述**：①工具分发 `get_student_profile` / `list_weak_nodes` 使用 `args.get("userId") or user_id`，允许 LLM 参数覆盖认证透传的用户身份；②LLM loop 失败后的降级路径调用 `list_weak_nodes(engine, None)` 直接触发 `ValueError("userId is required")` 并被 `except Exception: pass` 静默吞掉。
- **证据**：`backend-python/app/agents/service.py:127-138`、`service.py:170-172`、`backend-python/app/agents/tools.py:113`；对比合规 NestJS 实现 `apps/api/src/agent/agent-tools.ts:140,146` 与 `agent.controller.ts:37`。
- **影响**：若该端点上线即可经由 Prompt Injection 横向越权读取他人的薄弱知识点；且模型故障时退化路径完全拿不到薄弱点，无法实现有依据的保底规划。
- **优先级**：**P0**（`PY-M6` 任何流量切入 Agent 前硬阻断）
- **推荐解决方案**：工具执行函数签名强制只接收服务端透传的 `user_id`（拒绝/忽略工具参数中的 `userId`）；修复 `:170` 传入 `user_id` 并补全降级回归测试与越权拦截测试。
- **预计工作量**：0.5 天
- **对面试价值的影响**：极高（Agent 安全护栏 `KB-N01` + `KB-H02` 工具参数校验绝佳素材）

### TD-03 · Python RAG 在开启远程 Embedding 时运行时必崩溃 & 索引永不随 TTL 刷新
- **问题描述**：①`RemoteEmbedder.embed` 定义为 `async def`，而 `RagService` 在构建向量库和查询时同步调用 `self._embedder.embed(...)` 未 `await`（或做同步/异步兼容）；②TTL 判断后紧跟 `if self._corpus is None:`，导致索引首次加载后即使超过 `rag_index_ttl_seconds` 也永远不会从 PG 重新加载最新知识库，且冷启动无 `asyncio.Lock` 防并发重复构建。
- **证据**：`backend-python/app/rag/embedding.py:95,131`；`backend-python/app/rag/service.py:72-89,104`。
- **影响**：生产一旦配置 `EMBEDDING_API_KEY` 切换远程向量即直接抛 `TypeError`；后台新导题目/修改节点在进程存活期间无法进入 Python RAG 索引。
- **优先级**：**P0**
- **推荐解决方案**：统一 `Embedder` 协议为 `async def aembed(...)`（或 `inspect.isawaitable` 适配），修复 TTL 失效分支重调 `load_corpus`，增加 `asyncio.Lock` 实现 single-flight 防并发击穿。
- **预计工作量**：1 天
- **对面试价值的影响**：极高（`KB-B02` `asyncio` 协程调度坑点 + `KB-L01` RAG 索引并发保护）

### TD-04 · 多处默认模型名配置失效（`deepseek-v4-flash` 不存在）
- **问题描述**：NestJS `DeepSeekClient`、`agent-llm.ts`、生产 compose 模板及部署示例均将默认 `AI_MODEL` 写为不存在的 `'deepseek-v4-flash'`。
- **证据**：`apps/api/src/study/deepseek-client.ts:85`；`apps/api/src/agent/agent-llm.ts:17`；`compose.production.yml:97`；`deploy/tencent-ip/.env.production.example:30`；2026-09-28 线上排障记录见 `docs/current-sprint.md:14`。
- **影响**：未显式覆盖正确模型名时全站 AI 调用稳定 503/报错，线上真实用户曾因此全线不可用。
- **优先级**：**P0**
- **推荐解决方案**：统一收敛为当前可用模型（或强校验 `AI_MODEL` 必填/健康启动提示），并统一在 M6-b 传输层验证真实模型连通性（需 Owner 核准环境变更）。
- **预计工作量**：0.5 天
- **对面试价值的影响**：中（线上配置排障实录）

### TD-05 · 中英文混合 RAG Embedding 静默丢弃全部英文/数字关键词
- **问题描述**：TS 确定性向量生成器使用 `text.slice(i).match(/[a-zA-Z0-9]+/g)` 后判断 `match.index !== undefined`；在 JS 中带 `/g` 标志调用 `String.prototype.match` 永远不返回 `.index`，造成所有英文/数字 token（如 `TCP`、`LRU`、`B+`、`HTTP`、`PV`）被跳过；Python 端为了 M4 语义 parity 有意镜像了该 bug。
- **证据**：`apps/api/src/rag/embedding-provider.ts:198,224-225`；`backend-python/app/rag/embedding.py:57-65`；`backend-python/tests/test_rag_core.py:39-47`。
- **影响**：408 考研海量核心术语为英文缩写，确定性检索对纯英/数字查准率彻底退化为零向量，混合查准率严重受损。
- **优先级**：**P0/P1**（修前需同步更新双端对齐基线与 RAG 留出集对比）
- **推荐解决方案**：TS 侧移除 `WORD_REGEX` 的 `g` 标志（或改用 `exec`/sticky `/y`），Python 同步打开 ASCII alphanumeric tokenization，并用真实真题金标准跑 `eval_rag.py` 量化 Hit@k / MRR 提升。
- **预计工作量**：1 天
- **对面试价值的影响**：极高（可作为简历里“发现并修复跨语言 RAG 召回静默降级 Bug 并完成定量前后对比”的核心故事）

---

## P1 级技术债务（核心闭环准确性与系统稳定性）

### TD-06 · 掌握度“语义三宗罪”：复习滞留率硬编码 `1`、冷启动伪造薄弱、自评直接计对
- **问题描述**：
  1. `applyReview` 导入了 `estimateRetention` 却仍硬编码 `const retention = 1;`，导致间隔复习对时间遗忘完全脱敏；
  2. `NEUTRAL_MASTERY` 设无作答先验为 `mastery=0.5, recentAccuracy=0.55`，`recommendation.service.ts` 对 0 题返回默认正确率 `55`，导致未做题即被推为薄弱/高优；
  3. 综合题主观自评 `selfScore / maxScore >= 0.6` 直接按 `correct=true` 写入 `UserKnowledgeMastery`。
- **证据**：`apps/api/src/score-center/service.ts:17,195`；`apps/api/src/score-center/repository.ts:34-42`；`packages/shared/src/score-center/priority.ts:53-60`；`apps/api/src/study/recommendation.service.ts:259`；`apps/api/src/study/study.service.ts:3483-3485`。
- **影响**：严重违背 RULE-05/06/07/08（`null ≠ 0`、主观自评污染客观掌握度 SoT）。
- **优先级**：**P1**（需 Owner 按 RULE-14 决策批准语义变更后实施）
- **推荐解决方案**：修复 `applyReview` 接通真实 `estimateRetention`；区分 `unattempted`（`null`）与已作答冷启动权重；严格隔离自评弱证据与客观能力层（参考记忆卡已落实的 D-S2-3 隔离原则）。
- **预计工作量**：2–3 天
- **对面试价值的影响**：高（数据诚实度治理、领域建模边界）

### TD-07 · `AI_BRIDGE` 零消费 + 4 处直连 `DeepSeekClient` 缺失重试/指标统一口径
- **问题描述**：`AiBridgeModule` 已就绪但 0 个消费者；`AiTutorService`、`LargeQuestionService`、`AiVariantService`、`agent-llm.ts` 各自 `new DeepSeekClient(...)`；TS 客户端无指数退避重试，且 `AiTutorService` 未记入 `AiMetricsService`。
- **证据**：`apps/api/src/ai-bridge/`；`ai-tutor.service.ts:52,88-96,129-137`；`large-question.service.ts:99`；`questions/ai-variant.service.ts:24`；`agent/agent-llm.ts:70`；`deepseek-client.ts`。
- **影响**：无法灰度切流至 Python AI 服务；AI 故障观测盲区大；429/瞬时网络抖动直接给学生抛 503。
- **优先级**：**P1**（即当前已批待实施的 `M6-b1` 范围）
- **推荐解决方案**：先按 `M6-b1` 设计把 `AiTutorService` / 其它调用方的底层 Chat 传输收敛到 `AiBridgeService`，打通 `AI_BACKEND=local|python` 与全链路请求追踪 `X-Request-ID`、重试、token 指标与 503 安全降级。
- **预计工作量**：2–3 天
- **对面试价值的影响**：极高（跨服务调用、超时与退避重试、可观测追踪、平滑切流）

### TD-08 · 安全默认缺失 Fail-Closed 与公网明文 HTTP 部署配置
- **问题描述**：`RoleGuard` 无 `@Roles()` 放行；`auth.service.ts`/`invitation.service.ts` 开发密钥硬编码仅判断 `=== 'production'`；生产 compose 默认 `ALLOW_INSECURE_HTTP_IP=true`。
- **证据**：`apps/api/src/auth/role.guard.ts:21`；`apps/api/src/auth/auth.service.ts:240-245`；`apps/api/src/auth/invitation.service.ts:211-216`；`compose.production.yml:72,87`。
- **影响**：存在匿名接口误暴露风险与公网凭据中间人窃听风险。
- **优先级**：**P1**
- **推荐解决方案**：引入 `@Public()` 显式白名单，守卫改为默认拒绝；所有非本地 dev/test 严格禁止硬编码 secret；为线上分配域名与 TLS（HTTPS Compose overlay）。
- **预计工作量**：1.5 天
- **对面试价值的影响**：高（Web 安全纵深防御实践）

### TD-09 · `StudyService` 全员常驻内存与 `aiQuotaByUser` 内存 Map 阻塞弹性部署
- **问题描述**：`StudyService.onModuleInit` 将多表全员记录载入内存；`LargeQuestionService` 使用进程内 `Map` 限制用户每日 AI 估分次数。
- **证据**：`apps/api/src/study/study.service.ts:297-367`；`apps/api/src/study/large-question.service.ts:96-97`。
- **影响**：无法多实例水平扩容、容器内存吃紧、每次脚本导入题目必须重启服务。
- **优先级**：**P1**
- **推荐解决方案**：新接口彻底禁用 `this.records` 等内存态；按读热点拆出只读 DB Repository；AI 日配额改用 DB 计数或 Redis 原子计数（INCR + EXPIREAT）。
- **预计工作量**：4–6 天（渐进拆分）
- **对面试价值的影响**：极高（Redis 分布式限流 + 无状态服务重构）

---

## P2 级技术债务（AI 工程深度与性能优化）

### TD-10 · Python Coach 缺失 `StudentContext` 与请求幂等性
- **问题描述**：`backend-python/app/coach/service.py` 仅靠题干查 3 条 RAG，不读取 PostgreSQL 中的学生掌握度、薄弱点和近期错因，也没有 `idempotencyKey` 去重缓存。
- **证据**：`backend-python/app/coach/service.py:30-38`；`docs/migration/06_API_CONTRACTS.md:88`。
- **优先级**：**P2**（`M6-b2` 前置阻断项）
- **推荐解决方案**：复用 Python 只读 asyncpg 通道聚合轻量学生摘要（weak_nodes + recent_mistakes），并用 Redis 落地短 TTL（如 5–10 分钟）幂等键防重放（注意遵守 `RULE-09` 不新建第二套持久化 SoT）。
- **预计工作量**：2 天
- **对面试价值的影响**：极高（Redis 幂等锁 + 个性化上下文工程 `KB-K01/G01`）

### TD-11 · 旧 `createTutorReply` 绕过 `RagModule` & `ContextualCoachContextAssembler` 重复查询快照
- **问题描述**：旧版 AI 答疑走粗粒度 `KnowledgePoint` 与全量内存记录（且硬编码 `mistakeReason: null`）；新版 `ContextualCoachContextAssembler` 则在一轮请求内对同一学生查询两遍状态快照，且 `student-state-projection` 对答题表无分页/条数上限。
- **证据**：`apps/api/src/study/study.service.ts:4083,4136-4161`；`contextual-coach-context-assembler.service.ts:32-35`；`student-state-projection.service.ts:102-110`。
- **优先级**：**P2**
- **推荐解决方案**：旧答疑统一汇聚或桥接至语义检索与 `UserKnowledgeMastery` 口径；消除 `assemble()` 中的二次 `getSnapshot` 调用并给投影拉取加上限或汇总查询。
- **预计工作量**：2 天
- **对面试价值的影响**：中-高（查询优化与新旧链路收敛）

### TD-12 · `ScoreCenter` OCC 事务碰撞 (`P2034`) 缺自动重试 & FSRS 主链未启用
- **问题描述**：`UserKnowledgeMastery.version` 并发写未完成 `P2034` 重试闭环；`fsrs-scheduler.ts` 在日常错题调度仍停留在 Shadow/对照状态，未切换主复习流。
- **证据**：`apps/api/src/score-center/repository.ts:215`；`packages/shared/src/score-center/fsrs-scheduler.ts`。
- **优先级**：**P2**
- **推荐解决方案**：基于真实测试 PG 库复现并行批提交冲突并补充有限退避重试；等 `ScoreOutcome` 与真实复习回归队列积攒足够样本后，评估以实验开关开启 FSRS 灰度。
- **预计工作量**：2 天
- **对面试价值的影响**：极高（数据库并发控制 `KB-F03` 实证）

---

## P3 级技术债务（工程卫生、CI/CD、可观测与测试规范）

### TD-13 · GitHub Actions CI 在废弃分支空转、无 TS/Web Lint、Python Tests `ruff` 失败
- **问题描述**：`.github/workflows/deploy-pages.yml:6` 仅触发 `codex/deployment-ready`；根目录无 ESLint/Prettier；`ruff check` 对 `backend-python/tests/` 报 9 个 `I001` 错误；`question-import-http.test.js` 等缺少环境变量文档化约束说明。
- **证据**：`.github/workflows/deploy-pages.yml:6`；`package.json:10-95`；本轮 `ruff` 输出（9 `I001`）。
- **优先级**：**P3**
- **推荐解决方案**：新增轻量 GitHub Actions CI 工作流（覆盖 `build:shared`/`build:api`/`build:web` + unit `npm test` + `pytest` + `ruff check`）；修复 9 处 Python 测试 import 排序。
- **预计工作量**：0.5 天
- **对面试价值的影响**：中（规范 CI/CD 工程素养 `KB-I02`）

### TD-14 · Redis 设施空转与 2C2G 容器编排未接纳 Python 服务
- **问题描述**：`backend-python/app/cache/redis.py` 仅探活；生产 `compose.production.yml` 已逼近 1GB（320+640+32）且无 Python/Redis 服务定义。
- **证据**：`backend-python/app/cache/redis.py:1-39`；`compose.production.yml:29,123,144`。
- **优先级**：**P3**（随 `PY-M6` 上线前合并）
- **推荐解决方案**：在引入实际缓存/限流需求时于 compose 中添加内存严格限额的 Python Sidecar 与 Redis，并与 Nginx `/internal` 隔离端口；注意在 2C2G VM 做内存压力基线确认。
- **预计工作量**：1 天
- **对面试价值的影响**：高（`KB-G01/P01` Docker 容器化与资源约束治理）

### TD-15 · 文档计数撕裂 & 根目录旧报告杂乱
- **问题描述**：`PROJECT_CONTEXT.md` §10、`ARCHITECTURE.md`、`ROADMAP.md` 与现行代码计数/结构不一致，且根目录残留多份主题优化历史文档。
- **证据**：`docs/PROJECT_CONTEXT.md:91-93` vs `:33,35`；`docs/ARCHITECTURE.md:21,41,75`。
- **优先级**：**P3**
- **推荐解决方案**：统一收口仅更新 `docs/PROJECT_CONTEXT.md`、`ARCHITECTURE.md`、`current-sprint.md`，后续禁止多点重复抄写旧数值。
- **预计工作量**：0.5 天
- **对面试价值的影响**：低

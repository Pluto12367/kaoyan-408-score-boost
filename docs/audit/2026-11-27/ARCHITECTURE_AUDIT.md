# 408 智能提分系统 — 系统架构审计报告（ARCHITECTURE_AUDIT）

- **审计基准**：`2026-11-27`｜`feature/python-ai-service` @ `729e120d`
- **覆盖重点**：职责边界、CQRS/Projection 隔离、并发控制与事务、幂等性、安全默认与双后端集成策略（§4.3 & §5.1）。

---

## 1. 架构总体评价

系统呈现 **"强治理纯函数域 + 膨胀协调层 + 未接通双后端"** 的典型演进中期形态：
- **亮点**：`packages/shared/src/score-center/` 将核心算分、优先级、记忆卡与 FSRS 算法沉淀为无副作用纯函数，并在 `score-center`、`effectiveness`、`observed/derived/proxy` 语义隔离上执行严谨。
- **核心病灶**：NestJS `StudyService` 演变为 5664 行上帝服务且承载全员内存缓存；Python AI 微服务虽然基础设施规范度高（统一信封、配置校验、重试、M5 算法镜像），但存在严重运行时/安全缺口且完全没有业务流量入口（`AI_BRIDGE` 零消费者）。

---

## 2. 分维度深度架构问题（含 §4.5 七要素）

### ARCH-01 · `StudyService` 上帝类与全量进程内状态阻碍水平扩展
- **问题描述**：`StudyService` 单体 5664 行并作为 `apps/api` 核心单体，在 `onModuleInit()` 阶段全量拉取所有用户的答题记录、学习会话、复习计划、学习计划、试卷与反馈写入进程内存数组（`this.records` 等）；`QuestionsService` 也持有静态进程内数组。
- **证据**：`apps/api/src/study/study.service.ts:297-367`；`apps/api/src/questions/questions.service.ts:19`；`apps/api/src/study/study.controller.ts`（1043 行）。
- **影响**：①多实例部署时状态不一致（如手动脚本导入题目后不重启 app 则浏览页缺失，2026-09-28 生产已踩坑）；②用户增长后全表全量入内存直接威胁 2C2G 容器（`640M` 上限）OOM；③高耦合导致改一处易引发回归。
- **优先级**：**P1**
- **推荐解决方案**：优先禁止新逻辑写入 `StudyService`；按边界拆出无状态 DB Query/Command 服务（复习资源查询优先直查 DB 并按 `userId` 强制过滤）；通过事件或缓存失效替代全员常驻数组。
- **预计工作量**：8–12 人日（分模块渐进剥离，先查路径无状态化，再拆写路径）
- **对面试价值的影响**：极高——直接提供 **"单体拆解 / 无状态化 / 多实例状态一致性"** 的一手系统设计案例。

### ARCH-02 · 跨用户内存态泄漏（严重隔离漏洞）
- **问题描述**：`getRecommendedReviewResourcesFromState` 在进程内存 `this.records` 上按 `knowledgePointId` 过滤错题与正确率时，未过滤 `record.userId === userId`，导致其他用户的刷题记录混入当前用户的知识点推荐统计。
- **证据**：`apps/api/src/study/study.service.ts:3113-3121`
- **影响**：多租户/多学生数据串扰，直接破坏推荐准确性与数据隐私隔离承诺。
- **优先级**：**P0**
- **推荐解决方案**：立即添加 `record.userId === userId` 过滤及回归单测（同时覆盖无状态 DB 路径），并用权限集成测试锁死跨用户负断言。
- **预计工作量**：0.5 人日
- **对面试价值的影响**：高——展示代码审计中对 **对象级隔离 / 多租户边界** 的敏锐度。

### ARCH-03 · `StudentContext` / `StudentStateProjection` 重复查询链路（CQRS Read-Model 冗余）
- **问题描述**：`ContextualCoachContextAssembler.assemble()` 同时注入并调用 `studentState.getSnapshot(userId)` 与 `studentContext.getContext(userId)`，而 `StudentContextQueryService` 内部会再次调用 `studentStateProjection.getSnapshot(userId)`；同时 `studentStateProjection.service.ts` 对当前用户 `practiceRecord.findMany` 未加时间窗或条数上限。
- **证据**：`apps/api/src/study/contextual-coach-context-assembler.service.ts:32-35`；`apps/api/src/study/student-state-projection.service.ts:102-110`。
- **影响**：单次 AI 辅导请求重复生成两遍完整状态快照，随作答记录增长会线性拖慢读延迟与数据库 I/O。
- **优先级**：**P1**
- **推荐解决方案**：统一由 `StudentContextQueryService` 复用同一份快照实例或在单请求内传入已有 `snapshot`；对 `practiceRecord` 读投影补充窗口或增量聚合策略。
- **预计工作量**：1–1.5 人日
- **对面试价值的影响**：中——典型 **CQRS Read-Model 性能调优 / N+1 与重复计算消融**。

### ARCH-04 · 双后端（NestJS ↔ Python）桥接悬空与契约分裂风险
- **问题描述**：M6-a 提交（`729e120d`）引入了 `apps/api/src/ai-bridge/` 与 `AI_BACKEND` 开关，但仓库中**零业务模块消费 `AiBridgeService`**；四处业务 LLM 调用仍直接 `new DeepSeekClient(...)`，且 Python `CoachService.explain` 不感知 `StudentContext` 也未实现 `idempotencyKey` 去重。
- **证据**：`apps/api/src/ai-bridge/`（3 个文件无外部引用）；四处直连：`ai-tutor.service.ts:52`、`large-question.service.ts:99`、`questions/ai-variant.service.ts:24`、`agent/agent-llm.ts:70`；`backend-python/app/coach/service.py:30-38`；`docs/migration/06_API_CONTRACTS.md:88`。
- **影响**：投入建设的 FastAPI 服务完全处于"冷备孤岛"；若直接切换流量会导致教练个性化上下文丢失与幂等失效。
- **优先级**：**P1**
- **推荐解决方案**：严格按 `PY-M6-b` 分步切流（M6-b1 先统一底层 Chat 模型传输，补齐 `usage`/`metrics` 透传、自动重试与有效默认模型；M6-b2 修复 Python Coach 上下文组装与幂等后再评估迁移更高层 Agent/RAG）。
- **预计工作量**：3–5 人日（分 M6-b1 / M6-b2 阶段交付）
- **对面试价值的影响**：极高——涵盖 **微服务演进（Strangler Fig / 双写影子对照 / 回退开关）、服务间鉴权、超时与重试预算（KB-H01/H02/H03）**。

### ARCH-05 · 事务并发重试未闭合 & 内存限流多实例失效
- **问题描述**：
  1. `UserKnowledgeMastery` 虽已建 `version` 字段实现乐观并发控制（OCC），但仓储层针对并发冲突（Prisma `P2034`）的重试策略仍在注释中延期；
  2. 大题估分每日限额 `aiQuotaByUser` 放在进程内存 `Map` 中（重启清零、多实例失效），且 Redis 基础设施在生产完全未接入。
- **证据**：`prisma/schema.prisma:1111`；`apps/api/src/score-center/repository.ts:215`；`apps/api/src/study/large-question.service.ts:96-97`；`apps/api/src/` 对 `REDIS_URL` 零命中。
- **影响**：高并发提交下易将 `P2034` 误抛 500 或导致配额绕过；Redis 空转则浪费现成容器与求职实践载体。
- **优先级**：**P1**
- **推荐解决方案**：在测试库复现并发冲突后为掌握度 OCC 补充有限退避重试；限流键迁往 PG/Redis（优先在现有或 Python 侧以真实限流/短时缓存落地，TTL 受控、不影响 SoT）。
- **预计工作量**：2–3 人日
- **对面试价值的影响**：极高——直接对应简历与面试高频题：**乐观锁（OCC）、事务隔离级别、Redis 限流/缓存穿透与一致性（KB-F03 / KB-G01）**。

### ARCH-06 · 鉴权与生产配置“Fail-Open”负默认问题
- **问题描述**：
  1. `RoleGuard` 在处理器未标注 `@Roles()` 时默认 `return true`，而非 Fail-Closed；
  2. `JWT_SECRET` / `INVITATION_CODE_SECRET` 在非 `production` 环境均静默回退到源码硬编码字符串（`staging` 或大小写错误部署将可伪造任意 token）；
  3. `compose.production.yml` 默认开启 `ALLOW_INSECURE_HTTP_IP=true` 且 `WEB_ORIGIN=http://${PUBLIC_IP}`，以明文 HTTP 运行公网登录态。
- **证据**：`apps/api/src/auth/role.guard.ts:21`；`apps/api/src/auth/auth.service.ts:240-245`；`apps/api/src/auth/invitation.service.ts:211-216`；`compose.production.yml:72,87`。
- **影响**：任一新路由漏写 `@Roles()` 即成公开匿名端点；明文 HTTP 在公网易被窃听 JWT 与 Refresh Token。
- **优先级**：**P1**
- **推荐解决方案**：显式引入 `@Public()` 装饰器并让 `RoleGuard` 无标注时默认拒绝；非 `local/test` 强制要求密钥环境变量；生产启用 HTTPS/Caddy 或 Nginx TLS 并关闭 `ALLOW_INSECURE_HTTP_IP`。
- **预计工作量**：2 人日（需配置域名/证书）
- **对面试价值的影响**：高——**安全工程与 Fail-Closed 设计原则（KB-H02 / KB-P01）**。

### ARCH-07 · 2C2G 单机容量上限与双运行时共存矛盾
- **问题描述**：生产编排文件已经给 PostgreSQL (`320M`)、App (`640M`) 和 Gateway (`32M`) 分配了 `992M` 硬限，而在系统仅 2GB 内存环境下，目前没有任何为 `backend-python` + Redis 预留的资源配额或 Nginx 代理规则。
- **证据**：`compose.production.yml:29,123,144`；`deploy/tencent-ip/deploy.sh` 与 `deploy/tencent-ip/nginx.conf`（无 python service）。
- **影响**：直接把 Python 服务与 Redis 堆上现有 2C2G 机器极易引发内存抖动甚至 OOM Kill。
- **优先级**：**P2（部署前 Owner 决策）**
- **推荐解决方案**：Python 仅作为无重模型权重的轻量化 AI/RAG Sidecar（保持纯 `uvicorn` 1 worker 约 120–180MB，不使用本地 PyTorch/SentenceTransformer 大模型），向量仍走外部 API + 轻量内存/pgvector，上线前必须在压测后重新分配容器内存上限（或按需升级至 2C4G）。
- **预计工作量**：1 人日（压测 + Compose 配额调优）
- **对面试价值的影响**：高——展示对 **工程成本、内存预算与轻量化架构取舍（KB-P01/P02）** 的真实考量。

---

## 3. 技术路线重新评估（对照 Prompt §5.1 四方案 9 维度对比）

| 评估维度 | A. 维持纯 React+NestJS | B. React+NestJS(核心域) + Python FastAPI(AI/RAG/Agent 渐进演进) **[当前分支路线]** | C. 将核心 CRUD/状态机也迁至 Python | D. 推倒重写为纯 Python 全栈 |
|---|---|---|---|---|
| 1. 业务合理性 | 高（无需跨进程调 AI） | **最高**（核心交易/判题/ScoreCenter 零抖动；AI 迭代与评测解耦到 Python） | 中（重写交易与权限易破闭环） | 低（严重破坏既有 41 迁移与 P0 业务资产） |
| 2. 开发成本 | 最低 | **中（可控）**——`backend-python` M0–M5 与 `ai-bridge` 已落骨架，只需修 Bug 与接通 M6-b | 高 | 极高（至少 2–3 个月空转且失去当前线上系统） |
| 3. 学习成本 | 不满足 Python 转轨诉求 | **最优**——聚焦 FastAPI/Pydantic/asyncio/httpx/RAG/Agent/Redis 高价值模块，避开无聊 CRUD | 高 | 过载（兼顾考研会失控） |
| 4. 性能 | 稳态好（少一次内网跳） | 良好——单跳内网延迟 <5ms，远低于 LLM 1.5–4s 首字延迟，可用流式与并发抵消 | 中 | 需全面重做性能调优 |
| 5. 可维护性 | 中（StudyService 已超重） | **高**——AI 领域天然归属 Python 生态，NestJS 专注业务状态拆解 | 长期两套业务逻辑易漂移（M5 证明镜像易产生维护税） | 重写期回归风险极大 |
| 6. 数据一致性 | 最高（单仓单库单写） | **高（强制单一事实源）**——严格保持 Prisma 为唯一 Schema 管理者与写方，Python 对 PG **只读**（`07_DATABASE_OWNERSHIP.md`） | 差——多端双写 PG 极易破坏 OCC 与 Evidence Ledger | 迁移期风险大 |
| 7. 部署复杂度 | 最低（PG+NestJS+Nginx） | 中——增 1 个轻量 FastAPI 容器（及可选 Redis），需严格管理 2C2G 内存预算 | 高 | 重建部署流水线 |
| 8. 实习求职价值 | 偏 TS 全栈，对 **Python 后端/AI 应用** 不匹配 | **极高**——真实工业界主流拓扑（业务主站 + Python AI Sidecar + 双语契约/灰度切流 + RAG/Agent 评测） | 仅增加样板 CRUD，边际求职收益递减 | 无真实上线系统背书 |
| 9. 既有资产利用率 | 100% | **极高**——完整保留 54 表、411 测试、真题/记忆卡资产并盘活 M0–M6-a 已完成工作 | 低 | 浪费 90% 既有沉淀 |

**架构裁定**：**坚定执行方案 B（React + NestJS 核心域不变 + Python FastAPI 逐步接管 LLM 传输 → RAG 评测优化 → Contextual Coach / Agent → Redis 异步/缓存热点）**。**严禁**重新迁移核心判题、`ScoreCenter`、`UserKnowledgeMastery` 等交易型业务到 Python——`M5` 的算法影子对照（127 案例精确对齐）留在工具与实验层做双语工程证明即可，切勿在生产引入双写第二套 SoT。

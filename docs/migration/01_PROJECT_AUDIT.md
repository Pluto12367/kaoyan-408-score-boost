# 01 项目全面审计（Project Audit）

> 审计日期：2026-11-10，分支 `feature/python-ai-service`（基线 `1cf04d34`）。
> 证据规则：所有结论带 `path:line`（development-protocol §1）；审计不包含实现建议（设计见 05-07）。
> 审计手段：4 路并行代码调研（NestJS/Prisma、算法、AI/RAG、前端/构建）+ 本地实跑验证。

## 1. 仓库总览（OBSERVED）

- Monorepo（npm workspaces）：`apps/web`（React 18.3 + Vite）、`apps/api`（NestJS 10，CommonJS）、
  `packages/shared`（前后端共享纯函数域逻辑）、`prisma/`（Schema + 41 迁移）。
- 测试：node:test，`test/*.test.js` **402 个文件**；集成脚本 `scripts/integration-*.mjs` **32 个**。
- 基线：`npm test` = **2730/2732/0/2 exit 0**；build:api / build:web PASS（2026-11-10 实测）。

## 2. NestJS 模块清单（apps/api/src，13 目录）

| 模块 | 职责 | 控制器/端点 | 位置证据 |
|---|---|---|---|
| auth | 认证/邀请码/账号管理 | 6 + admin 7 | `auth/auth.controller.ts:11`、`auth/admin-accounts.controller.ts:11` |
| questions | 题库 CRUD + 审核队列 + 文档导入 | 8 + import 14 | `questions/questions.controller.ts:12`、`questions/import/question-import.controller.ts:28,140,156` |
| study | 核心学习域（练习/会话/复习/报告/推荐/教练） | **StudyController 84 端点** + daily-brief 31 + large-question 3 + sprite 4 | `study/study.controller.ts:49`、`study/daily-brief.controller.ts:48` |
| score-center | 掌握度写入 + 分数账本路由 | 7 | `score-center/routes.ts:23` |
| score-anchor | 分数锚点/分差证据 | 9 | `score-anchor/score-anchor.controller.ts:31` |
| rag | 知识检索 | 2 | `rag/rag.controller.ts:24,54` |
| agent | AI 导学 agent | 6 | `agent/agent.controller.ts:20` |
| effectiveness | 学习效果评估 | 4 | `effectiveness/effectiveness.controller.ts:21` |
| ai-metrics | AI 调用指标 | 2 | `ai-metrics/ai-metrics.controller.ts:14` |
| transfer-probe | 迁移探针 | 3 | `transfer-probe/transfer-probe.controller.ts:22` |
| adaptive | 自适应规划/复习纯函数库 | （库，无控制器） | `adaptive/adaptive-planning.ts` |
| operations | 启动校验/审计事件/操作日志 | （服务层） | `operations/startup-validation.ts` |
| prisma | Prisma 客户端封装 | （全局模块） | `app.module.ts:17-28` |

模块装配顺序：ThrottlerModule(60/min) → Prisma → Operations → AiMetrics → Auth → Questions →
Study → ScoreCenter → Rag → Agent → Effectiveness（`apps/api/src/app.module.ts:17-28`）。

## 3. Prisma Schema（54 model / 41 迁移）

- 全部 model 清单与行号见附录 A（`prisma/schema.prisma`）。
- 关键模型字段：
  - `UserKnowledgeMastery`（:1111）：mastery 缺省 0.5（:1115）、retention/stabilityDays（:1121-1122）、
    **`version Int @default(0)`（:1128）= OCC 乐观锁**、唯一键 [userId,knowledgeNodeId]（:1135）。
  - `UserMasterySnapshot`（:1139）：唯一键 [userId,knowledgeNodeId,snapshotDate]（:1153）。
  - `ScorePrediction`（:1188）/`ScoreAssessment`（:1214）/`ScoreOutcome`（:1242）/`ScoreCorrection`（:1271）：
    三层分数账本 + append-only 修正，写路径互斥（schema 注释 :1179）。
  - `AnswerReceipt`（:209）：idempotencyKey + requestHash（提交幂等台账）。
  - `LearningSession`（:358）：`revision`（:368）乐观锁 + 题目快照。
- 最近迁移：`20260927000000_memory_card_foundation` 等 5 个（见 00_BASELINE）。

## 4. 数据写方归属（grep 实证）

| 表 | 唯一写方 | 证据 |
|---|---|---|
| UserKnowledgeMastery | score-center/repository.ts | create :153、updateMany OCC where{id,version} :171-175 |
| UserMasterySnapshot | score-center/repository.ts | upsert :229（UTC 日取整 :677-681） |
| UserEvent | user-event.repository.ts + student-state-feedback.repository.ts | :24,70,74 与 :50 |
| PracticeRecord | study/practice-record.repository.ts | 全仓唯一写命中 |
| LearningSession | study/learning-session.repository.ts | 同上 |
| AnswerReceipt | study/answer-receipt.repository.ts | 同上 |
| ReviewSchedule/ReviewAttempt | study/review-schedule.repository.ts | 同上 |
| ScorePrediction/Assessment/Outcome/Correction | score-anchor/score-anchor.service.ts | 四表分离写路径 |
| ScoreLossItem | score-anchor/score-loss.service.ts | createMany :161 |

## 5. AI / RAG / Agent 现状

### 5.1 RAG（apps/api/src/rag/，12 文件）

- 端点：`GET /rag/knowledge/search`（q/subject/topK≤20）、`GET /rag/knowledge/v2/search`
  （`rag.controller.ts:24,54`，RoleGuard）。
- **真向量检索**（非 DB LIKE）：DB 懒加载语料 → chunk → 全量 embed → **进程内存**向量库
  `InMemoryVectorStore`（`vector-store.ts:42`，暴力余弦，<10K chunk 设计）→ 余弦 TopK×4 →
  按节点聚合（`knowledge-search.ts:38-119`）→ 图关系 enrich。
- embedding：有 `EMBEDDING_API_KEY` → OpenAI 兼容 `/embeddings`（默认 text-embedding-3-small，
  1536 维，batch 64；`embedding-provider.ts:42-59`）；否则本地确定性回退 `local-deterministic-v1`
  （中英 hash 到 512 维，L2 归一化，:64-86）。
- **向量不落库**（schema 无 embedding 字段），索引 TTL 默认 1h（`RAG_INDEX_TTL_MS`），重启重建。
- V2 管线（`learning-rag.service.ts:67-181`）：query 改写 → 向量+关键词 hybridScore → 1-hop 图扩展
  （半分）→ 掌握度难度调节。
- 语料来源：KnowledgeNode(isActive)、KnowledgeRelation、Question(isCurrent, take 2000, 有 analysis)
  （`knowledge-corpus.loader.ts:34-96`）。

### 5.2 Agent（apps/api/src/agent/，20 文件）

- `POST /agent/study/run`（`agent.controller.ts:35-49`）：输入 `{message, createTasks?, availableMinutes?, scheduledDate?}`；
  输出 `{source, mode:'llm'|'workflow', steps[], answer{summary,focusNodes,suggestions}, plan?, fallbackReason?}`。
- 6 工具（`agent-tools.ts:27-34,67-122`）：getStudentContext / searchKnowledge / searchQuestion /
  getWrongQuestions / generateStudyPlan（均只读）+ **createStudyTask（唯一写入，经 RecommendationService
  canonical 写入，幂等 generationKey `AGENT:{userId}:{date}:v1`）**。
- LLM 循环 ≤6 步（`study-agent.service.ts:189-288`）；工具白名单 + createStudyTask 硬权限门
  （`createTasks!==true` 拒绝）；运行时限 60s（`AGENT_RUN_DEADLINE_MS`）；prompt 注入检测（agent-guard）。
- 无 LLM 或失败 → 确定性 7 步 workflow 回退（:369-422），fallbackReason 标注。
- 其余端点：/agent/study/plan、/agent/daily/plan、/agent/exam/generate、/agent/exam/analyze、
  /agent/supervisor/run。

### 5.3 AI Coach / Tutor

- Provider：DeepSeek（OpenAI 兼容，`study/deepseek-client.ts:71-89`），默认 base `https://api.deepseek.com`，
  模型 `deepseek-v4-flash`，temperature 0.3，强制关 thinking（:112-113）。
- 环境变量：`AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL`、`AI_TIMEOUT_MS`（默认 25000）、`AI_MAX_TOKENS`（2000）。
- **无自动重试**；错误分类 timeout/rate-limited/http/network/invalid-response（`deepseek-client.ts:119-159`）。
- 降级：未配 key → 模板回退（source 标注）；tutor explain/followUp 失败**抛错**（:88-96）；
  contextualCoach 失败 catch 后回模板（:200-226）。
- `AiTutorLog`：成功与异常都写（`ai-tutor-log.repository.ts:30`；调用点 `ai-tutor.service.ts:81,89,122,130,181,203`）。
- 四层提示（考点→思路→步骤→完整解析）与 5 类快捷追问定义在 `packages/shared/src/ai-tutor.ts:6-19,81-109`。
- contextual-coach：`POST /ai/contextual-coach`（`study.controller.ts:386`）；ContextAssembler 组装
  student 基座 + currentTasks + 四类 focus + knowledgeContext（失败隔离，`contextual-coach-context-assembler.service.ts:31-118`）；
  Guardrail 只解释不执行（`contextual-coach.prompt.ts:3-12`）。

### 5.4 AI 指标

- `ai-metrics.service.ts`：内存滑动窗口（5000 条/60min，重启清零）；**token 用量已实现**（:162-178），
  **成本金额未实现**；端点 `GET /ai/metrics`（admin）。

## 6. 算法现状（迁移对照的关键事实）

### 6.1 Mastery EMA（`packages/shared/src/score-center/mastery.ts`）

```
alpha   = PRIMARY ? 0.18 : 0.07                                   // mastery.ts:3-4
target  = correct ? min(1, 0.72 + 0.055*d) : max(0, 0.38 - 0.045*(d-1))   // :19-22 (d=难度1..5)
mastery' = clamp01(mastery + alpha * (target - mastery))           // :36
recentAccuracy' = clamp01(recentAccuracy + 0.2*(outcome - recentAccuracy)) // :38-40
confidence = min(1, 1 - exp(-(attempts+1)/12))                     // :44
```

- C1 候选语义仅在 `MASTERY_SEMANTICS=c1` 启用（`mastery-semantics-switch.ts:115-123`）。
- OCC：`MAX_MASTERY_CONFLICT_RETRIES=3`，冲突错误 `MasteryOptimisticLockConflictError`
  （`score-center/repository.ts:25,27-32`），退避 10·2^n ms + jitter（:214-220）。

### 6.2 复习/遗忘（两条链路）

- 错题复习固定阶梯：`REVIEW_INTERVAL_DAYS=[1,3,7,14]`（`learning.ts:492`）；
  `nextReviewIntervalDays`（:496-504，slowReview 降一档）；stability 分级 mastered/review/learning
  （`study.service.ts:2435-2438`）；slow = 耗时 > expected×1.45（`learning.ts:58-60`）。
- FSRS（shadow/预测层）：`packages/shared/src/score-center/fsrs-scheduler.ts`：
  `R = (1 + (19/81)·t/S)^(-0.5)`（:43-46），`I = ceil((S/FACTOR)·(r^(1/DECAY)-1))`（:49-53，
  targetRetention=0.9），17 个未训练默认权重（:28-31）。
  未跟踪测试 `test/fsrs-hard-question-interval.test.js` 引用的实现**存在**（:29 直接加载该 ts）。
- 复习对 mastery 的影响：applyReview **不写 mastery**，只写 stability/retention/nextReviewAt
  （`score-center/service.ts:189-204`，retention 强制置 1 :195）。

### 6.3 推荐引擎（契约冻结 v1）

- 排序货币 = `score`（0..100 priority 整数，冷却 ×0.55：`COOLDOWN_SCORE_FACTOR`，`plan.ts:32-33`）；
  预算货币 = `estimatedMinutes`（REVIEW 15/20、WRONG 20/30、LEARN 20/35、MOCK 30，`plan.ts:45-51`）。
- priority 权重：examValue 0.37 / weakness 0.32 / forgetting 0.16 / difficulty 0.07 / trend 0.05 /
  pinned 0.03（`priority.ts:12-19`）；阶段乘子 ≤45 天 / ≤150 天 / 其余（:32-36）。
- classifyAction（`plan.ts:36-43`）：recentWrong≥2→WRONG_QUESTION；forgetting≥0.55→REVIEW；
  mastery<0.45→LEARN；recentAccuracy<0.7→PRACTICE；≤45 天且 mastery≥0.75→MOCK；否则 PRACTICE。
- composeDailyPlan（`plan.ts:89-143`）：前置未达 0.45 → 替换为前置；贪心分钟装包；科目配额；
  daysToExam>150 时 LEARN 上限 40%。
- 纯引擎入口 `runRecommendation`（`recommendation.ts:62-216`）；API 唯一入口
  `RecommendationService.generateDailyPlanFromState`（`study/recommendation.service.ts:275+`）。

### 6.4 判题/错因（`packages/shared/src/learning.ts`，787 行）

- `classifyMistake`（:122-146）：对但"完全不会"→蒙题；未作答→时间不足；<0.65×expected→审题错误；
  慢→概念混淆；完全不会→知识点没学过；用提示→推理过程错误；无信号→null。
- `gradePracticeSessionAnswers`（:358-402）：主观题自评 ≥0.6 判对（已知自评污染，见语义文档 §5.4）。

## 7. 前端现状（保持不动）

- 17 个 RoleSection（`layouts/RoleNavigation.tsx:4-22`）；无路由库/无状态库；
  section 状态机 `features/navigation/useRoleSectionNavigation.ts:107,111`。
- API 层：`api/client.ts:7` base URL；401 单飞刷新 `client.ts:62-96`；endpoints/ 23 个文件。
- mock 门禁：`api/env.ts:10-33`（静态演示=github.io 无 API；DEV 允许 mock；生产禁 mock）。

## 8. 运维设施

- `operations/startup-validation.ts`：区分必填/可选配置，生产必填 DATABASE_URL/JWT_SECRET（:22），
  占位符检测（:25），未配置 AI key → warning 降级；`buildOperationalHealth`（:118-136）
  "未配置一律 DEGRADED，从不伪装 HEALTHY"（:110-112 注释）——与 Python 健康检查语义对齐。
- Redis：全仓唯一引用即 startup-validation.ts，**无真实业务消费者**。
- 部署：compose.production.yml（postgres/app/gateway/backup）；生产发布 Owner 人工执行。

## 附录 A：54 model 清单（行号）

User:153, AnswerReceipt:209, UserEvent:227, RecommendationAction:240, FeedbackSubmission:268,
TeacherStudentAuthorization:283, OperationLog:295, InvitationCode:313, InvitationRedemption:331,
AuditEvent:343, LearningSession:358, RefreshToken:386, KnowledgePoint:398, Question:413,
QuestionFamily:467, QuestionImportBatch:474, QuestionImportJob:511, QuestionImportCandidate:539,
QuestionImportAsset:582, QuestionImportConfirmation:609, QuestionKnowledgePoint:621,
PracticeRecord:630, WrongQuestionReview:663, StudyTaskCompletion:677, StudyTaskProgress:693,
StudyPlan:708, StudyTask:731, AiTutorLog:764, RuntimeState:774, ReviewSchedule:780,
ReviewAttempt:805, ExamReviewPlan:831, AssessmentHistoryItem:847, Paper:867, SystemConfig:881,
KnowledgeNode:890, MemoryCard:930, UserMemoryCardState:952, MemoryCardReviewLog:974,
KnowledgeRelation:993, ExamPaper:1007, ExamQuestion:1020, ExamQuestionKnowledgeTag:1038,
KnowledgeFrequencySnapshot:1055, KnowledgePointNodeMap:1077, QuestionKnowledgeNodeTag:1092,
UserKnowledgeMastery:1111, UserMasterySnapshot:1139, UserNodeQuest:1157, ScorePrediction:1188,
ScoreAssessment:1214, ScoreOutcome:1242, ScoreCorrection:1271, ScoreLossItem:1304。

## 附录 B：模块迁移标记表（任务书 §三 要求）

| 模块 | 语言 | 位置 | 输入 | 输出 | 数据依赖 | 建议迁移 | 优先级 | 验收标准 |
|---|---|---|---|---|---|---|---|---|
| RAG 检索 | TS | apps/api/src/rag | 查询词/科目/topK | 节点+分数+引用 | KnowledgeNode/Relation/Question（只读） | **是** | P1 | 同语料下 Python 检索 TopK 与 TS 版对照一致或差异可解释 |
| Agent 工作流 | TS | apps/api/src/agent | message/权限位 | steps+answer(+plan) | StudentContext/RAG/推荐（经 API） | **是** | P3 | 工作流可运行、超时/审计/护栏齐备；写路径仍走 NestJS |
| AI Coach | TS | study/ai-tutor、contextual-coach | 场景上下文 | 解释/建议 | StudentState 投影（只读） | **是** | P2 | 引用可追溯、fallback 显式、RAG 增强 |
| 模型客户端 | TS | study/deepseek-client、agent/agent-llm | messages/tools | 文本/toolcalls/用量 | AI_API_KEY | **是** | P0 | 超时/重试/用量日志/错误分类齐备 |
| Mastery 算法 | TS | shared/score-center/mastery | attempts/review | mastery/retention | PracticeRecord（只读对照） | **对照实现（Shadow）** | P5 | 固定输入测试集下与 TS 输出一致；差异逐条分析 |
| 推荐算法 | TS | shared/score-center/{plan,priority,recommendation} | candidates | 排序+计划 | 掌握度/曝光遥测（只读） | **对照实现（Shadow）** | P5 | 同候选集 deepEqual 或差异登记 |
| FSRS/遗忘 | TS | shared/score-center/fsrs-scheduler | 复习历史 | R/I/间隔 | ReviewAttempt（只读） | **对照实现（Shadow）** | P5 | 同输入同输出（未训练权重下确定性） |
| 判题/错因 | TS | shared/learning.ts | 作答 | 正误+错因 | 无 | **对照实现** | P5 | 同 deepEqual（含 null 分支） |
| 认证/题库/练习/会话/复习/报告/计划 CRUD | TS | apps/api/{auth,questions,study} | HTTP | HTTP | DB（写方） | **否（保留 NestJS）** | — | 不迁移；回归 0 |
| 分数账本写方 | TS | apps/api/score-anchor | HTTP | HTTP | Score* 四表 | **否（写方冻结）** | — | Python 只读 |
| 导入管道 | TS | questions/import | 文件 | 队列/表 | 导入五表 | 否（远期评估） | — | 不迁移 |

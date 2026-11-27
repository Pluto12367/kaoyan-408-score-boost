# 项目理解文档（project_understanding.md）

> 产出方式：**只读探索**（2026-09-18，单轮会话）。未修改任何代码、数据库、配置（AGENTS.md §硬约束）。
> 证据标注约定：`文件:行号` 均为本次一手读取/grep 实测（OBSERVED）；引自 `docs/current-sprint.md` 账本但未在本次运行中复现的数字，标注"账本记录"；无法取得的信息标注 UNAVAILABLE。
> 分支：`feature/v3-product-refactor`，HEAD `292ac7c1`（会话开始时 git status 快照）。

---

## 1. 技术栈与目录结构

### 1.1 技术栈清单

| 层 | 技术 | 证据（一手实测） |
|---|---|---|
| 仓库形态 | npm workspaces monorepo（`apps/*` + `packages/*`） | `package.json:6-9` |
| 前端 | React ^18.3.1 + Vite ^5.4.2 + TypeScript ^5.5.4；无路由库、无状态管理库 | `apps/web/package.json`（grep 实测依赖版本）；`apps/web/src/App.tsx:122`（单页 + section 切换） |
| 后端 | NestJS ^10.4.1 + TypeScript（CommonJS 构建） | `apps/api/package.json`（grep 实测）；`apps/api/dist/` 目录结构 |
| ORM/数据库 | Prisma ^5.18.0 + PostgreSQL（provider "postgresql"，生产镜像 postgres:16-alpine） | `prisma/schema.prisma:6`；`compose.production.yml:3` |
| 共享域逻辑 | `packages/shared`：类型 + 判题/掌握度/优先级/计划/评分锚点纯函数 | `packages/shared/src/`（learning.ts、nodeMastery.ts、score-center/ 等 24 文件实测） |
| LLM | OpenAI 兼容 Chat Completions，默认 DeepSeek（`deepseek-v4-flash`），经 `AI_BASE_URL`/`AI_MODEL` 可换；Embedding 走 OpenAI 兼容接口或本地确定性回退 | `apps/api/src/study/deepseek-client.ts:84-85`；`apps/api/src/rag/embedding-provider.ts:46-48` |
| 测试 | Node 内置 `node:test`（`npm test` = 先 build shared 再跑）；另有 18 个 PostgreSQL/HTTP 集成脚本 | `package.json:11`；`ls test/*.test.* | wc -l` = 384；`ls scripts/integration-*.mjs | wc -l` = 18 |
| 部署 | Docker Compose（postgres + app + gateway(nginx) + backup）、腾讯云脚本、GitHub Pages（静态演示，历史路径）、Railway/Vercel/Netlify 配置文件 | `compose.production.yml:2-135`；`docs/ARCHITECTURE.md:131-134` |

### 1.2 目录树（概览，depth≈2，省略 node_modules/dist）

```
apps/api/src/            NestJS 后端（15 个模块目录，见 §3）
  main.ts / app.module.ts / health.controller.ts / public-environment.ts
  auth/ questions/ study/ score-center/ score-anchor/ transfer-probe/
  rag/ agent/ ai-metrics/ effectiveness/ adaptive/ operations/ prisma/
apps/web/src/            React 前端
  main.tsx App.tsx(1783 行) mockData.ts studentSessionPolicy.ts
  api/(client|env|events|endpoints×16|mocks)  hooks/×11  components/ layouts/ theme/
  features/×22（admin assessment auth dashboard diagnostic feedback guidance
    knowledge-catalog mistakes navigation onboarding plan practice recommendation
    report sprite student teacher test today-score-center transfer-probe tutor）
packages/shared/src/     共享纯函数与类型（learning/nodeMastery/domain + score-center/ 24 文件
                          + guidance/ score-anchor/ transfer-probe/）
prisma/                  schema.prisma（51 个 model）+ migrations/（38 个迁移）
scripts/                 种子/导入/集成测试/运维脚本（integration-*.mjs ×18）
test/                    node:test 单元/契约测试 ×384 文件
docs/                    PROJECT_CONTEXT / ARCHITECTURE / current-sprint / 开发协议 / 审计报告
deploy/ compose.production.yml Dockerfile(.web)  部署资产
kaoyan-408-content-starter/  内容资产库（320 题 starter，见 docs/PROJECT_CONTEXT.md:92）
```

### 1.3 入口文件

- **前端**：`apps/web/src/main.tsx:12-14` → `createRoot` 渲染 `<App />`；`App.tsx:122 export function App()`（1783 行），学生区工作台在 `features/student/StudentSections`（`App.tsx:18` 导入、`:1438` 挂载）。
- **后端**：`apps/api/src/main.ts:15-80` `bootstrap()`——production/staging 环境安全校验（`:19-27`，`validatePublicEnvironment`，失败即退出）、CORS（`:34-42`）、全量请求日志中间件并写 `OperationLog`（`:45-67`）、全局 ValidationPipe（`:69`）、默认端口 3000（`:71`）、启动日志打印 Demo auth 状态（`:75`）与 Mastery semantics 状态（`:79`）。
- **模块装配**：`apps/api/src/app.module.ts:16-38`——限流 ThrottlerModule（60 秒/60 次，`:18`）+ 全局 ThrottlerGuard（`:31-36`）；imports：Prisma → Operations → AiMetrics → Auth → Questions → Study → ScoreCenter → Rag → Agent → Effectiveness；`HealthController`（`:30`）。

---

## 2. 入口与路由

### 2.1 总量

全部 15 个控制器文件中 `@Get/@Post/@Patch/@Put/@Delete` 装饰器**共 154 个**（grep 实测 2026-09-18）。控制器清单：

| 控制器文件 | 前缀/代表性路径 | 端点数 |
|---|---|---|
| `apps/api/src/study/study.controller.ts`（913 行） | 无前缀，60+ 业务路径 | 66（grep 逐行计数） |
| `apps/api/src/study/daily-brief.controller.ts` | `coach/*`（18 个只读教练端点） | 18 |
| `apps/api/src/auth/auth.controller.ts` | `auth/*` | 6 |
| `apps/api/src/auth/admin-accounts.controller.ts` | `admin/invitations|users` | 8 |
| `apps/api/src/questions/questions.controller.ts` | `questions`、`teacher/questions` | 7 |
| `apps/api/src/score-center/routes.ts` | `knowledge/*`、`mastery-trend`、`wrong-questions/:id/exam-links` | ≥6（文件余下部分未逐行列全） |
| `apps/api/src/score-anchor/score-anchor.controller.ts` | `coach/score-evidence/*`、`coach/score-loss`、`coach/exam-date` | 9 |
| `apps/api/src/study/sprite.controller.ts` | `sprite/state`、`sprite/memory` | 4 |
| `apps/api/src/study/large-question.controller.ts` | `questions/:id/rubric`、`subjective-attempt` | 2 |
| `apps/api/src/agent/agent.controller.ts` | `agent/*` | 6 |
| `apps/api/src/rag/rag.controller.ts` | `rag/knowledge(/v2)/search` | 2 |
| `apps/api/src/ai-metrics/ai-metrics.controller.ts` | `ai/metrics`、`ai/learning-intelligence` | 2 |
| `apps/api/src/effectiveness/effectiveness.controller.ts` | `effectiveness/*` | 4 |
| `apps/api/src/transfer-probe/transfer-probe.controller.ts` | `coach/transfer-*` | 3 |
| `apps/api/src/health.controller.ts` | `health` | 1 |

> 注：`@Controller()` 无前缀时以装饰器内完整路径为准；study.controller 前 40 行的类级守卫与 `resolveUserId/assertAccess` 数据隔离逻辑未逐行读取（ARCHITECTURE.md:31 有描述，标假设）。

### 2.2 核心端点表（方法 / 路径 / 装饰器位置 / 下游服务函数〔已验证〕）

| 方法 | 路径 | 装饰器位置 | 下游（验证过的） |
|---|---|---|---|
| POST | /auth/register、login、refresh、logout、change-password、demo-login | `auth/auth.controller.ts:15-44` | `auth.service.ts`（自研 HMAC JWT，`:233,237`） |
| GET/POST/PATCH/DELETE | /questions、/:questionId（CRUD + ai-variant） | `questions/questions.controller.ts:19-64` | `questions.service.ts` |
| POST | /practice-records | `study/study.controller.ts:393` | `study.service.ts:3126 createPracticeRecord` |
| POST | /sessions/practice/start、/:id/save、/:id/submit | `study/study.controller.ts:447,454,479` | `study.service.ts:4579 submitPracticeSession` |
| GET | /sessions/practice/:sessionId、/sessions/active | `study/study.controller.ts:465,472` | learning-session.repository |
| GET | /practice-sets/recommended（?minutes=&mode=exam_aligned） | `study/study.controller.ts:295` | `study.service.ts:2739` |
| POST | /practice-sets/:practiceSetId/submit | `study/study.controller.ts:317` | `study.service.ts`（批量提交路径之一） |
| GET/POST | /assessments/stage、/assessments/stage/submit | `study/study.controller.ts:340,350` | `study.service.ts:3777 submitStageAssessment` |
| POST | /diagnostics/profile | `study/study.controller.ts:430` | `study.service.ts:1100 applyDiagnosticProfile` |
| GET/POST | /onboarding/status、/onboarding/complete | `study/study.controller.ts:490,497` | onboarding-plan.repository.ts |
| GET | /today/plan | `study/study.controller.ts:514` | today-plan 查询/投影族 |
| POST | /tasks/:taskId/complete、start、postpone、reschedule；/tasks/rebalance | `study/study.controller.ts:419,569,521,531,542` | `study.service.ts:3539 completeStudyTask` 等 |
| GET/POST | /wrong-questions（+summary、/:id/review、/:id/reason、/:id/detail、note） | `study/study.controller.ts:248-616` | `study.service.ts:2206 listWrongQuestions` |
| GET | /review/due | `study/study.controller.ts:599` | review-schedule.repository.ts |
| POST | /exam/papers/prepare | `study/study.controller.ts:665` | `study.service.ts:2005 submitPaper`（提交侧） |
| GET | /exam/report/:sessionId、/exam/diagnosis/:sessionId、/exam/score-history | `study/study.controller.ts:629,638,658` | `study.service.ts:4928 getExamReport`、exam-diagnosis.service |
| POST | /exam/review-tasks/:sessionId | `study/study.controller.ts:651` | `study.service.ts:5049 generatePostExamReviewTasks` |
| POST | /events | `study/study.controller.ts:556` | `user-event.repository.ts:22 record` |
| GET | /dashboard/overview、/overview/canonical、/student-state、/student-context | `study/study.controller.ts:150,160,175,185` | dashboard/student-state 查询族 |
| GET | /mastery-map、/mastery-trend、/knowledge/mastery、/knowledge/:id | `study/study.controller.ts:227`；`score-center/routes.ts:29,36,44` | `study.service.ts:895 getMasteryMap`；`score-center/service.ts:459 getMyMastery` |
| GET | /coach/*（daily-brief、proactive、score-opportunity、score-calibration、task-evidence、review-shadow 等 18 个） | `study/daily-brief.controller.ts:61-506` | 各只读投影服务 |
| GET/POST | /coach/score-evidence/*（predictions/assessments/outcomes/verify/corrections）、/coach/score-loss、/coach/exam-date | `score-anchor/score-anchor.controller.ts:38-173` | ScoreLedger 四表 + ScoreLossItem |
| GET | /coach/transfer-probes、transfer-observation、transfer-summary | `transfer-probe/transfer-probe.controller.ts:29-47` | transfer-probe.service |
| POST | /ai/tutor-reply、/ai/follow-up、/ai/contextual-coach | `study/study.controller.ts:362,372,382` | `ai-tutor.service.ts:59/99/140` |
| GET | /sprite/state、/sprite/memory(+POST/DELETE) | `study/sprite.controller.ts:43-154` | sprite-state/persona/memory |
| GET | /rag/knowledge/search、/rag/knowledge/v2/search | `rag/rag.controller.ts:24,54` | knowledge-search / learning-rag |
| POST | /agent/study/run、study/plan、daily/plan、exam/generate、exam/analyze、supervisor/run | `agent/agent.controller.ts:30-154` | study-agent/exam-simulator/supervisor |
| GET | /ai/metrics、/ai/learning-intelligence | `ai-metrics/ai-metrics.controller.ts:18,26` | ai-metrics.service |
| GET | /effectiveness/summary|outcomes|interventions|experiments | `effectiveness/effectiveness.controller.ts:28-70` | effectiveness.service |
| GET/POST | /admin/*（data-quality、metrics、users、review-queue、system-config、teacher-authorizations、feedback） | `study/study.controller.ts:749-843` | admin-* 服务 |
| GET | /teacher/class-analytics | `study/study.controller.ts:850` | `study.service.ts getTeacherClassAnalytics` |
| GET | /health | `health.controller.ts:7-11` | — |

**请求生命周期假设**（标假设：基于中间件与守卫代码，未逐请求跟踪）：HTTP 请求 → CORS → requestId 日志中间件（写 OperationLog）→ ThrottlerGuard → JwtAuthGuard/RoleGuard（模块级）→ ValidationPipe → 控制器 → StudyService/各 Service → Prisma（或无 `DATABASE_URL` 时内存双模式，`score-center/service.ts:122-124` 同款开关）。

---

## 3. 模块与依赖

### 3.1 后端模块（apps/api/src，实测目录）

| 模块 | 职责（一手证据） | 关键文件 | 依赖（验证过的调用边） |
|---|---|---|---|
| auth | 注册/登录/refresh 轮换/邀请码/账号管理；自研 HMAC-SHA256 JWT + scrypt | `auth/auth.service.ts`(280 行)、`admin-accounts.controller.ts` | Prisma（User/RefreshToken/Invitation*） |
| questions | 题库 CRUD、AI 变式题、导入管道（batch/job/candidate/asset/confirmation） | `questions.service.ts`(397 行)、`ai-variant.service.ts`、`import/` | Prisma Question 系列表；DeepSeekClient（变式题） |
| **study** | 核心业务编排（练习/会话/错题/复习/计划/模考/教练/精灵/埋点），5545 行主服务 + 140+ 文件 | `study.service.ts`、`study.controller.ts`(913 行)、12+ repository | → score-center（掌握度）、questions、prisma 各表 |
| score-center | 全量知识目录（KnowledgeNode）+ 原子掌握度状态机（唯一生产写方） | `service.ts`(681 行)、`repository.ts`、`routes.ts` | shared score-center（mastery/priority） |
| score-anchor | Score Ledger：预测/评估/成绩/更正四表 + 逐题失分投影 | `score-anchor.service.ts`(941 行)、`score-loss.service.ts` | shared score-anchor；study（整卷提交挂接，账本记录） |
| transfer-probe | 迁移测量（探针投递/观测/汇总），`TRANSFER_PROBE_ENABLED` 门控 | `transfer-probe.service.ts`(696 行) | study（PracticeRecord 复用，`study.service.ts:4651`） |
| rag | 知识 RAG：语料构建→嵌入→内存向量检索（V1/V2） | `knowledge-corpus.ts`、`vector-store.ts`、`learning-rag.ts` | Prisma KnowledgeNode 系；EmbeddingProvider |
| agent | 学习 Agent：六端点 + 工具循环 + workflow 兜底 + Supervisor 意图路由 | `study-agent.service.ts`(539 行)、`agent-tools.ts`、`agent-llm.ts`、`supervisor.service.ts` | DeepSeekClient；adaptive；ai-metrics |
| ai-metrics | AI 域运行指标（内存计数器 + 只读端点） | `ai-metrics.service.ts`(333 行) | — |
| effectiveness | 学习效果度量（干预前后对照、实验） | `effectiveness.service.ts`(477 行)、`assembly.ts` | 只读装配 |
| adaptive | 自适应域纯函数：考试编排/计划/推荐/复习/风险/主动教练 | `adaptive-exam.ts`、`adaptive-planning.ts`、`learning-risk.ts` 等 8 文件 | shared；agent/study 消费 |
| operations | OperationLog 落库、启动校验 | `operation-log.service.ts`、`startup-validation.ts` | Prisma OperationLog |
| prisma | PrismaService（global module） | `prisma/` | — |

### 3.2 前端模块（apps/web/src/features，22 个目录实测）

学生主工作台 = `features/student/StudentSections`（`App.tsx:1438` 挂载，内部按 `today_task/review_due/redo_wrong_question/practice_recommended/knowledge_explore/knowledge_quest/assessment_*` 等 action 类型分发，`StudentSections.tsx:242-294` grep 实测）。API 层 16 个 endpoint 文件（`apps/web/src/api/endpoints/` ls 实测），hooks 11 个（`apps/web/src/hooks/` ls 实测）。mock 门禁在 `api/env.ts`（docs/PROJECT_CONTEXT.md:70-74 描述，本次未逐行读，标假设）。

### 3.3 模块依赖图（Mermaid，仅画已验证边 + shared 公共依赖）

```mermaid
graph TD
  WEB[apps/web React SPA] -->|REST + Bearer| API[apps/api NestJS]
  subgraph API
    AUTH[auth] --> PR[PrismaService]
    QU[questions] --> PR
    ST[study 编排核心] --> SC[score-center 掌握度写方]
    ST --> QU
    ST --> PR
    TPROBE[transfer-probe] --> ST
    SANCHOR[score-anchor] --> PR
    RAGM[rag] --> PR
    AGENT[agent] --> AD[adaptive 纯函数]
    EFF[effectiveness] --> PR
    AIM[ai-metrics]
    OPS[operations] --> PR
  end
  SH[packages/shared 纯函数<br/>mastery/priority/learning/score-anchor] -.被依赖.-> SC
  SH -.-> ST
  SH -.-> SANCHOR
  SH -.-> WEB
  LLM[DeepSeekClient OpenAI兼容] -.-> ST
  LLM -.-> QU
  LLM -.-> AGENT
  EMB[EmbeddingProvider] -.-> RAGM
```

---

## 4. 数据模型（prisma/schema.prisma）

**总量（一手实测）**：`grep -c "^model "` = **51 个 model**；`ls prisma/migrations` = 39 项 − migration_lock.toml = **38 个迁移**，最新为 `20260913000000_score_loss_evidence`。
**文档-代码差异记录**（AGENTS.md §1 要求）：`docs/PROJECT_CONTEXT.md:91` 称"28 model、20 迁移"（2026-08-05 基线），已过时；`docs/ARCHITECTURE.md:75` 称"AiTutorLog 零写入"，与 `ai-tutor.service.ts:79-84` 的成功/失败双写入矛盾——**以代码为准**。

### 4.1 核心表清单（按域分组）

| 域 | 表 | 用途 | 关键字段（一手读取） |
|---|---|---|---|
| 用户/认证 | `User` | 三角色账号 + 诊断画像字段 | role/trialStatus/targetScore/currentScore/dailyHours/remainingDays/**examDate**（:160，S1 事实字段，注释明确禁止从 remainingDays 回填） |
| | `RefreshToken`、`InvitationCode`、`InvitationRedemption`、`TeacherStudentAuthorization` | 会话/邀请/授权 | tokenHash unique；(teacherId,studentId) unique |
| 题库 | `Question` | 题目（版本化） | familyId+versionNumber+isCurrent（:435 unique）、contentFingerprint、answer/analysis、**rubric Json?**（:418，大题采分点）、**maxScore Float?**（:419-422，null=未定价≠0，INV-10） |
| | `QuestionFamily`、`QuestionKnowledgePoint` | 版本组、题-知识点 M:N | 复合主键（:600） |
| | `QuestionImportBatch/Job/Candidate/Asset/Confirmation` | 文档导入五件套 | 状态机 enum（schema:53-89）；candidate 审核态 |
| 知识目录 | `KnowledgePoint` | 粗粒度 16+ 知识点（经典闭环） | subject/chapter/importance/frequency/prerequisites String[] |
| | `KnowledgeNode` | 全量目录树（score-center 闭环） | id/parentId 自引用树、subject/nodeType/importance/difficulty |
| | `KnowledgeRelation` | 先修/关联/易混淆边 | type enum PREREQUISITE…（:96-102） |
| | `ExamPaper`、`ExamQuestion`、`ExamQuestionKnowledgeTag` | 真题库与题-节点标签 | role/confidence/precision/taggedBy |
| | `KnowledgeFrequencySnapshot` | 考频快照 | recent3/5Frequency、primaryScore5y、trendDirection、evidenceConfidence；unique(nodeId,snapshotDate,modelVersion)（:972） |
| | `KnowledgePointNodeMap`、`QuestionKnowledgeNodeTag` | 两套目录桥接 | mappingType PRIMARY（:981） |
| 作答 | `PracticeRecord` | 逐题作答事实 | selectedAnswer/correct/timeSpentSec/mistakeReason/selfScore/maxScore/confidence/usedHint/answerModified/variantQuestionId/knowledgePointIds[]/sessionId?/actionId?（:604-628） |
| | `LearningSession` | 会话（快照/自动保存/提交事务） | questionIds[]、questionSnapshot Json、answers Json、revision（乐观锁）、completed、actionId? unique |
| | `AnswerReceipt` | 提交幂等回执 | (userId,idempotencyKey) unique + requestHash + responseSnapshot（:194-210） |
| 掌握度 | `UserKnowledgeMastery` | 原子掌握度状态（唯一 SoT） | mastery 默认 **0.5**（:1016）、accuracy/recentAccuracy 默认 0.55、retention/stabilityDays/nextReviewAt、confidence、**version**（:1029，OCC 乐观锁）、(userId,KnowledgeNodeId) unique |
| | `UserMasterySnapshot` | 按日掌握度快照（趋势） | unique(userId,nodeId,snapshotDate)（:1054） |
| | `UserNodeQuest` | 节点闯关里程碑 | attempts/bestAccuracy/passed |
| 错题/复习 | `WrongQuestionReview` | 错题重做记录 | (userId,questionId) unique、resolved? |
| | `ReviewSchedule` | 复习调度状态 | nextReviewAt、consecutiveCorrect、stability("learning")、reviewCount |
| | `ReviewAttempt` | 逐次复习事实 | nextIntervalDays、isReview/scheduleDriven/source（:789-795，V12-M3-B 注释：历史 null≠false） |
| 计划/任务 | `StudyPlan`、`StudyTask` | 七天计划与任务 | generationKey unique（:701）；task 带 knowledgeNodeId/priorityScore/reasonCodes/scoreBreakdown/generatedRank |
| | `StudyTaskCompletion`、`StudyTaskProgress` | 完成事实 / 进行中进度 | (userId,taskId,completedDate) unique / (userId,taskId) unique |
| 模考/报告 | `AssessmentHistoryItem`、`Paper`、`ExamReviewPlan`、`SystemConfig` | 评估历史/试卷/考后计划/系统配置（P2-1 转正表） | sessionId unique（ExamReviewPlan :806） |
| 推荐/证据 | `RecommendationAction` | 推荐动作脊柱（创建→开始→完成） | creationKey unique（:248）、status/version、关联 StudyTask/LearningSession |
| | `UserEvent` | 遥测+canonical 事件 | (userId,eventKey) unique（:222） |
| Score Ledger | `ScorePrediction`、`ScoreAssessment`、`ScoreOutcome`、`ScoreCorrection` | S1 分数锚点：预测/评估/成绩/更正，**结构隔离三类证据** | predictionKey unique；outcome verificationStatus 单向 unverified→verified（:1157-1160）；语义 exam_total|accuracy_rate 永不混算（:1126-1128） |
| | `ScoreLossItem` | 逐题失分派生投影（可 DROP 重建） | maxScore/earnedScore/lostScore 全可空 null≠0（:1214-1218）、lossKind OBSERVED\|PROXY（:1219）、unique(scoreEntryKind,scoreEntryId,questionId) |
| AI | `AiTutorLog` | LLM 答疑 trace（prompt/response 全文） | :737-745 |
| 运维 | `OperationLog`、`AuditEvent`、`FeedbackSubmission`、`RuntimeState` | 请求日志/审计/反馈/运行时 KV | RuntimeState 现存审核队列等（docs/ARCHITECTURE.md:81） |

### 4.2 核心 ER（Mermaid，仅核心关系）

```mermaid
erDiagram
  User ||--o{ PracticeRecord : 作答
  User ||--o{ LearningSession : 会话
  User ||--o{ UserKnowledgeMastery : 掌握度
  User ||--o{ UserMasterySnapshot : 快照
  User ||--o{ ReviewSchedule : 复习
  User ||--o{ StudyPlan : 计划
  User ||--o{ UserEvent : 事件
  User ||--o{ ScorePrediction : 预测
  User ||--o{ ScoreOutcome : 成绩
  Question ||--o{ PracticeRecord : 被答
  Question }o--|| QuestionFamily : 版本
  Question }o--o{ KnowledgePoint : QuestionKnowledgePoint
  KnowledgePoint }o--o{ KnowledgeNode : KnowledgePointNodeMap(桥)
  Question ||--o{ QuestionKnowledgeNodeTag : 节点标签
  KnowledgeNode ||--o{ KnowledgeRelation : 先修/关联
  KnowledgeNode ||--o{ KnowledgeFrequencySnapshot : 考频
  KnowledgeNode ||--o{ UserKnowledgeMastery : 节点掌握
  LearningSession ||--o{ PracticeRecord : sessionId
  LearningSession ||--o| ExamReviewPlan : 考后计划
  ReviewSchedule ||--o{ ReviewAttempt : 逐次
  StudyPlan ||--o{ StudyTask : 任务
  RecommendationAction |o--o| StudyTask : 生成
  RecommendationAction |o--o| LearningSession : 发起
```

掌握度、薄弱报告、推荐、冲刺计划为**纯内存实时计算或派生投影**，不设独立表（score-center 从 PracticeRecord/UserKnowledgeMastery 派生；`score-center/service.ts` 全文件无独立存储表）。

---

## 5. 核心业务流（5 条，调用链均为一手验证）

### 流程 1：注册/登录 → 诊断 → 生成计划

- **步骤**：邀请码注册（`auth/auth.controller.ts:15` → InvitationService，docs/ARCHITECTURE.md:122 描述）或登录（:21，scrypt 校验 + HMAC JWT `auth.service.ts:233,237`，15 分钟 access + 30 天一次性 refresh 轮换〔docs/ARCHITECTURE.md:29 描述，标假设〕）→ 学生填诊断画像 `POST /diagnostics/profile`（`study.controller.ts:430`）→ `applyDiagnosticProfile`（`study.service.ts:1100`）写 User 诊断字段 → `POST /onboarding/complete`（:497）经 `onboarding-plan.repository.ts` 生成 `StudyPlan`+`StudyTask`（advisory lock 串行化，docs/ARCHITECTURE.md:143 描述，标假设）。
- **数据写入**：User（诊断字段）、InvitationRedemption、StudyPlan、StudyTask。
- **LLM 调用**：无。

### 流程 2：单题练习 → 判题 → 掌握度 → 错题本 → 复习调度（核心闭环）

入口 `POST /practice-records`（`study.controller.ts:393`）→ `createPracticeRecord`（`study.service.ts:3126`）：

1. **幂等分叉**：带 `Idempotency-Key` 走回执路径 `createPracticeRecordWithReceipt`（`:3175`：先查/建 `AnswerReceipt`（pending），冲突时 `requestHash` 不一致抛 409（`:3249-3251`），事务内落库并快照响应）；否则 legacy 路径（`:3146`）。
2. **判题**：`buildPracticeRecord`（`:3378`）+ shared `classifyMistake`（`packages/shared/src/learning.ts:122`）归类错因。
3. **同事务写**（`:3152-3156`）：`PracticeRecord` 落库 → `scoreCenterService.applyAttempts`（`score-center/service.ts:126`）逐题 `applySingleAttempt`（`:134`）：解析题→节点标签（`:136`）→ `saveMasteryWithOptimisticRetry`（OCC，`:147`）应用 `applyMasterySemantics`（`shared/score-center/mastery-semantics-switch.ts:115`；默认 legacy EMA）→ 写 `UserMasterySnapshot`（`:164`）；答错再 `touchWrongQuestion` 写 `WrongQuestionReview`（`:168`）。
4. **EMA 公式**（`shared/score-center/mastery.ts:24-46`）：`mastery ← clamp01(mastery + α×(target − mastery))`，α=0.18（PRIMARY）/0.07（SECONDARY）（`:3-4`）；target：答对 `0.72+difficulty×0.055`、答错 `0.38−(difficulty−1)×0.045`（`:19-22`）；初值 0.5（schema:1016）；状态阈值 ≥0.7 mastered / ≥0.45 review（`:68-73`）。
5. **复习调度**：答错 → `ensureReviewSchedule`（`study.service.ts:3162→3533`）→ `buildReviewScheduleForWrongRecord`（`:3500`）写 `ReviewSchedule`（次日到期）；间隔序列 `[1,3,7,14]` 天由 `consecutiveCorrect` 决定、慢复习回退一档（`learning.ts:489-500`）。复习执行 `POST /wrong-questions/:questionId/review`（`study.controller.ts:285`）→ `applyReview` 更新 stability/retention/nextReviewAt（`score-center/service.ts:172-211`，质量 ×4/×2，`:191-194`）；复习→掌握度仅可经 `applyReviewObservation`（证据回执前置，`:233`起，V12-M3-C 注释 :214-232）。
6. **旁路写入**：`StudyTaskProgress`（`applyPracticeProgressToTasks :3164`）、`UserEvent('practice.submit')`（`:3165`）、OperationLog（中间件）、变式重测（`:3169-3171`）。

### 流程 3：会话/整卷提交（paper 模考主链）

`POST /sessions/practice/start|save|submit`（`study.controller.ts:447,454,479`）；保存走 8 秒自动保存 + revision 乐观锁（docs/ARCHITECTURE.md:20 描述，标假设）；提交 `submitPracticeSession`（`study.service.ts:4579`）：

- **守卫**（`:4583-4594`）：重复提交（内存 in-flight 集合 + completed 标志）、跨会话题目、单题重复作答均 400（拒绝路径）。
- **构建 records**（`:4628-4644`）→ `learningSessionRepository.commitSubmission` 事务内 `applyAttempts`（`:4646-4650`）；transfer_probe 会话同事务记 `TransferEvidence`（`:4651-4653`）。
- **提交后串行补偿**（P1.5 修复后 for-of 串行，账本记录 + `:4674-4691` 一手可见 for-of）：任务进度 → `session.submit` 事件 → 错题 `ensureReviewSchedule`（失败仅记 warning 不回滚，`:4683-4689`）→ practice_set/stage 结果 → **paper 类型写 `AssessmentHistoryItem`**（`:4708-4718`）→ stage_assessment 触发学习闭环（`:4720-4725`）。
- 整卷独立路径 `submitPaper`（`:2005`，ScoreLossService 挂接点，账本记录）；批量并发缺陷（同节点 OCC 500）已由 P1.5 串行化修复（账本记录：2026-09-14，commit `55542e89`，CODE READY + PUSHED，部署 DEPLOYMENT PENDING）。

### 流程 4：推荐引擎 → 今日计划（处方层）

`recommendation.service.ts`：从 `KnowledgeFrequencySnapshot` 读考频（`:208 buildEvidence`）+ 掌握度/作答证据 → 调 shared `calculatePriority`（`shared/score-center/priority.ts:38`，调用点 `:245`）排序候选 → 生成 `RecommendationAction`/`StudyTask`（带 reasonCodes/scoreBreakdown，schema:711-712）。无考频快照节点不静默排除（V11-M3 诚实化，账本记录 current-sprint:147）；学生可见理由只允许 EVIDENCED_REASON 档（`shared/score-center/reason-integrity.ts`，账本记录 G1）。**排序货币仍是 priority，ROI 排序属 S4，被 Owner 锁定禁止**（current-sprint:32-34 权威块）。

### 流程 5：AI 答疑（LLM 主链）

`POST /ai/tutor-reply`（`study.controller.ts:362`）→ `AiTutorService.explain`（`ai-tutor.service.ts:59`）：未配 `AI_API_KEY` 时回退模板回复并显式标注 `source: 'standard-analysis-assisted'`（`:60-68`，不静默伪造）→ 配置则 DeepSeekClient JSON 模式调用（`:73`），成功与失败均写 `AiTutorLog`（`:79-84` 及 catch 分支）。追问 `followUp`（`:99→114`）、情境教练 `contextualCoach`（`:140→170`，`contextual-coach.service.ts:13` 注入 AiTutorService）。

---

## 6. LLM 调用清单

**统一网关**：`DeepSeekClient`（`apps/api/src/study/deepseek-client.ts:71-164`）——OpenAI 兼容 `/chat/completions`；baseUrl `AI_BASE_URL` 默认 `https://api.deepseek.com`（:84）；模型 `AI_MODEL` 默认 **deepseek-v4-flash**（:85）；超时 25s（:86）、max_tokens 2000（:87）、temperature 0.3（:106）；强制关闭 thinking（:112-113）；返回 usage（:54-58）。Agent 域封装为 `DeepSeekAgentLlm`（`agent/agent-llm.ts:13`，chatCompletions `:44`）。

| # | 位置 | 用途 | 模型/配置 | 失败处理 | Token/延迟 |
|---|---|---|---|---|---|
| 1 | `ai-tutor.service.ts:73`（explain） | 错题解析分层讲解 | deepseek-v4-flash，jsonMode | 无 key→模板回复（:60-68）；异常→模板 + AiTutorLog 记录失败 | usage 返回未持久化数值，UNAVAILABLE |
| 2 | `ai-tutor.service.ts:114`（followUp） | 5 类快捷追问/自由提问 | 同上 | 同上 | 同上 |
| 3 | `ai-tutor.service.ts:170`（contextualCoach） | 情境教练 | 同上 | 同上 | 同上 |
| 4 | `questions/ai-variant.service.ts:39` | AI 变式题生成（candidate，需人工 confirm，`questions.controller.ts:46`） | 同上 | 生成物**不可自动升级 verified**（AGENTS RULE-10） | 同上 |
| 5 | `agent/agent-llm.ts:44`（DeepSeekAgentLlm） | Study Agent 工具循环 / Supervisor 六端点 | tools + toolChoice（deepseek-client.ts:115） | `@Optional` 注入（study-agent.service.ts:119）；无 LLM/失败→确定性 workflow 兜底，响应显式 `mode:'workflow'`（:167-168） | 同上 |
| 6（Embedding） | `rag/embedding-provider.ts:42-59` | RAG 检索向量 | `EMBEDDING_API_KEY` 时 OpenAI 兼容，默认 text-embedding-3-small（:48） | 无 key→LocalDeterministicEmbeddingProvider（:64） | 同上 |

**RAG/向量库**：语料由 `rag/knowledge-corpus.ts` 从 DB 实体（KnowledgeNode 概览/关系/题目解析）构建 chunk（三类 kind，`:21`）；向量库为 **InMemoryVectorStore**（`vector-store.ts:42`，重启需重建，非持久化向量表——schema 中无 chunk 表，一手确认）。检索端点 `/rag/knowledge/search`（V1）与 `/v2/search`（V2：rewrite/hybrid/graph/difficulty，账本记录）。
**Prompt 位置**：tutor prompt 构建器在 `ai-tutor.service.ts`（buildTutorSystemPrompt/UserPrompt，`:71-72` 调用）；agent prompt 在 agent 模块内（未逐文件列全，标假设）；**实际调用 trace** 存 `AiTutorLog` 表（prompt/response 全文，schema:737-745）——本沙箱无 DB/生产访问，真实 token/延迟数值 UNAVAILABLE。

---

## 7. 指标与埋点

| 指标/埋点 | 定义 | 数据来源 | 当前值 |
|---|---|---|---|
| 客户端遥测 | 27 种 `TELEMETRY_EVENT_TYPES`（page.view、practice.*、task.*、guidance.* 六段漏斗、sprite.interact 等） | `canonical-event-writer.service.ts:5-48` → `POST /events`（study.controller.ts:556）→ `UserEvent` 表（eventKey 幂等 unique） | — |
| 服务端 canonical 事件 | 19 种保留类型（practice.submit、REVIEW_MASTERY_APPLIED 等） | `canonical-event-writer.service.ts:51-72`；`trackUserEvent`（study.service.ts:3165） | — |
| 请求指标 | 每请求 requestId/方法/路径/状态码/耗时 | main.ts:45-67 → `OperationLog` 表 | — |
| LLM trace | prompt/response 全文、成功与失败 | `AiTutorLog`（ai-tutor.service.ts:79-84） | 行数 UNAVAILABLE（无 DB 访问） |
| AI 域指标 | agent run、rag search、coach response、evaluation、effectiveness 派生等内存计数 | `ai-metrics.service.ts:111-151` → `GET /ai/metrics`（admin） | 运行时值 UNAVAILABLE |
| 幂等/审计 | 提交回执、审计事件 | `AnswerReceipt`、`AuditEvent` 表 | — |
| 教练只读投影 | daily-brief/proactive/score-opportunity/calibration/shadow 链等 18 端点 | `daily-brief.controller.ts:61-506` | — |
| **V13 提分能力基线** | 5 层 59 项评分卡加权 | 账本记录（current-sprint:5）：**0.5579/1.00，提分闭环 = FAIL** | 未在本轮复算 |
| **Verified Score Gain / 30d** | 北极星 | **未实现**（PRIMARY 校准样本 = 0，AGENTS.md RULE-11；current-sprint 权威块 🔒） | UNAVAILABLE（结构性缺席） |

---

## 8. 关键文件索引

| 文件 | 职责 | 重要函数/行号 |
|---|---|---|
| `apps/api/src/study/study.service.ts`（5545 行，已知巨型单文件风险） | 核心业务编排 | createPracticeRecord:3126、buildPracticeRecord:3378、ensureReviewSchedule:3533、buildReviewScheduleForWrongRecord:3500、completeStudyTask:3539、submitPaper:2005、submitStageAssessment:3777、generatePlan:4337、submitPracticeSession:4579、getExamReport:4928、generatePostExamReviewTasks:5049、applyDiagnosticProfile:1100、getMasteryMap:895、getRecommendedPracticeSet:2739、listWrongQuestions:2206 |
| `apps/api/src/score-center/service.ts`（681 行） | 掌握度唯一生产写方 | applyAttempts:126、applySingleAttempt:134、applyReview:172、applyReviewObservation:233、getMyMastery:459 |
| `packages/shared/src/score-center/mastery.ts` | EMA 掌握度纯函数 | updateMasteryAfterAttempt:24、targetForAttempt:19、deriveNodeMasteryStatus:68 |
| `packages/shared/src/score-center/mastery-semantics-switch.ts` | MASTERY_SEMANTICS 开关（默认 legacy） | resolveMasterySemantics:98、applyMasterySemantics:115、describeMasterySemantics:130 |
| `packages/shared/src/learning.ts` | 判题/错因/复习间隔 | classifyMistake:122、REVIEW_INTERVAL_DAYS:489 |
| `packages/shared/src/score-center/priority.ts` | 推荐优先级引擎 | calculatePriority:38 |
| `apps/api/src/study/deepseek-client.ts` | LLM 网关 | chatCompletions:91、DeepSeekClient:71 |
| `apps/api/src/study/ai-tutor.service.ts` | AI 答疑 | explain:59、followUp:99、contextualCoach:140 |
| `apps/api/src/agent/agent-llm.ts` / `study-agent.service.ts` | Agent LLM 边界/工具循环 | DeepSeekAgentLlm:13、complete:44；@Optional llm:119、workflow 兜底:167 |
| `apps/api/src/study/canonical-event-writer.service.ts` | 遥测/canonical 事件类型表 | TELEMETRY_EVENT_TYPES:5、RESERVED:51 |
| `apps/api/src/score-anchor/score-anchor.controller.ts` | Score Ledger API（9 端点） | :38-173 |
| `prisma/schema.prisma`（51 models） | 数据契约 | Score Ledger:1089-1228、UserKnowledgeMastery:1012-1038、Question.maxScore:419-422 |
| `apps/web/src/App.tsx`（1783 行） | 前端主容器 | App:122、StudentSections 挂载:1438 |
| `apps/api/src/main.ts` / `app.module.ts` | 启动/装配 | bootstrap:15、中间件:45-67；imports:16-38 |

---

## 9. 未解问题与信息缺口（含信息需求清单）

**环境性 UNAVAILABLE（本轮沙箱无运行时访问）**：
- 无 DB 连接/只读查询通道：各表行数、KnowledgeNode 实际节点数（账本记录 1296）、考频快照数（账本 1149）、AiTutorLog 数量、生产 LLM token/延迟——全部未在本轮观测。
- 未运行任何测试/构建（只读任务不适用验证门禁）；`npm test 2547/2545/0/2`（2026-09-14）为账本记录，非本轮复现。

**文档-代码漂移（已按 §1 以代码为准，建议后续文档任务修订）**：
- `docs/PROJECT_CONTEXT.md:91`：28 models/20 migrations → 实测 51/38。
- `docs/ARCHITECTURE.md:41`：StudyService 3655 行 → 实测 5545 行；`docs/ARCHITECTURE.md:75`："AiTutorLog 零写入" → 实际有写入（ai-tutor.service.ts:79-84）。
- `docs/PROJECT_CONTEXT.md` §6 "AI 答疑"已覆盖 DeepSeek 真实调用，与 ARCHITECTURE 矛盾——两文档内部即不一致。

**信息需求清单（下一步需 Owner/运行环境提供）**：
1. 生产/测试库只读凭据（验证表行数与 V13 审计数字复算）。
2. 生产 `AI_MODEL`/`AI_BASE_URL` 实际值与近期 AiTutorLog 样本（确认 LLM 真实用途分布）。
3. `apps/api/src/adaptive/`、`effectiveness/`、`questions/import/` 内部接线未逐文件追踪（列为下一迭代）。
4. 前端 22 个 feature 目录仅清点未逐个阅读；App.tsx 1300→1783 行后的 section 结构细节。
5. `score-center/routes.ts:80` 之后与 `study.controller.ts` 中未展开的守卫细节（假设：RoleGuard + resolveUserId 数据隔离，与 ARCHITECTURE.md:31 描述一致）。

---

## 10. 自检 10 问（阶段 8）

**Q1 用户答错一道题后，系统写入了哪些表？**
PracticeRecord（study.service.ts:3153）；UserKnowledgeMastery + UserMasterySnapshot（score-center/service.ts:147,164）；WrongQuestionReview（score-center/service.ts:168 touchWrongQuestion）；ReviewSchedule（study.service.ts:3162→3533）；StudyTaskProgress（:3164）；UserEvent('practice.submit')（:3165）；OperationLog（main.ts:56）；幂等路径另写 AnswerReceipt（:3219）。写入在同一 prisma 事务内的部分：PracticeRecord + mastery + snapshot + wrong-touch（:3152-3156，:3204-3225）。

**Q2 复习调度在哪个函数计算？参数存在哪里？**
`buildReviewScheduleForWrongRecord`（study.service.ts:3500）+ `ensureReviewSchedule`（:3533）；间隔序列 `[1,3,7,14]`（shared learning.ts:489），由 `consecutiveCorrect` 索引、慢复习回退一档（:498-500）；状态存 `ReviewSchedule`（nextReviewAt/stability/consecutiveCorrect/reviewCount，schema:753-776），逐次事实存 `ReviewAttempt.nextIntervalDays`（schema:787）。

**Q3 掌握度公式与唯一写方？**
EMA：`mastery += α×(target−mastery)`，α=0.18/0.07，target 见 §5 流程 2（shared score-center/mastery.ts:24-46）；唯一生产写方 = `ScoreCenterService.applySingleAttempt`（score-center/service.ts:134，经 MASTERY_SEMANTICS 开关 :153，默认 legacy 逐位相同）；OCC 用 `UserKnowledgeMastery.version`（schema:1029）+ `saveMasteryWithOptimisticRetry`（:147）。C1 迁移机制 READY 但未启用（账本记录 + main.ts:79 启动日志）。

**Q4 判题与错因分类在哪？**
`buildPracticeRecord`（study.service.ts:3378）调用 shared `classifyMistake`（learning.ts:122）；错因存 `PracticeRecord.mistakeReason`（schema:612）。

**Q5 AI 解析生成调用哪个 LLM？prompt 在哪？**
DeepSeekClient（默认 deepseek-v4-flash，deepseek-client.ts:85）；prompt 由 `buildTutorSystemPrompt/buildTutorUserPrompt` 构建（ai-tutor.service.ts:71-72 调用），jsonMode；trace 落 `AiTutorLog`。

**Q6 整卷提交的数据流与拒绝路径？**
见 §5 流程 3；拒绝路径：重复提交 400（:4584-4585）、跨会话题目 400（:4587-4590）、单题重复 400（:4591-4593）、提交后竞态 `commitSubmission` 返回 false → 400（:4656-4668）。

**Q7 模考报告与考后复习任务从哪来？**
`getExamReport`（study.service.ts:4928）由会话快照+records 计算；`generatePostExamReviewTasks`（:5049）合并写 `ExamReviewPlan`（schema:804-818，sessionId unique）+ `StudyTask`。

**Q8 推荐引擎输入输出？**
输入：UserKnowledgeMastery + PracticeRecord 证据 + KnowledgeFrequencySnapshot（recommendation.service.ts:208）；排序 shared `calculatePriority`（priority.ts:38，调用 :245）；输出 RecommendationAction/StudyTask（含 reasonCodes）；无快照节点进候选不静默排除（账本 V11-M3）。

**Q9 RAG 语料与向量库在哪？**
chunk 三类（node_overview/node_relations/question_analysis）由 `knowledge-corpus.ts:21` 从 DB 实体构建；`InMemoryVectorStore`（vector-store.ts:42）；嵌入 provider 可插拔（embedding-provider.ts:42-64）；无持久化向量表（schema 一手确认无 chunk 表）。

**Q10 LLM 失败如何处理？是否存在静默回退？**
四类显式回退：tutor 无 key/异常 → 模板回复且 `source:'standard-analysis-assisted'` + 失败记 AiTutorLog（ai-tutor.service.ts:60-68,79-84+catch）；agent → workflow 模式并在响应显式 `mode:'workflow'`（study-agent.service.ts:167-168）；embedding → 本地确定性 provider（:64）；HTTP 错误分类抛 ChatCompletionError（deepseek-client.ts:12-24）。符合"禁止静默回退 Mock"红线（AGENTS.md §4）；生成内容不存在自动 verified 升级路径（RULE-10）。

---

*文档结束。本文件为新增只读产出，未触碰任何在途文件（.workbuddy/、.zcode/、docs/audit/efficiency-2026-09-18/ 等未跟踪目录一律未动）。*

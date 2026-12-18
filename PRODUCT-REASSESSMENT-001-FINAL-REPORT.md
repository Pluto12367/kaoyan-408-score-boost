# PRODUCT-REASSESSMENT-001 · 408 智能提分系统全面产品审计与重构设计

> **任务**：`PRODUCT-REASSESSMENT-001` · R1 产品盘点 / R2 功能价值审计 / R3 UX/UI 审计 / R4 信息架构 / R5 Design System / R6 首页设计 / 技术架构影响分析 / 实施路线
> **审计日期**：2026-12-16
> **代码基线**：分支 `feature/python-ai-service`，HEAD `42be17dc`
> **工作区状态**：有他人未提交文档修改与未跟踪文件；本报告只读生成，未修改业务代码、未改 Schema/迁移、未写数据库、未执行 Git 写操作、未部署。
> **证据约定**：路径均相对仓库根；所有重要结论附源码/API/数据模型/脚本证据。本次未启动产品浏览器，当前视觉截图与实机交互标记为 `UNVERIFIED`；已有 P0-05 本地 Chrome 记录仅作为历史证据引用。

---

## 摘要

**一句话判断**：这是一个功能资产丰富、核心语义治理做得相当扎实的 408 学习系统，但产品层已经出现明显的「功能堆叠、入口分散、职责交叉」；下一阶段重点不应是继续加 AI/新页面，而是 **收敛信息架构、重构首页与导航、统一视觉系统、拆解巨石服务、把验证与发布门禁补齐**。

**当前真实状态**：

- P0-01 / P0-02 / P0-03 / P0-04 已由 Owner 确认工程验收并关闭；P0-05、P0-06 为 PASS（P0-05 真机延期，P0-06 为夹具规模）；整体仍为 **CODE READY / PARTIAL**，**未部署、未 push、真实生产配置与真实提分效果均未验证**（`docs/current-sprint.md:3-20`）。
- 代码基线：54 个 Prisma model、20 个 enum、41 个迁移（54 张业务表 + `_prisma_migrations` = 55 张表）；193 条 API 路由；Node 测试文件 426 个，最近全量 **3116 tests / 3114 pass / 0 fail / 2 skipped**；Python 测试 21 个 `test_*.py`，记录基线 228 pass / 5 skip。
- 核心语义边界已明显收敛：公开环境禁用收费 AI（P0-03）；自评/AI 辅助自评不更新正式掌握度与客观正确率（P0-04）；试卷私有/发布与题目审核发布有证据闸门（P0-01/02）；推荐、优先级理由、计划 guard 已有多层测试。
- 产品层主要矛盾：学生端 8 个一级入口下塞了 20+ 功能，首页同时出现多个“下一步”；诊断、计划、AI、报告存在多套并行实现；教师端“学情报告”路由实际不可达；移动端底部导航 8 个按钮但 CSS 只有 6 列；设计系统有 4 套主题、8277 行主 CSS + 1155 行主题补丁 + 约 4800 行功能级 CSS，仍存在大量硬编码颜色。
- 工程层主要矛盾：`StudyService` 6447 行、`App.tsx` 1913 行；无 PR CI 门禁；生产未接入 Python AI 服务；`current-sprint.md` 680 行/307KB 仍堆历史账本，与自身 RULE-16 冲突。

**总体策略**：`KEEP` 核心学习闭环与已验证语义边界；`OPTIMIZE` 首页、错题/复习、练习路径与教师/管理入口；`MERGE` 重复诊断/报告/AI 入口与重复读模型；`REDESIGN` 学生信息架构、首页主行动、Design System 与 StudyService 边界；`DEFER` Python AI 生产部署、Agent LLM 扩展、实验/影子能力的前端暴露；`REMOVE` 仅作为建议，须 Owner 批准，先做兼容映射再退场。

---

## 1. 项目真实状态

### 1.1 版本、范围与门禁状态

| 项 | 当前事实 | 证据 |
|---|---|---|
| 分支 / HEAD | `feature/python-ai-service` / `42be17dc` | `git rev-parse HEAD` / `git log -8 --oneline` |
| 产品定位 | 以考研 408 提分为目标、以可信学习证据为基础、自适应学习为核心、AI 为辅助的智能学习系统 | `docs/PROJECT_CONTEXT.md`；`docs/current-sprint.md:14-19` |
| P0-01 正式题库分发与库存约束 | 已关闭（工程验收） | `docs/current-sprint.md:7`、`:55-61` |
| P0-02 用户数据隔离与试卷归属 | 已关闭（工程验收） | `docs/current-sprint.md:8`、`:55-61` |
| P0-03 AI 费用保护 | 已关闭；公开环境关闭收费 AI；未来公开启用前须独立预算验收 | `docs/current-sprint.md:9`、`:22-29` |
| P0-04 证据与掌握度语义 | 已关闭；自评/AI 辅助自评不写正式 mastery/accuracy/OBSERVED | `docs/current-sprint.md:10`、`:31-53` |
| P0-05 浏览器与条件门禁 | PASS（本地 Chrome B01–B07，真机延期） | `docs/current-sprint.md:11` |
| P0-06 数据库及题目资源灾备 | PASS（隔离空库、55 表、夹具规模） | `docs/current-sprint.md:12` |
| 整体状态 | **CODE READY / PARTIAL**；未部署、未 push；生产配置/真实灾备/真实提分未验证 | `docs/current-sprint.md:20` |
| Node 全量测试 | 426 个测试文件；最近全量 3116 / 3114 pass / 0 fail / 2 skipped，exit 0 | `test/` 统计 + 2026-12-16 运行记录（`docs/current-sprint.md:14` 及本次复跑） |
| Python 测试 | 21 个 `test_*.py`；记录 228 passed / 5 skipped | `backend-python/tests/`；`docs/current-sprint.md:71` |
| 近期关键提交 | P0 基线、计划生命周期、P0-01/02、P0-03、P0-04、发布验证 | `git log -8 --oneline` |
| 未提交/未跟踪 | 账本与设计文档有未提交 hunk；`docs/career/*`、`.qoder-credits/`、`docs/development/AGENT-HANDOFF-AUTOMATION-001.md`、`scripts/integration-python-ai-reliability.mjs` 未跟踪 | `git status --short` |

### 1.2 当前功能形态一句话

- **学生端**：登录/邀请码 → 入学向导诊断 → 首页 → 题库/真题/知识/错题/记忆卡/测试/AI 答疑；学习计划与今日任务嵌在首页；模拟考试入口隐藏在首页卡片中；报告与阶段测评同在“测试”导航下。
- **教师端**：题库与班级、学情报告、AI 辅助（建设中）；但“学情报告”当前路由不可达（见 §5）。
- **管理员**：数据看板、内容审核、记忆卡管理、系统配置、教研管理、题库文档导入；管理端“教研管理”与教师工作区存在职责重叠（见 §4）。
- **AI**：NestJS `AI_BRIDGE` 已接通 AI 答疑/变式/估分等传输；Python FastAPI 服务（模型代理、RAG、Coach、Agent）已具备实现与测试，但首发不部署、`AI_BACKEND=python` 不启用；公开环境按 P0-03 关闭收费 AI。

---

## 2. 完整功能资产清单（R1）

> 状态定义：完整实现 / 部分实现 / Mock/演示 / 占位 / 仅设计。页面入口均为当前代码中的可见或可达入口。

### 2.1 学生端

| 功能 | 用户入口 | 实际状态 | 关键组件 / hook / API | 数据与依赖 | 测试/证据 |
|---|---|---|---|---|---|
| 登录/邀请注册/会话恢复 | 登录页、向导 | 完整 | `auth/`、`useAuth`、`AuthExperience`、`/auth/*` | User、RefreshToken、Invitation* | `test/auth-*`、`current-sprint` P0-04 |
| 入学诊断 | 首次登录向导；报告“资源与反馈” | 部分 | `OnboardingWizard`、`DiagnosticSummary`、`/diagnostics/profile` | User 诊断字段 | 代码存在；入口分散 |
| 学习计划/今日任务 | 首页（`plan` 归一为 `dashboard`） | 部分（隐藏） | `StudentSections`、`TodayPlan`、`/today/plan`、`/score-center/generate` | StudyPlan/StudyTask、RecommendationAction | 计划 guard 测试、`plan-write-guard.ts` |
| Dashboard/首页 | 首页 | 完整但过载 | `StudentHome`、`StudentLaunchpad`、`TodayActionsPanel`、`ScoreLedgerCard` | 多 API 组合 | `StudentHome.tsx:60-75` 注释 7 个“下一步” |
| 推荐训练/自由刷题 | 题库 | 完整 | `PracticePanel`、`FreePracticeBrowser`、`/practice-sets/recommended` | PracticeRecord、Question | `test/practice-*`、P0-04 |
| 真题/套卷/模拟考试 | 真题；模拟考试在首页 `StudentLaunchpad` 卡片 | 完整但入口隐蔽 | `RealExamWorkspace`、`ExamSession`、`StudentLaunchpad`、`/exam/*` | Paper、ExamPaper、AssessmentHistoryItem | P0-01/02/04 集成 |
| 知识目录/图谱 | 知识 | 完整 | `KnowledgeCatalog`、`KnowledgePointDetailDrawer`、`/knowledge/*` | KnowledgePoint/Node/Map | 代码 + 测试 |
| 错题本/到期复习/重做 | 错题 | 完整（存在操作重复） | `MistakeWorkspace`、`ReviewHero`、`PriorityReviewCard`、`ReviewQueue` | PracticeRecord、ReviewSchedule/Attempt | `test/wrong-*` |
| 变式训练 | 错题行“做同考点变式” | 部分（前端同考点选题） | `WrongQuestionDetail`、`App.tsx:1656-1678` | Question、PracticeRecord | 依赖题库内容 |
| 阶段测评 | 测试分区顶部 | 完整 | `TestSection`、`StageAssessmentPanel` | AssessmentHistoryItem | P0-04-R1 |
| 学习报告/数据分析 | 测试 → 6 个报告 tab | 完整但命名/入口分散 | `ReportWorkspace`、`MasteryTrendPanel`、`WeaknessReportPanel`、`LearningEvidenceLedger` | 读模型 | P0-04 定向测试 |
| AI 答疑/追问 | AI 答疑；题目/测评后 `ContextualCoach` | 部分（无当前题时禁用） | `TutorPanel`、`ContextualCoach`、`useTutor`、`/ai/tutor-reply`、`/ai/follow-up` | AiTutorLog、RAG | P0-03 模板/拒绝路径 |
| 记忆卡 | 记忆卡；知识抽屉入口 | 完整 | `MemoryCardWorkspace`、`/memory-cards/*` | MemoryCard、UserMemoryCardState、ReviewLog | 26 步集成脚本（文档记录） |
| 迁移复测/Transfer Probe | 报告/实验入口（生产默认关闭） | 部分（生产 `TRANSFER_PROBE_ENABLED=false`） | `TransferProbeService`、`transfer-probe` | RecommendationAction、StudyTask | 设计/集成存在；题池 0 |
| 学习 Guidance/Sprite | 首页 Guidance、悬浮精灵 | 部分/实验 | `features/guidance`、`features/sprite` | 读模型、事件 | `test/contextual-coach-ui` 等 |
| 主题/外观设置 | 顶栏 ThemeToggle | 完整（4 主题） | `ThemeToggle`、`themePreference.ts` | localStorage | `test/theme-*`；主题分叉见 §6 |

### 2.2 教师端与管理端

| 功能 | 用户入口 | 实际状态 | 关键组件 / API | 证据 |
|---|---|---|---|---|
| 题库 CRUD / 审核发布 | 教师“题库与班级”；管理“内容审核” | 完整 | `questions.controller.ts`、`questions.service.ts`、`/questions`、`/teacher/questions` | `questions.service.ts:567-586` |
| 试卷私有/发布/收回 | 教师/管理；学生可提交私有卷 | 完整（P0-02） | `/papers/*`、`paper.repository.ts:23-116` | P0-02 集成 |
| 教师班级学情 | 教师“学情报告” | **路由不可达**（见 §5） | `TeacherWorkspace.tsx:120-134`、`classAnalytics` | `RoleNavigation.tsx:92-101` |
| 教师 AI 辅助 | 教师“AI 辅助” | 占位（建设中） | `TeacherWorkspace.tsx:136-...` | 代码明确“建设中” |
| 教师-学生授权 | 教师/管理 | 完整但缓存风险 | `TeacherAuthorizationPanel`、`teacher-student-authorization.repository.ts:17,44-58` | 授权缓存只在初始化加载 |
| 管理数据看板/运营指标 | 管理“数据看板” | 完整 | `AdminWorkspace`、`beta-metrics.service.ts`、`/admin/metrics` | `AdminWorkspace.tsx:43-120` |
| 管理内容审核 | 管理“内容审核” | 完整 | `AdminWorkspace`、`review-queue` | `AdminWorkspace.tsx:180+` |
| 管理记忆卡 | 管理“记忆卡管理” | 完整 | `MemoryCardAdminPanel` | 代码 |
| 管理系统配置 | 管理“系统配置” | 完整 | `SystemConfigPanel` | 代码 |
| 管理教研管理 | 管理“教研管理” | 与教师工作区重叠 | `AdminWorkspace.tsx:122-193`；`TeacherWorkspace` | 见 §4 |
| 题库文档导入 | 管理“题库文档导入” | 完整（管理员受控） | `QuestionImportWorkspace`、14 条 `/admin/question-imports/*` | P0-01 关闭记录 |
| 邀请码/账号管理 | 管理“数据看板”内 | 完整 | `admin-accounts.controller.ts`、`InvitationManagementPanel` | 代码 |

### 2.3 AI / Agent / 平台能力

| 能力 | 状态 | 入口/关键文件 | 证据 |
|---|---|---|---|
| NestJS AI_BRIDGE | 完整（公开环境关闭） | `apps/api/src/ai-bridge/*`、`/ai/tutor-reply` 等 | `ai-bridge.module.ts:18`；P0-03 |
| Python AI 服务 | 实现完整但首发不部署 | `backend-python/app/*`、6 个 `/api/v1/*` 路由 | `backend-python/app/api/v1/*`；`current-sprint.md:24` |
| Python Agent | 受控 function-calling + 确定性 workflow；3 个只读工具 | `backend-python/app/agents/service.py`、`tools.py` | `service.py:28-95,201-212` |
| RAG（TS + Python） | TS 本地确定性检索；Python 混合检索 + holdout 评测；未生产接线 | `apps/api/src/rag/`、`backend-python/app/rag/`、`scripts/eval_rag.py` | 代码与测试 |
| AI 变式 | 完整（教师/管理员） | `/questions/:id/ai-variant` | `ai-variant.service.ts` |
| AI 大题估分 | 部分（建议不落分；进程内配额） | `/questions/:id/ai-estimate`、`large-question.service.ts:96-98,226-323` | P0-04 语义边界 |
| 记忆卡 AI | 无实际 AI | `memory-card.service.ts` 仅 DB/规则 | AI 代理证据 |
| 可观测/费用 | 部分：Trace 代码存在但默认关闭；无全局预算 | `backend-python/app/core/tracing.py`、`ai-metrics`、P0-03 | `current-sprint.md:22-29` |

---

## 3. 功能价值评估表（R2）

> 评分规则：五维 1–5 分；**维护成本分 5=维护成本低、1=维护成本高**。加权分 = 用户价值×30% + 闭环贡献×25% + 使用体验×20% + 独特性×15% + 维护成本×10%。分数用于排序与讨论，**不自动决定删除**。

| 功能组 | 用户价值 | 闭环贡献 | 使用体验 | 独特性 | 维护成本 | 加权分 | 初步建议 |
|---|---:|---:|---:|---:|---:|---:|---|
| 错题本 + 到期复习 | 5 | 5 | 4 | 4 | 3 | **4.45** | OPTIMIZE |
| 学习计划 + 今日任务 | 5 | 5 | 4 | 4 | 2 | **4.35** | OPTIMIZE |
| 练习/题库（推荐+自由） | 5 | 5 | 4 | 3 | 3 | **4.30** | OPTIMIZE |
| 真题/套卷/模拟考试 | 5 | 4 | 4 | 4 | 3 | **4.20** | KEEP/OPTIMIZE |
| 知识目录/图谱 | 4 | 4 | 4 | 4 | 3 | **3.90** | KEEP/OPTIMIZE |
| 首页 Dashboard | 5 | 4 | 3 | 3 | 3 | **3.85** | REDESIGN |
| 记忆卡 | 4 | 4 | 3 | 4 | 3 | **3.70** | KEEP |
| 学习报告/效果/证据 | 4 | 4 | 3 | 4 | 2 | **3.60** | OPTIMIZE |
| 入学诊断/Onboarding | 4 | 4 | 3 | 3 | 3 | **3.55** | MERGE |
| 变式训练 | 4 | 4 | 3 | 3 | 3 | **3.55** | MERGE |
| 阶段测评/报告入口 | 4 | 4 | 3 | 3 | 2 | **3.45** | MERGE/OPTIMIZE |
| AI 答疑/Contextual Coach | 4 | 4 | 3 | 3 | 2 | **3.45** | MERGE/OPTIMIZE |
| 管理后台/导入/审核 | 4 | 3 | 3 | 3 | 3 | **3.30** | KEEP/OPTIMIZE |
| 教师班级分析 | 4 | 3 | 2 | 3 | 2 | **3.00** | FIX/OPTIMIZE |
| 实验/影子/校准入口 | 3 | 4 | 2 | 4 | 1 | **3.00** | DEFER/隐藏 |
| Python AI 服务/RAG | 3 | 3 | 2 | 4 | 1 | **2.75** | DEFER 生产/保留研发 |
| Agent/Sprite/Guidance 扩展 | 3 | 3 | 2 | 3 | 1 | **2.60** | DEFER/保留确定性 |
| 主题/Design System | 3 | 1 | 3 | 2 | 2 | **2.25** | MERGE/OPTIMIZE |

**评估结论**：

1. 价值最高的是「练习 → 错题 → 复习 → 掌握度」主线，而不是继续扩展 AI 或管理端功能；应优先优化这条主线上的入口、状态反馈和数据口径。
2. 首页/诊断/AI/报告虽然用户价值高，但体验与维护成本拖累明显，主要问题是**重复入口与并行实现**，不是缺少功能。
3. 实验/影子/校准和 Python 服务对长期能力重要，但当前生产价值低、维护成本高，应保留研发资产、不暴露给普通学生，不进入首发流量。
4. 主题系统是低价值高摩擦资产：4 套主题 + 两套 CSS 源 + 大量硬编码颜色；应服务「Professional + Modern SaaS」收敛为双主题。

---

## 4. 重复功能与职责冲突

| 冲突 | 证据 | 影响 | 建议 |
|---|---|---|---|
| **4 套诊断实现**：`diagnostics/profile`、`exam-diagnosis`、`error-diagnosis`、`training-prescription` 各自成链 | `study.controller.ts` / `daily-brief.controller.ts` 路由；`study/exam-diagnosis.ts`、`error-diagnosis.ts`、`training-prescription.ts` | 同一“薄弱/错误原因”结论可能来自不同窗口与口径，用户看到一个，报告又显示另一个 | 统一一个诊断读模型；其余降为内部计算或评估工具 |
| **2 套计划生成**：旧 `StudyService.generatePlan` 与新 `RecommendationService.generateDailyPlanFromState` | `study.service.ts:4972,861,922,1017,1432`；`recommendation.service.ts:285`；`plan-write-guard.ts` | 首页/提醒/冲刺计划可能由旧路径生成，与 score-center 新路径不一致 | 新路径单一入口；旧路径只读兼容并标注 legacy，待迁移后下线 |
| **4 套 AI 入口**：`AiTutorService`、`ContextualCoach`、Agent `tutor`、直连 `DeepSeekClient` 兜底 | `study/ai-tutor.service.ts`、`contextual-coach.service.ts`、`agent/tutor.service.ts`、`study/deepseek-client.ts` | 提示词、降级、指标、费用口径分裂 | 保留一个「AI 助教」对外入口；内部统一到 AI_BRIDGE + 统一上下文/指标 |
| **读模型重复注册**：AgentModule 与 EffectivenessModule 各自实例化同一批 projection/query provider | `agent.module.ts:42-58`；`effectiveness.module.ts:31-40` | 双份实例、缓存与授权状态可能不一致 | 抽公共只读模块或单例 provider |
| **权限解析四处复制**：StudyController / DailyBrief / Effectiveness / ScoreAnchor 各写 `resolveUserId/assertAccess` | `study.controller.ts:1017-1036`、`daily-brief.controller.ts:745-754`、`effectiveness.controller.ts:81-93` | 新接口容易漏鉴权，审计困难 | 抽统一 access policy 服务，单测覆盖角色矩阵 |
| **题目发布双读**：内存镜像 `listQuestions` + 新快照 async 读取并存 | `questions.service.ts:108-117,142,197` | 发布/撤回后读结果可能短暂不一致 | 发布读取统一走新快照；内存仅做缓存 |
| **首页多个“下一步”**：TodayActions、ScoreLedger、PrimaryLearningAction、DailyBrief、TodayMission、LearningInsights、StudyPlanOverview、StudentLaunchpad | `StudentHome.tsx:60-75`；`StudentSections.tsx:324-391` | 用户不知道先做什么，关键行动被稀释 | 首页只保留一个 Primary Action，其余折叠/移除 |
| **教师/管理职责交叉**：管理端“教研管理”同时渲染教师工作区；教师“学情报告”因 `report` 归一成 `test` 不可达 | `RoleNavigation.tsx:92-101`；`TeacherWorkspace.tsx:120-134`；`AdminWorkspace.tsx:122-193` | 管理端信息重复，教师核心页面不可达 | 修路由；管理端只保留账号/内容/系统，教研职责还给教师端 |
| **报告/掌握度/薄弱点重复展示**：首页、Launchpad、Insights、报告多 tab 各自渲染同类 KPI | `StudentLaunchpad.tsx:84-125`、`ReportWorkspace.tsx:109-178` | 同指标多处计算/展示，口径与布局漂移 | 抽出统一 view model 与组件；首页只留摘要 |
| **记忆卡/复习/错题界限模糊**：记忆卡 3 表、ReviewSchedule/Attempt、错题本各自维护复习节奏 | `schema.prisma:930-991`、`780-805`、`663` | 用户面对三种“复习”概念 | 产品层统一为“复习中心”，内部保持语义隔离 |

---

## 5. UX/UI 审计（R3）

### 5.1 信息架构与导航

| 问题 | 证据 | 影响 |
|---|---|---|
| 教师“学情报告”不可达 | `RoleNavigation.tsx:46` 定义 `report`；`:92-101` 把 `report` 归一为 `test`；教师允许列表只有 `teacher/report/ai`，`test` 不允许 → `useRoleSectionNavigation.ts:84-109` 回落 `teacher`；`TeacherWorkspace.tsx:120-134` 的 `report` 分支永远命中不到 | 教师核心能力失效 |
| 管理端“教研管理”叠加教师工作区 | `AdminWorkspace.tsx:122-193` 与 `TeacherWorkspace` 同时渲染；App 在 `visibleSection='teacher'` 时对 admin 渲染教师布局（`App.tsx:1699-1774`；`RoleLayouts.tsx:13-15`） | 页面重复、职责混乱 |
| 移动端底部导航 8 个 tab，但 CSS 只有 6 列 | `RoleNavigation.tsx:61-70` 8 个；`styles.css:5741` `repeat(6, …)`；`test/mobile-nav-ui.test.js:17` 断言 8 | 换行/溢出，移动端可用性受损 |
| 学生端 8 个一级入口承载 20+ 功能 | `RoleNavigation.tsx:50-70`；`StudentSections.tsx:324-603` | 导航过载、认知负担高 |
| 报告/测评命名与路径不一致 | `RoleNavigation` 叫“测试”，实际包含报告；`StudentLoopGuide.tsx:16-33` “学习报告”指向 `report`，被归一为 `test` | 用户找不到报告；新用户误解 |
| 模拟考试入口隐蔽 | `StudentLaunchpad.tsx:224-257` 考试卡；无一级导航 | 高价值功能触达差 |
| 首页 7 个“下一步”入口 | `StudentHome.tsx:60-75`；`StudentSections.tsx:324-391` | 决策瘫痪 |

### 5.2 重复交互与状态反馈

- 错题行同时出现“详情与笔记 / 标记复盘 / 重做 / 继续复盘 / 做同考点变式 / 回到首页”；顶部“今日最该复盘”又重复“先复盘/重做/看详情”（`MistakeWorkspace.tsx:272-286,364-385`）。
- 加载/空/错误态分散：`ModuleResourceState` 只覆盖部分模块（12 处引用）；首页多个卡片失败时自行隐藏（`ScoreLedgerCard.tsx:37`、`TransferProbeCard.tsx:82,196`）；部分错误只是纯文本 `task-status`（`TutorPanel.tsx:66`）；`TodayActionsPanel` 默认折叠且无刷新联动（`StudentSections.tsx:330-333`）。
- 对 AI 失败、`insufficient_data`、降级状态的展示存在但不够统一：部分组件直接隐藏，部分显示裸错误，缺少统一的 `Empty/Unavailable/Degraded/Insufficient` 四态组件。

### 5.3 可访问性与响应式

- 基础存在：约 239 处 `aria-*`、91 处 `role=`；`OverlayDialog`/`ExamSession` 有 `role="dialog"`、`aria-modal`、Esc 关闭、焦点圈定；底部按钮 52px；`prefers-reduced-motion` 规则存在（`styles.css:5985`；`OverlayDialog.tsx:14`；`useOverlayDialog.ts:25-71`）。
- 风险：
  - `aria-live` 仅 4 处，状态更新大多不播报；
  - 题库 tablist 缺 `role="tab"`/`aria-selected`（`StudentSections.tsx:452-466`），报告 tab 有规范（`ReportWorkspace.tsx:86-99`）；
  - 存在 `outline: none`（`styles.css:7295`、`auth-experience.css:377`、`knowledge-galaxy.css:356`）；
  - 断点分散混用 560/600/640/680/720/780/860/900/980/1100px；
  - 对比度数值、实际触控尺寸、键盘 Tab 顺序、抽屉焦点管理未做浏览器验证 → `UNVERIFIED`。

### 5.4 视觉证据边界

- 仓库内存在历史截图（`assets/p0-student-loop-check/`、`var/*.png` 等），但时间早于当前 HEAD；本次未启动产品浏览器，`.screenshots/` 为空，未生成当前构建截图。
- P0-05 记录的本地 Chrome 桌面/移动 B01–B07 为历史工程记录；**当前版本视觉表现、真实移动端布局、真机行为全部 `UNVERIFIED`**。
- 结论：UX 问题基于源码、DOM 结构和已有记录，不等同于视觉验收。任何 UI 改版实施前必须补当前版本的桌面/移动截图基线与浏览器检查。

---

## 6. 现有主题审计（R5 输入）

### 6.1 现状事实

| 项 | 现状 | 证据 |
|---|---|---|
| 主题数量 | 4 套：A 深色（代码默认）、B 极简、C 标准（`:root` 基线）、D Notion | `themePreference.ts:10-25,55-57`；`styles.css:6509-6980` |
| 默认主题矛盾 | 代码默认 `a`；`styles.css:6509` 注释称“默认（无 data-theme）= C 标准” | 同上 |
| CSS 体量 | `styles.css` 8277 行 + `theme-optimizations.css` 1155 行 + 16 个功能级 CSS（约 4800 行） | `wc -l`；`apps/web/src/features/*/*.css` |
| 主题分叉 | `theme-optimizations.css` 再定义 `html[data-theme="a"]`，与 `styles.css` 重复；注释称“三主题”并与实际加载方式不符 | `main.tsx:4-5`；`theme-optimizations.css:1-35` |
| 硬编码颜色 | grep 统计约 1260 处 hex；`var(--` 约 1237 处；13px 出现 153 次、12px 112 次 | 代码统计 |
| 组件重复 | `.panel` 重复定义 7 块；16 个功能 CSS 文件各自扩展 | `styles.css` 统计 |
| 设计规范 | `DESIGN.md` v2.0（Stitch 九章节、四主题 hex 表）；`docs/frontend-design-system.md` v1.0 为历史基线 | `DESIGN.md:1-3`；`frontend-design-system.md:5` |
| 深色模式 | 有主题级深色（`color-scheme: dark`），不跟随 `prefers-color-scheme`，需手动切换 | `styles.css:6541-6542` |

### 6.2 判断

- 现有主题是「多套皮肤 + 大量逐类名覆盖」的历史形态，不是统一的 Design System；维护成本随页面增长线性上升，且容易在四主题下出现对比度/破版。
- 与任务要求的 **Professional + Modern SaaS** 一致的方向应是：**两套一等主题（Light 默认 / Dark）+ 一套语义 token + 少量语义变体**；B/D 可作为兼容期别名，不应继续作为独立视觉分支扩展。
- 需要 Owner 批准是否收敛为双主题；未批准前禁止直接删除主题配置。

---

## 7. 新版信息架构（R4）

### 7.1 学生端一级导航（5 项）

| 一级 | 回答的问题 | 下属二级 / 页面 | 旧入口映射 |
|---|---|---|---|
| **首页** `home` | 我现在怎样？今天先做什么？ | 状态摘要、唯一主要行动、今日任务、到期复习、近期进步 | `dashboard`、`plan`、`score-center` 兼容别名 |
| **学习** `learn` | 我该学什么、怎么记？ | 学习计划、知识目录/图谱、记忆卡、错题本与复习队列 | `knowledge-catalog`、`memory-card`、`wrong-book`、`plan` |
| **训练** `practice` | 我该练什么、怎么测？ | 推荐训练、自由刷题、真题、变式训练、阶段测评、模拟考试 | `question`、`real-exam`、`test`（含原报告内测评） |
| **分析** `analytics` | 我哪里薄弱、是否进步？ | 学情诊断、掌握度与薄弱点、学习报告、成绩历史、证据明细 | 原 `report` 归一错误修正；原报告 tab 迁移 |
| **AI 助教** `ai` | 为什么错？下一步怎么学？ | AI 答疑、错题解释、学习分析（只解释不写学习事实） | `ai` |

**原则**：

- 不强行合并业务能力，只合并「入口 + 页面壳 + 视图模型」；原有 API 和领域逻辑保留。
- 旧 hash 路由兼容映射至少保留一个版本周期：`#/dashboard`、`#/plan`、`#/score-center` → `#/home`；`#/knowledge-catalog`、`#/memory-card`、`#/wrong-book` → `#/learn/...`；`#/question`、`#/real-exam`、`#/test` → `#/practice/...`；`#/report` → `#/analytics/report`（修正当前被归一到 `test` 的缺陷）。
- 教师端保持 3 项，但修复 `report` 路由；管理端 6 项重组为「数据看板 / 内容与题库 / 用户与邀请 / 系统与实验」，避免与教师端“教研管理”叠加。
- 移动端：底部导航 5 项（首页/学习/训练/分析/AI），二级页面用顶部 tab/抽屉；不再把 8 个入口塞进底部。

### 7.2 导航状态与错误修复清单

1. 修正 `normalizeRoleSection`：`report` 不再归一为 `test`；教师允许 `report`，学生报告归入 `analytics`。
2. 修复移动端底部导航列数（按实际 5 项或保留 8 项时用 4/8 自适应，而不是 6 列）。
3. 管理端 `teacher` 分区不再渲染教师工作区；管理端只保留管理职责。
4. 统一 `aria`/焦点/空态组件。

---

## 8. 首页重新设计（R6）

### 8.1 首页目标

首页只回答四个问题，并按优先级排列：

1. **我目前学到什么程度？**（目标分/当前水平/距考倒计时/最近客观正确率/掌握度摘要）
2. **今天必须先做什么？**（唯一 Primary Action + 理由）
3. **哪些内容需要复习？**（到期复习/错题回炉/记忆卡到期）
4. **最近是否有可验证进步？**（客观正确率趋势、掌握度变化、证据不足提示）

### 8.2 桌面端布局（≥1200px）

```
┌──────────────────────────────────────────────────────────────┐
│ Topbar：问候 + 考试倒计时 + 今日状态（1 行）                 │
├──────────────────────────────────────┬───────────────────────┤
│ PrimaryActionCard（唯一主行动）       │ 状态侧栏               │
│  - 行动标题 + 为什么推荐（证据）      │  - 考试倒计时         │
│  - 预计时长 + 开始按钮                │  - 薄弱 TOP3          │
│  - 置信度/证据不足提示                │  - 最近错题/复习到期  │
├──────────────────────────────────────┤                       │
│ TodayPlan（最多 5 条，完成/开始）     │  AI Insight（可折叠）  │
│                                      │  - 仅解释，证据可展开  │
├──────────────────────────────────────┤                       │
│ ReviewDue（到期复习/记忆卡）          │  - 无 AI 时显示模板   │
├──────────────────────────────────────┴───────────────────────┤
│ 学习进展：客观正确率趋势 / 掌握度变化 / 证据不足提示         │
└──────────────────────────────────────────────────────────────┘
```

- 只保留一个主行动（由现有 `TodayActions`/`RecommendationAction` 计算）；其他入口降为次级链接。
- “为什么推荐”使用 §9 已有的 EVIDENCED/INFERRED/CONTEXTUAL 三档展示，不使用兜底理由。
- 首页不重新计算掌握度/正确率，只消费既有 view model；无数据时显示 `--`/`insufficient_data`，不显示 0%。

### 8.3 移动端布局（≤720px）

- 单列顺序：状态摘要 → 主行动 → 今日任务（3 条，展开更多）→ 到期复习 → 学习进展 → AI Insight（可折叠）。
- 底部导航 5 项；触控目标 ≥44px；无横向滚动。
- 首次进入：如果缺少诊断，主行动变为“完成入学诊断”；如果无到期任务，显示明确空态和下一步。

### 8.4 数据源与 API

- 复用现有：`/today/plan`、`/dashboard/overview`、`/wrong-questions/summary`、`/review/due`、`/knowledge/mastery`、`/mastery-trend`、`/coach/*`、`/ai/tutor-reply`。
- 首页由一个 `HomeViewModel` 聚合（前端或在已有 read-model 组合），不在展示层重新计算领域事实。
- 不新增写路径；任何新 API 先做只读聚合，保持现有响应兼容。

### 8.5 状态与验收

- 四态：loading / ready / empty / error；`insufficient_data` 与 error 分开展示。
- 禁止生产 mock 回退；AI 失败显示模板或明确降级，不伪造回答。
- 验收：桌面/移动截图；主行动唯一性；无重复“下一步”；教师/管理路由回归；`build:web` + 相关 UI tests PASS。

---

## 9. 统一 Design System（R5）

### 9.1 方向与主题策略

- 采用 **Professional + Modern SaaS**：信息密度适中、清晰的层级、克制的阴影与动效、以任务为主角。
- 建议：**Light（默认）与 Dark 两套一等主题**；B/D 先作为兼容别名保留一个版本周期，之后由 Owner 决定下线；**不新增第三品牌色**，AI 强调复用主色与语义 token。
- 唯一 token 源：`styles.css` 的语义 token 区；`theme-optimizations.css` 的逐类名覆盖只减不增，迁移完成后删除；组件/TSX 禁止硬编码 hex/rgb。
- 先把现有 `DESIGN.md` 的 token/组件契约收口到新规范，再迁移页面；禁止一次性重写全部 CSS。

### 9.2 核心 Token（建议值）

| 语义 | Light | Dark | 用途 |
|---|---|---|---|
| `--bg` | `#F5F7FB` | `#0B111C` | 页面背景 |
| `--surface` | `#FFFFFF` | `#141D2E` | 卡片/弹层 |
| `--surface-soft` | `#F8FAFC` | `#1C2A42` | 次级表面 |
| `--text` | `#172033` | `#E8EEFB` | 主文字 |
| `--text-secondary` | `#526176` | `#B8C6DC` | 次要文字 |
| `--line` | `#E5E7EB` | `#2A3A55` | 边框 |
| `--primary` | `#2563EB` | `#6B92FF` | 主行动/当前导航 |
| `--primary-hover` | `#1D4ED8` | `#8AA8FF` | 悬停 |
| `--teal` | `#0F8F83` | `#2BBF9E` | 学习反馈/辅助 |
| `--success` | `#16A34A` | `#3DD68C` | 完成/已掌握 |
| `--warning` | `#D97706` | `#E3A04C` | 待复习/注意 |
| `--danger` | `#DC2626` | `#FF6B6B` | 错误/风险 |

- 排版：`Inter, "Microsoft YaHei", "PingFang SC", sans-serif`；H1 30 / H2 24 / H3 18 / H4 16 / Body 14–16 / Caption 12–13；行高 1.5–1.7。
- 间距：4/8/12/16/24/32；圆角：6/8/12/16；阴影：卡片轻、浮层中等、AI 强调仅主色辉光；动效：短时长、轻微位移、尊重 `prefers-reduced-motion`。
- 断点：720（移动）、900（平板/双栏折叠）、1200（宽屏）；触控目标 ≥44px；焦点环 2px 可见。

### 9.3 组件规范

| 组件 | 规范要点 |
|---|---|
| Button | Primary（主色底）/ Secondary（描边）/ Ghost / Danger；加载中禁用并保留宽度；键盘焦点可见 |
| Input/Select/Textarea | label 必须存在；错误文本在控件下方；焦点边框主色；不只用颜色表达错误 |
| Card | 统一 `SurfaceCard`；标题 H3、正文 Body、操作区右侧；不嵌套卡片超过两层 |
| Tabs | `role=tablist/tab/tabpanel` + `aria-selected`；桌面横向、移动可滚动 |
| Table | 表头 sticky（长表）；数字右对齐；空态/加载/错误三态；窄屏横向滚动 |
| Badge/Status | 成功/警告/危险/信息/未知（unknown 不显示绿色）；`insufficient_data` 有专门样式 |
| Modal/Drawer | 焦点陷阱、Esc 关闭、`aria-modal`、滚动锁；移动端近全屏 |
| Chart | 必须显示数据时间窗、单位、样本量/缺失说明；禁止用 0 代替 null |
| Empty/Error/Loading | 统一组件，含重试动作；错误不静默隐藏；不伪造演示数据 |

### 9.4 迁移与治理

1. 先建立 token 对照表与新 `styles.css` 分段，不动业务组件。
2. 按页面迁移：Auth → Home → Practice/WrongBook → Reports → Teacher/Admin；每迁移一页删除对应 `theme-optimizations.css` 覆盖。
3. 增加静态检查：TSX/CSS 禁止新增硬编码 hex；媒体查询只允许规定断点。
4. 更新 `DESIGN.md` 与 `docs/frontend-design-system.md` 的权威关系（`DESIGN.md` 为唯一视觉契约）。
5. 验收：四主题（或双主题）截图矩阵、对比度/键盘/触控检查、`build:web` + UI tests。

---

## 10. 技术架构影响分析

### 10.1 变更分类

| 类别 | 建议改动 | 直接影响 | 风险/约束 |
|---|---|---|---|
| **A. 纯前端** | 教师/管理路由修复；移动端导航；首页重排；5 项 IA；Design System token 迁移；空/错/加载态统一 | `apps/web`、CSS、导航/布局测试 | 低业务风险；但 `test/` 大量源码正则断言会被触发；需同步更新契约测试；改前补当前视觉基线 |
| **B. API 读模型** | 首页聚合 view model；报告/诊断读模型合并；AI 入口收敛到统一读路径 | 新增/调整只读端点；保持既有响应兼容 | 中风险；不要新增第二套 SoT；先兼容旧路由再下线 |
| **C. 后端业务** | 拆 `StudyService`（6447 行）；抽统一 access policy；授权查库/缓存失效；`submitPaper` 单事务；AI 入口收敛 | `study/`、`auth/`、`agent/` | 高风险；必须分片、TDD、真实 PG/HTTP E2E；不改变 P0-04 语义 |
| **D. 数据模型** | 首页/导航/主题改版**不需要** Schema 变更；后续可选：发布记录正式表、无外键软引用补强、索引、mastery 读路径统一 | Prisma 54 model / 41 迁移 | 任何 Schema/迁移需 Owner 批准；禁止回填/重算历史掌握度；必须提供备份/回滚 |
| **E. 迁移/数据风险** | 不改历史 `PracticeRecord`/`ReviewAttempt`/`UserEvent`/`AssessmentHistoryItem`；不伪造/回填 legacy 正确率；不把 `AI → OBSERVED` | 现有证据与成绩历史 | 必须保持 P0-04 已冻结语义；`history` 口径只读兼容 |

### 10.2 必须保护的五类资产

1. **历史学习记录**：只追加、可追溯；旧自评/旧口径历史保留提示，不清洗、不重算。
2. **证据**：`UserEvent(EVIDENCE_RECORDED)` 服务器专属、append-only；读路径不得改写。
3. **掌握度**：`UserKnowledgeMastery` 唯一写方 `ScoreCenterService`，保留 OCC/version 与快照；不能新建第二套能力 SoT。
4. **推荐算法**：优先级权重、理由 tier、计划 guard（generationKey/advisory lock）保持契约；改 UI 不动算法。
5. **计划生命周期**：ACTIVE/ARCHIVED、generationKey、RecommendationAction 1:1 绑定、TRANSFER_PROBE 独立 source 隔离。

### 10.3 架构裁定（延续现有路线）

- 架构路线保持 **方案 B：React + NestJS 核心域不变 + Python FastAPI 只读 AI 服务渐进演进**；不把判题/ScoreCenter/掌握度迁到 Python，不做全栈重写。
- 首发不部署 Python、不启用 `AI_BACKEND=python`、不开放收费 AI（P0-03 已批准决策）；后续启用前必须独立验收全局预算/并发/失败成本/跨实例保护。
- 先改产品壳与信息架构（A），再做读模型收敛（B），最后分片拆后端（C）；D 仅在 Owner 批准后进行。
- 冻结哈希/测试边界：`embedding-provider.ts`、`test/ai-cost-protection.test.js`、P0-04 语义测试等不得在重构中被无意修改。

---

## 11. 功能处理决策建议

| 功能/模块 | 决策 | 理由 | 风险 | 验收标准 |
|---|---|---|---|---|
| 练习 / 错题 / 复习 / 掌握度主链 | **KEEP + OPTIMIZE** | 核心提分闭环，价值最高 | 改动易影响证据与掌握度 | P0-04 语义不变；真实 E2E；入口/状态优化 |
| 题库/真题/模拟考试 | **KEEP + OPTIMIZE** | 内容与测评是核心资产 | 入口隐蔽、报告口径复杂 | 训练导航可直达；P0-01/02/04 回归 |
| 学习计划/今日任务 | **KEEP + OPTIMIZE**（合并旧路径） | 闭环核心；当前双计划路径 | 旧/新计划口径不一致 | 单一生成入口；旧路径只读兼容 |
| 首页 Dashboard | **REDESIGN** | 7 个下一步、指标重复、认知负担高 | 改动面大、影响首屏 | 唯一 Primary Action；桌面/移动验收 |
| 入学诊断 | **MERGE** | 4 套诊断并存、入口分散 | 合并可能丢旧调用方 | 单一诊断读模型；旧接口兼容 |
| 阶段测评/学习报告 | **MERGE / OPTIMIZE** | “测试”下混报告、命名不一致 | 路由兼容 | 报告归入分析；旧链接重定向 |
| 变式训练 | **MERGE** | 与错题/训练重复入口 | 需保留变式语义 | 错题/训练统一入口；测试保留 |
| AI 答疑/Contextual Coach | **MERGE / OPTIMIZE** | 4 套 AI 入口、提示词/指标分裂 | 需保持模板降级与费用边界 | 对外一个 AI 助教入口；统一指标与降级 |
| AI 大题估分 | **OPTIMIZE** | 有价值但需预算/审核；仅建议不落分 | 费用与语义误用 | 共享配额、rubric 审计、PROXY 标识 |
| AI 变式 | **KEEP + LIMIT** | 教师内容生产辅助；非学生核心 | 费用/审核 | 教师/管理员限额、审核留痕 |
| Agent LLM / Supervisor | **DEFER** | 规则确定性已覆盖主要价值；LLM 波动/成本高 | 误以为已智能 | 保留确定性 workflow；实验开关 |
| Python AI 服务 / RAG | **DEFER 生产，保留研发** | 与 NestJS 双实现、无生产调用方、无预算 | 资产闲置/重复维护 | 仅研发/评测；生产接入需独立验收 |
| 实验/影子/校准/Transfer 入口 | **DEFER / 隐藏** | 实验端点暴露过宽，学生难以理解 | 误触/认知负担 | 从学生导航移除；仅内部/开关访问 |
| 记忆卡 | **KEEP + OPTIMIZE** | 独特且闭环完整 | 与复习概念混淆 | 统一“复习中心”表述；保持语义隔离 |
| 教师班级分析 | **FIX + OPTIMIZE** | 当前路由不可达；教师核心 | 修路由需同步测试 | 教师可直达；权限/E2E |
| 管理后台/导入/审核 | **KEEP + OPTIMIZE** | 运营必需，但职责需边界 | 与教师端重叠 | 管理/教师职责分离；导入受控 |
| 主题/Design System | **MERGE / REDESIGN** | 4 主题、双 CSS、硬编码多 | 大范围视觉回归 | 双主题 token；逐页迁移；截图基线 |
| 旧 GeneratePlan/死 Guard/旧读路径 | **REMOVE（仅建议，待兼容期后）** | 双路径与死代码 | 可能仍有调用方 | 先埋点/只读兼容，再分阶段删除；Owner 批准 |

---

## 12. 风险清单

| 优先级 | 风险 | 证据 | 缓解 |
|---|---|---|---|
| P0 | 教师“学情报告”不可达；管理端“教研管理”叠加教师端 | `RoleNavigation.tsx:92-101`；`TeacherWorkspace.tsx:120-134`；`AdminWorkspace.tsx:122-193` | Sprint 1 纯前端修复 + 路由测试 |
| P0 | 移动端底部导航 8 项但 CSS 6 列 | `RoleNavigation.tsx:61-70`；`styles.css:5741` | 改为 5 项 IA 或正确网格；真机检查 |
| P0 | 首页多“下一步”与重复 KPI 造成决策瘫痪 | `StudentHome.tsx:60-75`；`StudentSections.tsx:324-391` | 首页重设计；唯一 Primary Action |
| P1 | 4 诊断 / 2 计划 / 4 AI 入口口径分裂 | §4 证据 | 合并读模型；保留旧接口兼容；逐项下线 |
| P1 | StudyService 6447 行、App 1913 行，回归成本高 | `wc -l`；`study.service.ts` | 先禁止新逻辑进入；按领域拆只读/写路径 |
| P1 | 内存态缓存与 DB 双权威（题目/授权/试卷/mastery cache） | `questions.service.ts:108-117`；`teacher-student-authorization.repository.ts:17,44-58`；`study.service.ts:497` | 读路径查库/缓存失效；授权按需读 DB |
| P1 | 多步写入非单事务（submitPaper 等） | `study.service.ts:2449-2460`；`current-sprint.md:61` | 引入事务/幂等；真实 PG 失败注入测试 |
| P1 | 无 PR CI 门禁，pytest/ruff/build 不在门禁 | `.github/workflows/*` | 新增 PR workflow；先覆盖 build+unit+ruff |
| P1 | Python AI 无生产预算/并发/跨实例保护，首发不部署 | `current-sprint.md:24,29`；`large-question.service.ts:96-98` | 保持关闭；启用前独立预算验收 |
| P1 | 设计系统 4 主题 + 1260 硬编码色 + 8277 行 CSS | §6 证据 | 双主题收敛；逐页 token 化；禁止新增硬编码 |
| P2 | 教师授权缓存/多个 resolveUserId 复制、实验端点暴露 | `daily-brief.controller.ts:163-430`；`effectiveness.controller.ts:81-93` | 统一 access policy；下线实验导航 |
| P2 | 文档漂移 / current-sprint 680 行/307KB 违反 RULE-16 | `PROJECT_CONTEXT.md:35,91,93`；`ARCHITECTURE.md:21,41`；`current-sprint.md` | 收敛账本；自动计数；本报告作为当前基线 |
| P2 | 视觉/无障碍未做当前版本浏览器验证 | 本次未截图；P0-05 为历史记录 | 改版前建立截图/键盘/对比度基线 |
| P2 | 真机未验证；生产未部署/未核验 | `current-sprint.md:11,20` | 上线前 Owner 执行部署与外部观测 |

---

## 13. Sprint 实施路线图

> 约束：每个 Sprint 遵循 TDD RED → GREEN → Integration → Real E2E → Regression → Verification；不改变 P0-01~04 冻结语义；不新增第二套 SoT；不擅自部署/推送。

| Sprint | 目标 | 范围/交付 | 验收门禁 |
|---|---|---|---|
| **S1（1 周）导航与 P0 体验缺陷** | 修复教师/管理/移动端阻塞问题 | `RoleNavigation` 路由修正；管理端不再叠加教师区；移动端导航列数/5 项 IA 预适配；练习/报告命名统一；补回归测试 | `build:web`、`npm test` 定向、浏览器检查（桌面/移动）、无回归 |
| **S2（2 周）学生 5 项 IA + 首页重设计** | 收敛信息架构与首屏行动 | 新增 `home/learn/practice/analytics/ai` section + 旧 hash 兼容映射；首页单 Primary Action + TodayPlan + ReviewDue + Progress + AI Insight；移动端单列 | 桌面/移动截图；主行动唯一；旧深链兼容；`npm test`、`build:web` |
| **S3（2 周）Design System 收敛** | 从 4 主题/多 CSS 收敛到 Light/Dark token | 新建 token 段；迁移 Auth/Home/Practice/WrongBook/Report；减少 `theme-optimizations.css` 覆盖；禁止新增硬编码；更新 `DESIGN.md` | 截图矩阵（Light/Dark）；对比度/焦点/触控检查；`build:web` + UI tests |
| **S4（2–3 周）合并重复读模型与入口** | 诊断/计划/报告/AI 收敛 | 统一诊断读模型；旧 `generatePlan` 只读兼容；报告归入分析；AI 对外单入口；隐藏实验/影子导航与端点 | P0-04 语义回归；真实 PG + HTTP 拒绝路径；旧 API 兼容测试 |
| **S5（3–4 周）后端结构治理** | 降低 StudyService 风险，补齐工程门禁 | 拆出无状态只读 query；统一 access policy；授权查库/缓存失效；submitPaper 事务化；PR CI（build+unit+ruff+pytest）；`current-sprint` 瘦身 | 全量 `npm test` + pytest + ruff + build；真实 PG 集成/E2E；NEW REGRESSION=0 |
| **S6（后续，Owner 门禁）AI/生产化** | 仅在 S5 后按决策推进 | 收费 AI 预算保护（用户额度/全局预算/并发/重试/失败成本/跨实例）；Python AI 生产接线；RAG holdout 持续门禁 | Owner 批准；独立预算验收；2C2G 压测；上线前真实 E2E |

**排期原则**：S1 先修“不可达/溢出”这类确定性缺陷；S2/S3 做产品体验但保留后端兼容；S4/S5 才动后端结构；S6 不进入首发默认范围。

---

## 14. 后续实现计划（供 DeepSeek/Codex 执行）

> 本报告只读设计，未授权编码。以下批次作为后续实现任务包；每个批次启动前需 Owner 确认范围与基线，执行时重新预检 HEAD/工作区。

| 批次 | 任务 | 允许范围 | 禁止事项 | 交付/验收 |
|---|---|---|---|---|
| **B0 基线确认** | 重新确认 HEAD/工作区；补充当前版本桌面/移动截图；记录现有测试基线 | 只读命令、截图产物（不提交业务代码） | 不改代码、不写库、不推送 | 基线记录 + 截图清单 |
| **B1 导航缺陷修复** | 教师 `report` 路由；管理端 `teacher` 重复；移动端导航布局；统一 section 命名 | `apps/web` 导航/布局 + 对应测试 | 不触碰后端算法/数据；不删旧路由 | 定向测试 + 浏览器桌面/移动 PASS |
| **B2 IA 与首页** | 5 项学生 IA；首页唯一主行动；旧 hash 兼容；移动单列 | `apps/web` 页面壳/组件/样式；必要只读 API 聚合 | 不改写路径、不改 Score/Mastery/Evidence 语义 | 截图验收 + 旧深链回归 + `build:web` |
| **B3 Design System** | Light/Dark token；组件统一；逐页迁移；删除主题补丁覆盖 | `apps/web` CSS/UI 原语、`DESIGN.md` | 不一次重写全部 CSS；不删除 B/D 主题配置（除非 Owner 批准） | token/组件检查 + 截图矩阵 + UI tests |
| **B4 重复入口收敛** | 诊断/报告/AI 单入口；隐藏实验/影子导航；旧 API 兼容 | `apps/web` 路由、NestJS 只读 controller/service | 不新建 SoT；不改推荐/评分核心 | 兼容测试 + P0-04 回归 + 真实 PG/HTTP |
| **B5 后端结构治理** | StudyService 拆分、统一 access policy、授权查库、submitPaper 事务、PR CI | `apps/api`、`packages/shared`（仅必要接口）、`.github/workflows` | 不改 Schema（除非单独审批）；不改变历史语义 | 全量测试/pytest/ruff/build；真实集成；0 回归 |
| **B6 AI/生产化** | 收费 AI 预算保护、Python 服务生产接线、RAG 门禁 | 按 Owner 单独批准的范围 | 默认不启用；不部署；不改公开环境关闭策略 | 独立预算/E2E/压测验收，Owner 执行部署 |

**执行纪律**：

- 每次改版先写当前版本截图/交互基线；无浏览器验证不得仅凭源码宣称视觉完成。
- 所有 UI 文案与图表不得把 `PROXY`/估算/历史自评口径展示为已验证提分或实际考试总分。
- 任何涉及 `UserKnowledgeMastery`、`Score*`、`UserEvent`、计划 guard 的改动，先 STOP 上报并走 RULE-14。

---

## 15. Owner 待审批事项

| # | 事项 | 建议 | 是否阻塞 |
|---|---|---|---|
| 1 | 学生 5 项一级 IA（首页/学习/训练/分析/AI 助教）及旧 hash 兼容策略 | 批准按 §7 实施 | 是（S2） |
| 2 | 主题策略：Light/Dark 双主题，B/D 主题兼容后下线 | 批准先收敛，B/D 暂保兼容 | 是（S3） |
| 3 | 是否隐藏/下线学生端实验、影子、校准、Transfer Probe 入口 | 建议隐藏，仅内部/开关访问 | 是（S4） |
| 4 | 诊断/计划/报告/AI 入口合并的兼容期长度与旧 API 下线时间 | 建议至少保留一个版本周期 | 是（S4） |
| 5 | 后端 `StudyService` 拆分、授权查库、`submitPaper` 事务化是否进入下一 Sprint | 建议 S5 启动 | 是（S5） |
| 6 | 任何 Prisma Schema/迁移变更（如需发布记录表、索引、外键） | 本报告不建议在 S1–S3 做 Schema 变更；需单独立项 | 是（如要做） |
| 7 | 收费 AI / Python 服务生产启用与预算保护方案 | 维持首发关闭；独立验收后再批 | 是（S6） |
| 8 | 是否接受「先做产品壳与导航、后拆后端」的顺序 | 建议接受，降低同时改 UI/后端的回归风险 | 是（排期） |

---

## 附：本次审计边界与未验证项

- **已完成**：只读源码/路由/数据模型/文档/测试/脚本盘点；当前计数复核；关键 UI 路由与主题缺陷抽查；五路代理调研交叉汇总。
- **未运行**：产品浏览器（当前版本截图/真机交互）、生产环境、数据库写入、部署、真实付费模型调用。
- **未验证（UNVERIFIED）**：当前版本视觉对比度/键盘顺序/触控尺寸；真实生产配置；真实提分效果；P0-05 之后的新 UI 改动视觉回归。
- **未修改**：业务代码、Prisma Schema/迁移、数据库、现有文档、Git 索引/提交；仅新增本报告。
- **报告生成**：2026-12-16，`PRODUCT-REASSESSMENT-001-FINAL-REPORT.md`（未提交）。

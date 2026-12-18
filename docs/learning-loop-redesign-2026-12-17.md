# 学习闭环重构设计（LEARNING-LOOP-001 · 2026-12-17）

> **性质**：设计文档，停在 Design Gate。本轮零代码变更、零 Schema 变更、零 Git 写操作、未部署。
> **上游依据**：[docs/audit/2026-12-16-score-oriented-feature-audit.md](audit/2026-12-16-score-oriented-feature-audit.md)（功能评分审计）；`PRODUCT-REASSESSMENT-001-FINAL-REPORT.md`；`docs/audit/408-score-improvement-audit-2026-10-18.md`。
> **代码基线**：`feature/python-ai-service` @ `04b810c9`。
> **产品目标（Owner 给定）**：让学生通过系统**自主学习**，AI 提供辅助，最终提升 408 成绩。
> **证据口径**：本文所有行号若标注「待复核」，来自历史审计文档而非本轮一手核验，实施前必须重新 grep 确认（P0-04 之后部分语义已变）。
> **RULE-11 声明**：本文任何位置不得被引用为已验证提分。`Verified Score Gain / 30d` 仍未实现，PRIMARY 校准样本 = 0。

---

## 第一部分 · 讨论结论汇总

### 1.1 系统现状的三条腿

| 目标 | 当前判定 | 关键事实 |
|---|---|---|
| **自主学习** | **强，但调度面断裂** | 主链（诊断→计划→练习→错题→复习→记忆卡→测评→模考→报告）全部 COMPLETE，846 真题燃料到位；但四处断点见 §1.2 |
| **AI 辅助** | **在首发环境结构性为零** | `isPublicDeployEnv()` 下 `AI_BRIDGE` 工厂无条件返回 null（伪造 key 亦无效，`test/ai-cost-protection.test.js` 以零外呼钉死）。答疑降模板、估分 503、Agent 退化为 `workflow-deterministic` |
| **提分** | **机制齐备，证据为零** | `Verified Score Gain` 未实现；`ScoreOutcome` 无自动来源；Transfer Probe 生产关闭且题池 0 |

### 1.2 本轮一手核实的八个断点

| # | 断点 | 证据 | 类型 |
|---:|---|---|---|
| 1 | 「今天做什么」面板 UI 不可达 | `git grep TodayActionsPanel`：`42be17dc` 有 `StudentSections.tsx:58,330`；`04b810c9` 只剩自身定义。后端 `daily-brief.controller.ts:607` 与 shared 纯函数完好 | 展示层断链 |
| 2 | 训练处方不创建任务 | `training-prescription.service.ts:26` 源码注释：`read-only; no task/action creation (recommendation behaviour is Owner-Gated)` | 未接线（Gate 15） |
| 3 | 冷启动把「未知」当「薄弱」 | 无作答节点中性先验 `mastery=0.5 / recentAccuracy=0.55` → 触发 `LOW_MASTERY/LOW_ACCURACY` 理由。**行号待复核**（`score-center/repository.ts:34-42`、`priority.ts:53-64,127-128`） | 语义缺陷（RULE-06） |
| 4 | 复习后遗忘风险永久归零 | `score-center/service.ts:199` **`const retention = 1;`**（本轮一手核实）；`estimateRetention` 已 import 但该路径未调用；FSRS 未接主调度 | 语义缺陷 |
| 5 | 综合题占 47% 卷面但无可信评分 | `GET /questions/:id/rubric`、`POST /questions/:id/subjective-attempt`（`large-question.controller.ts:24,31`）**无前端消费方**；AI 估分公开环境 503；配额 `aiQuotaByUser` 为进程内 Map（`large-question.service.ts:96-98`），重启清零、多实例不共享 | 未接线 + Owner 决策 |
| 6 | 错因粒度只有 8 个词 | `learning.ts:22-42`：8 个固定 `MISTAKE_REASONS` + 8 句与题目无关的固定 `MISTAKE_SUGGESTIONS`（本轮一手核实） | 能力缺口 |
| 7 | PRIMARY 层唯一低成本入口被埋 | `POST /assessment-history/import` 位于「分析 → 资源与反馈」三级深处（`ReportWorkspace.tsx:217-226`） | 入口位置 |
| 8 | 教师端能力名存实亡 | 录题为硬编码 demo payload（固定"Cache 命中率"题）；「AI 辅助」为不可达占位（`TeacherWorkspace.tsx:136-153`）；管理端「教研管理」已渲染 `TeacherWorkspace`（`AdminWorkspace.tsx:122-193`） | 职责重叠 |

### 1.3 功能评分结论（六维加权，全部为 PROXY 设计判断）

框架：提分杠杆 30% / 知识掌握 20% / 自主学习 20% / **交付完成度 15%** / **证据诚实度 10%** / AI 有效性 5%。

- **4.0+（7 组）**全部集中在客观题主链：推荐训练 4.90、错题复习 4.65、模考报告 4.30、自由刷题 4.20、真题数据屏 4.15、会话引擎 4.00、AI 大题估分 4.00。
- **29 组中 9 组交付完成度 ≤ 2，其中 4 组 = 1**。问题不是功能不够，是**已建成的高杠杆能力没交付到用户手上**。
- **证据诚实度是全系统最强的一维**（多数 5 分）：OBSERVED/PROXY 分列、null≠0、RULE-07 四类跨层推导在代码结构层被阻断。这是唯一不可复制的资产，任何重构都不得为「看起来能提分」牺牲它。

### 1.4 「学生不知道做什么」的诊断

`buildTodayMissionContract`（`packages/shared/src/guidance/today-mission.ts:109`）**形状已经正确**：产出「今天做什么 / 为什么 / 预计多久 / 做完怎么验证」四个必答，并带 `whySufficient` + `insufficientNote` 诚实标注。

短板在一行：

```ts
const pending = input.tasks.filter((task) => !task.completed);
const primary = pending[0] ?? null;   // :110-111
```

**取第一个未完成任务，无任何状态判定。**「不知道做什么」有六种成因，现只覆盖两种：

| 成因 | 当前 | 应给 |
|---|---|---|
| ① 零作答（冷启动） | **主行动位为空**（`what: null`），诊断只作旁边一张引导卡 | 最需要明确指令的时刻，主行动位反而没内容 |
| ② 今天没生成计划 | 空 | 一键生成 + 说明依据 |
| ③ 有计划不知先做哪个 | ✅ `pending[0]` | 已覆盖，缺「为什么不是别的」 |
| ④ 今天做完了 | 空 | **诚实收工**，加练标注「非必需」 |
| ⑤ 卡住了 | 无 | 建议看讲解，而不是再塞一道题 |
| ⑥ 临近考试 | 无 | 从「补弱」切「套卷模拟」 |

### 1.5 AI 使用场景的四通道划分

**核心判断：AI 的价值与「学生能不能看见」成反比。**

| 通道 | 特征 | 是否被 P0-03 锁 | 代表场景 |
|---|---|---|---|
| **A 内容生产** | 离线、管理员触发、无并发 | **否**（题库导入的 MinerU + 腾讯 OCR 已在生产跑此通道） | 记忆卡生成、解析质检、陷阱补齐、rubric 生成 |
| **B 学生实时** | 在线、高并发、需预算保护 | **是** | 大题估分、错因归因、答疑、建议解释 |
| **C 系统自身** | 内部、学生不可见 | 否 | 推荐离线对照评估、掌握度校准、文档漂移检测 |
| **D 教师/管理** | 工作流放大 | 部分 | 录题辅助、审核预筛、评分工作台 |

**架构原则（不可协商）**：AI 拿**表达权**与**候选生成权**，规则拿**决策权**与**门禁权**。可测试的落地约束——**AI 输出的每个断言必须能映射回一个 reason code 或一条证据记录，映射不上的句子丢弃**（`reason-integrity.ts` 模式的延伸）。

**明确禁止用 AI 的四类**：决定下一步做什么（破坏可测试性 + LLM 在证据不足时会编答案，违反 RULE-06）；判定掌握度或产出任何数字（RULE-07/08）；自动升级内容为 verified（RULE-10）；生成提分预测文案（RULE-11）。

**只有 AI 能做的三件事（护城河）**：
1. **跨题根因归因** — 现有诊断是同考点聚合（症状），AI 能给「你不理解『争用期』，所以 CSMA/CD、ALOHA、令牌环三类题都会错」（根因）。根因横跨多节点，正是 INV-9「一题只归因一节点」在结构上无法表达的。
2. **误解图谱** — 从大量错误答案归纳典型误解（「认为 DMA 需 CPU 全程干预」），反向标注题目、生成记忆卡、替换那 8 个固定错因标签。产出必须为 PROXY，只作 chips 候选与教师复核线索。
3. **命题趋势的语义判断** — 现有 `/coach/real-exam-trajectory` 是规则统计（哪个考点沉默），AI 能给「页式存储 2015 年前考计算、2018 年后转概念辨析，你练的 6 道全是计算型，方向偏了」。

### 1.6 教师端与用户上传资料的裁决

**教师端 → 「删入口，不删角色」**

真删代价：28 个 API 文件 + 20 个 Web 文件引用 teacher；`TeacherStudentAuthorization` 有 6 个消费方且带 cascade 外键；`teacher_graded` 是 PRIMARY 三层之一（`TEACHER_GRADED / RUBRIC_GRADED / REAL_EXAM`）。

方案：移除教师导航与 `TeacherWorkspace` 渲染，内容审核/录题并入管理员界面；**`teacher` role 值、`TeacherStudentAuthorization` 表、`teacher_graded` 字符串全部保留不动**。结果：零 Schema 变更、零迁移、零鉴权重写，不触发 RULE-14。（`originType` / `gradingMethod` / `examType` 均为字符串注释而非 DB enum，停止写入即可。）

真正待拍板的是 **B2C 自学 vs B2B 机构**：`ScoreOutcome.examType` 预留了 `institution_verified`。「删入口不删角色」对两个未来都兼容。

**用户上传资料 → 拆成四件完全不同的事**

| 形态 | 判断 | 理由 |
|---|---|---|
| **(d) 上传真实考试成绩** | **立刻做** | 端点已存在；砍教师端后它是唯一 PRIMARY 来源 |
| **(a) 私人笔记 → 自建记忆卡** | **做** | 最小形态已存在（`PATCH /wrong-questions/:id/note`） |
| **(c) 上传讲义做 RAG** | 单独立项 | 三个硬前提未满足，见 §5.6 |
| **(b) 上传题目进题库** | **明确不做** | 版权 + RULE-10 死锁（永远只能 candidate）+ 推翻 P0-01 + 需审核队伍 |

**贯穿原则**：**用户上传的东西，只有进入遗忘曲线才有提分价值。** 网盘式存储对提分贡献为零。

---

## 第二部分 · 详细设计

### 2.0 批次总览与依赖

| 批次 | 目标 | Owner Gate | Schema | 依赖 |
|---|---|---|---|---|
| **B1 交付已建成的** | 接通三处断链，零语义变更 | **无** | 无 | 无 |
| **B2 调度面语义修正** | 状态机 + 冷启动去伪造 + 处方建任务 + 遗忘影子 | **有**（RULE-14） | 无 | B1-a |
| **B3 教师端收敛** | 删入口、内容审核并入管理员 | 需定位确认 | 无 | B1-b |
| **B4 AI 通道 A** | 内容生产（质检/记忆卡/陷阱/rubric） | 需审核策略裁决 | 无 | 独立 |
| **B5 AI 通道 B** | 跨实例配额 + 估分开通 + 错因具体化 | **有**（生产行为 + 收费 AI） | 可能需 additive | B4 |
| **B6 用户资料** | 笔记→自建卡；资料 RAG | **有**（数据隔离 + P0-03 重裁） | 需 additive | 独立立项 |

**顺序原则**：先接通已建成的（B1，零风险），再修语义（B2，需批准），再动角色与 AI（B3–B5）。**B1-b 必须先于 B3**，否则中间会有一段时间系统完全没有 PRIMARY 样本来源。

---

### 2.1 批次 B1 · 交付已建成的能力（零 Owner Gate，可立即实施）

#### B1-a 「今天做什么」接回首页，作为主行动的**依据展开层**

**问题**：面板、shared 纯函数、后端端点、测试全部完好，只断了一个 importer。这是全系统投入产出比最高的一处修复。

**设计要点**：

1. **不是恢复原状**。`42be17dc` 时 `TodayActionsPanel` 渲染在 `StudentSections.tsx:330`，与首页其他卡片**并列**，这正是上一版重构判定它「重复下一步」的原因。新位置必须是 `PrimaryLearningActionCard`（`StudentHome.tsx:148`）**内部的折叠依据层**。
2. **用原生 `<details>/<summary>`**，零 JS 状态（仓库既有先例：D6 约定卡）。默认折叠，summary 文案为「为什么是这些？（3 条依据）」。
3. **数据源**：`GET /coach/today-actions?limit=3`（`api/endpoints/todayActions.ts:24`，已存在）。失败时**整个 disclosure 不渲染**，不影响主行动卡（沿用 `GuidanceLayer.tsx:39-60` 的「失败即不渲染」模式）。
4. **硬约束**：首页 `primaryCount` 必须仍为 1。B7 验收脚本与 `test/product-reassessment-navigation.test.js` 对此有断言，**实施前必须先确认该断言的计数口径**（是数 DOM 里的 action region，还是数 contract 里的 `what`），否则可能误判为回归。

**契约影响**：无。`TodayActionsResult { actions, nothingReason }`（`today-actions.ts:35-38`）不变。

**TDD 用例（RED 先行）**：

| # | 用例 | 断言 |
|---:|---|---|
| 1 | 面板重新有 importer | 静态契约：`StudentHome.tsx` 或 `PrimaryLearningActionCard` 引用 `TodayActionsPanel` |
| 2 | 主行动唯一性不回退 | `primaryCount === 1` |
| 3 | 依据层默认折叠 | `<details>` 无 `open` 属性 |
| 4 | 端点失败不破坏主行动 | fetch reject → disclosure 不渲染，主行动卡仍完整 |
| 5 | `nothingReason` 诚实空态透传 | 空动作时显示 `today-actions.ts:151` 的原文，不伪造动作 |
| 6 | 静态演示模式不渲染 | `isStaticDemoMode()` 为真时 disclosure 缺席 |

**验收门禁**：`npm test` 零新增失败；`build:web` exit 0；桌面/移动浏览器目检 disclosure 可展开且无横向溢出。

#### B1-b 成绩导入提到一等公民位置

**问题**：`POST /assessment-history/import` 是 `REAL_EXAM` PRIMARY 层唯一低成本入口，却埋在「分析 → 资源与反馈」tab 三级深处（`ReportWorkspace.tsx:217-226` → `DiagnosticSummary.tsx`）。砍教师端后它将变成**唯一** PRIMARY 来源。

**设计要点**（纯位置调整，零新端点、零语义变更）：

1. **入学诊断流程末尾**追加一步：「这次是真实考试成绩吗？」→ 录入 → 写入 `ScoreAssessment`，`originType = 'external_import'`（schema 注释已列该值，`prisma/schema.prisma:1217`）。
2. **模考报告页底部**（`ExamReport.tsx`）追加同源入口：区分「本次是系统内模考」与「我要录入真实考试成绩」。
3. **不得**自动把系统内模考成绩写成 `REAL_EXAM`。`ScoreOutcome.examType` 的三个值（`real_exam` / `institution_verified` / `teacher_verified_mock`，`:1245`）语义必须保持隔离，模考永远不是 real_exam。
4. 缺证据时保持 null：不知道考试日期就不填 `examDate`（`:1230` 注释明确 "Unknown stays null"）。

**TDD 用例**：诊断流程新增步骤可达且提交成功；模考报告入口可达；**拒绝路径**——系统内模考结果不得产生 `examType='real_exam'` 行；未填 examDate 时该列为 null 而非伪造日期。

**RULE 关联**：触及 Score 语义的**写入位置**但不改语义与量纲，故不属 RULE-14；仍需在实施前由 Owner 确认「入口位置调整」在允许范围内。

#### B1-c 综合题采分点可见 + 作答留痕

**问题**：综合题占 47% 卷面，但 `rubric` 与 `subjective-attempt` 两个端点无前端消费方，留痕机制建成即闲置。

**关键约束（不可违反）**：Owner 已批准的边界是**综合题交卷前隐藏评分解析**（见 `docs/project-learning/学习与开发记录.md` 2026-12-14 条目）。因此 rubric **只能在交卷后展示**，用于自评对照，不得在作答前呈现采分点。

**设计要点**：

1. **交卷后**、自评输入之前，插入采分点结构展示：`GET /questions/:id/rubric`（`large-question.controller.ts:24`）→ 渲染 `criteria[]` 与 `points`，shape 见 `docs/v12-m6-f4-large-question-design.md`（`version/criteria[]/totalPoints`）。
2. **自评提交时**同步调用 `POST /questions/:id/subjective-attempt`（`:31`）留痕，随行携带 `rubricVersion` 与 hash（既有模式，无需新字段）。
3. **AI 估分按钮保持现状**（公开环境 503，`reject-before-prompt`）。本项**不依赖 AI**，因此不受 P0-03 约束、不需要 Owner Gate。
4. **语义硬卡**：rubric 展示与留痕**不改变** `gradingMode`。学生自评仍是 `self_assessed`，AI 辅助仍是 `ai_assisted_self`，两者按 P0-04 冻结语义**永不**进入 mastery / 客观正确率 / 能力计数 / OBSERVED 评分。留痕只是为了可追溯，不构成强证据。
5. `rubric === null` 时（schema 注释：`null = 无 rubric，既有行为逐字节不变`）不渲染该区块，不伪造采分点。

**TDD 用例**：交卷前任何路径都拿不到 rubric（**拒绝路径**，断言作答阶段无该请求）；交卷后可见且 criteria 与 points 逐条对应；`rubric=null` 时区块缺席；留痕请求携带 rubricVersion/hash；自评落账后 `gradingMode` 仍为 `self_assessed`，mastery 零写入（复用 `test/p0-04-self-assessment-mastery-boundary.test.js` 断言模式）。

**验收门禁**：`scripts/integration-large-question-chain.mjs` 既有 12 阶段 + 1 PENDING（F4 rubric consumption）——**本项正是该 PENDING 的消费方**，实施后应复跑并确认该 PENDING 项状态变化，但**不得为凑绿修改既有断言**（RULE-02）。

#### B1 批次统一边界

- 允许修改：`apps/web/src/features/student/home/*`、`features/student/TodayActionsPanel.tsx`（仅被引用，不改逻辑）、`features/report/*`、`features/onboarding/*`、`components/ExamSession.tsx`、`components/ExamReport.tsx`、`api/endpoints/*`（仅新增消费，不改契约）；对应测试。
- 禁止修改：Prisma Schema/迁移、`packages/shared` 任何纯函数、掌握度/推荐/评分/证据语义、`AI_BRIDGE` 与公开环境关闭策略、P0-03 与 P0-04 冻结文件（`apps/api/src/rag/embedding-provider.ts`、`test/ai-cost-protection.test.js`）。
- 门禁：`npm test` 零新增失败 + `build:web` + `build:api` + 真实 PostgreSQL/HTTP 集成（`integration-large-question-chain.mjs`）+ 桌面/移动浏览器目检。

---

### 2.2 批次 B2 · 调度面语义修正（**全部需 Owner Gate**）

#### B2-a 冷启动去伪造（RULE-06）

**目标**：无证据节点不产生能力类理由；默认正确率不冒充观测。

**改动点（行号待复核）**：

| 位置 | 现状 | 目标 |
|---|---|---|
| `score-center/repository.ts:34-42` | 无行时 `neutralMastery()` → `0.5/0.55` | 保留内部中性值用于 EMA 冷启动，但**对外投影标记 `hasEvidence=false`** |
| `priority.ts:53-64,127-128` | `0.5` 触发 `LOW_MASTERY`；无 retention 时 `forgetting=0.5` | `hasEvidence=false` 的节点**不得**产生 `LOW_MASTERY` / `LOW_ACCURACY` 理由 |
| `recommendation.service.ts:198,257-260` | 默认正确率参与排序 | 改为 `null`，排序侧显式处理缺证 |
| `recommendation.ts:190-194` | 零作答时 `overallAccuracyRate = 55` 参与题组配额 | 改为 `null`；配额逻辑不得用默认值冒充观测 |

**关键设计选择**：**不删除 `neutralMastery()`**。EMA 需要一个数值起点，删除会破坏掌握度算法（属「修改 shared engine 绕过问题」，RULE-02 禁止）。正确做法是**在投影层增加 `hasEvidence` 标志**，让消费方区分「算出来是 0.5」和「根本没见过这个节点」。这是 additive 变更，不改写路径。

**TDD 用例**：`attempts=0` 的节点不产生任何能力类 reason code（现有 `test/recommendation-honesty.test.js:46-114` 只覆盖 `attempts=4`，必须补 `attempts=0`）；`hasEvidence=false` 时投影返回 null 而非 0.5；题组配额在零作答时不依赖默认正确率；**回归**——已有作答节点的排序与理由逐字节不变。

**Owner Gate 理由**：RULE-14「Score / Mastery / Evidence 语义变更」+「排序货币变更」。

#### B2-b 处方 → StudyTask 接线（Gate 15 催办）

**目标**：让 `training-prescription` 的五步阶梯（基础→同型→变式→复习 1d→复测 3d）真正产生可执行任务，成为「今天做什么」的第四源。

**设计要点**：

1. **必须走 canonical plan writer**（`plan-write-guard.ts` + `OnboardingPlanRepository` / score-center 生成路径）。**禁止新建第二套 task system**（RULE-09）。
2. 处方步 → `StudyTask` 的映射需保持阶梯语义：每步的 `reasonCodes` 必须能追溯到处方证据（题量受真实题库约束，稀缺时显式 UNAVAILABLE，不静默补题）。
3. **必须解决双计划路径问题**：`StudyService.generatePlan` 与 `RecommendationService.generateDailyPlanFromState` 并存（上一版审计 §4 已列）。处方建任务前需明确它写入哪一条路径，否则会加剧不一致。建议：**新路径单一入口，旧路径只读兼容并标注 legacy**。
4. 幂等：同一处方步在同一天不得重复建任务（沿用 `generationKey` 幂等模式）。

**TDD 用例**：处方五步各产生对应任务且 reason 与证据一致；同考点题量不足时产出显式 UNAVAILABLE 步而非补无关题；同日重复调用不产生重复任务（**幂等拒绝路径**）；跨用户隔离（不得为他人建任务）。

**Owner Gate 理由**：RULE-14「生产行为变更」+ 推荐行为。

#### B2-c 下一步决策引擎（状态机六分支）

**目标**：把 `buildTodayMissionContract` 从「取第一个待办」升级为「按学生状态分支输出唯一建议」。

**新增纯函数**（`packages/shared/src/guidance/`，与 `today-mission.ts` 同目录）：

```
resolveStudyReadinessState(input) → { state, reason, evidenceRefs }

分支顺序（短路，靠前的优先）：
  NO_BASELINE     客观判题作答数 < N（建议 N=10）或 onboardingOutstanding
  NO_PLAN_TODAY   有基线但今日无计划
  REVIEW_DUE      有到期复习（遗忘优先，具 deadline 语义）
  PRESCRIPTION    有处方步可执行（依赖 B2-b）
  ALL_DONE        今日任务全部完成
  STUCK           当前会话内连续错误或长时间无提交（需新输入信号）
  NEAR_EXAM       距考 < 阈值（建议 30 天）且非 ALL_DONE → 切套卷模拟
  HAS_TASK        兜底 = 现有 pending[0] 行为
```

**契约变更（additive）**：`TodayMissionContract` 增加 `state` / `stateReason` / `stateEvidenceRefs`；`what` 在 ①②④⑤⑥ 分支下**不再为 null**（当前 `today-mission.ts:134-142` 在无任务时置 null，导致主行动位空白）。既有字段逐字节保留，旧消费方不受影响。

**新输入信号（STUCK 分支）**：前端已有 `practiceAttemptState.ts` 与活动计时器（`App.tsx:551-586`），只需把「当前题连续错误次数 / 无提交时长」送进契约。**不在后端新增状态**，避免跨实例一致性问题。

**关键设计约束**：

- **状态判定必须是纯函数**，不得引入 LLM。理由见 §1.5「禁止用 AI 决定下一步」。
- **NO_BASELINE 必须短路在最前**，且依赖 B2-a：冷启动未去伪造时，该分支会被 `0.5` 先验产生的假薄弱理由绕过。
- **ALL_DONE 分支必须诚实收工**：输出「今天够了」而非继续塞任务，加练项显式标注「非必需，不影响明日排期」。这是建立信任的关键，且与 `nothingReason`（`today-actions.ts:151`）语义同构。

**AI 的位置（可选，属通道 B）**：状态机输出结论后，AI 只负责把 `evidenceRefs` 改写成自然语言。**每个断言必须映射回一个 evidenceRef，映射不上的句子丢弃**。此项可独立延后，不阻塞状态机本身。

**TDD 用例**：八个分支各一条正例；分支优先级（同时满足 REVIEW_DUE 与 NEAR_EXAM 时的确定性结果）；`attempts=0` 必进 NO_BASELINE 且不输出任何薄弱理由；ALL_DONE 不产生新任务；契约向后兼容（旧消费方在新增字段缺席时行为不变）。

**Owner Gate 理由**：依赖 B2-a / B2-b，间接触及推荐语义。状态机本身若单独实施（只做 ①④⑤⑥ 中不依赖处方与冷启动的部分）则**不属 Owner Gate**——这是一个可拆分的实施选择，建议先做不依赖的部分。

#### B2-d 遗忘信号：只读影子先行

**目标**：在不改生产调度的前提下，取得真实保留率观测。

**两阶段（顺序不可颠倒）**：

1. **B2-d-1 只读影子（无 Owner Gate）**：新增 `GET /coach/retention-shadow`，按难度/节点/复习间隔输出观测保留率与错排率。数据源为既有 `ReviewAttempt`（含 `dueAt` / `scheduleDriven` / `isReview` / `source`，V12-M3-B 已在同一事务内读取）。**不写库、不改调度**。仓库已有 `review-shadow` / `review-semantics-shadow` / `review-mastery-shadow` 三个同类影子端点，模式可直接复用。
2. **B2-d-2 替换硬编码（需 Owner Gate）**：影子数据达标后，把 `score-center/service.ts:199` 的 `const retention = 1;` 换成 `estimateRetention` 实算（该函数已 import 到此文件，`:17`）。
3. **B2-d-3 FSRS 接主调度（独立 Owner Gate）**：`fsrs-scheduler.ts` 当前仅用于记忆卡与 Shadow 对照。

**为什么顺序不可颠倒**：在没有真实保留率观测前替换硬编码常数，只是把一个错误常数换成另一个未标定估计（RULE-05：PROXY 不得冒充 OBSERVED）。

**注意**：`training-prescription.service.ts:90-108` 已为绕过该问题改为实时重算——这说明**生产缓存字段已被自己的消费方判定为不可信**。B2-d-2 完成后应回收该绕行逻辑，避免两套口径长期并存。

---

### 2.3 批次 B3 · 教师端收敛（需 Owner 定位确认）

**前置决策**：B2C 自学 vs 可能 B2B。`ScoreOutcome.examType` 预留了 `institution_verified`，说明架构考虑过机构路径。

**方案（两个未来都兼容）**：

| 动作 | 说明 |
|---|---|
| 移除教师导航 | `RoleNavigation.tsx:47-50` 的 `teacherItems` 不再对学生/教师角色暴露 |
| 移除 `TeacherWorkspace` 独立渲染 | 管理端「教研管理」（`AdminWorkspace.tsx:122-193`）本已渲染它，收敛为单一入口 |
| 内容审核/录题并入管理员 | 管理员导航已有「内容审核」「题库文档导入」，无需新增 |
| **保留不动** | `teacher` role 值、`TeacherStudentAuthorization` 表与 6 个消费方、`teacher_graded` / `teacher_entry` / `teacher_verified_mock` 字符串、`GET /teacher/class-analytics`、`GET /students/:userId/profile` |
| 删除死代码 | `TeacherWorkspace.tsx:136-153`「AI 辅助（建设中）」不可达占位 |

**结果**：零 Schema 变更、零迁移、零鉴权重写，不触发 RULE-14。将来若要接机构，恢复前端入口即可。

**必须同步处理的后果**：砍教师端 = 放弃 `TEACHER_GRADED` 这条 PRIMARY 来源。提分验证只剩 `REAL_EXAM`（学生自报）与 `RUBRIC_GRADED`（确定性离线 rubric）两条。**因此 B1-b 必须先于 B3 完成**。

**TDD 用例**：教师角色登录后不再看到独立导航但既有端点鉴权行为不变（**拒绝路径**：学生访问 `/teacher/*` 仍 403）；管理端内容审核可达；`TeacherStudentAuthorization` 相关端点回归全绿。

---

### 2.4 批次 B4 · AI 通道 A（内容生产，需审核策略裁决）

**为什么优先**：不被 P0-03 锁（题库导入的 MinerU + 腾讯 OCR 已在生产跑此通道）；离线批处理，无并发与跨实例配额问题；直接抬高审计中交付完成度最低的两组（记忆卡 D=3、变式复测 D=3）。

| 序 | 场景 | 现状 | 复用路径 |
|---:|---|---|---|
| 1 | **真题解析质检抽检** | `audit-real-exam-content.mjs` 的 READY 只判结构/定价/mapping，**不判正确性** | 新增只读脚本，语义抽检：答案与解析自洽性、映射与题干一致性、陷阱是否误标在正确选项上（仓库历史上真犯过：2016 Q2、2014 Q30、2017 Q34）→ 产出**可疑清单**给人工 |
| 2 | **记忆卡批量生成** | 168 卡 / 1296 节点 ≈ **13%** | 从真题解析生成草稿 → 既有 CSV 导入管道（`import-memory-cards.mjs --reviewed-by --rights-confirmed`） |
| 3 | **逐选项陷阱补齐** | `optionAnalyses Json?` **字段已存在**（`schema.prisma:445`），shape 已定 `{version:1,traps:{选项字母:文本}}`，正确选项键会校验失败；内容覆盖不足 | 846 题 × 3 错误选项 = **2538 条**，人工不可能写完 |
| 4 | **综合题 rubric 生成/校订** | 126 道大题；rubric v1/v2 版本化 + hash 留痕机制已有 | 生成采分点草稿 → 人工批准（RULE-10） |
| 5 | **变式题生成** | **已实现**（教师侧，公开环境 503） | 通道 A 属离线管理员触发，与公开环境开关无关，可独立启用 |
| 6 | **多知识点归因修正** | 已知缺陷：`knowledgePointId` 取首点 | 从题干判断实际涉及节点 → 修正 PRIMARY/SECONDARY 标签 |

**⚠ 最关键的 tradeoff（必须先裁决）**：

> **通道 A 的真实吞吐取决于每周能人工审核多少，不取决于 AI 能生成多少。**

RULE-10 禁止 `generated → verified` 自动升级，`verified` 必须可追溯到**具名评审人与时间**。AI 生成 2538 条陷阱解析后，它们全部停在 candidate 状态。若审核带宽是每周 50 条，场景 3 需要一年。

**三个审核策略选项（需 Owner 选定）**：

| 选项 | 内容 | RULE-10 合规性 | 吞吐 |
|---|---|---|---|
| **S1 全量人工审** | 每条都由具名评审人逐条确认 | 完全合规 | 极低 |
| **S2 分层抽检**（建议） | AI 生成 + 置信度分层；低置信度全审、高置信度抽检；以「已审样本错误率」作为批次质量门禁；批次级具名 + 抽检明细留痕 | **需 Owner 明确批准「抽检代替全审」这一质量口径**，因为它改变了「可追溯到具名评审人」的粒度 | 中 |
| **S3 只生成不入库** | AI 产出仅作人工编写时的参考草稿，永不直接进 candidate | 完全合规（无自动升级路径） | 低，但零风险 |

**建议 S2**，但必须由 Owner 显式批准质量口径。若不愿批准，退回 S3——它仍能显著提升人工编写效率，且完全不触碰 RULE-10。

**边界**：通道 A 全部为**离线脚本 + 管理员触发**，不新增学生可见端点，不改 Schema，不改任何评分/掌握度语义。AI 产出一律为 `PROXY` / candidate，不得自动 verified。

---

### 2.5 批次 B5 · AI 通道 B（学生实时，需预算保护验收）

**前置（不可跳过）**：Owner 关闭 P0-03 时列明的四项验收——**用户级共享额度、全局预算、并发限制、跨实例保护**。当前 `aiQuotaByUser` 是进程内 Map（`large-question.service.ts:96-98`），重启清零、多实例不共享，**不满足**。

| 序 | 动作 | 说明 |
|---:|---|---|
| 1 | **配额持久化** | 进程内 Map → DB 或 Redis。**注意**：`apps/api` 当前对 `REDIS_URL` 零引用，`compose.production.yml` 无 redis 服务 → 引入 Redis 属基础设施变更，需独立评估；DB 方案（additive 表）更符合现状，但需 Schema 变更 → **RULE-14 Owner Gate** |
| 2 | **全局预算 + 并发 + 失败成本核算** | 成本会计已存在（`compute_cost`，DERIVED，缺价时返回 None 而非伪造 0）；缺的是**上限**而非可见性 |
| 3 | **开通大题估分** | 通道 B 里唯一不可替代的场景：覆盖 47% 卷面，无教师时唯一评分反馈 |
| 4 | **错因具体化归因** | 替换 `learning.ts:33-42` 的 8 句固定建议。**约束**：8 个 `MISTAKE_REASONS` 枚举**保持不变**（`normalizeMistakeReason` 与历史数据依赖它），AI 只在枚举之下增加**具体化描述**，落库为 PROXY，不进掌握度 |
| 5 | 答疑/追问/上下文教练 | **有免费降级（标准解析），优先级最低**。若预算有限，保持模板路径是合理选择 |

**语义硬卡（不可协商）**：

- AI 估分结果 `gradingMode='ai_assisted_self'` → `lossKind='ai_rubric'` → **PROXY**，与 OBSERVED 分列聚合、永不合并（P0-04 冻结语义）。
- 不存在 `AI → OBSERVED` 升级路径。
- AI 估分**不得**被称为 Verified Score Gain 或其任何变体（RULE-11）。
- 错因具体化产出为 PROXY，只作展示与复习线索，不写 mastery。

**AI 定位三选项（Owner 战略裁决，见审计 §5.6）**：

| 选项 | 内容 | 建议 |
|---|---|---|
| A 维持全关 | AI 重新定位为内部内容生产工具（即只做 B4），学生端不宣传 AI | 若近期无付费验证意愿 |
| **B 估分优先**（建议） | 只为学生端大题估分开独立预算通道，答疑继续走模板 | 杠杆最高且不可替代 |
| C 全量开通 | 答疑/追问/教练/估分/变式全开 | **不建议**，预算工程量最大、成本最不可控 |

若选 A，则答疑/追问的 D=2 应视为**有意状态**而非缺陷，且产品文案必须调整——不要让学生看到一个永远返回模板的「AI 助教」入口。

---

### 2.6 批次 B6 · 用户资料（独立立项）

#### B6-a 私人笔记 → 自建记忆卡（低风险，可先做）

- 现状：`PATCH /wrong-questions/:id/note` 私人笔记已存在（`WrongQuestionDetail.tsx`）。
- 扩展：任意知识节点可写私人笔记 → 自动生成「我的卡」→ 进入复习调度队列。
- **语义隔离（硬约束）**：官方 168 卡有 `reviewedBy` + `rightsConfirmed`，是审定内容；用户自建卡为 `self_reported` **弱证据**，按 P0-04 冻结语义**永不写入 mastery / ReviewSchedule / 证据账本**（记忆卡域现有的硬围栏需扩展到自建卡）。两者 UI 可并列，数据层必须分桶。
- Schema：可能需 additive nullable 字段区分卡来源 → **RULE-14 Owner Gate**。

#### B6-b 用户资料 RAG（三个硬前提，缺一不可）

| 前提 | 问题 | 要求 |
|---|---|---|
| **1 索引隔离** | 当前 RAG 语料从 PostgreSQL 读 `KnowledgeNode`/`Question`，是**全局共享索引**（`backend-python/app/rag/corpus_loader.py`，limit 2000）。用户资料进同一索引 = **A 的讲义被 B 检索到** | 按 `userId` 分区索引 + 检索时强制过滤。**直接撞 P0-02 数据隔离边界，属准入条件而非优化项** |
| **2 embedding 质量** | 公开环境远程 embedding 被 P0-03 硬禁，只剩 `local-deterministic-v1`（FNV-1a n-gram 哈希）。对题库内结构化短文本勉强够用，对**用户长讲义**检索质量会很差 | 必须重新裁决 P0-03 的 embedding 部分 |
| **3 不可信输入** | 现有 PDF 解析管道（MinerU + 腾讯 OCR）为**受信管理员**设计 | 文件类型/大小限制、恶意文件防护、存储配额、解析超时与失败处理 |

**附加定位风险**：B6-b 会把系统变成通用 AI 助手——用户可上传任何东西、问任何问题，成本不可控且稀释「408 提分」定位。需决定**是否限定只接受 408 四科相关资料**。

**明确不做（b）学生上传题目进题库**：版权风险最高；RULE-10 死锁（永远只能 candidate，进不了 verified，上传失去意义）；推翻刚关闭的 P0-01 题目发布边界（`rightsConfirmed` 字段就是为受信环境设计的）；UGC 题库需整支审核队伍。

---

## 第三部分 · 明确不做清单

| 不做 | 理由 |
|---|---|
| 用 AI 决定「下一步做什么」 | 破坏可测试性与可复现性；`reason-integrity` 测试无法写；LLM 在证据不足时会编答案（RULE-06） |
| 用 AI 判定掌握度或产出任何数字 | RULE-07/08 禁止 Proxy→Observed、Activity→Ability；缺证必须 null |
| AI 自动升级内容为 verified | RULE-10 禁止 generated→verified，必须具名评审人 + 时间 |
| AI 生成提分预测文案 | RULE-11；`expectedBenefit` / `estimatePredictedScore` / `score150Estimate` 均为 PROXY 且已标 `calibrated:false` |
| 新增 AI 对话形态 / Agent 意图 / Sprite 能力 / 仪表盘 | 29 组中 9 组交付完成度 ≤2，问题在交付不在数量 |
| 调整推荐权重或新增排序分量 | 无对照实验，无法证明现有推荐优于「按章节顺序练」基线（先做 C1） |
| 学生上传题目进题库 | 见 §2.6 |
| 为视觉统一重写页面 | Design System 收敛与逐页迁移提分杠杆 L=1 |
| 删除任何实验/影子/校准能力 | 它们交付完成度低是因为**未接线**，不是无价值；B2-d 与效果验证都要复用 |
| 新建第二套 mastery / evidence / task / recommendation | RULE-09 |

---

## 第四部分 · 验证门禁计划

| 批次 | 必需门禁 | 真实 E2E 要求（RULE-03） |
|---|---|---|
| B1 | `npm test` 零新增失败；`build:web`/`build:api`；桌面/移动浏览器目检 | B1-c 需真实 PostgreSQL + HTTP（`integration-large-question-chain.mjs`），含**交卷前拿不到 rubric** 的拒绝路径 |
| B2 | 同上 + 定向语义测试 | B2-a/B2-b 需真实 PostgreSQL + HTTP，含跨用户隔离与幂等**拒绝路径** |
| B3 | 同上 + 鉴权矩阵回归 | 学生访问 `/teacher/*` 仍 403 的拒绝路径 |
| B4 | 离线脚本 `node --check`；产出可疑清单可复现 | 不适用（无学生可见端点） |
| B5 | 全部 B1/B2 门禁 + 预算保护专项 | 配额耗尽拒绝、跨实例共享、并发上限、失败不计费的**拒绝路径** |
| B6 | 全部上述 + 数据隔离专项 | 用户 A 资料绝不被用户 B 检索到的**拒绝路径**（最高优先） |

**通用纪律**：每个门禁只能标 `PASS` / `FAIL` / `SKIPPED` / `BLOCKED` / `UNVERIFIED`（RULE-15）；测试失败先定位语义，禁止改断言凑绿（RULE-02）；沙箱替代门禁必须显式标 `SUBSTITUTE GATE` 并写明丢失的覆盖维度（RULE-04）。

---

## 第五部分 · Owner 待批清单（RULE-14 汇总）

| # | 事项 | 批次 | 建议 | 阻塞 |
|---:|---|---|---|---|
| 1 | **AI 定位三选项**（A 维持全关 / B 估分优先 / C 全量） | B5 | **B** | 是（B5 全部） |
| 2 | **通道 A 审核策略**（S1 全审 / S2 分层抽检 / S3 只生成不入库） | B4 | **S2**，若不愿批准质量口径则退 S3 | 是（B4 全部） |
| 3 | **B2C 自学 vs 可能 B2B**（决定教师端是删入口还是保留） | B3 | 删入口不删角色（两个未来都兼容） | 是（B3） |
| 4 | 冷启动去伪造（`hasEvidence` 投影标志方案） | B2-a | 批准 | 是 |
| 5 | 处方 → StudyTask 接线（Gate 15 催办）+ 双计划路径收敛方向 | B2-b | 批准；新路径单一入口，旧路径只读 legacy | 是 |
| 6 | `retention = 1` 替换为实算（影子达标后） | B2-d-2 | 先批 B2-d-1 只读影子（无 Gate） | 是（B2-d-2） |
| 7 | FSRS 接主调度 | B2-d-3 | 独立评估，排在 B2-d-2 之后 | 是 |
| 8 | 配额持久化方案（DB additive 表 vs 引入 Redis） | B5 | DB 方案更符合现状；引入 Redis 属基础设施变更需单独评估 | 是（B5）+ Schema Gate |
| 9 | 自建记忆卡与官方卡的 Schema 区分字段 | B6-a | additive nullable | 是（B6-a）+ Schema Gate |
| 10 | 用户资料 RAG 的三个硬前提 + 是否限定 408 四科 | B6-b | 单独立项，不与 B1–B3 混排 | 是（B6-b） |
| 11 | B1-b「入口位置调整」是否在允许范围内 | B1-b | 属展示层，但触及 Score 写入位置，建议确认 | 否（建议确认） |
| 12 | B2-c 状态机是否拆分实施（先做不依赖 B2-a/B2-b 的分支） | B2-c | **建议拆分**：①④⑤⑥ 中不依赖处方与冷启动的部分可先行，无需 Gate | 否 |

**可立即启动、无需任何批准的部分**：B1-a、B1-c、B2-d-1（只读影子）。B1-b 建议先确认第 11 项。

---

## 第六部分 · 一句话总结

系统的核心矛盾不是「功能不够」，而是**三件事同时成立**：已建成的高杠杆能力没交付到用户手上（9 组交付完成度 ≤2）；占卷面 47% 的综合题既不能评分也不能靶向；而 AI 在首发环境结构性为零——这三者互为因果，且**最便宜的修复（B1 批次）恰好同时缓解全部三条**。

先做 B1，再用 B4 补内容燃料，再裁决 B5 的 AI 定位。B2 的语义修正需要你批准，但其中只读影子（B2-d-1）可以立刻开始积累证据。

---

---

## 第七部分 · 实施记录与设计偏差（2026-12-17，Owner 批准 B1+B2+B3 后）

> 本节记录实施过程中对第二部分的修正。**设计文档不是事实来源，代码是**（AGENTS.md §1）。

### 7.1 实施前发现并修正的设计错误

| # | 原设计 | 实施时核实到的事实 | 处置 |
|---:|---|---|---|
| 1 | B1-a「接回一个 importer 即可」 | `TodayActionsPanel:59` 自诞生起就以**空数组**启动 `freePracticeContext`，`App.tsx:535` 用它过滤题目 → 点击「开始」得到 **0 题**。根因是 `TodayActionLaunch` 契约不带题目 ID。2026-09-28 账本记录的"真实数据渲染：处方 2 步"只验证了渲染，没人点过按钮 | Owner 批准 **A2**：additive 扩展契约（见 7.2） |
| 2 | B1-c 含「作答留痕」 | `POST /questions/:id/subjective-attempt` 会**写入强学习证据**（`evidenceRecorded=true`），而 `scripts/integration-large-question-chain.mjs:429` 已把 F4 消费标记为 `markPending('F4-consumption', … Owner Gate)` | **本批不实施**。只实现只读的采分点展示；留痕写入需 Owner 单独批准 |
| 3 | B2-d-1「新增 retention 只读影子端点」 | `buildReviewShadow`（`packages/shared/src/score-center/review-shadow.ts:49-71`）**已经**计算 `retention_7d` / `retention_14d` / `intervalBuckets` / `postReviewAccuracy`，带 `confidence: sufficient \| insufficient_data` 与 `source: 'derived'`；`GET /coach/review-shadow` 已注册 | **取消该项**。新建即违反 RULE-09（禁止第二套投影）。真实缺口是该端点**无前端消费方**，因此没人看过数据 |
| 4 | B2-a 描述为「默认正确率 55 参与题组配额」 | 实际代码是 `recommendation.ts:186` `overallAccuracy = totalAttempts > 0 ? totalCorrect/totalAttempts : 0` —— 零作答时是 **0 而非 55**（审计文档记载的是旧版本）。且同一套配额逻辑在 `study.service.ts:2767-2770` **重复了第二份** | 理由抑制部分**已完成**；配额部分**未完成**，见 7.4 |
| 5 | B2-c 假设首页能拿到全部状态事实 | `StudentContextPractice.totalCount` = `records.length`（`student-context.selector.ts:265`），**未做客观题过滤**，含自评；`UserProfile` **不含** `examDate`；处方由 `LearningInsightsCard` 内部自取数 | 三处输入按 RULE-06 传 `null`（未知），见 7.3 |

### 7.2 B1-a 的实际改动（additive 契约补完）

- `packages/shared/src/score-center/training-prescription.ts`：新增 `PrescriptionAvailabilityIds`；`BuildTrainingPrescriptionInput` 增 `availableIds?`；`PrescriptionLadderStep` 增 **必填** `questionIds: readonly string[]`。组合逻辑留在 shared（单一事实来源），避免在 API 层重复 `basic+medium` / `medium+hard` 的 anchor 分桶规则。
- `apps/api/src/study/training-prescription.service.ts`：`countAvailable` 由「只返回计数」改为「返回 `{counts, ids}`」——它此前已在 `:160-163` 解析出真实题目 ID，只是丢弃了。
- `packages/shared/src/score-center/today-actions.ts`：`TodayActionLaunch` / `TodayActionPrescriptionStep` 增 `questionIds?`，`buildTodayActions` 透传（缺省 `[]`）。
- `apps/web/src/features/student/TodayActionsPanel.tsx`：修正失效段名 `'wrong'` → `'wrong-book'`（旧接线在调用点做映射，面板自身的类型是失效的）；按钮由 `primary-action` 降为 `secondary-action`（A4 决策：首页只允许一个填充主按钮）；**空题单时禁用按钮并显式说明**，不再静默启动 0 题练习。
- `apps/web/src/features/guidance/GuidanceCards.tsx`：`PrimaryLearningActionCard` 增 `evidenceSlot?: ReactNode`，渲染在 CTA 与 NEXT **之后**（渐进披露不得抢占 CTA 层级，参考 GOV.UK / Windows UX 模式）。
- `apps/web/src/features/student/home/StudentHome.tsx`：以原生 `<details>` 承载面板挂入 `evidenceSlot`；静态演示模式不挂载。
- **`primaryCount === 1` 不受影响**：`scripts/verify-product-reassessment-b7.mjs:153` 数的是 `[data-testid="primary-learning-action"]`，该 testid 在 `GuidanceCards.tsx` 中仍唯一（已由测试钉死）。

### 7.3 B2-c 状态机的三处未接线输入（RULE-06 处置）

`resolveStudyReadinessState` 的 `objectiveAttemptCount` / `prescriptionReadySteps` / `examDate` 均改为接受 `null`，语义为「未知 → 该分支不触发」，**不得折算成 0**。因此首页当前可判定的分支为：

| 分支 | 首页是否可判定 | 原因 |
|---|---|---|
| `NO_BASELINE`（诊断未完成） | ✅ | `onboardingOutstanding` 已有 |
| `NO_BASELINE`（客观计数不足） | ✅ 已接线（§7.12） | `GET /coach/study-readiness` 提供客观口径计数 |
| `NO_PLAN_TODAY` / `REVIEW_DUE` / `HAS_TASK` / `ALL_DONE` | ✅ | 由 `todayPlan` 派生 |
| `PRESCRIPTION` | ❌ 有意不接（§7.12） | 需重复一次重查询，且与 `HAS_TASK` 仅差标签 |
| `NEAR_EXAM` | ✅ 已接线（§7.12） | 同一端点提供 canonical `User.examDate` |
| `STUCK` | ❌（设计上不属于首页） | 属作答会话上下文，应在 `ExamSession` 侧接线 |

**接线所需的三项前置**（后续任务，非本轮范围）：
1. 在 `StudentContext` 投影中增加**客观口径**作答计数（只统计 `gradingMode === 'objective'`），不得复用未过滤的 `totalCount`。
2. 首页获取处方 READY 步数（与 `LearningInsightsCard` 共享一次取数，避免重复请求）。
3. `UserProfile` 或首页视图模型带上 `examDate`（`User.examDate` 已存在，报告页 `ExamDateCard` 单独取）。

### 7.4 未完成项与移交说明

| 项 | 状态 | 未完成原因 | 移交要点 |
|---|---|---|---|
| B1-c 作答留痕 | **未实施** | 写强学习证据，属 Owner Gate PENDING（`integration-large-question-chain.mjs:429`） | 需 Owner 明确批准「F4 rubric 评分结果进入哪一层证据」；在此之前只做展示 |
| B2-a 题组配额去伪造 | **已完成**（见 §7.8） | — | 收敛为 shared 单一来源 `resolvePracticeSetFocus`；服务端不再用 55 兜底 |
| B2-b 处方 → StudyTask（Gate 15） | **已实施（Owner 决策 A：只富化不新增）**，见 §7.10 | 语义阻塞已解除：不在处方节点上伪造 score/reasonCodes | 处方目标节点已在当日推荐候选中时，修正题量与用时；不新增节点与写路径 |
| B2-d-2 `retention = 1` 替换 | **证据已取得，结论为不替换**（见 §7.9） | 真实保留率观测不足，且缺口不是"样本少"而是**没有 2–17 天后的复练观测** | `node scripts/review-retention-shadow-report.mjs`（只读）随时可复跑；需真实用户持续使用数周后才可能达标 |
| B3 教师端删入口 | **已完成**（见 §7.7、§7.11） | — | 教师导航只剩只读学情报告；深链回退由既有机制自动处理；清理债已于 §7.11 清除 |

### 7.5 本轮断言更新（RULE-02 单列）

`test/plan-adjustment.test.js:69` 原断言把「历史成绩导入」的标题文案、端点调用与成功文案**钉在 `DiagnosticSummary.tsx` 文件内**。B1-b 将表单抽为可复用组件 `AssessmentHistoryImportForm.tsx`（模考报告页同样挂载），故断言跟随抽取移动。

**语义逐字未变**（标题、`importAssessmentHistory({ title, score, totalScore })` 调用、`评估历史已更新` 文案全部原样保留），并**额外新增**一条断言钉住 `DiagnosticSummary` 仍然挂载该表单。这是断言跟随重构，不是弱化。

### 7.7 B3 教师端「删入口，不删角色」实施记录

**实施前核实的两处更正**：

1. **`AdminWorkspace` 并不渲染 `TeacherWorkspace`**。审计与上一版报告曾称"管理端『教研管理』渲染 TeacherWorkspace"，但 `AdminWorkspace.tsx` 的 `shouldShow('teacher')` 段实际渲染的是 `InvitationManagementPanel` / `ManagedUserCreationPanel` / 用户列表 / `TeacherAuthorizationPanel`，**不含** TeacherWorkspace。因此 `TeacherWorkspace` 只由 `TeacherLayout`（仅 teacher 角色）渲染，改动面比预期小。
2. **深链回退无需新代码**。`useRoleSectionNavigation.ts:107-109` 与 `:56` 已在 `isSectionAllowedForRole` 返回 false 时回退到 `defaultRoleSection(role)`。因此移除入口 + 把教师默认段改为 `report` 即可，旧 `#/teacher` 自动落到学情报告。

**实际改动**：

| 文件 | 改动 |
|---|---|
| `apps/web/src/layouts/RoleNavigation.tsx` | `teacherItems` 由 2 项缩减为 1 项（只留学情报告）；`defaultRoleSection('teacher')` 由 `'teacher'` 改为 `'report'` |
| `apps/web/src/features/teacher/TeacherWorkspace.tsx` | 删除不可达的 `activeSection === 'ai'` 占位分支（教师导航从未允许 `ai` 段）。题库作者界面当时暂留并登记为清理债，**已于 §7.11 删除** |

**保留清单（零 Schema 变更，逐项由测试钉死）**：`UserRole` 仍含 `teacher`；`TeacherStudentAuthorization` 模型、`teacherId` 外键与 `@@unique([teacherId, studentId])` 未动；`teacher_graded` / `teacher_entry` / `teacher_verified_mock` 三个来源字符串未动；`TeacherQuestionsController` 仍为 `@Roles('teacher','admin')`（学生的 403 拒绝路径依赖它）；`/teacher/class-analytics` 仍受角色约束。

**已登记债**：题库作者界面（`TeacherWorkspace.tsx` 末尾的 `activeSection === 'teacher'` 分支）与 App 层 6 个 authoring handler / props 传递已不可达，但未删除 —— 删除需同步改 App 的处理器接线，属于独立的清理任务；同时 App 仍会为教师拉取 `roleWorkspace.questions`（一次无用请求）。

### 7.8 B2-a 题组配额收敛实施记录

**实施前核实的真实漂移（三份实现、两种单位、两个默认值）**：

| 位置 | 无作答时的行为 | 单位 |
|---|---|---|
| `apps/api/src/study/recommendation.service.ts:269` | **55** | 百分比 0..100 |
| `packages/shared/src/score-center/recommendation.ts:186` | **0** | 0..1 |
| `apps/api/src/study/practice-set-recommendation.adapter.ts:84` | 自行实现阈值 | 百分比 |

**收敛**：新增 shared 纯函数 `resolvePracticeSetFocus({ stage, overallAccuracy })` 作为**唯一**判定来源；三处全部改为消费它。

- `RecommendationFocus` 新增中性字面量 `'冷启动摸底'`（文案「基础题组、概念复述、建立基线」，不含"薄弱"结论）。
- `recommendation.ts`：`overallAccuracy` 改为 `number | null`；题量由 focus 映射（20 / 16 / 12），不再重复阈值。
- `recommendation.service.ts`：无作答时返回 `null` 而非 55；`overallAccuracyRate` 类型改为 `number | null`。
- **适配器改为纯展示**：`buildPracticeSetCopy` 不再接受 `stage` / `overallAccuracyRate`，`questionSetFocus` 变为**必填**；判定由 `study.service.ts:3367` 调用 shared 函数后传入。
  - 这么做是因为适配器有既有的**架构契约**「adapter must be dependency-free」——`test/practice-set-adapter.test.js` 把 `require` 替换成抛错来钉死它，因此适配器不能 import 任何运行时函数。原设计"在适配器里调用 shared 函数"会违反该契约，实施中已修正。

**断言更新（RULE-02 单列）**：`test/practice-set-adapter.test.js` 的 "fallback branch mirrors legacy stage/accuracy" 改为 "adapter does not derive focus" —— 该回退行为**已迁移**到 shared 并由 `test/learning-loop-b2-quota-convergence.test.js` 覆盖映射规则（含 0.55 边界），适配器侧改为钉死"不再持有阈值与阶段分支"。这不是弱化：覆盖点从适配器移到单一来源，边界用例数量增加。

### 7.9 B2-d-2 遗忘信号证据（2026-12-17，结论：暂不替换）

**交付**：`scripts/review-retention-shadow-report.mjs` —— 只读报告脚本。查询形状与
`apps/api/src/study/review-shadow.service.ts` **逐字段一致**，判定完全复用 shared 的
`buildReviewShadow`，不新建投影（RULE-09）。不写库、不改调度、不改 Schema、不调模型。

**实测（隔离测试库 127.0.0.1:55432）**：

| 指标 | 值 |
|---|---|
| ReviewAttempt（近 47 天） | 5 |
| PracticeRecord（同题） | 14 |
| `retention_7d`（复习后 2–9 天） | **eligible = 0** → `null` |
| `retention_14d`（复习后 10–17 天） | **eligible = 0** → `null` |
| `intervalBuckets`（按复习间隔） | eligible 1/2/1/1，retention 均 0% |
| `confidence` | `insufficient_data` |

**结论：不替换 `retention = 1`。**

**比"样本不足"更具体的诊断**：两个 retention 窗口的 `eligible` 都是 **0**，说明缺口不在
总样本量，而在**「复习之后 2–17 天再练同一题」这一对观测根本不存在**。测试夹具的复习
全部集中在短间隔内，且跟随练习都是错的（故桶内 retention 为 0%）。

**这对排期的影响**：B2-d-2 的阻塞不是工程，而是**真实用户持续使用数周**。任何在此之前
"先替换了再说"的做法，都是把一个错误常数换成一个未标定的估计（RULE-05）。

**顺带修正的两处单位/契约事实**（我最初的报告脚本曾错报，已修正）：

1. `buildReviewShadow` 的 `retentionRate` / `postReviewAccuracy` 是 **0–100 的整数百分比**，
   不是 0..1 比值。脚本已改为输出 `%`，并把 `null` 显示为「该窗口无证据」而非 0%。
2. `ShadowWindowMetric.maxDays === -1` 是 builder 的**「无上界」哨兵**（源码
   `review-shadow.ts:110` 把 `Number.MAX_SAFE_INTEGER` 映射为 `-1`），不是真的 −1 天。
   脚本显示为 `∞`。

### 7.10 B2-b 处方 → 任务：只富化不新增（Owner 决策 A）

**为什么不是"处方直接建任务"**：`TaskDraft` 强制要求 `score: number` 与
`reasonCodes: PriorityReasonCode[]`。处方只有 `stage / questionCount / minutes /
target / reason(自由文本)`。给处方节点编一个分数或理由码，就是用一层的证据伪装
另一层（RULE-07/08），并会污染学生看到的「为什么推荐」。Owner 于 2026-12-17 选择
**A：只富化不新增**。

**实际改动**：

| 文件 | 改动 |
|---|---|
| `packages/shared/src/score-center/prescription-task-enrichment.ts`（新增） | 纯函数 `enrichTaskDraftWithPrescription`：仅当草稿节点 === 处方目标节点时，用阶梯中**第一个 `READY` 且 `questionCount > 0`** 的步修正 `questionCount` / `estimatedMinutes`；`minutes` 为 `null` 时保留原值（null ≠ 0） |
| `packages/shared/src/score-center/types.ts` | `TASK_DRAFT` 增**可选** `questionCount?` |
| `apps/api/src/study/recommendation.service.ts` | `taskDrafts` 经富化后进入既有 `enrichedTasks` → `actionDrafts` 链路；`questionCount: draft.questionCount ?? (MOCK ? 30 : 8)`；新增私有 `resolvePrescriptionEnrichment`（处方不可用/未启用/无目标节点/读取异常 → 返回 null，不富化） |
| `apps/api/src/score-center/score-center.module.ts` | 注册 `ErrorPatternService` / `ErrorDiagnosisService` / `TrainingPrescriptionService` |

**它做什么 / 不做什么**：

- ✅ 处方目标节点已在当日推荐候选中时，任务题量与用时由处方阶梯决定（此前所有非模考任务一律 8 题）。
- ✅ 复用**唯一** canonical writer（`createScoreCenterPlan` / `createOrGetByGenerationKey`），`actionDrafts` 与任务的 1:1 绑定不变（`PLAN_TASK_COUNT_MISMATCH` 仍成立）。
- ❌ 不为处方节点新增**新**任务（节点不在当日推荐里就不出现）——这是 A 的明确取舍。
- ❌ 不改 `score` / `reasonCodes` / `action` / `title`（测试断言"唯一允许新增的键是 questionCount"）。

**实施中解决的模块拓扑问题（重要）**：`RecommendationService` 由 `ScoreCenterModule` 提供，而 `TrainingPrescriptionService` 在 `StudyModule`；`StudyModule` 已 import `ScoreCenterModule`（`study.module.ts:111`），反向 import 即成模块环（current-sprint §8 登记的地雷）。

采取的办法：把处方服务及其两个依赖注册进 `ScoreCenterModule` 的 providers。`ErrorPatternService`（仅 `@Optional() prisma`）、`ErrorDiagnosisService`、`TrainingPrescriptionService` 都是**无状态只读投影**，第二实例不引入共享可变状态，因此这样做在功能上安全，且避免了 `forwardRef`。

**被否决的方案**：把富化只接在 `learning-loop-trigger.service.ts:72`（它在 StudyModule 内、可直接注入处方）。否决理由：用户点「重新生成计划」走的是 `score-center/routes.ts`，两条生成路径只有一条富化会让同一天的计划前后不一致。

**验证**：DI 是否可解析 TypeScript 查不出，因此以**启动应用**为准 —— 真实 PostgreSQL 集成 `npm run test:integration:postgres` 返回 `ok: true / source: postgresql`，说明整个 `AppModule` 能正常装配。

### 7.11 B3 清理债清理（2026-12-17）

**删除清单**：

| 位置 | 删除内容 |
|---|---|
| `apps/web/src/features/teacher/TeacherWorkspace.tsx` | 整段不可达的内容作者界面：新增考点/题目、筛选、编辑、删除、生成专项卷、开始答卷、提交试卷、**AI 变式生成与确认**、试卷会话与结果面板；以及 `activeSection` prop 与分支。文件从 246 行降到约 100 行，只剩只读学情报告 |
| `apps/web/src/App.tsx` | 269 行教师 authoring handler（`handleCreateTeacherQuestion` / `handleFilterTeacherQuestions` / `handleUpdateTeacherQuestion` / `handleDeleteTeacherQuestion` / `handleCreateKnowledgePoint` / `handleGeneratePaper` / `handleStartPaperSession` / `handleSubmitPaper`）；`teacherStatus` / `knowledgeStatus` / `paperStatus` 三个状态；`teacherQuestionList` 与 `setTeacherQuestionList`；6 个失效导入；一处只写不读的 `setPaperStatus` 调用 |
| `apps/web/src/features/teacher/useTeacherActions.ts` | **整文件删除** —— 核实其**零 importer**（`grep` 全仓无引用），是完整死代码；它维护的 `teacherStatus` / `knowledgeStatus` / `paperStatus` 与 App 内联实现并行存在 |
| `apps/web/src/hooks/useRoleWorkspaceData.ts` | `questions` 资源、`refreshQuestions`、`setQuestions` 及其 `fetchQuestions` 调用。核实：`roleWorkspace.questions` 只被教师作者分支读取，删后**无任何消费方**，因此不再为任何角色拉取 `/questions`（原先每次加载都会发一次无用请求） |

**刻意保留**（与学生端共用，删除会破坏学生流程）：`latestPaper` / `paperSession` / `paperResult` 三个状态及其全部 setter —— 学生「按年真题卷」与「模拟考试」仍在使用。

**本轮断言更新（RULE-02 单列，4 处）**：

1. `test/teacher-placeholder-sections.test.js` 测试 1：`App passes the active section` → 改为钉「App 只传 classAnalytics + retry，且不再传任何 authoring prop」。
2. 同文件测试 2：`if (activeSection === 'report')` 分支断言 → 改为钉「不再接受 section prop、不再分支、渲染班级学情报告」。
3. `test/ai-variant.test.js`：`teacher UI offers generate/preview/confirm` → 改为钉「client 仍暴露 generate/confirm；**教师 UI 不得再提供变式入口**」。
4. `test/p0-04-self-assessment-mastery-boundary.test.js`：原断言教师端显示「客观题正确率」且不含「客观题得分」——B3 后教师端不展示试卷结果，故改为钉「不含客观题得分、不渲染 paper-result-panel」；同时删除对 `useTeacherActions.ts` 的断言（文件已删，且原断言测的是从未可达的死代码）。**约束未放松**：P0-04 语义仍由学生端各处断言与后端集成覆盖。

### 7.12 状态机输入接线 + B1-c 留痕结论（2026-12-17）

**接线（2/3）**：新增只读端点 `GET /coach/study-readiness`（仅学生），返回两项首页拿不到的事实：

| 事实 | 来源 | 为什么不能用现成的 |
|---|---|---|
| `objectiveAttemptCount` | `prisma.practiceRecord.count({ userId, gradingMode: 'objective' })` | `StudentContextPractice.totalCount` 是 `records.length`，**未按 gradingMode 过滤**（含自评与 AI 辅助自评），按 P0-04 不构成能力证据 |
| `examDate` | `User.examDate`（canonical） | `UserProfile` 不含该字段；`ExamDateCard` 是报告页单独取的 |

无库时两项均为 `null`（未知），前端 `?? null` 保持未知语义，不折算成 0。静态演示模式不请求。

**有意不接（1/3）：`prescriptionReadySteps`**。理由两条，都是成本/语义而非偷懒：

1. 唯一可用来源是 `/coach/training-prescription`，而首页在 `today-actions` 中**已经**触发同一个重查询（error-diagnosis + 题库可用量统计）。再取一次是重复请求。
2. 该分支与 `HAS_TASK` 的差别只有标签（"有可执行的训练阶梯" vs "有待办任务"），都是"有活要干"。

**顺带修掉一个语义缺陷**：`PRESCRIPTION` 原本排在 `ALL_DONE` 之前，会在学生**已完成今日任务**但有处方步时抢先命中，把"诚实收工"顶掉。现要求 `pendingTasks > 0` —— 它的语义是"解释今天的待办来自哪条阶梯"，不是"做完了也继续做"。已加测试钉死。

**B1-c 作答留痕：已按 Owner 决定落地为 PROXY 弱证据**（2026-12-17）。

决定前核实的风险事实：`submitAttempt` 原用
`learningEvidence.recordObservedPerformance(...)`（`action: 'practice.answered'`、
`observedAttempts: 1`）写入 —— 分类器会给出 **`objective_performance` / `strong` /
`canInfluenceMastery: true`**。而分数来自 `scoreLargeQuestion` 对 rubric `matchAny`
的**关键词匹配**，学生把术语粘进作答框即可命中。给可刷分的离线匹配盖强证据章，
会同时撞上 P0-04 的"只有客观判题进入正式掌握度"。

**实现**（共享契约 additive）：

| 层 | 改动 |
|---|---|
| `packages/shared/src/score-center/learning-evidence.ts` | `EvidenceKind` 增 `'rubric_matched'`；`LearningActionFacts` 增可选 `rubricMatched`；分类器在该标记为真时**先于** `observedAttempts > 0` 分支返回 `verdictFor(action, 'rubric_matched', 'weak', false)`；`LEARNING_ACTION_TAXONOMY` 增一行，basis 明写"规则按评分点关键词匹配，可被术语堆砌命中；PROXY 弱证据，不支撑能力推断" |
| `apps/api/src/study/learning-evidence.service.ts` | 新增 `recordRubricMatchedAttempt(...)`（与强证据路径共用证据键与 rubric 版本/hash 留痕，仅多一个 `rubricMatched: true`） |
| `apps/api/src/study/large-question.service.ts` | `submitAttempt` 改走 `recordRubricMatchedAttempt`，不再用 `recordObservedPerformance` |
| `apps/web/src/api/endpoints/largeQuestion.ts` | 新增 `submitSubjectiveAttempt`（唯一的 POST） |
| `apps/web/src/components/ExamSession.tsx` | 自评分输入 `onBlur` 触发留痕；`rubricAttemptSentRef` 保证每题一次；失败 `catch` 后允许重试，**不阻塞交卷** |

**不变量与守卫**：该证据**永不**进入 patterns / diagnosis / score-loss / mastery。
`scripts/integration-large-question-chain.mjs` 的 canary 断言继续钉住这一点——其
`markPending` 文案已从"待 Owner 决策"改为"按 Owner 决定必须保持隔离"。

**断言更新**：`test/learning-loop-b1-rubric-visibility.test.js` 的「端点模块只读，不得发起任何写请求」改为「唯一的 POST 是显式命名的作答留痕，rubric 读取仍为纯 GET」——原断言是批次范围约束，已被 Owner 决定取代。

### 7.6 残留风险（如实登记）

1. **`GET /questions/:id/rubric` 对任何已认证学生开放**（`large-question.controller.ts:24-29`，`@Roles('student','teacher','admin')`）。B1-c 的「交卷前隐藏」是**前端门禁**：组件只在确认交卷对话框内、且该题已作答时挂载，并有测试钉死前端不发请求。但直接 HTTP 调用仍可在作答前取得 rubric。彻底闭合需给该端点加会话态门禁，属既有端点的行为变更，需 Owner 批准。
2. **`RubricCriterion.matchAny` 仍随响应下发到客户端**。它是离线评分器的机读匹配关键词，渲染即等于泄露答案。B1-c 已在 `api/endpoints/largeQuestion.ts` 的边界上逐字段挑选、丢弃该字段，UI 层拿不到；但数据仍经过网络。彻底闭合需后端按角色裁剪响应。
3. **状态机三个分支未接线**（见 7.3），因此 `PRESCRIPTION` / `NEAR_EXAM` / 计数型 `NO_BASELINE` 在生产中永不触发。这是显式的 `null`（未知），不是伪造的 0，但功能覆盖确实不完整。
4. **`fallbackReasons` 仍可能包含 `LOW_MASTERY`**（`priority.ts` 的 diagnostics-only 填充池）。按其文档注释它「never enters `reasons` and therefore never reaches a student」，故本轮未改；但消费它的影子工具会读到由中性先验派生的填充码。
5. **依据层面板在首页挂载即发起一次 `GET /coach/today-actions`**。原生 `<details>` 折叠时内容仍在 DOM，因此请求在首页加载时即发生（不是展开时）。首页原本已有约 16 个请求，新增 1 个；若需改为展开时才取数，需引入 JS 状态，与「零 JS 状态」的渐进披露模式冲突。

---

*设计文档生成：2026-12-17。第二部分为批准前的设计，第七部分为实施后的事实修正 —— 冲突时以第七部分与代码为准。*

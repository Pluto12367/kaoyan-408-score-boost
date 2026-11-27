# 408 智能提分系统全项目审计与优化方向发现（2026-10-18）

> 性质：只读审计。未修改源代码、配置、数据库、迁移、锁文件、依赖版本或既有文档；未执行会写库/部署/生产的流程。本文件为本次审计唯一新增文件。
>
> 2026-10-18 复核并入推荐/计划/复习分片证据：完成/反馈/曝光闭环、`retention=1`、FSRS 未接线、冷启动默认正确率等问题已在正文对应条目更新。
>
> 证据口径：`OBSERVED` = 直接读取当前代码/文件/配置；`DERIVED` = 由观测确定性推导；`PROXY` = 估计或模型输出；`UNVERIFIED/UNAVAILABLE` = 本轮无法从现有证据确认。凡引用账本或历史审计，均标注来源，不作为本轮一手证据。
>
> 基线：分支 `feature/v3-product-refactor`，HEAD `1cf04d34`。工作树存在他人/在途未提交文件，本轮未触碰。

---

## 1. 审计摘要

当前系统是一个**工程机制较完整、但尚未形成“已验证提分证据”的个性化题库产品原型**。

它已经真实具备：登录/权限、题库与导入、单题练习、会话考试、答题回执、Evidence/Mastery 账本、掌握度 EMA、推荐排序、计划/任务、错题复习、记忆卡、真题导入与内容审计、Score Anchor、AI 答疑/RAG/Agent 端点。但按“能否真实改善 408 学习效果”衡量，系统仍停在**能力可观测、效果不可证明**阶段。

总体判断：**核心学习闭环的“做题→记录→状态→推荐→任务→测评”多数箭头在代码层存在，但“掌握度→真实分数提升”这一最后一段没有已验证证据；主观题、冷启动、复习遗忘、内容正确性和实验对照是当前最严重的结构缺口。**

### 已证实事实

- `AppModule` 真实注册 `StudyModule`、`ScoreCenterModule`、`RagModule`、`AgentModule`、`EffectivenessModule` 等模块：`apps/api/src/app.module.ts:16-29`。
- 单题提交有 `AnswerReceipt` 幂等回执：`apps/api/src/study/study.service.ts:3253-3318`；`AnswerReceipt` 有 `@@unique([userId, idempotencyKey])`：`prisma/schema.prisma:222`。
- `UserKnowledgeMastery` 写路径集中在 `score-center/repository.ts`，带 `version` 乐观锁和最多 3 次冲突重试：`apps/api/src/score-center/repository.ts:141-188`。
- 掌握度是二元作答正确率的 EMA：`packages/shared/src/score-center/mastery.ts:19-45`；语义文档也明确它是 `PROXY`：`docs/development/score-mastery-evidence-semantics.md:73-87`。
- 推荐排序是六分量加权：`packages/shared/src/score-center/priority.ts:12-19`。
- 真实考试成绩入口 `ScoreOutcome` 存在：`prisma/schema.prisma:1242-1270`；但没有已验证校准/提分结算门禁：`docs/development/verification-gates.md:225-228`。
- 内容审计脚本 `scripts/audit-real-exam-content.mjs` 只对结构、定价、分值和 mapping 做 READY 判定，不判定答案/解析/知识点映射正确性：`scripts/audit-real-exam-content.mjs:37-47`。
- 前端/AI/Agent 均真实消费后端，而非仅占位：`apps/web/src/api/endpoints/`、`apps/api/src/agent/agent.controller.ts:20-174`、`apps/api/src/rag/rag.controller.ts:24-81`。

### 尚未验证/无法从本轮判断

- 数据库中实际题量、真题 READY 年份、mastery 样本、推荐曝光、任务完成率、AI 调用成本、效果对照样本；本轮不连 DB、不跑写库类审计。
- 现有 `npm test` 是否全绿、构建是否通过；本轮未运行会写盘或可能改状态的命令。
- 生产实际学生行为与成绩变化；无真实学生数据。

---

## 2. 模块与调用链地图

### 2.1 答题主链

`POST /practice-records` / 会话提交 → `StudyService.createPracticeRecord` / `LearningSessionRepository.commitSubmission` → `PracticeRecord` 落库 → `ScoreCenterService.applyAttempts` → 解析题目知识点标签 → `UserKnowledgeMastery` EMA 更新 + `UserMasterySnapshot` → 错题 `WrongQuestionReview` → 推荐/计划消费。

关键证据：

- `apps/api/src/study/study.service.ts:3204-3213` 入口；`3253-3318` 单题幂等事务。
- `apps/api/src/study/learning-session.repository.ts:94-116` 会话提交事务；`study.service.ts:4744-4753` 在事务内调用 `applyAttempts`。
- `apps/api/src/score-center/service.ts:126-170` 掌握度更新；`repository.ts:141-249` 乐观锁与快照。
- `apps/api/src/study/study.service.ts:3289-3292` 错题创建复习排程。

### 2.2 推荐与计划链

学生状态 + 内容证据 → `runRecommendation` → `StudyPlan/StudyTask` → 今日任务 → 作答/复习 → 任务进度 → 下一次推荐。

关键证据：

- `apps/api/src/study/recommendation.service.ts:28-34` 说明职责边界。
- `packages/shared/src/score-center/recommendation.ts:62-216` 纯函数推荐。
- `packages/shared/src/score-center/priority.ts:38-104` 排序。
- `apps/api/src/study/study.service.ts:1391-1448` 练习自动累计任务进度，但注释明确按“今天的任务 + 知识点 + 状态”归因，未使用精确 taskId。
- `packages/shared/src/score-center/today-actions.ts:75-155` 今日动作只读投影。

### 2.3 测评与报告链

练习/会话 → `AssessmentHistoryItem` / `Paper` / `ScoreAnchor` → 报告/趋势。

关键证据：

- `prisma/schema.prisma:847-881` 正式表。
- `apps/api/src/score-anchor/score-anchor.controller.ts:38-183` Score Prediction/Assessment/Outcome/Correction。
- 暂无已验证的 prediction→outcome 校准链路。

### 2.4 AI/RAG/Agent

`AiTutorService` / `ContextualCoach` / `LearningRagService` / `AgentController` 真实注册并调用模型或检索；工具写入只经过既有 canonical plan writer。

关键证据：

- `apps/api/src/study/ai-tutor.service.ts:59-227` 模型调用、JSON 解析、日志/降级。
- `apps/api/src/agent/agent-tools.ts:67-120` 工具白名单；`createStudyTask` 是唯一写工具并走推荐引擎。
- `apps/api/src/rag/rag.controller.ts:24-81` 两个 RAG 搜索端点。
- `apps/api/src/agent/agent.controller.ts:30-174` 六个 Agent 端点。

---

## 3. 核心闭环断点表

| 箭头 | 预期 | 实际 | 证据 | 影响 |
|---|---|---|---|---|
| 练习/复习/测评 → 答题记录 | 每次客观事件可追溯 | 基本实现；单题有 AnswerReceipt，会话用 revision+completed=false 防重复提交 | `study.service.ts:3253-3318`；`learning-session.repository.ts:94-116` | 低风险，但缺少全链路事件唯一键统一审计 |
| 答题记录 → 评分 | 客观精确、主观权威 | 客观题精确匹配；主观题自评/AI 辅助自评阈值判定 | `study.service.ts:3483-3485` | 主观题正确性不可信 |
| 评分 → 学生状态更新 | 一次作答一次更新 | 实现；乐观锁存在，但事务级 P2034 重试被注释为延后 | `repository.ts:141-220` | 高并发仍有未知失败面 |
| 学生状态 → 掌握度估计 | 有校准、可解释、可预测 | EMA 二元正确率，无校准样本；`confidence` 只由样本量定义 | `mastery.ts:19-45`；`score-mastery-evidence-semantics.md:73-87` | 掌握度不能证明能预测下一题 |
| 掌握度 → 推荐决策 | 理由与学生证据一致 | 排序存在；冷启动和遗忘信号有缺陷 | `priority.ts:53-64` | 无证据节点可能被排高/排错 |
| 推荐决策 → 计划/任务 | 可执行、有约束 | 计划任务存在；时间预算与题目形态未强约束 | `recommendation.ts:62-216`；`study.service.ts:1391-1448` | 计划可能与真实时间不匹配 |
| 任务执行 → 推荐反馈 | 用完成结果调整 | 任务进度/反馈存在，但推荐效果无对照实验 | `study.service.ts:1391-1448`；`today-actions.ts:75-155` | 无法证明推荐比基线好 |
| 后续独立测评 → 结果反馈 | 独立验证能力变化 | `ScoreOutcome` 入口存在，校准样本为零/未验证 | `verification-gates.md:225-228` | 最后一段闭环缺失 |

---

## 4. 当前最严重的 10 个问题

### P-01 提分证明门禁缺失

- 描述：系统没有任何可运行的“真实成绩校准 + Verified Score Gain”结算；`AGENTS.md` 也明确该指标未实现。
- 类别：学习结果验证
- 严重程度：P0
- 证据位置：`docs/development/verification-gates.md:225-228`；`prisma/schema.prisma:1242-1270`（ScoreOutcome 表存在）；`apps/api/src/score-anchor/score-anchor.controller.ts:66-88`（写入入口存在）。
- 当前行为：有 ScorePrediction/ScoreOutcome 表与端点，但无样本、无校准、无结算门禁；任何“提分”数字都不应声称已验证。
- 预期行为：预注册的 `PRIMARY` 校准样本达到门槛后，输出预测-实考校准、AUC/Brier、延迟复测和单位时间增益。
- 对提分效果的影响机制：没有结果验证，任何推荐/计划/掌握度优化都可能只是在优化代理指标。
- 置信度：OBSERVED（代码/文档直接确认）
- 修复或验证方案：先建立实验协议、样本收集、校准计算与验收门槛，不改变生产排序语义。
- 预计工作量：M（跨 ScoreAnchor、效果分析、前端报告；不涉及 schema 破坏）
- 验收标准：在有真实/可控样本后可重复输出 calibration MAE、AUC、Brier 和收益区间。
- 前置依赖：真实学生成绩或受控测评数据；Owner 批准效果口径。

### P-02 掌握度是未校准的 PROXY

- 描述：`UserKnowledgeMastery.mastery` 是对二元正确率的 EMA，不是能力测量，也未证明能预测下一题。
- 类别：学生状态/知识掌握度
- 严重程度：P0
- 证据位置：`packages/shared/src/score-center/mastery.ts:19-45`；`apps/api/src/score-center/repository.ts:34-42`；`docs/development/score-mastery-evidence-semantics.md:73-87`。
- 当前行为：更新只依赖 `isCorrect + difficulty + role`；`confidence` 只是 `1-exp(-attempts/12)`；无独立前测/后测或下一题正确率验证。
- 预期行为：掌握度作为 PROXY 明确标号，并定期用独立题目/测评计算校准指标。
- 对提分效果的影响机制：推荐和计划都消费掌握度；掌握度不准会把时间引向错误节点。
- 置信度：OBSERVED
- 修复或验证方案：新增只读校准投影，不新建第二套 SoT；预注册 AUC/Brier/分层校准。
- 预计工作量：M
- 验收标准：无掌握度样本时输出 `insufficient_data`；有样本时报告 AUC/Brier 与按知识点/难度/时间切分的校准。
- 前置依赖：独立测评数据或真实成绩；不允许把代理指标冒充观测结果。

### P-03 冷启动“未知”被折算成“薄弱”

- 描述：无作答节点使用中性 `0.5/0.55` 先验，优先级和薄弱判定可能把它当成正向薄弱信号；推荐还使用默认正确率 `55` 作为已知值。
- 类别：状态语义
- 严重程度：P1
- 证据位置：`apps/api/src/score-center/repository.ts:34-42`；`packages/shared/src/score-center/priority.ts:53-64`、`:127-128`；`apps/api/src/study/recommendation.service.ts:198`、`:257-260`；`recommendation.ts:190-194`（默认正确率影响 QUESTION_SET 配额）。
- 当前行为：未练习节点的 `mastery=0.5`、`recentAccuracy=0.55`；无 retention 时 `forgetting=0.5`，可触发 `LOW_MASTERY/LOW_ACCURACY`；零作答时 `overallAccuracyRate` 被硬编码为 `55` 并参与题组配额。现有诚实性测试只覆盖 `attempts=4`，未钉死 `attempts=0`：`test/recommendation-honesty.test.js:46-114`。
- 预期行为：无证据必须输出 `null/insufficient_data`，不能把“未知”变成“弱”，不能用默认正确率驱动题组数量。
- 对提分效果的影响机制：冷启动推荐可能集中在从未学过的节点，而不是真正需要补救的节点。
- 置信度：OBSERVED
- 修复或验证方案：在推荐/薄弱投影中增加证据门禁；只在尝试数、近期正确率满足阈值时产生能力类理由；默认正确率改 `null`。
- 预计工作量：S-M
- 验收标准：零作答节点不产生 `LOW_MASTERY/LOW_ACCURACY` 理由；`attempts=0` 文案测试新增；默认正确率不在题组配额中冒充观测。
- 前置依赖：无 schema 变更。

### P-04 主观题自评/AI 自评被当作客观正确性写入能力

- 描述：主观题 `correct = selfScore/maxScore >= 0.6`；`gradingMode=ai_assisted_self` 也沿用同一阈值，随后以 `correct` 布尔值进入掌握度 EMA。
- 类别：评分/掌握度
- 严重程度：P1
- 证据位置：`apps/api/src/study/study.service.ts:3483-3485`；`apps/api/src/score-center/service.ts:134-166`；`AttemptFact` 只有 `correct`，`apps/api/src/score-center/repository.ts:6-11`。
- 当前行为：学生或 AI 自评的 60% 阈值即成为掌握度证据；`selfScore/usedHint/confidence/gradingMode` 不进入能力更新。
- 预期行为：自评只能作为弱证据/展示，不能作为强证据；客观评分或教师/rubric 评分才能更新能力。
- 对提分效果的影响机制：学生高估自评会造成掌握度虚高，后续推荐和复习排程失真。
- 置信度：OBSERVED
- 修复或验证方案：把自评与客观评分分桶；能力更新仅消费 objective/rubric/teacher-graded 强证据；自评只做学习反思。
- 预计工作量：M
- 验收标准：自评模式不影响 mastery；回归测试覆盖 `self_assessed/ai_assisted_self`。
- 前置依赖：Owner 批准 Score/Mastery/Evidence 语义变更（RULE-14）。

### P-05 遗忘与复习调度没有个体证据

- 描述：复习路径固定/近似固定，`retention=1` 被硬编码；FSRS 未被 API 消费；复习排程主要只由错题触发。
- 类别：复习/遗忘
- 严重程度：P1
- 证据位置：
  - `retention=1` 硬编码：`apps/api/src/score-center/service.ts:195`，且 `estimateRetention` 虽被 import 但未在本方法使用：`service.ts:17`。
  - 仅错题创建/推进 schedule：`apps/api/src/study/study.service.ts:3289-3292, 3369-3372, 4780`。
  - FSRS 只在 shared 与 tests，API 生产代码无 import：`packages/shared/src/score-center/fsrs-scheduler.ts:1-21`；`apps/api/src/study/forgetting-risk.service.ts:10-12` 注释明确生产接线为 Owner Gate。
  - 推荐引擎读取缓存 `retention`：`apps/api/src/study/recommendation.service.ts:202`；`packages/shared/src/score-center/recommendation.ts:30-32`，因此复习后 retention 恒 1 会导致遗忘度长期被压到 0。
- 当前行为：做对的题可能不进入主动复习；未复习节点 retention=null 被映射为 0.5，已复习节点 retention 被固定为 1；训练处方侧为绕过该问题改为实时重算，说明生产缓存字段已失真：`apps/api/src/study/training-prescription.service.ts:90-108`。
- 预期行为：复习调度应基于可追踪的复习观测/遗忘风险，并区分“未知”“未到期”“到期”；缓存与生产计算使用同一来源。
- 对提分效果的影响机制：遗忘不是主要驱动，考前容易丢分；固定/错误保留率也会影响推荐权重。
- 置信度：OBSERVED（代码 grep/读码）；效果量未验证
- 修复或验证方案：先用只读影子计算错排率和保留率，再决定是否接线 FSRS/生产调度；修复 retention 写实前不扩展 REVIEW_DUE 权重。
- 预计工作量：M（涉及生产行为变更需 Owner Gate）
- 验收标准：影子报告输出按难度/节点/复习间隔的保留率，不改变当前调度即可上线。
- 前置依赖：Owner 批准复习调度语义变更；现有 ReviewAttempt/记忆卡数据可提供只读观测。

### P-06 时间与效率只采集不结算

- 描述：`timeSpentSec/totalActiveMs/minutesSpent` 被采集，但效率类指标（gain/hour 等）没有实际消费。
- 类别：学习效率/效果
- 严重程度：P1
- 证据位置：`apps/api/src/study/study.service.ts:1391-1448`（时间进任务）；`docs/audit/efficiency-2026-09-18/README.md:16-20`（历史审计确认效率分子存在、分母未结算）；本轮未重跑。
- 当前行为：系统可以说“练了多少分钟”，但不能说“单位时间提升多少”。
- 预期行为：在合法时间通道内计算效率投影，并明确区分 OBSERVED/DERIVED/PROXY。
- 对提分效果的影响机制：无法评估推荐/计划是否真正省时提分。
- 置信度：INFERRED（结合历史审计与当前代码结构；需运行只读 DB 查询确认所有时间字段覆盖）
- 修复或验证方案：先做纯只读效率投影，先不改变任何行为。
- 预计工作量：S-M
- 验收标准：报告页能输出按时间通道分桶的增益/小时，样本不足时返回 `insufficient_data`。
- 前置依赖：时间字段/会话/任务归属关系需先验证。

### P-07 大题训练闭环断裂

- 描述：rubric、maxScore、AI 辅助自评等机制存在，但大题“内容→权威评分→采分点诊断→训练反馈”未形成已验证闭环。
- 类别：408 内容与评分
- 严重程度：P1
- 证据位置：`prisma/schema.prisma:431-449`（rubric/maxScore/optionAnalyses/examNo）；`scripts/audit-large-question-content.mjs:26-90`（readyForTraining 定义）；`apps/api/src/study/study.service.ts:3474-3485`（主观题自评）。
- 当前行为：审计脚本只确认“有题、有 maxScore、有 rubric”；`READY` 不验证答案/采分点正确性；自评路径可影响正确性。
- 预期行为：算法设计、存储计算、PV、路由四类大题有可评分、可归因、可回流的训练链。
- 对提分效果的影响机制：408 大题约占 70 分，若只靠学生自评，系统无法帮助真实提分。
- 置信度：INFERRED（DB 实际 ready 数量未查；机制存在）
- 修复或验证方案：只读审计工具输出四类大题可训练量；再实施人工/AI 辅助评分与采分点诊断，AI 输出仅作候选。
- 预计工作量：L
- 验收标准：每类大题至少 N 道带 rubric、maxScore、知识点映射、评分回流的题；评分结果可追溯。
- 前置依赖：教研/内容生产；Owner 批准主观题评分语义。

### P-08 推荐/计划缺少对照实验，且反馈、曝光、完成状态未形成闭环

- 描述：推荐引擎已上线，但没有与固定计划、随机/薄弱基线、候选策略做随机或分层对照；同时完成反馈只写不消费，曝光主要靠客户端自报。
- 类别：推荐/计划验证
- 严重程度：P1
- 证据位置：
  - 排序权重：`packages/shared/src/score-center/priority.ts:12-19`；候选选择：`plan.ts:89-143`；推荐入口：`recommendation.service.ts:134-238`。
  - `completeAction` 不校验 outcome、不写证据：`apps/api/src/study/recommendation-action.service.ts:27`；`study.controller.ts:95-100`。
  - 反馈写入 `USER_ACTION_FEEDBACK`，全 API 唯一读取方是只读 `PracticePatternService`：`apps/api/src/study/practice-pattern.service.ts:107-112`，未发现推荐/计划/排程消费。
  - 曝光是客户端 `POST /events` 自报，无来源证明/签名：`apps/api/src/study/study.controller.ts:561-572`、`user-event.repository.ts:22-35`。
  - 「今天做什么」面板不产生曝光且动作无 action/task id：`apps/web/src/features/student/home/components/TodayActionsPanel.tsx:55-65`；`packages/shared/src/score-center/today-actions.ts:75-155`。
  - 练习组题 fallback 可混入无关知识点但 reason 不变：`apps/api/src/study/study.service.ts:2945-2966`。
- 当前行为：推荐能输出排序与理由，但不能证明优于基线；推荐反馈不改变下一次排序；计划/任务/action 完成状态存在不一致；曝光链路不完整。
- 预期行为：完成、反馈、曝光都可追踪并用于对照实验；推荐理由与实际题单一致。
- 对提分效果的影响机制：若推荐只是“看起来个性化”，可能浪费学生时间；反馈不闭合意味着系统无法从任务结果学习。
- 置信度：OBSERVED（代码直接确认）；效果 UNAVAILABLE
- 修复或验证方案：先建立只读实验记录、用户分组、预注册指标；再把完成/反馈/曝光统一到同一状态与证据链，最后再做对照实验。
- 预计工作量：M-L
- 验收标准：实验能输出完成率、重复推荐率、理由一致性、相对基线学习收益与时间成本；反馈被推荐/计划消费有回归测试。
- 前置依赖：真实用户/测评数据；生产行为变更需 Owner Gate。

### P-09 内容正确性与知识点映射未形成可验证证据

- 描述：导入/审计脚本验证结构、指纹、定价、mapping 分数，但答案、解析、陷阱、rubric 和知识点映射正确性没有自动化人工验证证据。
- 类别：内容质量
- 严重程度：P1
- 证据位置：`scripts/audit-real-exam-content.mjs:37-47, 107-135`；`prisma/schema.prisma:413-465`；`Question.knowledgePoints` 仍保留旧口径，`knowledgePointId` 主归因仍取首点：`apps/api/src/study/study.service.ts:3500`。
- 当前行为：README/账本可声称“READY”，但 READY 不等于答案正确、解析正确、映射教研确认。
- 预期行为：每道题具备可审计来源、标准答案、解析、评分规则、教研/审核者、质量状态；多知识点题不因首点归因而丢失。
- 对提分效果的影响机制：如果题错、解析错或归因错，学生会在错误节点上练习。
- 置信度：OBSERVED（脚本逻辑）；内容正确性 UNVERIFIED
- 修复或验证方案：抽检/人工审核/差异测试；把审计输出扩展到“答案与解析正确性样本”和“多知识点映射正确率”。
- 预计工作量：M-L
- 验收标准：每道真题/自编题都有可追溯审核状态；抽样可重复且错误率有门槛。
- 前置依赖：内容审核人/教研资源；不自动升级 generated→verified。

### P-10 工程验证与可观测性不足

- 描述：活跃分支 CI 不在当前分支触发；测试/构建/DB 一致性本轮未运行；生产效果遥测缺失；StudyService 仍是超大型单文件。
- 类别：工程质量
- 严重程度：P2
- 证据位置：`.github/workflows/deploy-pages.yml:3-6`（仅 `codex/deployment-ready`）；`docs/audit/full-audit-2026-09-21.md:232-247`（历史测试/CI 问题）；`apps/api/src/study/study.service.ts` 单文件 5664 行（本轮 OBSERVED）。
- 当前行为：能通过现有契约测试时不代表业务正确；CI 在活跃分支上可能不运行；生产学习效果指标缺失。
- 预期行为：活跃分支有 CI；核心闭环有真实 PostgreSQL+HTTP E2E；效果指标有遥测与样本门槛。
- 对提分效果的影响机制：工程问题不直接提分，但会阻止可靠迭代和验证。
- 置信度：OBSERVED（CI 配置/文件规模）；测试状态 UNVERIFIED（本轮未运行）
- 修复或验证方案：把 CI 触发收敛到当前开发分支；补核心闭环拒绝路径 E2E；建立只读效果遥测。
- 预计工作量：M
- 验收标准：PR/push 在当前分支自动跑测试/构建；核心闭环至少覆盖幂等/越权/重复提交拒绝路径。
- 前置依赖：Owner 批准 CI/生产边界调整。

---

## 5. 哪些问题直接限制提分效果

直接限制提分效果的问题：

1. P-01 没有真实成绩结算，因此无法知道任何改动是否提分。
2. P-02/P-04 掌握度来自未校准的二元正确率并混入自评，推荐和复习会失真。
3. P-05 遗忘不是主动调度，学生“会了但忘了”无法被系统处理。
4. P-07 大题评分/训练闭环断裂，70 分大题无法被系统有效改善。
5. P-08 推荐没有对照，不能证明个性化推荐优于固定/随机/简单基线。
6. P-09 内容与映射正确性未证明，错题可能把学生引向错误知识缺口。

间接但重要的：

- P-03 冷启动把未知当薄弱，可能一开始就把计划引偏。
- P-06 没有效率结算，无法判断时间投入回报。
- P-10 工程验证不足，会放大以上所有风险。

---

## 6. 下一阶段最值得做的 3 项优化

### 6.1 建立“真实效果”验证闭环

为什么：这是当前唯一能让“提分系统”真正成立的工作。`ScoreOutcome`、ScorePrediction、效果表已存在，缺的是配对样本、校准计算和预注册门禁。

工作内容：

- 定义独立前测/后测、延迟复测、未见题目迁移、真实成绩导入流程。
- 实现只读校准投影：AUC、Brier、MAE、按知识点/难度/时间分层。
- 接入 `ScoreOutcome` 验证路径，样本不足一律输出 `insufficient_data`。
- 不做强化学习、不做复杂知识追踪、不改生产推荐语义。

验收：

- 能重复输出：预测层指标、推荐层指标、学习结果层指标。
- 在样本为零时仍诚实输出 `insufficient_data`。

### 6.2 修正掌握度与评分证据语义

为什么：这是推荐、计划、错题归因、复习调度共同的上游；P-02/P-03/P-04/P-05 都从这里发生。

工作内容：

- 把客观题、rubric/教师评分、自评/AI 自评分桶；只有强证据可影响 mastery。
- 冷启动无证据节点不产生“薄弱/忘记”理由。
- 将 `retention`、遗忘风险从硬编码/未知默认改为可观测影子信号；先只读影子，再决定生产接线。
- 为主观题增加可追溯评分链，AI 输出只能作为候选，不能自动 verified。

验收：

- 自评不改变 mastery；零作答节点不产生能力类推荐理由；复习影子输出保留率。
- 所有语义变更先过 Design Gate 和 Owner Gate。

### 6.3 内容质量与 408 大题训练链补实

为什么：系统内容数量已经很大，但正确性、分值、rubric、多知识点归因还没有形成可证明闭环；没有内容，掌握度和推荐都会失真。

工作内容：

- 只读审计当前真题/自编题/大题的答案、解析、rubric、maxScore、mapping 状态。
- 建立可重复抽检与教研审核状态，禁止 generated→verified 自动升级。
- 优先补齐四类大题的题面、答案、rubric、maxScore、知识点映射；接已有评分证据链。
- 修正多知识点题目的归因投影，不以 `knowledgePointId=first` 作为唯一事实。

验收：

- 内容审计能回答“哪道题答案/解析/映射未经确认”，而不是只回答“有多少题”。
- 四类大题至少能走通：作答→评分候选→人工确认→证据→掌握度→推荐。

---

## 7. 现有模块应保留、简化、重做或暂停扩展

### 保留

- `AnswerReceipt` 幂等层、`UserMasterySnapshot`、`ScorePrediction/Assessment/Outcome/Correction` 账本。
- 只读投影类：今日动作、复习影子、失分投影、效率投影。
- 内容导入/指纹/审核队列/真题审计脚本。
- 推荐纯函数、计划生成 canonical writer、复习/记忆卡既有持久化。
- 前端 mock 门禁与生产禁 mock 边界。

### 简化

- 合并经典 `KnowledgePoint` 口径与 `UserKnowledgeMastery` 口径；没有第二套 SoT。
- 收敛 AI/Agent/RAG 到真实效果路径；不必要的多轮调用、重复检索、装饰性输出暂停。
- 缩小 `StudyService` 的只读投影/查询服务边界，避免继续在单文件内加逻辑。
- 统一时间字段归因，不要重复存储互不可比的三个时间口径。

### 重做

- 主观题评分：把自评/AI 自评从“正确布尔值”改为“弱证据 + 展示”。
- 冷启动状态：把未知值从 `0.5/0.55` 改为 `null/insufficient_data`。
- 遗忘调度：先影子验证再决定是否改变生产调度。
- 内容正确性审计：从“结构 READY”扩展为“答案/解析/映射审核状态”。

### 暂停扩展

- 更多 AI 对话功能、更多 Agent 意图、更多记忆卡/冲刺样式、更多仪表盘。
- 新掌握度模型/深度知识追踪/强化学习/多 Agent 编排。
- 非 408 学科、教师端运营功能、商业模式功能。
- 在未证明当前推荐有效前，继续增加推荐参数/新排序权重。

---

## 8. 可重复实验与指标方案

### 8.1 基线

- 固定学习计划（内容按章节顺序）。
- 随机或简单薄弱点优先。
- 当前推荐引擎。
- 优化后的候选策略。

实验要求：

- 用户分组采用随机/分层；同知识点不可跨组复用题造成污染。
- 每轮只改一个候选变量。
- 预注册指标和验收门槛，禁止事后挑口径。

### 8.2 指标定义

预测层：

- 下一题正确率；AUC；Brier Score；按知识点、难度、时间切分校准。
- 数据来源：历史 PracticeRecord + 独立测评/题目。
- 计算方法：滚动时间窗，训练/验证隔离。
- 验收：无样本时 `insufficient_data`；有样本时报告校准曲线和分层误差。

推荐层：

- 任务完成率 = 完成 task / 暴露 task。
- 推荐理由一致性 = 任务理由与当前薄弱证据匹配比例。
- 重复推荐率 = 同一节点/题目连续推荐比例。
- 相对基线收益与时间成本 = 增益/分钟，必须与效果层配对。
- 数据来源：RecommendationAction、Exposure、StudyTask、TaskProgress、PracticeRecord。
- 验收：对照组间差异要有置信区间；样本不足不宣称显著性。

学习结果层：

- 独立前测/后测分数。
- 延迟复测表现（7/14/30 天）。
- 未见同类题目上的迁移正确率。
- 单位学习时间的分数增益。
- 数据来源：真实成绩导入、独立测评会话、ScoreOutcome。
- 验收：必须使用独立数据，不能使用训练用题或同一题型原题。

工程层：

- E2E 流程成功率。
- 幂等/重复提交拒绝路径。
- 错误率、延迟、模型调用成本。
- 人工干预与失败恢复情况。
- 数据来源：OperationLog、AnswerReceipt、AiTutorLog、AI metrics、HTTP 测试。

### 8.3 重要提醒

- 预测准确率、任务完成率、满意度和真实提分是不同指标，不能互相替代。
- 合成数据只能验证逻辑一致性，不能证明真实提分。
- 没有真实配对样本时，任何“提分”结论都只能是 `PROXY` 或 `UNVERIFIED`。

---

## 9. 优化候选排序

| 排序 | 候选 | 收益 | 证据强度 | 成本 | 风险 | 前置 |
|---|---|---|---|---|---|---|
| 1 | 效果验证闭环 | 高（唯一可证明提分） | 中-高 | M | 低 | 真实成绩/独立测评 |
| 2 | 掌握度/评分证据语义修正 | 高（所有推荐上游） | 高 | M | 中 | Owner Gate |
| 3 | 内容与四类大题训练链 | 高（70 分大题） | 中 | L | 中 | 教研/人工审核 |
| 4 | 遗忘/复习影子与调度 | 中-高 | 中 | M | 中 | Owner Gate |
| 5 | 推荐对照实验 | 中-高 | 中 | M | 中 | 分组/遥测 |
| 6 | 效率投影 | 中 | 高 | S-M | 低 | 时间字段验证 |
| 7 | CI/当前分支验证 | 中 | 高 | S-M | 低 | Owner 批准 CI |

---

## 10. 审计覆盖说明

已覆盖：

- 根目录 `AGENTS.md`、`CLAUDE.md`、`package.json`、`docs/current-sprint.md`、`docs/PROJECT_CONTEXT.md`、`docs/ARCHITECTURE.md`、开发协议、验证门禁、Score/Mastery/Evidence 语义。
- `prisma/schema.prisma` 全部模型与关键字段。
- `apps/api/src/app.module.ts`、`study.module.ts`、`study.service.ts`、`score-center`、`answer-receipt.repository.ts`、`learning-session.repository.ts`、`recommendation.service.ts`、`ai-tutor.service.ts`、`deepseek-client.ts`、`agent.controller.ts`、`agent-tools.ts`、`rag.controller.ts`、`score-anchor.controller.ts`。
- `packages/shared/src/score-center` 核心纯函数。
- `scripts/audit-real-exam-content.mjs`、`audit-large-question-content.mjs`、内容 CSV 文件头与行数。
- `docs/audit/` 历史审计工件作为交叉参考。

未覆盖/未验证：

- 未连接 PostgreSQL，未运行任何 DB 查询、迁移、导入、构建、测试、部署或真实 HTTP 流程。
- 未读取真实密钥/生产 `.env`。
- 数据库内题量、mastery 样本、任务完成率、AI 成本、预测/实考配对样本为 `UNAVAILABLE`。
- 生产学生行为、真实成绩变化、用户满意度为 `UNAVAILABLE`。
- 子代理并行分片在本运行环境多次中断，最终报告以本文件内直接复核证据为准，不把中断分片作为证据来源。

## 11. 门禁状态

| 门禁 | 状态 | 说明 |
|---|---|---|
| V0 仓库完整性 | PASS | 已记录分支/HEAD/脏路径，不触碰他人文件 |
| V1 构建/类型 | SKIPPED | 只读审计；未运行会写盘构建 |
| V2 单元测试 | SKIPPED | 只读审计；未运行 `npm test` |
| V3 集成 | SKIPPED | 未运行 |
| V4 真实 DB/HTTP E2E | SKIPPED | 未运行 |
| V5 回归 | SKIPPED | 未运行 |
| V6 Git | PASS | 无 Git 写操作 |
| V7 发布就绪 | UNVERIFIED | 本报告不做发布判定 |
| V8 部署 | SKIPPED | 不适用 |
| V9 提分验证 | UNVERIFIED | 明确未实现；无样本可验证 |

> 本阶段到此停止。不修改业务实现，不进入修复阶段；等待 Owner 审核后另行制定实施任务。

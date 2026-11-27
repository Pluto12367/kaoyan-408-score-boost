# V13 Score Improvement Gap Analysis（提分能力差距分析）

> **性质**：Read-only Gap Analysis（2026-09-18，只读审计产物）。未修改任何业务代码 / schema / 迁移 / 配置 / 前端 / API / feature flag；零 Git 写操作。唯一新增文件 = 本文件。
> **证据约定**：`file:line` 为本轮一手读取/grep 实测；标注"账本"者引自 `docs/current-sprint.md` 权威账本（未在本轮复现）；无法确认处一律标 `UNVERIFIED`。
> **与既有 V13 工件的关系**：本文件不取代 `docs/audit/v13-baseline-report.md`（0.5579 / 闭环 FAIL，2026-09-14）、`docs/audit/v13-evidence.json`、`docs/audit/v13-p0-closed-loop-roadmap.md`（**提案，非实施授权**）。本文件在其基线上做"逐箭头调用链验证 + 缺口归因"，结论与其一致处注明，冲突处（无）以代码证据说明。
> **评级词汇**：仅使用 IMPLEMENTED / PARTIAL / SHADOW / MISSING / UNVERIFIED / BROKEN（任务书约定，无主观评级）。

---

## 1. Executive Summary

**系统现状**：一台证据基础设施完备、处方层残缺的"学习状态机器"。测量仪器（作答事实、EMA 掌握度、考频、失分投影、效果对照）大多已在位且语义诚实；但从"知道学生哪里弱"到"给学生一张可执行的、针对失分原因的训练处方，再证明分数因此改变"之间，存在四类结构性缺口：

1. **分数形成模型缺层**（Capability Map 的输入端）：题型/分值维度在数据层不存在（`QuestionType` 仅 3 值，`prisma/schema.prisma:41-45`；`Question.maxScore` 全库未定价，账本：标注=0）→ Score Loss 只能诚实输出 coverage=0（`packages/shared/src/score-anchor/score-loss.ts:21` IL-9）。**系统目前不知道学生"丢了哪一类分"，只知道"错了哪道题"。**
2. **诊断停在节点级**（Capability Map 的中间层）：掌握度/优先级引擎以 (userId, knowledgeNodeId) 为最小粒度（`prisma/schema.prisma:1036`），错误模式、题型、能力类型都不进诊断（对应基线 G4=D、G9=C）。
3. **处方是"排序"不是"阶梯"**（输出端）：引擎输出节点级"练 N 题 / M 分钟 + 理由"（`packages/shared/src/score-center/priority.ts:38-104`），不生成"基础题→同型变式→24h 复习→3 天再测"式训练序列（T2=C、R5=C、R10=D）。
4. **提分证明断在最后一公里**：Learning→Ability 链路已实现（effectiveness/outcome-tracking 有预注册门禁），Ability→Exam 链路结构性缺失——真实成绩验证入口存在（ScoreOutcome，`prisma/schema.prisma:1143`）但 PRIMARY 校准样本=0，Verified Score Gain / 30d **未实现**（AGENTS.md RULE-11，账本 🔒）。

**大题（70 分）专项结论**：机制层 PARTIAL（rubric v1 + 离线关键词评分 + 失分点归因已建成，`packages/shared/src/score-center/large-question-rubric.ts:37-77`），内容层与量化层 BROKEN/MISSING（rubric 存量 UNVERIFIED、maxScore 定价=0、关键词匹配非语义判定且明确要求人工确认、评分不回流掌握度、不进推荐）。

**距离判定**：按 408 卷面（客观 80 + 主观 70），系统对"80 分客观题"具备**真实但粗粒度**的训练闭环；对"70 分大题"只有**评分仪器**，没有**训练闭环**；对"证明提分"有**仪器**，没有**样本**。与既有 V13 基线结论（闭环 FAIL，10 项 P0 < B）一致。

---

## 2. Current Score Improvement Loop（逐箭头验证）

闭环假设：`Student → Practice → Answer → Score/Mastery → Diagnosis → Recommendation → StudyTask → Review/Practice → Assessment → Score Change`

| # | 箭头 | 状态 | 入口（file:line） | 输入→输出 | 持久化 | 被下游消费 | 断链/UI 假象 | 影响 408 分数的解释 |
|---|---|---|---|---|---|---|---|---|
| 1 | Student→Practice | IMPLEMENTED | `GET /practice-sets/recommended`（study.controller.ts:295）→`study.service.ts:2739`；DB 模式走 RecommendationService→Student State SoT（:2741-2752） | 学生状态→题组（可带 exam_aligned 投影） | 会话落 LearningSession | 是（作答） | 无 | 练的内容由薄弱度+考频排序，非随机 |
| 2 | Practice→Answer | IMPLEMENTED | `POST /sessions/practice/:id/submit`（study.controller.ts:479）；单题 `POST /practice-records`（:393） | 答案+用时+confidence+usedHint | PracticeRecord + 幂等回执（study.service.ts:3175-3241） | 是 | 无 | 作答事实是后续一切度量的地基 |
| 3 | Answer→Score/Mastery | IMPLEMENTED | `createPracticeRecord:3126`→事务内 `applyAttempts`（:3152-3156）；`applySingleAttempt`（score-center/service.ts:134-170） | 对错+难度+PRIMARY/SECONDARY → EMA mastery+日快照 | UserKnowledgeMastery.version OCC + UserMasterySnapshot | 是（推荐引擎读 :199-213） | 无 | 掌握度是唯一能力状态 SoT |
| 4 | Mastery→Diagnosis | PARTIAL | `computeWeaknessReport`（learning.ts:206，用 study.service.ts:644）；节点级 `deriveNodeWeakPoints`（nodeMastery.ts:173，用 :659）；校准影子 `mastery-calibration.ts:14`（阈值 ±0.15） | mastery/recentAccuracy/wrongCount→薄弱点清单 | UserMasterySnapshot（趋势） | 是（推荐输入） | **断链：错误模式/题型/能力类型不进诊断**（G4=D、G9=C） | 只回答"哪个考点弱"，不回答"为什么弱、哪类题丢分" |
| 5 | Diagnosis→Recommendation | IMPLEMENTED | `runRecommendation`（recommendation.service.ts:199-246）；`calculatePriority`（priority.ts:38-104） | mastery/recentAccuracy/wrongCount/retention/考频/先修/剩余天数→排序+理由 | StudyTask.reasonCodes/scoreBreakdown（schema:711-712） | 是 | **弱化：retention 为 null 时 forgetting 恒 0.5**（priority.ts:63）——未复习过的节点大多落此常量 | 排序确实由学生证据驱动（非 weakest-topic 单因子） |
| 6 | Recommendation→StudyTask | IMPLEMENTED | RecommendationAction 脊柱（schema:225-251，creationKey 恰好一次 :248）；任务持久化（schema:704-735） | 引擎 items→任务（题量/分钟/理由） | StudyPlan/StudyTask | 是（today/plan :514） | 无 | 任务可执行、可归因 |
| 7 | StudyTask→Review/Practice | IMPLEMENTED | `POST /learning-sessions/from-action`（study.controller.ts:105）；进度回写（study.service.ts:3164、:4674-4676） | 任务→会话→作答 | StudyTaskProgress | 是 | 无 | 完成≠能力证据（V11-M2 修复后任务证据单独投影 coach/task-evidence） |
| 8 | Review→（回流） | IMPLEMENTED（权威链在位） | 复习提交（:2406 saveReview）→ **证据回执前置的** `applyFromReviewObservation`（:2416-2418）→ `applyReviewObservation`（score-center/service.ts:233）→ 恰好一次 `REVIEW_MASTERY_APPLIED` 事件（review-mastery-integration.service.ts:226-242） | 复习对错→mastery 迁移 | UserKnowledgeMastery + canonical eventKey | 是 | 无（语义链完整） | 复习成效改变能力状态→下一轮排序 |
| 9 | Practice/Review→Assessment | IMPLEMENTED | 阶段测评选题=薄弱优先（stage-assessment.selector.ts:37-41）；整卷 prepare（study.controller.ts:665） | 状态→测评→成绩 | AssessmentHistoryItem / Paper | 是（exam/report :629、diagnosis :638） | 无 | 测评提供纵向观测点 |
| 10 | Assessment→Score Change | PARTIAL | mastery-trend（score-center/routes.ts:36）；exam/score-history（study.controller.ts:658）；score150Estimate=客观正确率×80+主观自评（exam-diagnosis.ts:136-141，**PROXY**）；真实成绩仅经 ScoreOutcome 教师验证（schema:1157-1160） | — | ScoreLedger 四表 | 部分 | **断链：PRIMARY 校准样本=0**（RULE-11） | 能力变化可观测；**分数变化不可证明**（EFFECTIVENESS GAP，见 §10） |

**结论**：闭环 10 箭头中 8 个真实存在且互相消费，非 UI 假象；断点集中在 4→5 的"诊断维度缺失"与 10 的"考试结果回流为零"。

---

## 3. Score Formation Model（分数形成模型）

目标链：`科目 → 知识点 → 能力类型 → 题型 → 难度 → 错误模式 → 预计丢分 → 实际丢分`

| 层 | 状态 | 证据 | 缺口说明 |
|---|---|---|---|
| 科目 | IMPLEMENTED | `Subject` 4 科枚举（schema:28-33）；KnowledgeNode.subject | — |
| 知识点 | IMPLEMENTED | KnowledgeNode 树（schema:863-892，账本：1296 节点）；KnowledgePoint 16 粗粒度点桥接（KnowledgePointNodeMap schema:978-991） | — |
| **能力类型** | **MISSING** | 全库无 ability/skill 维度表；掌握度唯一粒度=(userId, knowledgeNodeId)（schema:1036） | "PV 计算 vs 概念辨析 vs 综合应用"无独立状态；路线图 B1"微技能"为提案 |
| **题型** | **MISSING（数据层）** | `QuestionType` 仅 SINGLE_CHOICE/COMPREHENSIVE/JUDGEMENT（schema:41-45）；无多选/子类型；掌握度、诊断、推荐、增益全部无题型维度（基线 G4=D、V3=D；前置=D2 题型细分，GATE 项） | 408 客观 40 单选×2 分已知（`STANDARD_OBJECTIVE_MAX=80`，exam-diagnosis.ts:19），但系统不按题型聚合任何指标 |
| 难度 | IMPLEMENTED | Question.difficulty（BASIC/MEDIUM/HARD，schema:35-39）+ 节点 difficulty（1-5） | 静态属性，非学生自适应（见 §7） |
| **错误模式** | PARTIAL | 单标签自动错因（`classifyMistake`，learning.ts:132-146，6 类）+ 自由文本自报（study.service.ts:2295）+ 推断拼接（:5347-5357） | 无跨题聚合器（G9=C）；无受控词表（见 §4） |
| 预计丢分 | PARTIAL | ScoreLossItem 投影：OBSERVED/PROXY 分列、未定价计数不清零（schema:1190-1228；score-loss.ts:18-21）；exam_aligned predictedGain=primaryScore5y×(1−mastery)×0.6（**PROXY**，账本 F1） | **coverage=0**：Question.maxScore 标注=0（账本 R0.2），量化层现为空壳 |
| 实际丢分 | PARTIAL | 逐题失分经 PRIMARY 节点归因、守恒拒绝而非裁剪（账本 S1-P1） | 同上，未定价题只进 unpricedLostQuestions 计数 |

**客观题覆盖**：单选/判断/综合可作答可判题；"易错陷阱/概念辨析"仅体现在错因单标签与变式题文案，无结构化建模。
**大题覆盖**：见 §9。**总判定：分数形成模型在"科目/知识点/难度"三层真实存在，"能力类型/题型"两层 MISSING，"错误模式"半受控，"预计/实际丢分"仪器在位但无数据。**

---

## 4. Error Taxonomy（错误分类现状）

任务书 14 类对照（现状证据：自动错因 6 类，`learning.ts:132-146`）：

| 任务书类目 | 现状 | 来源 |
|---|---|---|
| 知识不会 | 存在（近似）：`知识点没学过`（confidence=完全不会 时） | learning.ts:139 |
| 概念混淆 | 存在：`概念混淆`（**同时是兜底默认类**，learning.ts:145——语义被稀释） | learning.ts:141,145 |
| 公式不会 | MISSING | — |
| 计算错误 | MISSING | — |
| 审题错误 | 存在但**弱启发**：用时 < 65% 预期即判"审题错误"（learning.ts:129,137） | learning.ts:129 |
| 方法错误 | MISSING | — |
| 推理错误 | 存在（近似）：`推理过程错误`（触发条件=usedHint，learning.ts:142-143——与"推理错误"语义错位） | learning.ts:142 |
| 步骤缺失 | MISSING（rubric criteria.awarded/missing 有形状，无聚合） | large-question-rubric.ts:57-64 |
| 边界条件遗漏 | MISSING | — |
| 粗心 | MISSING（可部分推导：过快+错+confidence=确定，现无此规则） | — |
| 时间不足 | 存在：未作答→`时间不足`；另有 `蒙题`（对但完全不会） | learning.ts:135,132 |
| 不会组织答案 | MISSING | — |
| 大题步骤得分不足 | PARTIAL：rubric 逐 criterion 丢失明细存在，但不回流诊断/推荐（R8=C） | large-question-rubric.ts:57-77 |
| 遗忘 | 可推导：retention=exp(−Δt/stability)（mastery.ts:48-56）、REVIEW_DUE 理由（forgetting≥0.55，priority.ts:130） | 已有 |

**自报通道**：`POST /wrong-questions/:questionId/reason`（study.controller.ts:581）接受**自由文本 ≤100 字符**（study.service.ts:2295），`inferReviewReason` 把自报+启发信号字符串拼接（:5347-5357）——**不可聚合、不可统计**。

**结论（不实现，仅归因）**：
- 已存在：6 个自动单标签 + 自由文本自报 + 遗忘可推导。
- 可从现有数据推导：粗心（快+错+高信心）、计算错误（部分：COMPREHENSIVE 自评 vs 关键词 rubric 差值）——需新推导器，不需新数据。
- 必须新增数据：受控错因词表（答题时强制二选一/多选）、大题步骤级自评、题型维度。
- 需用户主动标记：审题/粗心/方法类主观归因（自动启发不可靠，learning.ts:129 即反例）。
- 可由 AI 辅助判断：tutor 已有误区检测（账本 PX），但只存在于对话流（AiTutorLog prompt/response），**未结构化落库**——AI 判断可作为候选标签，需人工/规则确认后入库（RULE-10）。
- 需真实考试数据验证：全部类目与丢分的相关性（当前无 ScoreOutcome 样本）。

---

## 5. Diagnosis Capability（诊断能力）

- **节点级掌握度诊断**：IMPLEMENTED（§2 箭头 4）。双口径并存是已知架构债（经典 16 点 vs 全量 1296 节点，docs/ARCHITECTURE.md:150 记录，代码一致性已由 KnowledgePointNodeMap 桥接）。
- **掌握度校准**：SHADOW——EMA 存储值 vs 真实正确率 ±15pt 方向判定（`CALIBRATION_DIRECTION_THRESHOLD=0.15`，mastery-calibration.ts:14），teacher 可读端点，不回流引擎。
- **错误模式诊断**：MISSING（G9=C：无"时间窗×错误类型→技能缺口"聚合器；本轮证据与之一致：错因只存单行标签，无聚合读模型）。
- **题型诊断**：MISSING（G4=D）。
- **模考诊断**：PARTIAL——`exam/diagnosis/:sessionId` 输出 150 估算（PROXY 显式标注）、分科客观口径、失分节点 Top5、目标差距（无 targetScore 则 null 不伪造）、恢复闭环率（exam-diagnosis.ts、study.controller.ts:638）；但"题型/错误模式"维度的失分分解缺失。
- **数据质量自观测**：IMPLEMENTED——`GET /admin/data-quality`（study.controller.ts:749）暴露无快照节点等缺口（账本 B4/V11-M1）。

---

## 6. Decision / Recommendation Capability（诊断→决策是否真实）

**不是 random / weakest-only。** 一手证据：推荐输入=goal(stage/targetScore/remainingDays/dailyHours) + 全节点 nodeStates(mastery/recentAccuracy/wrongCount/retention/stabilityDays/pinned) + reviewSummary + 考频 evidence + 先修关系及先修掌握度 + availableMinutes + daysToExam（recommendation.service.ts:199-246）；`calculatePriority` 六分量加权：examValue(考频/重要度/分值)、weakness(0.52×(1−mastery)+0.38×(1−recentAccuracy)+0.1×min(1,wrongCount/8))、forgetting、difficulty、trend、pinned（priority.ts:45-87）；理由码阈值化且只输出真实触发的（LOW_MASTERY<0.55 / LOW_ACCURACY<0.65 / REPEATED_WRONG≥3 / REVIEW_DUE≥0.55 / HIGH_RECENT_FREQUENCY≥4，priority.ts:126-133；G1.1 理由完整性收口）。

**任务书例句逐项判定**（"OS PV 正确率 42%、连错 3 次、遗忘 0.81、考试权重高 → 今天必须训练 OS PV，先基础再变式，24h 后复习，3 天后再测"）：

| 例句成分 | 系统能否推导 | 证据 |
|---|---|---|
| 识别"OS PV 该优先练" | **能** | 上述六分量排序 + REPEATED_WRONG/REVIEW_DUE/HIGH_RECENT_FREQUENCY 理由码 |
| "先做基础题，再做同型变式" | **不能** | 任务只带 questionCount/minutes（schema:715-719）；题内难度/变式序列无编排（T2=C、R5=C） |
| "24h 后复习" | **不能（自动）** | ReviewSchedule 仅由**答错**触发（ensureReviewSchedule，study.service.ts:3533），间隔 1/3/7/14（learning.ts:489）；做对的高遗忘风险节点无主动排程 |
| "3 天后再测" | **不能** | 无重测排程概念；FSRS reviewPriority 已实现但**无 API 侧消费者**（grep 仅 shared/fsrs-scheduler.ts:139 定义，SHADOW） |

**策略自适应**：MISSING（R10=D）——推荐失败/低完成不改变后续策略，无写回链路；weekly-adjustment（强度 up/maintain/down，账本 V9 Phase 2）是唯一存在的写回，粒度=周强度而非策略。

---

## 7. Adaptive Practice Capability（训练内容生成）

- **诊断驱动选题**：IMPLEMENTED（主路径）——DB 模式经引擎选题（study.service.ts:2741-2752）；阶段测评薄弱优先（stage-assessment.selector.ts:37-41）；真题对标 overlay（exam_alignment，只读投影不改排序）。随机选题仅存在于无库 demo legacy 路径（:2743-2745，设计内）。
- **难度自适应**：PARTIAL/SHADOW——`deriveDifficultyAdjustment`（reduce<0.5 近期正确率 / challenge≥0.8 完成+≥0.75 正确 / maintain，agent/adaptive-difficulty.ts:10-13,46-71）**只在 Agent 日计划端点**（POST /agent/daily/plan）生效；主推荐路径无表现驱动难度升降（R5=C 一致）；题目难度为静态标签。
- **变式训练**：PARTIAL——AI 变式=同知识点"换场景、换数值、换设问角度"（`packages/shared/src/ai-variant.ts:15,35`），**输入只有原题，不含错误模式/陷阱/能力上下文**（buildAiVariantUserPrompt(question, count)，ai-variant.service.ts:35-44）；生成→教师核对→确认入库（questions.controller.ts:35,46；未配 key 显式报错不回退，ai-variant.service.ts:13,31-33）；变式重测事实回写（applyVariantRetest，study.service.ts:3169-3171）。**结论：是"同点变式"，不是"错误模式定向变式"。**

---

## 8. Forgetting / Review Capability（遗忘防线）

1. **知道何时可能忘**：PARTIAL——retention 公式在位（mastery.ts:48-56），UserKnowledgeMastery 存 retention/stabilityDays/nextReviewAt（schema:1017-1027）；但从未复习的节点 retention=null→优先级 forgetting 恒 0.5（priority.ts:63），区分度有限。
2. **主动安排复习**：PARTIAL——仅错题触发 ReviewSchedule（study.service.ts:3162,3533；会话路径 :4679-4691，失败仅记 warning）；1/3/7/14 阶梯由 consecutiveCorrect 驱动（learning.ts:498-500），**不是遗忘模型**；对"做对但高遗忘风险"节点无主动排程（FSRS SHADOW 未接线）。
3. **复习内容与遗忘风险相关**：PARTIAL——review/due（study.controller.ts:599）= 到期队列；推荐侧 REVIEW_DUE 理由（priority.ts:130）；无"按风险分层投递不同内容"。
4. **区分"没学会"vs"学会后忘了"**：PARTIAL——字段可区分（lastLearnedAt vs lastReviewedAt/retention，schema:1023-1027），但薄弱判定（mastery<0.45，nodeMastery.ts:68-73）不区分成因，输出不携带该区分。
5. **复习结果回流 mastery**：IMPLEMENTED——权威链"观察→证据回执→投影→mastery"，恰好一次 REVIEW_MASTERY_APPLIED（score-center/service.ts:233；review-mastery-integration.service.ts:226-242；触发点 study.service.ts:2416-2418）；`applyReview` 本身只管 stability/retention/排程字段、**永不改 mastery**（score-center/service.ts:172-224 注释钉死）。
6. **回流影响后续任务**：IMPLEMENTED——mastery 进推荐 weakness 分量且系数最高（0.52，priority.ts:57，见 §6），下次生成即生效。
7. **语义开关**：`MASTERY_SEMANTICS` 未设置→legacy（mastery-semantics-switch.ts:45-48），C1 已批准候选**未启用**（账本 Owner 决策；RULE-14 禁止擅切）；影子观察器三件（review-shadow / review-mastery-shadow / review-semantics-shadow，study.module.ts:109 注册）均为只读。**本审计不提议切换。**

---

## 9. Large Question Capability（大题提分闭环，最高优先级之一）

链路逐环：

| 环 | 状态 | 证据 |
|---|---|---|
| 大题训练 | PARTIAL | COMPREHENSIVE 题型可练习；主观作答 `gradingMode='self_assessed'`（study.service.ts:3415）+ selfScore/maxScore（schema:617-618） |
| 自评分 | IMPLEMENTED | 提交契约含 selfScore/maxScore/confidence（study.service.ts:4580） |
| 评分标准 | PARTIAL | rubric v1（`RUBRIC_SCHEMA_VERSION='rubric-v1'`，large-question-rubric.ts:37），Question.rubric Json?（schema:416-418），只读下发+hash（large-question.service.ts:73-80） |
| 离线评分 | PARTIAL（**非语义**） | `RUBRIC_EVALUATION_BASIS='offline_keyword_match'`（:39）——**关键词匹配，明确声明不是语义判定、需人工确认最终分数**（:1-6 注释）；verdict perfect/partial/zero/no_rubric/invalid_rubric |
| 失分点 | IMPLEMENTED（形状） | criteria.awarded/missing、criticalMiss、hitNodeIds/missedNodeIds（large-question-rubric.ts:57-77） |
| 能力诊断 | MISSING | rubric 丢分维度**不进推荐**（R8=C）；失分明细不聚合不回流 |
| 同型/变式训练 | MISSING | AI 变式不含 rubric/错误模式输入（§7）；无大题专项训练模块（T2=C） |
| 再次测试/得分变化 | MISSING | 无大题得分趋势投影；ScoreLossItem 可含 rubricEarnedScore（score-loss.ts:46）但内容层为空 |
| 内容数据 | **BROKEN（空）** | Question.maxScore 全库标注=0（账本 R0.2）；rubric 存量 UNVERIFIED（本沙箱无 DB；seed/内容脚本 grep 无 rubric 生产数据，仅审计工具引用） |

**四类大题分科判定**：算法设计 / 组内计算 / OS PV / CN 计算——系统层**无分科差异**（同一 rubric+自评管线），能力上是否覆盖取决于内容库（UNVERIFIED）；KnowledgeNode 树粒度可承载（账本：PV 类节点存在，如生产走查曾引用 Cache/PV 相关节点），但"12 分大题拆 5 个采分点→逐点诊断→逐点训练"的链路不存在。

**回答任务书问题**：**当前系统不能真正训练"70 分大题能力"。** 它建好了"评分仪器"（rubric+离线评分+失分形状）和"诚实的空量具"（未定价→不出数），缺：内容（定价+rubric 生产）、语义评分（现仅关键词）、诊断回流、训练编排、纵向得分追踪。

---

## 10. Effectiveness Measurement（效果证明 / EFFECTIVENESS GAP）

`Learning Metric → Ability Metric → Exam Metric` 三层现状：

| Learning Metric | 状态 | 证据 |
|---|---|---|
| Practice Accuracy | IMPLEMENTED | PracticeRecord（含时间/置信/提示） |
| Error Rate | PARTIAL | 错因单标签可统计；错误模式聚合 MISSING |
| Review Retention | SHADOW | review-shadow 投影（post_1d/retention_7d/14d，样本<30=insufficient_data；teacher/admin 端点，daily-brief.controller.ts:162） |
| Topic Accuracy | IMPLEMENTED | UserKnowledgeMastery.recentAccuracy |

| Ability Metric | 状态 | 证据 |
|---|---|---|
| Knowledge Mastery | IMPLEMENTED | EMA+版本化 OCC+日快照 |
| 掌握度校准 | SHADOW | mastery-calibration（±0.15 方向判定，样本置信三档） |
| 干预前后对照 | IMPLEMENTED | effectiveness.outcomes：before/after 窗口、evidence gate（minSampleSize=5，effectiveness.assembly.ts:63-67,145-147）；outcome-tracking：after<3 次=insufficient_data（outcome-tracking.ts:10,132） |
| 题型/大题增益 | MISSING | V3=D、V8=D（practiceEfficiency 恒 null，基线一致） |

| Exam Metric | 状态 | 证据 |
|---|---|---|
| Mock Exam Score | IMPLEMENTED | AssessmentHistoryItem + score-history + 150 估算（PROXY） |
| Score Loss | PARTIAL | 仪器在位，coverage=0（内容未定价） |
| Real Exam Outcome | IMPLEMENTED（入口）/ **零样本** | ScoreOutcome 教师验证单向门（schema:1157-1160）；校准按 provenance 分层（账本 S1）；**PRIMARY 校准样本=0** |
| Score Recovery | MISSING | 无"失分→干预→恢复"结算投影 |
| **Verified Score Gain / 30d** | **UNVERIFIED（未实现）** | AGENTS.md RULE-11；账本 🔒 |

**EFFECTIVENESS GAP 判定**：任务书示例链（PV 正确率 45%→mastery 0.51→PV 大题 5/12，训练后 78%→0.73→10/12）中，前两段系统可观测，第三段（大题得分/考试分）**当前无任何可验证来源**。纵向链路在"题型×大题×真实考试"三个维度均断开。

---

## 11. Capability Matrix

| 能力 | 当前状态 | 代码证据（file:line） | 是否真正提分 | 缺口 | 优先级 |
|---|---|---|---|---|---|
| 做题记录 | IMPLEMENTED | study.service.ts:3126-3241（幂等回执+事务） | 是（一切度量的地基） | 多实例内存镜像一致性（已知债） | — |
| 掌握度 | IMPLEMENTED | score-center/service.ts:134-170；mastery.ts:24-46 | 是（唯一能力 SoT） | 节点级单粒度；EMA 永不越过 target（结构性保守） | — |
| 错因诊断 | PARTIAL | learning.ts:132-146；study.service.ts:2295,5347 | 弱——单标签+兜底类稀释，不可聚合 | 受控词表、模式聚合（G9） | **P0** |
| 遗忘检测 | PARTIAL | mastery.ts:48-56；priority.ts:63（null→0.5） | 弱——多数节点无区分度 | 主动风险探测、FSRS 接线决策 | P1 |
| 复习调度 | IMPLEMENTED（错题驱动） | study.service.ts:3533；learning.ts:489-500 | 是（对错题） | 对正确-高风险节点无排程；非遗忘模型 | P1 |
| 个性化选题 | IMPLEMENTED | recommendation.service.ts:199-246；stage-assessment.selector.ts:37-41 | 是 | 粒度=节点，无微技能 | — |
| 难度自适应 | SHADOW | agent/adaptive-difficulty.ts:46-71（仅 Agent 日计划） | 未达主路径 | 主推荐接入决策（R5） | P1 |
| 变式训练 | PARTIAL | ai-variant.ts:15,35；ai-variant.service.ts:31-44 | 部分（同点不同面） | 错误模式/陷阱定向（需 ErrorPattern 前置） | P1 |
| 大题训练 | MISSING | —（无专项模块；T2=C） | 否 | 训练编排+内容 | **P0** |
| 大题评分 | PARTIAL | large-question-rubric.ts:37-77；large-question.service.ts:73-80 | 未证明（关键词非语义，需人审） | 语义辅助+人审闭环+内容生产 | **P0** |
| 失分分析 | PARTIAL | schema:1190-1228；score-loss.ts:18-21 | 仪器是，数据无（coverage=0） | maxScore 定价+题型维度（R0.2/D2） | **P0** |
| 学习计划 | IMPLEMENTED | schema:681-735；recommendation-action 脊柱 | 是（排序真实） | 无训练阶梯/策略写回（T2/R10） | P1 |
| 模拟考试 | IMPLEMENTED | study.service.ts:2005,4579,4710；exam-diagnosis.ts | 是（客观部分）；主观靠自评 | 主观判分权威性；题型细分 | P1 |
| 分数预测 | PARTIAL | ScorePrediction 持久化（schema:1089-1113）；校准 MAE 分层 | UNVERIFIED（样本=0） | E1 校准实验执行 | P1 |
| 提分效果追踪 | PARTIAL（Ability 层）/ MISSING（Exam 层） | effectiveness.assembly.ts:145-147；outcome-tracking.ts:132 | Learning→Ability 是；Ability→Exam **断** | 真实成绩回流+E1（D1） | **P0** |
| 学习干预 | PARTIAL | proactive/daily-brief（daily-brief.controller.ts:61-127）；practice-patterns 检测器（:473） | 是（检测真实） | 检测→处方→验证未闭环（R10） | P1 |

---

## 12. Critical Gaps（关键断点清单）

1. **G-A 数据层断点**：题型细分 + 逐题分值定价缺失 → 失分量化、题型诊断、题型增益全部无法成立（上游唯一，决定三个 P0）。
2. **G-B 错因受控性断点**：自动 6 类含兜底类（`概念混淆` 占默认位，learning.ts:145）、自报自由文本（:2295）→ 任何错误模式统计都不可信。
3. **G-C 处方断点**：排序引擎输出"what"，不输出"how/when-again"——训练阶梯、难度定向、变式序列、重测排程全部缺位（T2/R5/R10）。
4. **G-D 大题断点**：仪器有、内容无、回流无——70 分卷面几乎未被系统改变学生的学习行为。
5. **G-E 证明断点**：ScoreOutcome 通道在而样本零；无 Score Recovery 结算；效率指标恒 null。
6. **G-F 遗忘模型断点**：调度=错题驱动固定阶梯，FSRS/retention 仪器 SHADOW；"做对但会忘"的学生行为无系统干预。

---

## 13. V13 Priority Map（客观判定依据）

> 判定依据原则：P0=缺则"提分系统"命题不成立（无法回答"丢了哪类分/是否提分"）；P1=直接改变学生训练行为且现有仪器即可支撑；P2=增强个性化；P3=体验/AI 增强。与 `docs/audit/v13-p0-closed-loop-roadmap.md` 的 A/B/C/D 轨道对齐（该路线图为**提案**，本表不构成实施授权；GATE 项仍需 Owner 批准）。

| 级别 | 事项 | 客观判定依据 |
|---|---|---|
| **P0-1** | Question.maxScore 内容定价 + 题型子类型扩展（路线图 R0.2/D2；D2 为 schema GATE） | 不做则 ScoreLoss 永远 coverage=0、题型诊断/增益无维度——"知道丢哪类分"不可能（score-loss.ts:21） |
| **P0-2** | 错因受控词表 + 自报闭环 + Error Pattern Engine（A1/A2/A3） | 自由文本不可统计（study.service.ts:2295）；兜底类稀释语义（learning.ts:145）；无聚合器则"为什么错"永不可答 |
| **P0-3** | 大题内容生产（四类各若干道带 rubric+maxScore）+ 人工评分闭环 | rubric/定价存在而存量=0（UNVERIFIED/账本）；无内容则大题闭环空转 |
| **P0-4** | E1 校准实验执行（教师判分模考+成绩导入） | PRIMARY 校准样本=0→Verified Score Gain 结构性不可实现（RULE-11）；机器已建（score-calibration），缺的是样本 |
| P1-5 | 训练阶梯处方（微技能 selector：基础→变式→24h 复习→3 天重测，接既有 ReviewSchedule/Action 脊柱） | 决策已有排序无阶梯（§6）；全部构件（Action/Session/ReviewSchedule）已在位，缺编排层 |
| P1-6 | ErrorPattern→选题/变式/难度消费（难度定向接入主推荐，R5/B1） | adaptive-difficulty 已存在但 SHADOW（agent/adaptive-difficulty.ts:46） |
| P1-7 | FSRS/遗忘防线上线决策（Owner GATE：是否接线 reviewPriority、是否扩排程触发面） | reviewPriority 无消费者（grep 一手）；改排程语义=生产行为变更须批准（RULE-14） |
| P1-8 | Score Recovery / gain 结算投影（gain/hour，D3） | practiceEfficiency 恒 null（基线 V8=D）；观测字段已在（totalActiveMs/minutesSpent） |
| P2-9 | 推荐对照实验（D4，GATE：生产行为变更） | 分流器在、无 feature 按 arm 分叉（V9=C） |
| P2-10 | rubric 语义评分辅助（AI 对比 rubric 给候选分，人工确认） | 关键词匹配非语义（large-question-rubric.ts:39）；RULE-10 禁止自动升级 |
| P3-11 | Score Improvement Dashboard（D5，纯前端消费既有指标） | 不新增 SoT，可并行 |

---

## 14. V13 Product Thesis（5 个能力）

> 链式表述：Problem → Evidence → Missing Capability → Student Behavior Change → Expected Learning Effect → Exam Score Connection

**T1 让每一分失分可归因（失分账本全量激活）**
Problem：学生不知道 70 分丢在什么题型/什么采分点。
Evidence：maxScore 标注=0（账本）、ScoreLossItem coverage=0（score-loss.ts:21）、题型维度 MISSING（schema:41-45）。
Missing：内容定价 + 题型细分（D2，GATE）。
Behavior Change：学生从"刷题量"转向"按失分源排序补"。
Expected Effect：训练时间投向高失分源。
Score Connection：ScoreLoss（OBSERVED）逐周下降是可验证的中间指标。

**T2 错误模式驱动的处方（Error Pattern Engine + 训练阶梯）**
Problem：系统只会说"这个考点弱"，不会说"你 PV 题计算步骤失分→先基础→变式→24h 复习→3 天再测"。
Evidence：错因 6 类含兜底（learning.ts:145）、自报自由文本（:2295）、任务无序列（schema:715-719）。
Missing：受控错因 + 聚合器 + 阶梯编排器（复用 Action/ReviewSchedule 构件）。
Behavior Change：学生按处方完成多步序列而非散点刷题。
Expected Effect：同类错误重复率下降（可用 REPEATED_WRONG 触发率验证）。
Score Connection：错误模式消除=客观题直接得分点。

**T3 大题 70 分训练闭环（内容+rubric 评分+采分点诊断）**
Problem：占卷面 35% 的大题几乎不受系统影响。
Evidence：§9 全表（关键词评分需人审：large-question-rubric.ts:39；不进推荐 R8=C）。
Missing：四类大题内容（题+rubric+定价）、人工/AI 辅助评分闭环、采分点→训练映射（B2）。
Behavior Change：学生开始写大题、按采分点自评、针对性重练弱采分点。
Expected Effect：大题从 5/12 → 10/12 型进步可被记录。
Score Connection：直接对应 70 分卷面。

**T4 提分证明闭环（E1 校准 + Gain 结算）**
Problem：系统无法向学生/Owner 证明"用了确实提分"。
Evidence：PRIMARY 校准样本=0（RULE-11）、efficiency 恒 null、ScoreOutcome 零验证样本。
Missing：E1 实验执行（D1）、gain/hour（D3）、Score Recovery 投影。
Behavior Change：学生获得诚实的"预计能力 vs 实考"反馈，信任建立。
Expected Effect：预测-实考 MAE 进入预注册门禁（n≥5 且 median<15，账本 S1 门禁）。
Score Connection：这是唯一能把"mastery↑"变成"分数↑证据"的通道。

**T5 遗忘防线上线（把 SHADOW 仪器接入生产排程，Owner GATE）**
Problem：会了的知识在考前忘掉，系统只在"错"之后才动作。
Evidence：ReviewSchedule 仅错题触发（study.service.ts:3533）；FSRS reviewPriority 零消费者（SHADOW）。
Missing：排程触发面扩展决策+接线（生产行为变更，RULE-14）。
Behavior Change：学生在遗忘前被安排复习。
Expected Effect：retention_7d/14d（review-shadow 仪器）可观测提升。
Score Connection：408 知识点多而广，保持率=客观题基本盘。

---

## 15. Data Model Implications（数据模型影响，均为提案，GATE 归 Owner）

- **additive 且不破坏兼容**（AGENTS §5/§6）：`QuestionType` 子类型扩展（D2：新增 enum 值或 subType 列，additive）；错因受控词表（新枚举/字典表 + PracticeRecord.mistakeReason 保留兼容）；ErrorPattern 聚合可为**派生投影**（不建第二 SoT，RULE-09——优先只读投影而非新表）。
- 能力类型（ability/skill）维度若引入，建议先作为 KnowledgeNode 的 label/微技能分解投影，**不新建掌握度 SoT**。
- 大题评分趋势：可由既有 LearningEvidence/EVIDENCE_RECORDED detail 承载（large-question.service.ts:38-45 已带 rubricVersion+hash 落证据），无需新表即可出趋势投影——**需验证 detail 查询成本**（UNVERIFIED）。
- Score Recovery：ScoreLossItem(scoreEntryKind 关联) + 干预 Action 已含外键形状，投影可算，零新表。

## 16. Architecture Implications（架构影响）

- 单一掌握度写方不可动摇（score-center applyAttempts/applyReviewObservation 已是唯一权威路径，§2 箭头 3/8）；新能力一律做成 Selector/Projection（先例：exam-alignment、score-loss、task-evidence）。
- 处方层（T2 阶梯）应作为 RecommendationService 下游的纯投影/编排器，不改 `calculatePriority` 排序货币（priority→ROI 切换属 S4，Owner 锁定，RULE-14）。
- 大题 AI 评分只能是人审前的候选生成（RULE-10：无 generated→verified 自动升级）；AI 变式同理（教师确认链已在位，questions.controller.ts:46）。
- MASTERY_SEMANTICS/TRANSFER_PROBE_ENABLED/C1/S2/S3/S4/ROI：维持 Owner 现行锁定状态，本 Gap Analysis 不提议变更。

## 17. V13 DESIGN GATE

**A. 已确认事实**：闭环 10 箭头 8 真（§2）；EMA/OCC/权威复习回流在位（§8.5/8.7）；推荐为证据驱动六分量排序（§6）；rubric 机制+失分形状在位（§9）；effectiveness 预注册门禁在位（§10）；V13 基线 0.5579/FAIL 与 10 项 P0 短板（基线报告 §1）。
**B. 已确认断点**：§12 G-A…G-F 六项，均有 file:line。
**C. 信息缺口**：maxScore/rubric/题型在库真实分布（需 DB）；Agent 日计划实际使用率；AiTutorLog 误区检测结构化可行性；ReviewShadow 现有样本量；四类大题的节点覆盖度。
**D. 不应该继续开发的能力**：更多 AI 对话功能（tutor/sprite/agent 已饱和于证据链之外）；新仪表盘装饰性指标；任何第二 SoT；ROI/排序货币切换（锁定）。
**E. 必须优先解决的能力**：P0-1…P0-4（§13）。
**F. 需要新增的数据**：逐题分值、题型子类型、受控错因、大题 rubric 内容、真实成绩（E1）。
**G. 需要修改的领域模型**：无破坏性修改；additive（§15）；**schema 项全部 GATE**。
**H. 需要修改的 API**：新增只读投影端点（error-patterns/training-ladder/large-question-trend）；`GET /coach/score-loss` 增加 coverage 之外的分层输出（已有结构内）。
**I. 需要修改的前端**：处方卡（阶梯展示）、失分源视图、大题评分流程（人审位）；均消费既有/新增只读端点。
**J. 需要新增的测试**：错因词表契约、聚合器不变量（OBSERVED/PROXY 分列）、阶梯编排的恰好一次/拒绝路径、E2E（真实 PG+HTTP，RULE-03）覆盖大题提交→评分→投影→推荐消费全链。
**K. 如何验证"真的提分"**：唯一权威=ScorePrediction×ScoreOutcome 校准（预注册：每组 n≥5 且 median<15，账本 S1 门禁）+ 迁移探针（transfer-probe，当前 pool=0 不构成）+ 逐节点 outcome-tracking 门禁（n≥5）。在此之前一切增益表述只能是 PROXY/估算并显式标注。

## 18. Information Gaps（信息缺口汇总）

1. 库内 maxScore/rubric/题型分布、四科大题内容量——需只读 DB（UNVERIFIED）。
2. 生产 `AI_MODEL` 与近期 LLM 调用样本、效果（UNAVAILABLE）。
3. review-shadow / mastery-calibration / outcome-tracking 当前真实样本量与判定分布（UNAVAILABLE，需 DB 或生产端点）。
4. `large-question.service` 评分结果→LearningEvidence 的 detail 形状与查询成本（未逐行读 learning-evidence.service.ts，UNVERIFIED）。
5. Agent 日计划/难度自适应的实际生产使用率（无遥测查询通道）。
6. KnowledgeNode 粒度是否足以承载"微技能"（如 PV 计算）——需目录内容核查（账本称 1296 节点，粒度未验证）。

## 19. Recommended Next Agent Task

**建议下一任务（单一、小范围、可独立验证）**：`V13-A1 错因可达性与自报闭环`（对应路线图 Phase A1，候选项中唯一**零 schema 变更、零生产行为变更**即可启动的 P0）：把 `classifyMistake` 6 类与自报通道收敛为受控词表（含"粗心/计算错误"等新增受控值的选择面），自报改结构化枚举+可选备注，落 UserEvent/PracticeRecord 既有字段（additive），配套聚合只读投影 `GET /coach/error-patterns`（纯 Selector），并按 RULE-03 补真实 PG+HTTP E2E（含拒绝路径）。在启动前须过 Design Gate 并由 Owner 批准错因词表产品语义（属语义变更，RULE-14 STOP 事项）。

> **本阶段到此停止。** 不进入编码，不自动进入实施；等待 Owner 对本 Gap Analysis 与 Design Gate 的裁决。

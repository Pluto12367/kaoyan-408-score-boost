# 408 缺失分片第二轮只读审计（2026-10-18）

> 性质：只读审计。未修改源代码、配置、数据库、迁移、锁文件、依赖或既有文档；未执行 build/test/DB/迁移/AI 调用/部署。本文件为第二轮审计新增文件，不覆盖第一轮 `408-score-improvement-audit-2026-10-18.md`。
>
> 分片执行结果：推荐分片已完成并整合；AI/RAG/Agent 分片已完成并回传完整报告；核心闭环、内容、前端/API/测试三个分片在执行过程中被运行环境中止。本文件对这三个方向使用 Lead 直接读码/读文件复核补齐证据，DB 未连接，运行时行为与数字一律标 UNVERIFIED/UNAVAILABLE。

---

## 1. 第二轮核心闭环复核实证

- `StudyService` 单题提交仍走 `createPracticeRecordWithReceipt` 幂等事务：`apps/api/src/study/study.service.ts:3253-3318`。
- 会话提交走 `LearningSessionRepository.commitSubmission` 的 `completed:false` + revision 条件更新，不能重复提交已完成的会话：`apps/api/src/study/learning-session.repository.ts:94-116`。
- 掌握度更新唯一写方 `ScoreCenterService.applyAttempts` → `applySingleAttempt`，按 `QuestionKnowledgeNodeTag` 全标签写，空标签不写：`apps/api/src/score-center/service.ts:126-170`。
- 掌握度由 `isCorrect + difficulty + role` 驱动，提交里的 `selectedAnswer/selfScore/usedHint/confidence/gradingMode` 不直接进入 mastery：`service.ts:147-157`。
- 复习观测经 `review-mastery-integration.service` 的证据回执、投影、exactly-once marker 后统一走 `applyReviewObservation`：`apps/api/src/study/review-mastery-integration.service.ts:146-240`。
- `applyReview` 只更新 stability/retention/nextReviewAt，且 `retention = 1` 硬编码，不写 mastery：`apps/api/src/score-center/service.ts:172-211`。
- `submitPracticeSession` 仍是在事务内调用 `applyAttempts` 并执行反馈：`apps/api/src/study/study.service.ts:4744-4753`。
- 结论：第一轮“作答→评分→状态→掌握度→推荐→计划→测评”链路的真实性成立，但掌握度校准、自评污染、retention 失真、反馈未消费等断点没有变化。

---

## 2. 内容/真题/大题第二轮证据

本轮对 `kaoyan-408-content-starter/imports/real-exam-2009-pilot.csv` 至 `real-exam-2026-pilot.csv` 做了只读聚合，结论为 OBSERVED（CSV 文件证据）：

- 18 年共 846 个数据行：选择题 720、综合题 126，每年 47 行。
- 「选择题 40 + 综合题 7」和 `maxScore` 定价齐全；抽样年分值与 mapping bundle 一致属于脚本检查范围，不是本轮运行结果。
- 综合题：126 行 `questionSubtype` 全为空；126 行 `answer` 全为空；126 行 `判分标准` 非空。
- 选择题：720 行 `questionSubtype=SINGLE_CHOICE`；`answer` 非空；陷阱解析 18 年中有 719 行 4 个陷阱列中缺 1 个、1 行缺 2 个。缺列常见原因可能是“该行有正确选项，不写对应列”，不能据此直接判定内容缺失；但这也说明不能用“陷阱列非空”当作质量 READY。
- 数据库 `Question`：`answer String` 非空、`analysis String` 非空、`rubric Json?`、`maxScore Float?`、`questionSubtype QuestionSubtype?`、`optionAnalyses Json?`、`examNo Int?`：`prisma/schema.prisma:413-449`。
- 导入器把 `knowledgeNodeIds` 第 0 个写 `PRIMARY`、其余写 `SECONDARY`，confidence 固定 1.0：`scripts/import-real-exams.mjs:536-547`。
- 练习记录主归因仍是 `question.knowledgePointIds[0]`：`apps/api/src/study/study.service.ts:3500`；经典错题/练习/复习旧链仍以单个 `knowledgePointId` 为主，而 ScoreCenter 已用全知识节点标签写 mastery，两条口径并存。
- `audit-real-exam-content.mjs` 的 READY 只检查：47 题结构、选择 40/综合 7、maxScore 定价、分值合计、rubric 非空、节点直标非空、与 mapping bundle 分值一致；不检查 answer 正确性、analysis 正确性、rubric 采分点质量、questionSubtype 是否分类、选项 ID 合法性、DB 内知识点映射合法性：`scripts/audit-real-exam-content.mjs:37-47, 107-135`。
- `audit-large-question-content.mjs` 的 readyForTraining = `maxScore != null && rubric != null && subtype ∈ {ALGORITHM, CO_COMPUTATION, OS_PV, CN_ROUTING}`：`scripts/audit-large-question-content.mjs:45-80`。上述 CSV 综合题没有四类 subtype，因此按该脚本口径存在大类型缺失风险；DB 实际是否已补齐不在本轮查询范围。
- 大题离线评分与 AI 估分都依赖 `large-question-rubric` 的通用 rubric：`packages/shared/src/score-center/large-question-rubric.ts:79-293`。

---

## 3. AI/RAG/Agent 第二轮核心发现

本分片完整回传，以下核心风险经 Lead 对源码路径核对一致：

1. AI 变式题“确认”后直接成为当前 `Question`，pending review 不门控学生可见/题库可见：`apps/api/src/questions/ai-variant.service.ts:65-83`；`apps/api/src/questions/questions.service.ts:152-191`。AI 生成内容未经标准答案/解析正确性验证即可进题库，进而进入推荐/练习候选。
2. 大题的 `ai_assisted_self + selfScore` 间接影响 mastery，服务端不校验 selfScore 是否来自 `/ai-estimate`：`apps/api/src/study/study.service.ts:3474-3511`；`apps/api/src/study/dto/create-practice-record.dto.ts:57-60`。
3. RAG V2 接受客户端传入的 `mastery` 参数并进入难度调整：`apps/api/src/rag/rag.controller.ts:62-80`；`apps/api/src/rag/learning-rag.service.ts:118-145`。注释声称生产个人化路径走服务端上下文，但控制器本身信任客户端。
4. Tutor/Agent 输出只做字段归一化，不做严格正确性/JSON schema 阻断：`packages/shared/src/ai-tutor.ts:212-271`；`apps/api/src/agent/study-agent.service.ts:220-243, 343-364`；`apps/api/src/agent/agent-guard.ts:119-145`。
5. embedding/检索失败无本地降级：`apps/api/src/rag/embedding-provider.ts:139-188`；`apps/api/src/rag/knowledge-search.service.ts:143-195`；只有 `knowledge-retriever.service.ts:55-91` 做了一层 unavailable 包装。
6. 写路径边界存在但明确：Agent 只有 `createStudyTask` 写计划；没有 AI 直接写 mastery/score 路径：`apps/api/src/agent/agent-tools.ts:1-18, 112-120`；`apps/api/src/agent/study-agent.service.ts:16-17`。

---

## 4. 前端/API/测试第二轮直接证据

- 当前树测试文件 410 个（`.js/.mjs`），既有文档 `CLAUDE.md` 写 371 个，已明显过期；本轮未运行任何测试文件，全部测试结论为 UNVERIFIED。
- 前端 `api/endpoints` 共 23 个模块，覆盖 auth/dashboard/practice/review/sessions/score-center/aiEstimate/todayActions 等：`apps/web/src/api/endpoints/*.ts`。
- mock 门禁真实存在：DEV 与 GitHub Pages 允许 mock，生产/预发 `isMockAllowed=false`：`apps/web/src/api/env.ts:9-18`。
- 「今天做什么」真实面板不产生曝光/反馈，完成态只在前端 `completedIds` 内存集中：`apps/web/src/features/student/TodayActionsPanel.tsx:33-65`；`packages/shared/src/score-center/today-actions.ts:5-12, 75-155`。
- `POST /recommendation-actions/:id/complete` 不校验 outcome、不写证据：`apps/api/src/study/study.controller.ts:95-100`；`apps/api/src/study/recommendation-action.service.ts:27`。
- 反馈 `USER_ACTION_FEEDBACK` 全 API 唯一读取方是 practice-pattern 只读投影，无推荐/计划/排程消费：`apps/api/src/study/practice-pattern.service.ts:107-112`。
- 集成脚本大多需要在测试库建数据，不能作为只读审计运行；例如 `scripts/integration-batch-submit-concurrency.mjs:102-160` 创建用户/题/卷。本轮按只读边界不运行。

---

## 5. 第二轮最重要的新增风险

| 风险 | 严重度 | 证据 | 影响 |
|---|---|---|---|
| AI 生成变式未批准即可成为 current 题库题 | P0 | `questions.service.ts:152-191`；`ai-variant.service.ts:65-83` | 污染题库、推荐、练习 |
| 大题自评/AI 自评可无约束影响 mastery | P0 | `study.service.ts:3474-3511`；`create-practice-record.dto.ts:57-60` | 能力虚高/虚低 |
| RAG V2 接受客户端 mastery | P1 | `rag.controller.ts:62-80` | 检索排序可被伪造 |
| Tutor/Agent 输出缺少严格 schema/正确性阻断 | P1 | `ai-tutor.ts:212-271`；`study-agent.service.ts:343-364` | 未经证实的答案进入学生侧 |
| 真题大题无 subtype/答案，四类大题训练不可从当前 CSV 自动成立 | P1 | 上述 846 行 CSV 统计；`audit-large-question-content.mjs:45-80` | 70 分大题闭环不可证实 |
| 内容 READY 只验证结构/分值/非空 | P1 | `audit-real-exam-content.mjs:37-47` | 容易把结构 READY 误读成质量 READY |
| 前端 today-actions 无曝光/反馈 | P1 | `TodayActionsPanel.tsx:33-65`；`today-actions.ts:75-155` | 推荐漏斗和效果实验缺一块 |
| embedding 失败无本地降级 | P2 | `knowledge-search.service.ts:143-195` | 检索可用性风险 |

---

## 6. 对第二轮结论的说明

- 第二轮没有改变第一轮核心判断：系统有较完整的工程机制，但没有已验证提分效果。
- 新增证据让已有结论更具体：
  - 内容侧不再只能说“不查正确性”，而是能给出 CSV 中 846 行、720/126 结构、126 大题无 subtype/answer 的 OBSERVED 文件统计。
  - AI 侧新增 `ai-variant confirm → current Question` 这一可污染题库的直接写路径。
  - 前端侧确认 today-actions 面没有曝光，完整闭环缺口没有在第一轮中被高估。
- 本轮门禁：V0 仓库完整性 PASS；build/test/integration/DB/E2E 按只读任务全部 SKIPPED；效果类、DB 类与运行时行为全部 UNVERIFIED/UNAVAILABLE。
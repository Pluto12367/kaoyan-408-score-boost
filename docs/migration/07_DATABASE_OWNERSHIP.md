# 07 数据库所有权（Database Ownership）

> 状态：Design Gate 产物。写方归属经 grep 全仓实证（见 docs/migration/00_BASELINE.md §4 与
> development-protocol §1 的 path:line 要求）。本文件是 Python 侧写权限的**边界法**。

## 1. 铁律

1. **Prisma 是唯一 Schema 管理者**。Python 侧不引入 Alembic、不建表、不改表、不写迁移。
2. **Python 初始阶段对 PostgreSQL 只读**（SELECT）。任何写需求（含新表）= STOP → Owner Decision。
3. `UserKnowledgeMastery` 唯一写方永远是 NestJS `ScoreCenterService.applyAttempts/applyReview`
   （OCC `version`，`apps/api/src/score-center/repository.ts:171-175`）。Python 的算法实现
   只做**对照计算**（内存中、不落库），Shadow 输出也只进日志/独立报告，不写任何表（RULE-09）。
4. 禁止从派生投影反推事实（`StudentStateSnapshot`/`UserMasterySnapshot` 是投影，不是 SoT）。

## 2. 核心表所有权矩阵（grep 实证，2026-11-10）

| 表（model） | 语义 | 唯一写方（NestJS） | Python 权限 |
|---|---|---|---|
| `User` | 用户/目标分/考试日期 | auth 域 | 读（Coach 上下文） |
| `PracticeRecord` | 答题行为（ACTIVITY） | `study/practice-record.repository.ts` | 读（诊断/对照） |
| `UserKnowledgeMastery` | 掌握度（ABILITY, PROXY） | `score-center/repository.ts`（OCC version） | **只读** |
| `UserMasterySnapshot` | 掌握度日快照（投影） | `score-center/repository.ts:229` upsert | 只读 |
| `UserEvent` | 事件/证据账本（EVIDENCE_RECORDED server-exclusive） | `study/user-event.repository.ts` 等 | 只读；**永不写**（客户端/外部伪造证据被结构禁止） |
| `LearningSession` | 会话/快照/revision 乐观锁 | `study/learning-session.repository.ts` | 读 |
| `AnswerReceipt` | 提交幂等台账 | `study/answer-receipt.repository.ts` | 读 |
| `ReviewSchedule` / `ReviewAttempt` | 复习排期/尝试 | `study/review-schedule.repository.ts` | 读 |
| `ScorePrediction` / `ScoreAssessment` / `ScoreOutcome` / `ScoreCorrection` | 分数三层账本 | `score-anchor/score-anchor.service.ts` | 只读；Prediction 类输出若由 Python 生成，仍须经 NestJS 预测端点写入（source=MODEL_OUTPUT），Python 不直写 |
| `ScoreLossItem` | 分差证据（append-only） | `score-anchor/score-loss.service.ts:161` | 只读 |
| `StudyPlan` / `StudyTask` | 计划/任务 | study 域 repository（advisory lock） | 读；Agent 只能"建议"，经业务 API 由人/规则确认后写入 |
| `Question` 系 / `KnowledgeNode` / `KnowledgePoint` / 映射表 | 内容目录 | questions / study 域 | 读（RAG 语料与推荐） |
| `AiTutorLog` | AI 答疑日志 | NestJS ai-tutor 写入 | 读；Python 侧模型调用日志**先落本地日志**，若需新表 = Owner Gate |
| `OperationLog` / `AuditEvent` | 审计 | operations | 读 |

## 3. Redis 所有权与生命周期

- **事实**：当前 NestJS API 未实际使用 Redis（全仓 grep 仅 `operations/startup-validation.ts`
  提及可选检查）；生产 compose 也未配置 Redis 服务。
- 结论：Redis 对本系统是**可选预留**。Python 侧仅允许两类用途（引入时须在此登记）：
  1. 短 TTL 缓存（读放大缓解），键前缀 `ai408:cache:`，TTL ≤ 24h，丢失可重建（缓存不是事实）。
  2. Agent 工作流执行状态（TTL ≤ 24h，可丢失重跑）。
- **禁止**：把任何"事实"（证据、成绩、掌握度）只存 Redis；禁止用 Redis 做幂等台账的唯一载体
  （幂等台账属于 DB，如 `AnswerReceipt`）。

## 4. 双后端并发写防护

- 阶段 3-5：Python 只读 → 无并发写问题。
- 阶段 6+ 若出现 Python 写路径（须 Owner 批准）：只能写 Python **独占**的新表
  （新表 = 新迁移 = Owner Gate），且与 NestJS 共享表之间只允许"经 API 契约"交互，
  禁止双写同一行；OCC/version 语义照抄现有实现。

## 5. 数据量级与量纲纪律（RULE-05 延伸）

Python 读到的任何数字，输出时必须保留其量级类别：
`UserKnowledgeMastery.mastery` = PROXY；`ScoreAssessment/Outcome` = OBSERVED；
派生值 = DERIVED 且可复算；缺失 = `null` + 原因（不补 0、不补 0.5 先验）。

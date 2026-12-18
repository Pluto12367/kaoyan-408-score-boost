# 02 现有架构（Current Architecture）

> 以代码为准（2026-11-10 审计）；与 `docs/ARCHITECTURE.md` 冲突处以代码/本文实测为准并登记差异。

## 1. 总览

```
React SPA (apps/web, :5173 dev)
   │  fetch (VITE_API_BASE_URL ?? http://127.0.0.1:3000)
   ▼
NestJS API (apps/api, :3000)  ── Prisma ──▶ PostgreSQL 16
   │  13 模块；全局 ThrottlerGuard + ValidationPipe + OperationLog 中间件
   │  双模式：无 DATABASE_URL → 内存演示数据（Legacy 回退，永不删除）
   ▼（AI 调用，可选）
DeepSeek API（AI_API_KEY 门控；未配置 → 模板回退）
```

- 前端：无路由库（17 个 RoleSection 状态切换）、无状态库；mock 门禁 `apps/web/src/api/env.ts:10-33`。
- 后端：SoT 全部在 PostgreSQL；掌握度唯一写方 `ScoreCenterService`（OCC version）。
- 共享域逻辑在 `packages/shared`（判题/薄弱/计划/分数锚点/FSRS 等 35 个 score-center 文件），
  前后端同一套规则（关键设计决策，`docs/ARCHITECTURE.md` §9.3）。

## 2. 请求生命周期（以答题为例）

1. `POST /sessions/practice/:id/submit`（StudyController，84 端点之一）。
2. 判题：`buildPracticeRecord` + `classifyMistake`（`packages/shared/src/learning.ts:122-146`）。
3. 落库：PracticeRecord（唯一写方 practice-record.repository.ts）+ AnswerReceipt 幂等台账。
4. 掌握度：ScoreCenterService.applyAttempts（EMA 更新 + OCC version 重试≤3）；
   applySingleAttempt 内按 UTC 日 upsert UserMasterySnapshot（`score-center/service.ts:164`）。
5. 错题联动：ReviewSchedule 次日排期（`REVIEW_INTERVAL_DAYS=[1,3,7,14]`）。
6. 反馈事件：提交事务后 best-effort 触发 ActionLearningSignal → UserEvent（不回滚业务）。
7. 计划：LearningLoop `LEARNING_LOOP:{userId}:{date}:v1` → generateDailyPlanFromState（引擎冻结契约）。

## 3. 掌握度/推荐数据流

```
PracticeRecord ─▶ ScoreCenterService.applyAttempts ─▶ UserKnowledgeMastery (OCC version)
                  （EMA: alpha=0.07/0.18；target 按难度 0.72+0.055d / 0.38-0.045(d-1)）
                └▶ UserMasterySnapshot（UTC 日 upsert，事件驱动无定时 job）
ReviewAttempt  ─▶ applyReview（只写 stability/retention/nextReviewAt，不写 mastery）
掌握度+曝光遥测 ─▶ priority(0..100) ─▶ classifyAction ─▶ composeDailyPlan(分钟装包) ─▶ StudyPlan/Task
```

## 4. AI 链路现状

```
前端 TutorPanel/ContextualCoach ─▶ NestJS /ai/* 端点
   ├─ AI_API_KEY 未配置 → 模板回退（source 显式标注）
   └─ DeepSeek (deepseek-client, 超时 25s, 无自动重试)
        ├─ 成功/失败 → AiTutorLog
        └─ RAG 增强：KnowledgeRetriever（内存向量库，EMBEDDING_API_KEY 或本地确定性 embedding）
Agent：POST /agent/study/run（6 工具，5 读 1 写；写=经 RecommendationService canonical 路径）
```

## 5. 数据层

- PostgreSQL 唯一事实库；54 model；41 迁移；Prisma 唯一 Schema 管理者。
- RuntimeState JSON 仅剩审核队列（`questionReviewItems`）。
- 掌握度/薄弱/推荐/冲刺 = 事件驱动 + 内存实时计算（重启可由 PracticeRecord 回放）。
- Redis：**未使用**（无业务消费者；生产 compose 无 Redis 服务）。

## 6. 部署

- 生产：compose.production.yml（postgres:16-alpine + app:3000 + gateway 80/443 + backup profile）；
  API 容器启动先 `prisma migrate deploy`；数据卷 postgres_data / question_import_data。
- 发布：Owner 人工执行腾讯云脚本（RULE-13）；`docs/g1-production-deployment-runbook.md`。
- CI 历史：deploy-pages.yml 属已废弃路径（ARCHITECTURE §8）。

## 7. 与本迁移相关的既有约束（冻结项）

1. 推荐引擎契约冻结 v1（`docs/sprint3-recommendation-contract.md`），唯一 ID=knowledgeNodeId，
   禁止业务层重写 priority/classifyAction/composeDailyPlan。
2. Mastery 唯一写方 + OCC version（`score-center/repository.ts:171-175`）。
3. 分数三层账本写路径互斥 + ScoreCorrection append-only。
4. Legacy 内存回退 + @Optional 守卫一律保留；迁移必须带 parity 测试（current-sprint §7）。
5. 402 个 node:test 文件 = 回归护城河；集成脚本 32 个（其中 postgres 基线脚本有预存断言失败，
   已登记 current-sprint §8）。

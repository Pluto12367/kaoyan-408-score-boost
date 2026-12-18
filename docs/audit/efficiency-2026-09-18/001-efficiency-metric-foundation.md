# Plan 001 — 学习效率度量底座（gain/hour + 时间通道分桶）

> **For agentic workers:** REQUIRED SUB-SKILL: Use `mstar-sdd`（推荐，多 task）或 inline 执行。步骤用 checkbox（`- [ ]`）。
> 执行者未见过本次审计：本文件自包含，所有断言附 `file:line`。

**Goal:** 让「学习效率 = Δ能力 / Δ时间」成为可观测、可验证的只读指标，消除 V13 V8=D 的根因（分母从未被使用）。

**Architecture:** 纯派生函数放 `packages/shared/src/score-center/learning-efficiency.ts`（与 `fsrs-scheduler.ts`、`score-opportunity.ts` 同层，零副作用零存储）；API 侧在既有 `apps/api/src/effectiveness/` 模块内做只读投影，复用其查询边界与 `resolveUserId` 数据隔离脊线。**零新表、零迁移、零写入、不建第二套 SoT**（RULE-09）。

**Tech Stack:** TypeScript、`node:test` + `node:assert/strict`、NestJS 10、Prisma 5 / PostgreSQL 16。

**Execution:** inline（单模块 3–4 文件；若 PM 判定需多 task 派发则改 mstar-sdd）

**roadmapRef:** V13 路线图 **D3** / 审计项 **V8**（`docs/audit/v13-p0-closed-loop-roadmap.md` §6）

## Status
- **Status**: TODO
- **Priority**: P1
- **Effort**: M
- **Risk**: LOW（只读投影，无写路径、无 schema、无生产行为变更）
- **Depends on**: none
- **Category**: direction
- **Planned at**: commit `292ac7c1`, 2026-09-18

## 为什么是它（来自审计，一手证据）

- 分子已 A 级：`UserMasterySnapshot` 前后界 Δ，无 before 快照则 `gain=null` 不编造（V13 V2=A）。
- 分母被采集但从未使用：
  - `LearningSession.totalActiveMs`（`prisma/schema.prisma:356`；服务端反作弊上界 `apps/api/src/study/study.service.ts:4861` `Math.min(input.totalActiveMs, wallElapsedMs + 5_000)`）
  - `StudyTaskProgress.minutesSpent`（`schema.prisma:672`，`@@unique([userId, taskId])` 累计增量）
  - `PracticeRecord.timeSpentSec / expectedTimeSec`（`schema.prisma:610-611`，逐题）
  - `speedRatio = minutesSpent / Math.max(1, task.minutes)`（`study.service.ts:4436`）**目前只用来拼文案**（`:4448`）
- 指标位空缺：`apps/api/src/effectiveness/effectiveness.service.ts:461-473` 的 `practiceEfficiency` 唯一赋值处恒 `null`；契约位在 `apps/api/src/effectiveness/learning-outcome.ts:69,90,137`。
- `apps/web` 无 `practiceEfficiency` 消费（grep 0 命中）——填充真值不构成前端破坏，但见 Open Questions 第 3 条。

**关键量纲约束（必须钉死，S1 的教训）**：分子分辨率 = **UTC 日**（`UserMasterySnapshot` 按 `[userId, knowledgeNodeId, snapshotDate]` 唯一，`schema.prisma:1054`；同日 upsert 覆盖）；分母是毫秒级。**本指标只能按日分桶产出，禁止亚日精度**（那是伪造精度，RULE-05）。

## Global Constraints

- 精确 `git add`，禁止 `git add .` / `-A` / `-u`（RULE-12）；不自动 commit/push（AGENTS §9）。
- **null ≠ 0**（RULE-06）：缺失证据输出 `null` + 显式原因，禁止 `?? 0` / `?? 0.75` 把未知变确定。
- 四类量级必须区分（RULE-05）：`OBSERVED / DERIVED / PROXY / UNAVAILABLE`；三时间通道**不得混算**（见 Task 1）。
- 生产/预发禁止 mock 回退（AGENTS §4）；本模块无库时诚实降级，不编造。
- 不引入 ESLint/Prettier（本仓未配置，AGENTS §7）。
- 沙箱 `spawn EPERM` 时用替代门禁并标 `SUBSTITUTE GATE` + 写明丢失的覆盖维度（RULE-04）。

---

### Task 1: 纯函数效率投影（三通道分桶）

**Files:**
- Create: `packages/shared/src/score-center/learning-efficiency.ts`
- Modify: `packages/shared/src/score-center/index.ts`（追加 `export * from './learning-efficiency';`，紧邻既有 `:21-22` 的导出）
- Test: `test/learning-efficiency.test.js`

**Interfaces:**
- Consumes: 快照事实 `{mastery, attempts, correctCount, wrongCount, snapshotDate}`（`schema.prisma:1040-1056`）；时间事实 `{timeSpentSec, sessionId}`（`schema.prisma:603-634`）、`totalActiveMs`（`schema.prisma:356`）、`minutesSpent`（`schema.prisma:672`）
- Produces: `buildLearningEfficiency(input): LearningEfficiencyProjection`（001 后续 task 与 002/003 的验收都吃它）

契约（实现时逐字对齐）：

```ts
export type TimeBasis = 'session_active_ms' | 'task_minutes' | 'record_seconds_sum';

export interface EfficiencyBucket {
  readonly key: string;                    // nodeId | subjectCode | taskType
  readonly timeBasis: TimeBasis;           // 同一 bucket 只允许一个通道
  readonly activeMs: number;               // 未计时 => 整桶不产出
  readonly masteryGain: number | null;     // 无 before 快照 => null
  readonly gainPerHour: number | null;     // 任一前置缺失 => null（绝不 0 / Infinity）
  readonly sampleSize: number;
  readonly confidence: 'insufficient_data' | 'low' | 'medium' | 'high';
  readonly exclusions: readonly string[];  // 'no_before_snapshot' | 'zero_time' | ...
}

export interface LearningEfficiencyProjection {
  readonly granularity: 'utc_day';         // 分子分辨率决定，恒定
  readonly buckets: readonly EfficiencyBucket[];
  readonly total: EfficiencyBucket | null; // 出现 >1 个 timeBasis 时必须为 null（禁跨通道合并）
  readonly generatedAt: string;
}
```

- [ ] **Step 1: 写失败测试（RED）**——断言必须逐条覆盖：
  1. 无 before 快照 → `masteryGain === null` 且 `exclusions` 含 `no_before_snapshot`，`gainPerHour === null`
  2. `activeMs === 0` → `gainPerHour === null` 且 `exclusions` 含 `zero_time`（**不是 0 也不是 Infinity**）
  3. `sampleSize` 低于阈值 → `confidence === 'insufficient_data'` 且 `gainPerHour === null`
  4. 输入同时含三种 `timeBasis` → 恰好三个 bucket，且 `total === null`
  5. 同一 bucket key 混入两种通道 → 抛错（实现必须显式拒绝，不许静默合并）
  6. `granularity` 恒 `'utc_day'`，无亚日 API 面
- [ ] **Step 2: 运行 → 期望 FAIL**
  Run: `npm run build:shared && node --test test/learning-efficiency.test.js`
- [ ] **Step 3: 最小实现**（阈值沿用仓内既有口径，如 `review-shadow.ts:21` 的 `MIN_SHADOW_SAMPLE = 30` / `score-calibration.ts:60` 的 `CALIBRATION_MIN_SAMPLE = 5`，**不得自创新口径**）
- [ ] **Step 4: 运行 → 期望 PASS**
- [ ] **Step 5: 定向回归** `node --test test/learning-efficiency.test.js` exit 0

### Task 2: 只读投影服务（填充 practiceEfficiency 占位）

**Files:**
- Modify: `apps/api/src/effectiveness/effectiveness.service.ts`（`:461-473` 唯一赋值处）
- Modify: `apps/api/src/effectiveness/learning-outcome.ts`（`:69,90,137` 契约位**形状不变**，仅由 null 变真值或保持 null+原因）
- Test: 既有 effectiveness 契约测试全绿 + 新增服务级测试

**Interfaces:**
- Consumes: Task 1 的 projection
- Produces: `practiceEfficiency: number | null` 真值（证据不足时保持 `null`）

- [ ] Step 1: 先写失败测试（RED：当前恒 null 的路径在证据齐备时应出数）
- [ ] Step 2: 实现（只读查询，`resolveUserId` 隔离，全部 `take` 有界——沿用 `PracticePatternService` 的只读纪律）
- [ ] Step 3: `npm run build:api` exit 0

### Task 3: 真实 E2E（真实 PG + 真实 HTTP + 拒绝路径）

**Files:**
- Create: `scripts/integration-learning-efficiency.mjs`
- Modify: `package.json`（新增 `"test:integration:learning-efficiency"`，沿用既有 12 个 `test:integration:*` 命名法）

- [ ] Step 1: 前置 `npm run db:test:up`（PostgreSQL 16，端口 55432）
- [ ] Step 2: 断言至少含：①提交一次真实练习会话 → `totalActiveMs` 进投影；②无 before 快照的节点输出 `null`（非 0）；③**未认证 401**（RULE-03 拒绝路径必须至少一条）；④跨账号隔离
- [ ] Step 3: `npm run test:integration:learning-efficiency` exit 0

### Task 4: 更新 V13 证据并重跑评分

**Files:**
- Modify: `docs/audit/v13-evidence.json`（仅 V8 条目的 `grade/rationale/gap/citations/roadmapRef`）

- [ ] Step 1: V8 `D→B`，rationale 必须引用**新代码级证据**（`learning-efficiency.ts` 行号 + 测试 + 集成脚本），不得引用计划
- [ ] Step 2: Run `npm run audit:v13` → exit 0 且报告幂等重生成
- [ ] Step 3: 按 RULE-16 更新 `docs/current-sprint.md`（只记当前状态）

## Verification gates（汇总）

| 门禁 | 命令 | 期望 |
|---|---|---|
| 单元 | `npm run build:shared && node --test test/learning-efficiency.test.js` | exit 0 |
| 全量回归 | `npm test` | exit 0，NEW REGRESSION = 0 |
| 构建 | `npm run build:api`（前端未动则 build:web 按 AGENTS 门禁可豁免，须显式标注） | exit 0 |
| 集成 | `npm run db:test:up && npm run test:integration:learning-efficiency` | exit 0 |
| 评分 | `npm run audit:v13` | exit 0，V8 升 B |

## STOP conditions（RULE-14）

1. 实施中发现必须新增 schema 字段（如 `PracticeRecord.attemptCount`）→ STOP 上报——那是另一个 plan 且需 Owner 批准。
2. 需要修改 Score/Mastery/Evidence 语义（`score-mastery-evidence-semantics.md` 契约）→ STOP。
3. 发现前端确实依赖 `practiceEfficiency === null` 做分支 → STOP，先提交响应结构影响分析（AGENTS §5）。

## Open questions（实现前定）

1. paper 提交路径 `sessionId` 空置占比（README Needs verification 第 1 条）——决定 `session_active_ms` 通道覆盖率。
2. 样本阈值取 30 还是 5：按维度对齐既有口径并在实现说明里写明选择理由。
3. `apps/web/src/api/types.ts` 与报告页是否隐式消费 `practiceEfficiency`——grep 0 命中后仍需人工目检确认。

## Plan self-review

- 覆盖：EFF-01 全部证据点都有对应 Task（占位 :461-473 → Task 2；纯函数缺失 → Task 1；E2E → Task 3；评级 → Task 4）。
- 无 TBD；测试断言逐条给出。
- 命名一致：`TimeBasis` / `EfficiencyBucket` / `buildLearningEfficiency` 跨 Task 统一。

## SDD runtime (ephemeral)

若走 `mstar-sdd`，产物落 `{SDD_DIR}`（见 `mstar-conventions`）；不要在本文件复制 briefs/reports。

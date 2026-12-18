# Plan 002 — 复习时机效率泄漏（retention 写实 + FSRS 只读影子）

> **For agentic workers:** REQUIRED SUB-SKILL: Use `mstar-sdd`（推荐）或 inline。步骤用 checkbox（`- [ ]`）。
> 执行者未见过本次审计：本文件自包含，所有断言附 `file:line`。

**Goal:** 让复习调度与推荐排序消费**真实的个体遗忘风险**，消除「时间花在已记牢节点上重复刷、将忘节点排不上来」的浪费。本 plan 只交付**只读影子 + 分歧度量 + 预注册文档**；生产切换（写实 `retention`、改 `nextReviewAt` 驱动）**由 Owner 决定**。

**Architecture:** 影子投影为只读 selector（`packages/shared/src/score-center/` 已有全部原料：`fsrs-scheduler.ts`、`decay-defense.selector.ts`）；API 侧挂一个 NON-AUTHORITATIVE 只读端点，与现行调度并列输出。**零写入、零 schema、不建第二套 SoT。**

**Tech Stack:** TypeScript、`node:test`、NestJS 10、Prisma 5 / PostgreSQL 16。

**Execution:** mstar-sdd（Task 1–3 可分派；Task 4 是文档 GATE 项，单席）

**roadmapRef:** V13 路线图 **B3 影子期** / 审计项 **R6、G2、V6**（`docs/audit/v13-p0-closed-loop-roadmap.md` §4 B3）

## Status
- **Status**: TODO
- **Priority**: P2
- **Effort**: M
- **Risk**: HIGH（写实 `retention` 触 Score/Mastery 语义 + 生产调度行为；本 plan 用 GATE 把高风险隔离在 Task 4 之后，Task 1–3 本身为 LOW 风险只读）
- **Depends on**: 001-efficiency-metric-foundation.md（需要效率读数才能证明切换的改善）
- **Category**: bug
- **Planned at**: commit `292ac7c1`, 2026-09-18

## 缺陷描述（一手证据，逐条可核）

**写入侧**：`apps/api/src/score-center/service.ts:189-204`，`applyReview` 在乐观锁闭包内：

```ts
const stabilityDays = updateStabilityAfterReview(row?.stabilityDays ?? null, input.redoCorrect ? 4 : 2);
const retention = 1;                                    // ← :195，常量
const nextReviewAt = new Date(input.reviewedAt.getTime() + stabilityDays * 86_400_000);
return { ...current, retention, stabilityDays, lastReviewedAt: input.reviewedAt, nextReviewAt };
```

（`:213-224` 的文档注释明确 `applyReview` 的职责就是 "stability / retention / schedule fields"。）

**消费侧两态失效**（`packages/shared/src/score-center/priority.ts:63`）：

```ts
const forgetting = user?.forgetting ?? (retention == null ? 0.5 : clamp01(1 - retention));
```

- 已复习节点：`retention = 1` ⇒ `forgetting ≡ 0` —— `priority.ts:12-18` 中 **forgetting 权重 0.16** 的排序分量**结构性死亡**。
- 未复习节点：`retention = null` ⇒ `forgetting ≡ 0.5` —— 未知被伪造成中值（RULE-06 精神），同样不携带个体信息。

**第二同源消费**：`apps/api/src/study/score-opportunity.service.ts:168` `forgetting: masteryRow ? 1 - (masteryRow.retention ?? 0.5) : 0`——同样的两态失效。

**已建未接线资产**（EFF-05）：`packages/shared/src/score-center/index.ts:21-22` 导出 `fsrs-scheduler` 与 `decay-defense.selector`；`apps/api/src` 内 grep `fsrs|FSRS|reviewPriority|decayDefense|computeRetention` = **0 命中**。

**验证仪器已接线**：`apps/api/src/study/review-shadow.service.ts` 经 `apps/api/src/study/daily-brief.controller.ts:162` `@Get('coach/review-shadow')` 暴露，n≥30 门禁在 `packages/shared/src/score-center/review-shadow.ts:21`（`MIN_SHADOW_SAMPLE = 30`）。

## Global Constraints

（同 001：RULE-12 精确 add；RULE-06 null≠0；RULE-05 量级分列；零 mock；无 lint；SUBSTITUTE GATE 标注。另加：）

- **影子必须可证明非权威**：零写原语的**源码级断言**做成测试（仓内先例：transfer-probe 模块零写原语断言）。没有这条，影子会被误当权威。
- FSRS 权重状态：`fsrs-scheduler.ts:27-31` 的 `DEFAULT_FSRS_WEIGHTS` 自标 **UNTRAINED**——影子结论必须携带该限制声明，不得据未训练权重主张「更优」。

---

### Task 1: 只读影子投影（FSRS vs 现行调度）

**Files:**
- Create: `apps/api/src/study/review-timing-shadow.service.ts`（只读）
- Modify: `apps/api/src/study/study.module.ts`（providers 追加）
- Test: `test/review-timing-shadow.test.js`

**Interfaces:**
- Consumes: `recallProbability` / `nextInterval` / `reviewPriority`（`fsrs-scheduler.ts:43,49,139`）、`buildDecayDefenseCandidates`（`decay-defense.selector.ts:49`）、mastery 行的 `retention/stabilityDays/lastReviewedAt/nextReviewAt`
- Produces: `ReviewTimingShadow = { node, currentNextReviewAt, fsrsSuggestedIntervalDays, divergenceDays, direction: 'too_early'|'too_late'|'agree', sampleConfidence }`

- [ ] Step 1: 失败测试（RED）——含**零写原语断言**（读取服务源码文本，断言不含 `create|update|delete|upsert|deleteMany|updateMany` 等 Prisma 写动词——先例见探针模块）
- [ ] Step 2: 实现：对每个已复习节点计算 FSRS 建议间隔与现行 `nextReviewAt` 的分歧（方向 + 天数）
- [ ] Step 3: `node --test test/review-timing-shadow.test.js` exit 0

### Task 2: 分歧 → 时间成本（明确 PROXY）

**Files:**
- Modify: `apps/api/src/study/review-timing-shadow.service.ts`（扩一个纯派生汇总）
- Test: 同文件追加

- [ ] Step 1: 断言：`too_early` 节点数 × 平均会话时长 = 「浪费小时数」估计；输出**必须带 `kind: 'PROXY'` 标注**，与 OBSERVED 字段分列，禁止混算（RULE-05）
- [ ] Step 2: RED → GREEN

### Task 3: 集成（真实 PG + HTTP + 拒绝路径）

**Files:**
- Create: `scripts/integration-review-timing-shadow.mjs`
- Modify: `package.json`（`test:integration:review-timing-shadow`）

- [ ] Step 1: 断言：①影子输出后**现行 `nextReviewAt` 未变**（本 plan 不改调度——这是核心安全断言）；②未认证 401；③`retention` 存量值未被改写（读回相等）
- [ ] Step 2: `npm run test:integration:review-timing-shadow` exit 0

### Task 4: 预注册切换提案（**GATE — 只产出文档，无代码**）

**Files:**
- Create: `docs/review-timing-switch-preregistration.md`

- [ ] Step 1: 写清四件事：触发条件（如影子 n≥30 且 `too_early` 占比 > X%）、改什么（`service.ts:195` 的 `retention` 写实公式 + `nextReviewAt` 驱动源）、预期指标（001 的 gain/hour 前后对比）、回滚方式（代码 revert，快照可重放）
- [ ] Step 2: 以 RULE-14 STOP 格式提交 Owner，**等待批复；未批前不得动 `service.ts:195`**

## Verification gates（汇总）

| 门禁 | 命令 | 期望 |
|---|---|---|
| 单元（含零写断言） | `node --test test/review-timing-shadow.test.js` | exit 0 |
| 全量回归 | `npm test` | exit 0，NEW REGRESSION = 0 |
| 构建 | `npm run build:api` | exit 0 |
| 集成 | `npm run test:integration:review-timing-shadow` | exit 0，且 `nextReviewAt` 不变断言过 |

## STOP conditions（RULE-14）

1. 任何需要写实 `retention` 或改 `nextReviewAt` 计算的代码改动 → STOP（Score/Mastery 语义变更）。
2. 需要修改 `ReviewAttempt`/`ReviewSchedule` 语义或 schema → STOP。
3. 有人提议「影子读数好就直接切换」→ STOP：影子结论受 FSRS UNTRAINED 限制，未过预注册与 Owner 批准不得生效。

## Open questions

1. 影子读数的窗口取多长（建议与 `review-shadow.ts` 的 7/14 天窗对齐，不自创）。
2. `too_early/too_late` 的判定容差天数（实现时 Design Gate 定，写进 preregistration）。

## Plan self-review

- 覆盖：写入侧（:195 证据）→ Task 1 消费；双态失效 → Task 1/2 度量；切换风险 → Task 4 GATE 隔离；非权威性 → Task 1 零写断言 + Task 3 的 `nextReviewAt` 不变断言。
- 无 TBD；两个 GATE 均显式标注。

## SDD runtime (ephemeral)

若走 `mstar-sdd`，产物落 `{SDD_DIR}`；Task 4 属 Owner 决策文档，不入 SDD 派发。

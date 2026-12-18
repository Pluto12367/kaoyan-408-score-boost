# Plan 003 — 难度失配（表现驱动难度 + 死代码处置）

> **For agentic workers:** REQUIRED SUB-SKILL: Use `mstar-sdd`（推荐）或 inline。步骤用 checkbox（`- [ ]`）。
> 执行者未见过本次审计：本文件自包含，所有断言附 `file:line`。

**Goal:** 让练习题难度随学生**在该难度的真实表现**调整，消除「太易→增益≈0 / 太难→耗时+挫败」的双向浪费；顺带处置一处确证的死代码。

**Architecture:** 纯函数 selector 进 `packages/shared/src/score-center/`；先影子并列输出，再接主选题路径。零 schema、零新 SoT；主路径接线前需影子对照（改的是选题行为）。

**Tech Stack:** TypeScript、`node:test`、NestJS 10、Prisma 5 / PostgreSQL 16。

**Execution:** inline（Task 1–2 纯函数；Task 3/4 触选题路径，PM 可改派）

**roadmapRef:** V13 路线图 **B1**（处方层）/ 审计项 **R5**（`docs/audit/v13-p0-closed-loop-roadmap.md` §4 B1；R5 在路线图中归 ENG，非 GATE）

## Status
- **Status**: TODO
- **Priority**: P2
- **Effort**: M
- **Risk**: MED（改选题行为；用「先影子后接线」两段式压风险；死代码删除是行为保持的）
- **Depends on**: 001-efficiency-metric-foundation.md（效率读数是接线的验收仪器）
- **Category**: direction
- **Planned at**: commit `292ac7c1`, 2026-09-18

## 现状（一手证据）

1. **难度取静态标签**：`packages/shared/src/score-center/priority.ts:65`
   `const difficulty = clamp01((evidence.difficulty / 5) * phase.difficulty) * 100;`
   —— `evidence.difficulty` 是题目/节点的静态难度标签，**不含学生表现**。
2. **权重最低之一**：`priority.ts:16` `difficulty: 0.07`（对照 examValue 0.37 / weakness 0.32 / forgetting 0.16）。
3. **确证死代码**：`apps/api/src/study/recommendation.service.ts:106` `function clampDifficulty(...)` —— 全文件**仅 1 处出现**（定义即终点），无调用。
4. **⚠️ 反例纠正（勿删错）**：`apps/api/src/score-center/service.ts:91` 有**同名** `clampDifficulty` 且**在用**（同文件 `:155`、`:268` 两处调用）。路线图 B1 写「clampDifficulty 死代码清理」只对 recommendation 那份成立——**删除范围严格限定 `recommendation.service.ts:106`**。
5. agent 侧 `apps/api/src/agent/adaptive-difficulty.ts:46-72` 调整的是**学习负载/预算档**，不是题目难度（V13 R5 记载）——不要把它误当已实现的难度自适应。

## Global Constraints

（同 001：RULE-12 精确 add；RULE-06 null≠0；RULE-05 量级分列；零 mock；无 lint；SUBSTITUTE GATE 标注。另加：）

- **行为保持门禁**（Task 4 的删除部分）：既有 384 个测试文件**零断言修改**全绿；覆盖薄处先补 characterization test 再删。
- 影子期难度差异**不得**改变学生实际拿到的题（NON-AUTHORITATIVE）。

---

### Task 1: 纯函数难度 selector

**Files:**
- Create: `packages/shared/src/score-center/difficulty-prescription.ts`
- Modify: `packages/shared/src/score-center/index.ts`（追加导出）
- Test: `test/difficulty-prescription.test.js`

**Interfaces:**
- Consumes: 节点难度（1–5）、**按难度分桶的 recentAccuracy**（`PracticeRecord.correct` × `question.difficulty` 聚合）、样本量、预算
- Produces: `selectDifficultyForNode(input): { targetDifficulty: 1|2|3|4|5 | null, basis: 'observed'|'insufficient_data', sampleSize, reason }`

- [ ] Step 1: 失败测试（RED）：①样本不足 → `targetDifficulty: null` + `basis: 'insufficient_data'`（**不得**回退静态标签冒充建议）；②高桶全对 → 升档；③低桶正确率低 → 降档；④空输入 → null 非 0
- [ ] Step 2: 实现 → GREEN

### Task 2: 影子接线（不改学生拿到的题）

**Files:**
- Modify: 选题入口（`apps/api/src/study/study.service.ts` 的推荐/练习集组装处，实现时以 `quick-session.ts:11-30` 与 `study.service.ts:2830-2832` 为锚点定位）
- Test: 追加影子断言

- [ ] Step 1: 断言：影子输出仅进只读投影/日志，**选题结果与影子前逐题一致**
- [ ] Step 2: `npm run build:api` exit 0

### Task 3: 集成（真实 PG + HTTP + 拒绝路径）

**Files:**
- Create: `scripts/integration-difficulty-prescription.mjs`
- Modify: `package.json`

- [ ] Step 1: 断言：①影子前后学生拿到的题序一致（安全断言）；②难度 transition 只读记录可查；③401 拒绝路径
- [ ] Step 2: exit 0

### Task 4: 死代码删除（行为保持）

**Files:**
- Modify: `apps/api/src/study/recommendation.service.ts`（仅删 `:106` 的 `clampDifficulty` 定义，**不触碰 `score-center/service.ts:91` 的同名在用函数**）

- [ ] Step 1: `npm test` 全绿且**零断言修改**（行为保持门禁）
- [ ] Step 2: `npm run build:api` exit 0
- [ ] Step 3: 若有测试引用该死代码 → 先判归属再处理（RULE-02），报告中单列

### Task 5: 主路径接线（影子达标后，重开 Design Gate 复核）

- [ ] 前置：影子对照读数 + 001 的效率读数齐备
- [ ] 以 RULE-01 Design Gate 复审后实施；难度升降必须有 transition 记录（可审计）

## Verification gates（汇总）

| 门禁 | 命令 | 期望 |
|---|---|---|
| 单元 | `node --test test/difficulty-prescription.test.js` | exit 0 |
| 全量回归（行为保持） | `npm test` | exit 0，零断言修改 |
| 构建 | `npm run build:api` | exit 0 |
| 集成 | `npm run test:integration:difficulty-prescription` | exit 0 |

## STOP conditions（RULE-14）

1. 难度因子想进**排序权重**（改 `priority.ts:12-18` 的权重表）→ 触排序货币/语义 → STOP 上报。
2. 需要新增 schema（如按难度分桶的持久化表）→ STOP。
3. Task 5 接线若改变 exam_aligned / 探针池的选题约束 → STOP（探针池隔离是 S2 冻结语义）。

## Open questions

1. 升降档的触发阈值（实现时 Design Gate 定；建议对齐 `learning.ts:58` `isSlowAnswer` 的 1.45× 一类既有口径，不自创）。
2. 桶样本下限（对齐仓内 n≥5 / n≥30 既有口径之一）。

## Plan self-review

- 覆盖：静态标签（证据 1）→ Task 1；低权重（证据 2）→ Open Q1/STOP 1 界定；死代码（证据 3/4）→ Task 4 且限定范围；负载≠难度（证据 5）→ 明示防误用。
- 无 TBD；两个 STOP 显式。

## SDD runtime (ephemeral)

若走 `mstar-sdd`，产物落 `{SDD_DIR}`。

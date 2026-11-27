# Plan 004 — 时间预算形态化（预算→形态；限时字段另计 GATE）

> **For agentic workers:** REQUIRED SUB-SKILL: Use inline（单组件小改）。步骤用 checkbox（`- [ ]`）。
> 执行者未见过本次审计：本文件自包含，所有断言附 `file:line`。

**Goal:** 让时间预算改变**训练形态**而非仅截断题量——15 分钟应是快测/回忆卡，120 分钟才是深度混合，使时间形态与预算匹配。

**Architecture:** 一个纯函数形态映射 + 接线到推荐/练习入口。零 schema、零写入。**练习级限时（deadline 字段）触 schema，本 plan 明确不做**，单列为 GATE 备注。

**Tech Stack:** TypeScript、`node:test`。

**Execution:** inline

**roadmapRef:** V13 路线图 **B1**（处方层形态维度）/ 审计项 **R12、T10**（`docs/audit/v13-p0-closed-loop-roadmap.md` §4）

## Status
- **Status**: TODO
- **Priority**: P3
- **Effort**: S
- **Risk**: LOW（纯函数 + 只影响组装；「只缩不放」纪律保持）
- **Depends on**: none（与 001 并行可做；消费效率读数时更佳）
- **Category**: direction
- **Planned at**: commit `292ac7c1`, 2026-09-18

## 现状（一手证据）

1. **预算=截断**：`apps/api/src/study/quick-session.ts:11-30` 与 `apps/api/src/study/study.service.ts:2830-2832` —— `minutes=15 → 5 题 / 30 → 10 题`，是**同一排序下的题量截断**，非形态差异（V13 R12）。
2. **无练习级限时**：`prisma/schema.prisma:343-369` `LearningSession` 模型**无 deadline 字段**；模考超时只是前端布尔（V13 T10）。
3. **速度信号只进文案**：`study.service.ts:4436` `speedRatio = minutesSpent / Math.max(1, task.minutes)`、`:4448`「实际用时 X 分钟，高于计划 Y 分钟，需要加入限时训练」——信号存在但无机制承接。
4. 「只缩不放」既有纪律：`packages/shared/src/score-center/plan.ts:125-132` 附近（预算档只缩不放、≥60 分钟才有科目多样性保护）——形态化**不得突破**它。

## Global Constraints

（同 001：RULE-12 精确 add；RULE-06 null≠0；零 mock；无 lint；SUBSTITUTE GATE 标注。另加：）

- **只缩不放**：形态化不得因「换个形态」而放大题量或时长预算。
- 不新增任何 schema 字段（见 STOP 2）。

---

### Task 1: 纯函数形态映射

**Files:**
- Create: `packages/shared/src/score-center/session-shape.ts`
- Modify: `packages/shared/src/score-center/index.ts`（追加导出）
- Test: `test/session-shape.test.js`

**Interfaces:**
- Consumes: `minutes`（预算）、节点构成（弱/复习到期/新学的比例）
- Produces: `resolveSessionShape(input): { shape: 'quick_recall'|'mixed'|'deep', questionCount: number, rationale, bounded: true }`

- [ ] Step 1: 失败测试（RED）：①`minutes ≤ 0` 或非法 → 显式拒绝（非法输入不产出形状）；②15 分钟 → `quick_recall`；③≥60 → `deep` 且保持科目多样性保护；④**任何形态的题量 ≤ 既有截断规则给出的题量**（只缩不放断言）
- [ ] Step 2: 实现 → GREEN

### Task 2: 接线

**Files:**
- Modify: `apps/api/src/study/quick-session.ts`（以 `:11-30` 为锚点）
- Test: 追加接线断言

- [ ] Step 1: 快速会话入口消费形态；`npm run build:api` exit 0
- [ ] Step 2: `npm test` 零回归

### Task 3: 集成（真实 PG + HTTP + 拒绝路径）

**Files:**
- Create: `scripts/integration-session-shape.mjs`
- Modify: `package.json`

- [ ] Step 1: 断言：①15 分钟请求返回 quick_recall 形态且题量 ≤ 截断基线；②401；③预算未传 → 行为与现状一致（向后兼容，AGENTS §5）
- [ ] Step 2: exit 0

## GATE 备注（本 plan 不实施）

练习级限时（服务端 deadline、强制收卷）需要 `LearningSession` 加字段 → schema 扩展 → **RULE-14 STOP + Owner 批准**。获批前，速度信号继续只进文案（现状），不得用前端计时冒充服务端限时。

## Verification gates（汇总）

| 门禁 | 命令 | 期望 |
|---|---|---|
| 单元 | `node --test test/session-shape.test.js` | exit 0 |
| 全量回归 | `npm test` | exit 0 |
| 构建 | `npm run build:api` | exit 0 |
| 集成 | `npm run test:integration:session-shape` | exit 0 |

## STOP conditions（RULE-14）

1. 想给 `LearningSession` 加 deadline/限时字段 → STOP（schema 变更）。
2. 形态化导致题量超过既有截断基线 → STOP（违反「只缩不放」）。
3. 需要改变 exam_aligned / 探针池选题约束 → STOP（S2 冻结语义）。

## Open questions

1. 三档形状的边界分钟数（15/30/60 对齐既有 `quick-session.ts` 档位，Design Gate 时定）。
2. `quick_recall` 形态是否复用 `reviewActionAdapter` 的重做入口（`apps/web/src/features/student/actions/adapters/reviewActionAdapter.ts:19-29`）——实现时定。

## Plan self-review

- 覆盖：截断现状（证据 1）→ Task 1 形态；无限时（证据 2）→ GATE 备注；速度信号（证据 3）→ Open Q；纪律保持（证据 4）→ 只缩不放断言 + STOP 2。
- 无 TBD。

## SDD runtime (ephemeral)

若走 `mstar-sdd`，产物落 `{SDD_DIR}`。

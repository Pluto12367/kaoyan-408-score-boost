# Audit Report — 计算机考研提分系统 · 学习效率方向 @ `292ac7c1` (2026-09-18)

> **性质**：只读审计产出，**不是实施授权**。这些 plan 是输入候选，进入正常 Prepare → Execute 门禁（RULE-01）后才可执行；涉 GATE 项另需 Owner 批准（RULE-14）。
> **路径说明**：本目录放在仓库既有的 `docs/audit/` 下（与 V13 审计工件同级），因为本仓**未初始化** `{HARNESS_DIR}`（`.mstar/`、`.agents/` 均不存在）。目录内容遵循 `mstar-audit` 的 audit-dir 形态（README 索引 + `NNN-*.md`）。
> **范围**：仅「学习效率」一个方向。全仓其它方向见 `docs/audit/v13-p0-closed-loop-roadmap.md`；本目录**不替代**该路线图，只把其中效率子集（roadmap D3/B1/B3）细化为可执行 plan，每个 plan 标注 `roadmapRef`。
> **免责（AGENTS.md RULE-11）**：本审计不构成任何 Verified Score Gain 主张。`Verified Score Gain / 30d` 目前未实现（校准配对样本 = 0），任何「提分」表述均未验证。

## 基线事实（一手实测）

| 事实 | 值 | 来源 |
|---|---|---|
| HEAD | `292ac7c1`（分支 `feature/v3-product-refactor`） | `git rev-parse` |
| V13 评级分布 | **59 项 = 6 A / 42 B / 7 C / 4 D** | `docs/audit/v13-evidence.json` grades 逐项计数（12+11+12+12+12） |
| V13 总分 / 闭环 | 0.5579 / **FAIL**（10 项 P0 < B） | `docs/audit/v13-baseline-report.md` |
| 效率项 V8 学习效率 | **D**（无 gain/hour 指标） | 同上 §5 |
| 效率指标实现 | `practiceEfficiency` 唯一赋值处恒 `null` | `apps/api/src/effectiveness/effectiveness.service.ts:461-473` |
| 效率纯函数 | `packages/shared/src` 全域 grep `efficiency\|perHour\|hourly\|ROI\|timeCost` = **0 命中** | grep |
| 前端口径 | `apps/web` 无 `practiceEfficiency` 消费 | grep |

**结构性结论**：效率的**分子（Δ能力）已是 A 级**（V2 知识增益：`UserMasterySnapshot` 前后界 Δ，无 before 快照则 `null` 不编造）；**分母（Δ时间）被大量采集但从未进任何计算**。所以效率优化的第一步不是优化，是**让效率可观测**——否则任何「更高效」的主张都无法验证（触 RULE-05 / RULE-11）。

## Findings

| # | Finding | Category | Impact | Effort | Risk | Confidence | Evidence |
|---|---|---|---|---|---|---|---|
| EFF-01 | 学习效率无指标：时间被采集却从不进计算 | DIR | 无法证明任何效率改动有效；V8=D 的直接原因 | M | LOW | HIGH | `effectiveness.service.ts:461-473`；`learning-outcome.ts:69,90,137`；shared grep 0 命中 |
| EFF-02 | `retention` 被写为常量 `1` ⇒ 排序中 16% 权重的「该复习」信号恒 0 | BUG | 时间花在已记牢的节点上重复刷；将忘的节点排不上来 | M | **HIGH** | HIGH | `score-center/service.ts:195`；`priority.ts:12-18,63`；`score-opportunity.service.ts:168` |
| EFF-03 | 难度由**题目静态标签**决定，学生在该难度的表现不参与；`clampDifficulty` 死代码 | DIR | 练太易→增益≈0；练太难→耗时+挫败 | M | MED | HIGH | `priority.ts:65`；`recommendation.service.ts:106`（仅定义）；`score-center/service.ts:91,155,268` |
| EFF-04 | 时间预算只做**同排序截断**不变形态；无练习级限时 | DIR | 15 分钟预算下练大题的 1/3，时间形态与预算不匹配 | S | LOW | HIGH | `quick-session.ts:11-30`；`study.service.ts:2830-2832`；`schema.prisma:343-369`（`LearningSession` 无 deadline 字段） |
| EFF-05 | FSRS + decay-defense 已完整实现并导出，`apps/api/src` **零引用** | DEBT | 个体遗忘风险不进任何决策（并入 EFF-02 的修复路径） | — | — | HIGH | `packages/shared/src/score-center/index.ts:21-22`；`fsrs-scheduler.ts`；`decay-defense.selector.ts`；grep `apps/api/src` = 0 命中 |

> **Effort 读法**（本审计的工作读法，非新规范）：XS = 单次改动 + 单测；S = 1 个组件 + 集成；M = 跨 2–3 文件 + 单测 + 集成 + 契约；L = 跨模块 + 迁移或真实 E2E；XL = 需重开 Design Gate。

## Direction（效率方向本身，单独列）

1. **先建测量，再修泄漏**（本目录的实施顺序）。分子已是 A 级、分母现成，缺的只是把两者相除并诚实分桶——全仓**投入产出比最高**的一处：零 schema、零语义、零生产行为变更，却能把 V8 从 D 抬到 B，并成为 EFF-02/03/04 的验收仪器。风险：无（只读投影）。
2. **复习时机是最大的效率泄漏点**。`retention = 1` 让 forgetting 分量恒 0，叠加固定 1/3/7/14 阶梯，调度不看个体遗忘风险。这是**唯一有明确「浪费掉的时间」量级**可测的项，但修它触 Score/Mastery 语义 + 生产调度行为 ⇒ 必须 Owner 批准。折中：先做**只读影子**（ENG 可自主），用已接线的 `review-shadow`（`daily-brief.controller.ts:162`，n≥30 门禁已建）测出「错排率」与时间成本，再预注册切换。
3. **难度失配是第二泄漏点，且可无门修复**。`difficulty` 仅 0.07 权重且取自静态标签；路线图把 R5 归 ENG（B1）而非 GATE，可走常规 Design Gate 自主实施。风险 MED：改的是选题，必须先影子。
4. **不建议现在动**：`study.service.ts` 5163 行拆分（与效率闭环无直接因果关系，且 AGENTS §3 禁止未经确认的大规模重构）。

## Needs verification

- **paper 提交路径 `PracticeRecord.sessionId` 为空的比例**：`sessionId` 为可选（`schema.prisma:614`），V13 记载「paper 路径 PracticeRecord 无 sessionId」。验证：对真实测试库跑 `SELECT count(*) FILTER (WHERE "sessionId" IS NULL)::float / count(*) FROM "PracticeRecord"`。影响 001 的时间归属覆盖率，**写代码前必须实测**。
- **`StudyTask.scheduledDate` 与 `StudyTaskProgress.minutesSpent` 的日归属准确性**：`StudyTaskProgress` 无日期列（`schema.prisma:666-679`），只能经 `StudyTask` 归属；跨日任务如何分账未定义。验证：查 `updatedAt` 跨日而 `scheduledDate` 属前一日的行是否存在。
- **前端是否真的不消费 `practiceEfficiency`**：grep 0 命中，但需确认 `apps/web/src/api/types.ts` 与报告页无隐式消费后，才能判定「填充 null 占位」不构成响应结构变更（AGENTS §5）。

## Hardening & checked notes

- Checked and clean：`totalActiveMs` 已有服务端反作弊上界 `Math.min(input.totalActiveMs, wallElapsedMs + 5_000)`（`study.service.ts:4861`）——客户端计时不可被无界放大，001 可直接信任该通道。（另两个时间通道**无**同等防护，见 001 的分桶要求。）
- Checked and clean：`applyReview` 的 `nextReviewAt` 确由 `stabilityDays` 驱动（`score-center/service.ts:191-196`），即固定阶梯之上有表现微调（连对 4 / 一般 2 天），与 V13 R6 描述一致，不是「完全静态」。
- Hardening（非 finding）：本轮未做安全扫描，未复核 secrets 与依赖漏洞；不声称任何安全结论。

## Execution order & status

| Plan | Title | Priority | Effort | Depends on | Status |
|---|---|---|---|---|---|
| 001 | 学习效率度量底座（gain/hour + 时间通道分桶） | P1 | M | — | TODO |
| 002 | 复习时机效率泄漏（retention 写实 + FSRS 只读影子） | P2 | M | 001（需要读数才能证明改善） | TODO |
| 003 | 难度失配（表现驱动难度 + 死代码处置） | P2 | M | 001 | TODO |
| 004 | 时间预算形态化（预算→形态；限时字段另计 GATE） | P3 | S | — | TODO |

```text
001 (测量底座, 无门)
 ├─► 002 (需 Owner 批准写实 retention / 切换调度)
 ├─► 003 (ENG, 先影子)
 └─► 004 (ENG, 纯函数)
```

## Findings considered and rejected

- **亚日粒度效率指标**：not worth doing —— `UserMasterySnapshot` 按 `[userId, knowledgeNodeId, snapshotDate]` 唯一（`schema.prisma:1054`），分子分辨率本来就到日；强行给亚日效率等于伪造精度（RULE-05）。
- **单体服务拆分（`study.service.ts` 5163 行 / `App.tsx` 1690 行）**：not worth doing now —— AGENTS §3 禁止未经确认的大规模重构，且拆前需 characterization tests；与效率闭环无直接因果关系。
- **引入 ESLint/Prettier**：not in scope —— AGENTS §7 明确「未配置 ESLint/Prettier，若引入需保持零配置可启动」且需用户先确认。
- **把「题型维度缺失」列为独立效率项**：not worth doing —— 属 V13 G4/D4，已被路线图 D2 覆盖，重复计划会造第二套清单。

## Red-team dispositions

- **EFF-02 — survived**：一手读 `apps/api/src/score-center/service.ts:180-210` 确认 `const retention = 1;`（:195）写入上下文；反例搜索（grep `retention` 全部 36 处）未找到任何其它写入路径能覆盖该常量；消费侧 `priority.ts:63` 与 `score-opportunity.service.ts:168` 两条都由此得 0。
- **EFF-02 形态修正（比 V13 记录更精确）**：V13 记为「retention 无条件写 1 ⇒ forgetting 失效」。实测有**两态**：已复习节点 `retention=1 ⇒ forgetting=0`（16% 权重结构性死亡）；**未复习节点 `retention=null ⇒ forgetting=0.5`**（未知被伪造成中值，触 RULE-06 精神）。两态都使该分量不携带个体遗忘信息。
- **EFF-05 / 路线图 B1 — refuted（部分）**：路线图称 `clampDifficulty` 为死代码。实测有**两个同名函数**：`apps/api/src/score-center/service.ts:91` 的定义**在用**（3 处命中：定义 + `:155` + `:268`），只有 `recommendation.service.ts:106` 的那份是死代码。降级为「部分正确」，并入 EFF-03 并在 003 的 Task 4 限定删除范围。
- **hallucination-dropped**：初稿曾把「AI 对话/辅导能力不足导致效率低」列为效率项——该主张由审计过程自身产生（V13 六问明确「不做 AI 对话增强」），非原始 finding，按规则丢弃且不占 rejected 名额。
- **uncovered-kept → 已补**：初版未把「三个时间通道不可混算」列为设计约束；对抗性检查发现三通道可信等级不同（服务端上界 / 操作者上报 / 客户端逐题），已在 001 的 Task 1 补为强制分桶。
- **计数幻觉自查**：初稿写「60 项」，重数 `v13-evidence.json` 的 grades 键 = 12+11+12+12+12 = **59**，已按 59 定稿。

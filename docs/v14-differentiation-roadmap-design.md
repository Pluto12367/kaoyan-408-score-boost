# V14 差异化路线设计方案（四方向任务书合集，全部停在 Design Gate）

> **Status**: DESIGN GATE ×4 — 待 Owner 逐项批准，未实施任何代码变更。
> **任务来源**: Owner 2026-09-27「针对这些方向给出设计方案」（方向定义见同日对话，对标基线
> `docs/audit/codebrick-benchmark-2026-09-25.md`）。
> **共同定位**: 差异化轴心 = ①可验证提分（全赛道无人能做）+ ②每个数字可追溯（信任轴）。
> 不在 CodeBrick 的轴（内容量/游戏化/免费获客）上打消耗战。

## 全局依赖图（裁决排序参考）

```
①可验证提分闭环 ← 生产部署 + 真实用户数据（非代码阻塞）
②AI大题估分   ← D-S 自评刻度先行（防 PROXY 分数混入旧刻度记录）
③处方消费面   ← 独立可做（引擎全绿，只差最后一公里）
④教师轨道     ← 独立可做（教师角色/班级分析已在）
```

---

## ① 可验证提分闭环（旗舰；Owner Gate：Score/Evidence 语义）

### 审计事实（一手）

- `ScoreLossItem` 模型已在（`prisma/schema.prisma:1304`）：逐题失分、`lossKind OBSERVED|PROXY`、
  `gradingMethod`、PRIMARY 节点归因——**账本底座完整，零 schema 需求**。
- `exam-loss-trend.service.ts` 已聚合逐考失分趋势（observed/proxy 分列 + unpriced 计数）。
- `score-recovery.service.ts` 已有 `getScoreRecovery(userId, {days})`（恢复闭环语义）。
- 处方阶梯 shared 纯模块全绿（`training-prescription.ts`：basic→same_type→variant→review→retest，
  全参数由证据推导）。
- `coach/score-calibration`、`coach/score-opportunity` 等影子/审计端点已在。
- **RULE-11 现状：Verified Score Gain / 30d 未实现，PRIMARY 校准样本 = 0——这是数据问题，不是代码问题。**

### 设计

**核心主张句**（未来学生可见的输出形态）：
> 「过去 30 天，你的处方训练在 3 个考点挽回了 11.5 分（OBSERVED，两次同型测评对比）；另外 6 分恢复为估计值（PROXY）。」

| 项 | 设计 |
|---|---|
| 测量定义（D-V-1） | **同节点复测差分法**：处方 retest(3d) 步产生的作答 → 与触发处方的那次失分在同一节点上做差。差分只对 `gradingMethod ∈ {exact_match, teacher_graded}` 且两次都定价的题生效；其余落 PROXY |
| 数据链 | 复用既有：处方触发记录（scoreEntryId）→ retest 作答 → ScoreLossItem 新行 → 差分聚合。**零新表**，最多一个 additive 视图服务 |
| 语义硬卡 | 挽回分声明只对 ≥N 个复测样本的节点输出（D-V-2 定 N，建议 3）；样本不足 = `insufficient_data`（RULE-06），绝不外推 |
| 展示面 | 学生端「提分账本」页：OBSERVED 挽回 + PROXY 挽回分列 + 每条可点开看「哪次考试丢的 → 哪次复测收回的」证据链 |
| 前置 | **生产部署 + 真实用户**。代码部分（差分聚合 + 展示）≈ 2 天，但没数据就是空页 |

### Owner Decision

| # | 决策 | 建议 |
|---|---|---|
| D-V-1 | 测量口径：同节点复测差分 vs 更严的同期对照组（experiment-assignment 已有 A/B 基建） | v1 差分法先跑，A/B 对照后置 |
| D-V-2 | OBSERVED 声明的最小样本数 N | 3 |
| D-V-3 | 是否本批就做展示页 | 建议等首批真实数据落地后再做（避免空态上线） |

---

## ② 可解释 AI 大题估分（信任轴；Owner Gate：Score/Evidence 语义 + AI 边界）

### 审计事实（一手）

- F4 链完整休眠：`large-question-rubric.ts`（rubric-v1 校验/版本/hash/离线评分器）、
  `large-question.controller.ts` 已暴露 `GET questions/:questionId/rubric`。
- 91 道真题大题已带 rubric（v1/v2，定价溯源留痕）。
- `deepseek-client.ts` OpenAI 兼容客户端已在（ai-tutor 同款调用模式，模型默认 deepseek-v4-flash）。
- 套卷提交已支持逐题 `selfScore/maxScore` 透传（D-S 任务书审计过）。

### 设计

| 项 | 设计 |
|---|---|
| 调用形态 | 学生交卷自评时可选「AI 帮我估」：题面 + 学生作答 + rubric(带版本) → AI 按 criteria 逐点判定命中/缺失 → 输出逐点得分 + 总分建议。学生**确认或改写**后才提交（AI 不直接写分） |
| 语义硬卡 | AI 估分落账 = `gradingMethod: 'rubric'` + `lossKind: PROXY`（结构性不可 OBSERVED）；rubric 版本/hash 随记录留痕（历史可追溯）；**禁止 generated→verified 自动升级**（RULE-10） |
| 前置依赖 | **D-S 自评刻度先落地**（真实 maxScore 制），否则 AI 估分也混入 10 分制 |
| 失败路径 | AI 超时/不可用 → 显式降级为纯自评（保留学生手填），绝不静默给 0 或伪造估分 |
| 成本阀门 | 每次估分 = 1 次 LLM 调用；先不做积分制（商业模式 Gate），但留 per-user 日限额配置位 |

### Owner Decision

| # | 决策 | 建议 |
|---|---|---|
| D-A-1 | AI 估分值能否直接入卷面总分 | 入，但显式拆列「客观 X + 自评/AI 估 Y（PROXY）」 |
| D-A-2 | 学生是否必须确认 AI 估分 | 必须确认/改写（AI 建议权，非决定权） |
| D-A-3 | 估分记录是否进 Evidence Ledger | 进（PROXY 源，rubric hash 留痕） |

---

## ③ 处方消费面「今天做什么」（独立可做；无语义 Gate）

### 审计事实（一手）

- `TrainingPrescriptionService` + availability 计数已在（无内容时 NO_CONTENT 不编题）。
- `coach/daily-brief`、`coach/score-opportunity` 读投影已在。
- 前端 todayPlan/TrainingRoom 在；处方**未接消费**（对标报告 P0-2 判断仍成立）。
- CodeBrick 佐证：「今日小目标 1/5」是其最被感知的界面；我们的阶梯语义更严谨但学生看不见。

### 设计

| 项 | 设计 |
|---|---|
| 端点 | `GET /coach/today-actions`：合并（处方阶梯任务 + 到期复习 + 错题到期）为 1-3 条「今天做什么」，每条带**原因串**（"同型题变式训练——9/20 该考点两题复发，处方第 3 步"） |
| 前端 | 首页顶部位（今日任务区升级）：主行动卡 + 原因 + 一键开始（复用现有启动链路） |
| 完成回路 | 动作完成 → 处方步进（review 1d / retest 3d 定时由既有调度器承接） |
| 语义 | 任务=Activity 层（不写 Mastery，除作答本身）；原因串引用 Evidence 条目 id（可点开溯源） |
| 边界 | 不做 CodeBrick 式纯计数小目标——每个动作必须挂诊断依据，无诊断依据的新用户走 onboarding 诊断引导（既有） |

### Owner Decision

| # | 决策 | 建议 |
|---|---|---|
| D-T-1 | 范围：只读投影（不建 StudyTask） vs 处方→任务创建（原 Gate 15） | v1 只读投影 + 完成态内存标记，Gate 15 全量任务化后置 |
| D-T-2 | 每日动作条数上限 | 3（防清单疲劳） |

---

## ④ 教师/机构轨道（独立可做；Owner Gate：角色权限边界）

### 审计事实（一手）

- `teacher/class-analytics` 已在（学生列表 + masteryMap + 科目弱项计数，teacher 限授权学生）。
- `TeacherWorkspace.tsx` + 教师题目管理已在；admin 有 review queue。
- **零布置作业能力**、零班级弱点聚合视图。
- CodeBrick 零 B 端——此轴完全无竞品。

### 设计

| 项 | 设计 |
|---|---|
| 布置套卷（D-C-1 核心） | teacher 选年份套卷/自组卷 → 指派授权学生 → 学生端「测试中心」出现待完成卷（复用既有整卷流，additive Assignment 表：teacherId/paperSnapshot/studentIds/dueAt） |
| 班级弱点热图（D-C-2） | class-analytics 增强：节点×学生矩阵，聚合弱项 TOP（读侧投影，无新语义） |
| 完成度跟踪 | 每卷每生：未开始/进行中/已交 + 分数（客观 OBSERVED + 主观自评/AI 估 PROXY 分列） |
| 边界 | 教师只看授权学生（既有 assertAccess）；不写任何 Mastery；分数展示遵守同一语义分层 |

### Owner Decision

| # | 决策 | 建议 |
|---|---|---|
| D-C-1 | v1 是否含自组卷（vs 仅年份套卷） | 仅年份套卷（18 年现成内容零边际成本） |
| D-C-2 | 热图粒度：节点级 vs 章节级 | 章节级先行（26 章 × N 学生信息密度合适） |
| D-C-3 | 是否需要新迁移 | 是（Assignment 表 additive，1 张表）——**schema Gate** |

---

## 实施排序建议（供裁决，非决定）

```
现在   ：D-S（已在桌上）→ ② AI 估分（依赖 D-S，激活休眠 F4 + 差异化最外显）
部署后 ：③ 处方消费面（真实用户一来就有"今天做什么"）
数据后 ：① 提分账本（首批复测数据到达时上线）；④ 教师轨（如有机构/带学场景需求再启动）
```

## 统一治理边界（四方向共用）

- 零第二套 SoT：全部消费既有账本/处方/掌握度唯一写方。
- AI 一切输出 = PROXY + 版本留痕 + 人工确认链；浏览/估分行为不产生能力层写入。
- 每方向独立走 TDD + 真实 E2E（含拒绝路径）+ 真实浏览器目检；schema 变更（仅④）单独列明回滚方案。

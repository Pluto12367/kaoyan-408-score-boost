# 09 M5 算法 Shadow 对照（Design Gate + 结果报告）

> 状态：Design 先行（2026-11-10），结果节在执行后回填。
> 边界：只读对照——Python 实现为内存纯函数，零 DB 写路径、零 `packages/shared` 改动、
> 零 NestJS 改动（07 文档铁律 / RULE-09）。禁止改预期结果凑绿（RULE-02）。

## 1. Design Gate

### 1.1 对照对象与语义（SoT = packages/shared 当前 src，c8a1949f 工作树）

| # | TS 函数 | 位置 | Python 影子实现 |
|---|---|---|---|
| 1 | `updateMasteryAfterAttempt` / `estimateRetention` / `updateStabilityAfterReview` / `deriveNodeMasteryStatus` | `packages/shared/src/score-center/mastery.ts` | `backend-python/app/mastery/mastery_ema.py` |
| 2 | `classifyAction` / `estimateMinutes` / `cooldownScore` / `composeDailyPlan` | `packages/shared/src/score-center/plan.ts` | `backend-python/app/mastery/plan.py` |
| 3 | FSRS-4.5 全套（`recallProbability` … `reviewPriority`） | `packages/shared/src/score-center/fsrs-scheduler.ts` | `backend-python/app/mastery/fsrs.py` |

### 1.2 金标准提取方法（golden master）

1. `npm run build:shared` 重建 dist（提取前保证 dist ≡ src）。
2. Node 提取脚本 `backend-python/scripts/extract_m5_golden.mjs` 以**固定输入**执行 dist 中的
   真实 TS 编译产物，把每个案例的 `{id, call, input, expected}` 写入
   `backend-python/tests/fixtures/m5_golden.json`（期望值 = Node 实际输出，非人工推算）。
3. pytest 逐案例 deepEqual：Python 影子输出 vs fixture 期望值。
4. 期望值一经生成即视为契约：Python 侧不匹配 = 修实现或归因，**不回改 fixture**；
   若确需修 fixture（如提取脚本本身有 bug），必须在差异报告中单列说明。

### 1.3 案例矩阵（按 03 §4 提取计划）

- mastery EMA：全分支（PRIMARY/legacy×对/错×难度1-5）、clamp 边界、链式序列；
  另含 estimateRetention/updateStabilityAfterReview/deriveNodeMasteryStatus 边界。
- classifyAction：六分支各 ≥2 案例（含 0.55 / 0.45 / 0.7 / 45 天边界）。
- composeDailyPlan：固定候选集 × availableMinutes ∈ {30,60,120,180}，另含前置依赖替换、
  科目配额（预算满置换）、LEARN 上限（daysToExam>150）三条支线；`now` 固定注入保证确定性。
- FSRS：全部导出函数 × 默认 17 权重 + clamp 边界；含在途测试
  `test/fsrs-hard-question-interval.test.js` 的 D=8 难题场景（只读引用其输入，不改该文件）。

### 1.4 浮点比对规则（预告）

JS（V8）与 CPython 的 `exp/pow` 可能存在 1-ULP 平台差异。比对策略：
- **整数/显式舍入字段**（Math.round 系、ceil、枚举、数组结构）：必须精确相等；
- **原始浮点字段**：先尝试位级精确；出现 ULP 差异时按 rel tol 1e-12 判定，
  并在 §3 差异报告中逐字段登记归因（平台 libm 差异 ≠ 算法差异）。
- JS `Math.round` 语义 = `floor(x+0.5)`（非银行家舍入），Python 侧按此镜像，属于实现细节非差异。

### 1.5 开源参考检查（本仓库规则要求）

- FSRS：参考 open-spaced-repetition 官方 **py-fsrs**（FSRS 官方 Python 实现，
  stability/difficulty 内存状态 + 幂函数遗忘曲线与 TS 侧 FSRS-4.5 同源 fsrs4anki 公式）——
  仅借鉴结构（不可变 memory state、权重常量、clamp 收口），公式以本仓 TS 为准做 parity 镜像。
- 对照方法：golden master / approval testing 模式（ApprovalTests 社区惯例）——
  期望值由"现状实现真实输出"生成后冻结为契约。
- mastery EMA / plan 排序：无更优开源参照，TS 源码即规格，逐行镜像。

## 2. 提取与执行记录（OBSERVED，2026-11-10）

- `npm run build:shared` 重建 dist → `node backend-python/scripts/extract_m5_golden.mjs`
  → fixture `backend-python/tests/fixtures/m5_golden.json`：**127 案例**
  （mastery 44 / plan 36 / fsrs 47，含 5 个链式序列步骤）。
- 提取过程中修正过一次提取矩阵缺陷（非 TS 行为问题）：classifyAction 案例最初
  daysToExam 全部固定 45，未真正覆盖 46 天边界 → 修正后 `notMock-days46` 案例
  期望值 = PRACTICE（mock-at45 = MOCK），两分支均被真实区分。
  **fixture 因此重新生成过一次；其余期望值从未被改动。**
- Python 影子实现：`app/mastery/{mastery_ema,plan,fsrs}.py`（含 `js_round` 镜像
  JS Math.round=floor(x+0.5)，避免银行家舍入语义漂移）。
- 比对命令：`pytest tests/test_m5_shadow_*.py -q`。

## 3. 差异归因报告

结果（n=122 可比案例；5 个链式步骤由重放测试覆盖，meta 案例钉死权重常量）：

| 类别 | 数量 | 归因 |
|---|---|---|
| 位级一致（bit-exact） | **108** | 算术/比较/排序/舍入字段全部逐位一致 |
| ULP 平台差异（rel<1e-12 判定通过） | **13** | 全部集中在 `updateMasteryAfterAttempt` 输出的 `$.confidence` 字段（`1 - Math.exp(-x)`）：V8 Math.exp 与 CPython math.exp 存在 1-ULP 差异（实测相对差 ~7e-16）。**平台 libm 差异，非算法差异**。 |
| 语义失败 | **0** | 无任何分支、边界、排序、舍入语义分歧 |

归因明细：

1. `$.confidence`（13 例）：唯一 ULP 字段。integer/显式舍入字段（FSRS ×1000 舍入、
   `nextInterval` ceil、`reviewPriority` ×100/×1000、`cooldownScore` score 取整、
   `composeDailyPlan` 计划序列）全部位级一致——证明 `js_round` 镜像正确。
2. `composeDailyPlan`（7 案例：4 档时长 + 前置替换 + 科目配额置换 + LEARN 上限）：
   计划序列与 draft 字段全部位级一致（稳定排序语义对齐：V8 sort 与 Python sorted 均稳定）。
3. FSRS（47 案例）：全部位级一致，含 D=8 难题场景（与在途测试
   `test/fsrs-hard-question-interval.test.js` 的 [3,5] 天断言一致，该文件零触碰）。
4. 提取侧曾经 bug（已修）：fixture 的 classifyAction 首版未覆盖 daysToExam≠45，
   属测试集设计缺陷，非实现差异。

## 4. 门禁结论（RULE-15）

| 门禁 | 结果 |
|---|---|
| M5 金标准对照（122 可比 + 5 重放 + 1 meta） | **PASS**（0 语义差异；13 ULP 平台差异已逐条归因） |
| pytest 全量（backend-python） | **PASS**（191 passed, 5 skipped） |
| ruff | **PASS**（0 错误） |
| Node 侧改动 | **PASS**（`git status` 确认 packages/shared / apps/api 仅存在他线在途文件，本任务零改动） |
| 真实 E2E（RULE-03） | **SKIPPED**——本任务为纯函数 Shadow 对照，不触 DB / 认证 / 生产语义；金标准来源即真实 TS 运行时输出 |

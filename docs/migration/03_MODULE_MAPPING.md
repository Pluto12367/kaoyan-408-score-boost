# 03 模块迁移映射（Module Mapping）

> 原则（任务书 §一）：不以删除 NestJS 为目标；只有**经过验证且具有明确收益**的模块才逐步迁移。
> 迁移模式 = Legacy API → Adapter → 引擎 → SoT（current-sprint §7 冻结）；
> 一切写路径迁移前必须 Owner 批准（RULE-14）。

## 1. 映射总表

| # | 模块 | 现实现 | 目标 | 迁移方式 | 阶段 | 状态 |
|---|---|---|---|---|---|---|
| 1 | 健康检查/运维面 | NestJS health.controller + operations | Python `/health`、`/api/v1/health`、`/api/v1/info` | 新建（Python 独有，不替代 NestJS /health） | M3 | **已实现** |
| 2 | 模型客户端（DeepSeek 封装） | `study/deepseek-client.ts`、`agent/agent-llm.ts` | Python `app/ai/` provider 抽象 | 平移 + 增强重试/用量/成本 | M4-P0 | 规划 |
| 3 | RAG 检索 | `apps/api/src/rag/`（内存向量库 + 本地确定性 embedding 回退） | Python `app/rag/` | 先复用同语料对照，再按收益决定承载 | M4-P1 | 规划 |
| 4 | AI Coach | `study/ai-tutor.service.ts`、`contextual-coach*` | Python `app/ai/coach` | Python 实现读上下文 + 生成；写路径（AiTutorLog）仍归 NestJS | M4-P2 | 规划 |
| 5 | Agent 工作流 | `apps/api/src/agent/`（6 工具） | Python `app/agents/` | 工作流编排 Python 化；createStudyTask 写路径必须仍走 NestJS API | M4-P3 | 规划 |
| 6 | Mastery 算法 | `packages/shared/src/score-center/mastery.ts` | Python `app/mastery/` | **Shadow 对照**（固定输入测试集），不接管写方 | M5 | 规划 |
| 7 | 推荐算法 | `shared/score-center/{priority,plan,recommendation}.ts` | Python `app/recommendation/` | **Shadow 对照**（同候选集 deepEqual） | M5 | 规划 |
| 8 | FSRS/遗忘模型 | `shared/score-center/fsrs-scheduler.ts` | Python `app/mastery/fsrs.py` | **Shadow 对照**（17 默认权重确定性） | M5 | 规划 |
| 9 | 判题/错因 | `shared/src/learning.ts` | Python 纯函数 | **Shadow 对照**（含 null 分支） | M5 | 规划 |
| 10 | NestJS→Python 调用层 | （不存在） | NestJS 侧 HttpService 包装 | 新增 NestJS 模块（届时单独任务+Owner 批准） | M6 | 规划 |
| 11 | 认证/题库/练习/会话/复习/报告/计划 | `apps/api/{auth,questions,study}` | **保留 NestJS** | 不迁移 | — | 冻结 |
| 12 | 分数账本写方 | `apps/api/score-anchor` | **保留 NestJS** | Python 只读 | — | 冻结 |
| 13 | 导入管道 | `questions/import/` | **保留 NestJS** | 远期单独评估 | — | 冻结 |
| 14 | 前端 | `apps/web` | **保持现状** | 不迁移（阶段 6 前不直连 Python） | — | 冻结 |

## 2. 迁移优先级与理由

1. **P0 模型客户端**：AI 能力的公共底座；NestJS 侧已有超时/错误分类（`deepseek-client.ts:119-159`）
   但无重试、无成本统计（ai-metrics 仅 token 数，`ai-metrics.service.ts:162-178`）——Python 侧补齐。
2. **P1 RAG**：现有实现是进程内存向量库（重启重建，`vector-store.ts:42`），迁移收益=独立扩缩容与
   检索评测；复用同语料（KnowledgeNode/Relation/Question），不重复建知识库。
3. **P2 AI Coach**：依赖 P0/P1；Guardrail 与 fallback 语义照抄（`contextual-coach.prompt.ts:3-12`）。
4. **P3 Agent**：依赖 P0-P2；工具白名单 + 写路径经业务 API 的设计**必须保留**。
5. **P5 算法 Shadow**：不产生直接用户价值但产生**可信度**；固定输入测试集 + 差异逐条归因，
   严禁"为了让 Python 通过而改预期"（任务书 §七）。

## 3. 不迁移清单（防 scope creep）

- StudyController 84 端点 / daily-brief 31 端点：核心业务闭环，已成熟，迁移零收益高风险。
- 分数三层账本（ScorePrediction/Assessment/Outcome/Correction）写方：语义冻结（RULE-08）。
- 导入管道（MinerU/腾讯 OCR provider）：外部依赖重，稳定运行中。
- 认证（自研 HMAC-JWT）：安全敏感，保留。

## 4. 对照测试集提取计划（M5 前置）

| 算法 | 输入样本来源 | 断言方式 |
|---|---|---|
| mastery EMA | `mastery.ts:24-46` 全分支（PRIMARY/legacy × 对/错 × 难度 1-5 × 边界值） | 期望值硬编码（从 TS 计算抽取），Python 输出逐一比对 |
| classifyAction | `plan.ts:36-43` 六分支边界（≥2 错、=0.55、=0.45、=0.7、=45 天） | 每分支 ≥2 案例 deepEqual |
| composeDailyPlan | 固定候选集 + availableMinutes ∈ {30,60,120,180} | 计划序列 deepEqual（generatedAt 除外） |
| FSRS | `fsrs-scheduler.ts` + 未跟踪测试 `test/fsrs-hard-question-interval.test.js` 的案例 | 同断言区间 |
| classifyMistake | `learning.ts:122-146` 七信号矩阵 | 深比较（含 null） |

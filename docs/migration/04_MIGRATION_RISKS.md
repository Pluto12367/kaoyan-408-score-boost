# 04 迁移风险登记（Migration Risks）

> 严重度：P0=可能破坏现有系统 / P1=可能导致错误结论或数据 / P2=工程质量 / P3=体验。
> 每条风险附证据与缓解； mitigation 落地情况在 08 进度中滚动更新。

## R1（P0）双 SoT 风险：Python 侧算出第二套掌握度/推荐

- 证据：`UserKnowledgeMastery` 唯一写方 = `score-center/repository.ts:153,171-175`（OCC）；
  RULE-09 / current-sprint §7 明令禁止第二套状态模型。
- 缓解：Python 阶段 3-5 对 DB **只读**（07 文档铁律）；算法实现只在内存中对照，
  Shadow 输出只进日志/报告；未过 Owner 门不得写任何表。
- 残余风险：低（结构性排除：代码层不提供写路径）。

## R2（P0）Schema 双头管理

- 证据：Prisma 41 迁移（`prisma/migrations/`）；Alembic 若引入会竞争。
- 缓解：backend-python 不含 Alembic；Dockerfile 只跑服务不跑迁移；需要新表 = STOP → Owner。
- 残余风险：低。

## R3（P1）算法对照被"凑绿"

- 证据：任务书 §七明确禁止改预期结果凑绿；RULE-02。
- 缓解：对照期望值从 TS 源码硬编码抽取（03 文档 §4），TS 与 Python 断言同源；
  差异必须逐条归因登记；禁止改 shared engine 来绕过问题。
- 残余风险：中（依赖执行纪律，已写入 08 进度的门禁清单）。

## R4（P1）量级/语义污染跨服务传播

- 证据：mastery=PROXY、selfScore≥0.6 自评污染（score-mastery-evidence-semantics §2.3/§5.4）；
  RULE-05/06/07/11。
- 缓解：Python 输出契约强制携带量级标注（07 文档 §5）；禁止 `?? 0` 式回退；
  "Verified Score Gain"在任何 Python 输出中禁用。
- 残余风险：中。

## R5（P1）AI Key 泄漏面扩大

- 证据：`AI_API_KEY` 现仅 NestJS 持有（`ai-tutor.service.ts:51`）；新增 Python 服务 = 新持有方。
- 缓解：Key 只进 `backend-python/.env`（已 gitignore）；`/api/v1/info` 只暴露布尔 flags（有测试钉死）；
  日志层禁止输出 Settings/连接串（`app/core/logging.py` docstring 约定）；前端永不持有。
- 残余风险：低。

## R6（P1）服务间无认证即上线

- 证据：Python 服务当前无认证（阶段 3 只有健康检查）；阶段 4+ 业务端点若先于认证暴露=风险。
- 缓解：06 文档规则——业务端点在 SERVICE_TOKEN 未配置时 503 not_configured（显式失败）；
  实现于 M4-P0 时同步落地（带测试）。
- 残余风险：中（依赖 M4 执行）。

## R7（P2）Windows 环境差异

- 证据：实测（2026-11-10）：dev DATABASE_URL 带 Prisma `?schema=public` → asyncpg TypeError
  （已修复：`app/core/config.py` normalize_database_url 剥离 Prisma 专属参数，回归测试钉死）；
  compose.test 用 127.0.0.1:55432 而非 localhost（current-sprint §8 地雷）。
- 缓解：URL 规范化集中在一处 + 单测；文档写明连接串要点。
- 残余风险：低。

## R8（P2）Python 3.14 生态成熟度

- 证据：实测 fastapi 0.162.2 / sqlalchemy 2.1.8 / asyncpg 0.32.0 安装成功、22 测试全绿；
  但 3.14 较新，个别库（如未来引入的 sklearn/torch）可能滞后。
- 缓解：requires-python=">=3.11"（Dockerfile 用 3.12-slim）；重依赖按需引入并先验证 wheel。
- 残余风险：低。

## R9（P2）集成测试环境依赖

- 证据：Docker Desktop 需手动拉起（本次实测从关闭到 READY 可自动轮询）；V3 门禁曾 BLOCKED。
- 缓解：迁移文档写明 `npm run db:test:up` 前置；CI 建议加 Python job（M8 部署文档覆盖）。
- 残余风险：低。

## R10（P3）与在途工作线冲突

- 证据：工作区存在 recommendation-exposure 在途修改 + 多个未跟踪文件（00_BASELINE §1）。
- 缓解：本任务零触碰；精确 `git add` 清单提交；`.gitignore` 归属他人不修改
  （backend-python 自带局部 .gitignore）。
- 残余风险：低。

## R11（P3）双端口/双健康检查的运维混淆

- 证据：NestJS :3000 /health 与 Python :8100 /health 并存。
- 缓解：语义区分——NestJS /health 报业务依赖（含 DEGRADED 语义，startup-validation.ts:110-136）；
  Python /health 仅 liveness、/api/v1/health 报自身依赖；compose 层面整合留待 M8 部署文档。
- 残余风险：低。

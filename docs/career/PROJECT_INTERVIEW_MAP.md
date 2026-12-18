# 项目与求职知识映射

映射顺序为 JD → 知识点 → 代码位置 → 实际任务 → 工程证据 → 面试记录 → 独立验收。代码和测试路径说明项目已有材料，其通过状态以当次实际运行记录为准。个人贡献以本人可解释的差异、测试和回答作证。

| 招聘依据 | 知识点 | 代码位置 | 实际任务 | 工程证据 | 面试关联与独立验收 |
|---|---|---|---|---|---|
| J04、J08、J09 | KB-H01、KB-H02、KB-H03 | [答疑控制器](../../apps/api/src/study/study.controller.ts#L366) · [答疑编排](../../apps/api/src/study/study.service.ts#L3978) · [模型桥接](../../apps/api/src/ai-bridge/ai-bridge.service.ts#L79) · [FastAPI 令牌验证](../../backend-python/app/api/v1/deps.py#L12) | M6-b1 模型传输接入，当前导读和练习 | [桥接失败路径测试](../../test/ai-bridge.test.js#L228) · [Python HTTP 契约测试](../../backend-python/tests/test_ai_endpoint.py#L26)。接入后按 Design Gate 确定集成与拒绝路径门禁 | [INT-001](INTERVIEW_QUESTIONS.md#int-001--m6-b1-两跳认证与答疑调用链)。独立画认证与错误链，定位一个错误分支 |
| J01、J05、J07、J13 | KB-B01、KB-B02、KB-B03、KB-J02 | [FastAPI 模型代理](../../backend-python/app/api/v1/ai.py#L23) · [Python 模型客户端](../../backend-python/app/ai/deepseek.py#L54) | 阅读现有 provider 与响应模型。先做 Python 假客户端实验，生产接入范围由 M6-b1 方案评审决定 | [模型客户端替身](../../backend-python/tests/test_ai_provider.py) · [端点验证](../../backend-python/tests/test_ai_endpoint.py) | 模型超时与结构化输出。用假响应复现格式错误、取消和超时，附独立测试输出 |
| J03、J08、J09 | KB-F01、KB-F02、KB-F03 | [Prisma Schema](../../prisma/schema.prisma#L1111) · [Mastery OCC](../../apps/api/src/score-center/repository.ts#L141) · [会话 revision](../../apps/api/src/study/learning-session.repository.ts#L58) | 阅读现有写方和事务，在隔离练习库做 JOIN、索引、并发更新 | [OCC 测试](../../test/score-center-optimistic-lock.test.js) · [并发脚本](../../scripts/integration-batch-submit-concurrency.mjs) | 事务与并发取舍。独立复现冲突，解释更新条件及回滚范围 |
| J02、J05–J07 | KB-L01、KB-L02、KB-O01 | [RAG 语料](../../backend-python/app/rag/corpus_loader.py#L30) · [检索](../../backend-python/app/rag/service.py#L99) · [指标](../../backend-python/app/rag/metrics.py#L42) | 当前为离线评测练习。构造与索引不重叠的题目或文档留出集 | [检索评测入口](../../backend-python/scripts/eval_rag.py) · [检索单测](../../backend-python/tests/test_rag_core.py#L119) | 召回与生成失败归因。独立说明选样、指标和真实失败样本 |
| J06、J11–J13 | KB-M01、KB-M02、KB-N01、KB-O02 | [Agent Loop](../../backend-python/app/agents/service.py#L66) · [工具分发](../../backend-python/app/agents/service.py#L124) | 跟踪只读工具、权限与终止，再用独立样本复现失败恢复 | [Agent 工具与回退测试](../../backend-python/tests/test_coach_agent.py#L138) | 工具权限与终止。独立画事件流，给出需要拒绝的一例及测试 |
| J12、J13 | KB-S01、KB-T01 | [Web 答疑 API](../../apps/web/src/api/endpoints/tutor.ts#L4) · [现有工作流入口](../../apps/web/src/features/sprite/SpriteWidget.tsx#L387) | 追踪当前接口与 UI。流式交互、取消、呈现失败状态用独立前端小练习 | [Contextual Coach UI 测试](../../test/contextual-coach-ui.test.js) | 前端与服务契约。演示发起、取消、重试及降级显示 |

Redis 业务缓存、通用消息队列和独立算法题使用项目外小练习。仓库中 Python Redis 当前提供可选探活，可作为阅读材料。没有对应项目任务的内容在进度表中标为「独立练习」。 [Redis 探活](../../backend-python/app/cache/redis.py)

[招聘依据](JOB_REQUIREMENTS.md) · [技能矩阵](COMPETENCY_MATRIX.md) · [进度](INTERVIEW_PROGRESS.md)

# PR-001 阶段测评验证记录

2026-12-18 核对，基线 41c6af1c，未提交、未部署。Owner 批准 STD-05/09/12 B，STD-16 按新语义更新，其他选 A。补充规则要求至少一道客观题，历史无客观题返回 null 和评分依据不足。

## 数据与行为

浏览器与直接 API 复用会话提交。按题目快照中的全部客观题计分，已答客观正确率与自评数量另列。完整作答且有诊断档案才尝试调档，保留剩余天数。PostgreSQL 中 UserEvent 的用户与日期事件键唯一约束裁决当日调档，payload 记录会话 ID。事件与 User.studyStage 在同一事务，交卷独立先提交。调档失败不会撤销已提交的答案。历史读取 LearningSession 和 PracticeRecord，展示最近 30 次，按当前口径重算。无库模式从内存投影，不写模考历史、不引入 RuntimeState JSON 或 Schema 变更。

参考 [Prisma 事务](https://www.prisma.io/docs/orm/prisma-client/queries/transactions) 和 [PostgreSQL 并发控制](https://www.postgresql.org/docs/current/explicit-locking.html)，采用数据库唯一约束与原子更新。

## 门禁与观测

- RED 运行 node --test test/stage-metrics.test.js，模块未创建时 MODULE_NOT_FOUND。GREEN 3 项 PASS。
- npm run build:api、npm run build:web 均 PASS。Vite 提示有较大分块。
- npm test 首轮 2 项失败，更新旧写入路径断言与 React 测试依赖后复跑 PASS，3241 项中 3238 通过，0 失败，3 SKIPPED（PDF 工具、符号链接权限、条件式计划并发测试）。
- node scripts/integration-postgres.mjs PASS。首次沙箱网络受限，沙箱外首次健康检查超时，重跑通过。真实临时库与 HTTP 验证了缩短题集拒绝、交卷后调档失败保留记录、重复提交拒绝、历史分数和同日跨入口防重复调档。
- node scripts/integration-batch-submit-concurrency.mjs PASS。同一节点 5 次作答后阶段测评再答 3 题，累计 8 次。
- node scripts/integration-clean-account-loop.mjs PASS。低分后天数不变。既有 Gate15 处方转任务仍 PENDING，超出本次范围。
- 本地 Chrome CDP、Vite、真实 API 和 PostgreSQL，临时脚本 node pr001-browser.mjs PASS。登录测试学生并完成入学，进入 #/test，点击开始阶段测评，第一题选 A，提交并确认，观测得分 50、已答 1/2、已答正确率 100%、不判断阶段。刷新后历史仍在。再测两题均选 A，得分 100、完成率 100%、已用于判断阶段，刷新后历史可查。测试容器已移除。
- UNVERIFIED 本轮未单独实测超时后交卷、跨进程并发调档、浏览器交卷后重启 API 再查历史、异常后自动补偿。刷新历史只重读，不能重试调档。每日约束保证成功调档至多一次，交卷与调档之间进程中断仍可能漏调。

## 断言变更理由

- batch-submit-serialization 从逐题 createPracticeRecord 改为仅一次会话提交、逐答案构造、仅一次事务提交，保留禁止并发写入。
- learning-intelligence-assessment-feedback 通过真实会话方法验证触发顺序，来源改为会话 ID，失败校验显式同步错误。task18 仅补齐 React 与历史请求依赖。
- PostgreSQL 夹具使用服务端题集并按实际题数核对记录。批量提交从总题数改断言已答数。新账号从低分延长天数改断言天数不变、部分作答不改阶段。

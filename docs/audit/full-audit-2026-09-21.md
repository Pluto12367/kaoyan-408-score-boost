# 计算机考研 408 个性化提分系统 — 全面只读审计报告

- **审计日期**：2026-09-21（Asia/Shanghai, UTC+8）
- **审计基线**：分支 `feature/v3-product-refactor` @ `73c607a5e3331058a65c1fe9090cefe0dbd40558`（OBSERVED，`git rev-parse`）；`origin` = `88b8da5d`，本地领先 1 个未推送提交（`73c607a5 feat(content): large-question authoring track`）
- **工作树**：` M .gitignore`（仅追加个人 overlay 忽略，合理）+ 他属在途未跟踪文件（`.workbuddy/`、`.zcode/`、`docs/audit/efficiency-2026-09-18/`、`docs/audit/v13-score-improvement-gap-analysis.md`、`docs/development/dsh-development-workflow.md`、`project_understanding.md`、`test/fsrs-hard-question-interval.test.js`）——按要求未触碰
- **审计性质**：Read-only Audit（RULE-01 第一段）。全程未修改任何代码/配置/文档（本报告为唯一新建文件），未执行任何 git 写操作，未 migrate/部署/装依赖/连生产
- **规模（OBSERVED，本机实测）**：`prisma/schema.prisma` **51** 个 model；`prisma/migrations/` **39** 个迁移目录；`apps/api/src` **273** 个 `.ts`；`apps/web/src` **193** 个 `.ts/.tsx`；`packages/shared/src` **62** 个 `.ts`；`test/` **393** 个测试文件；`scripts/` **74** 个 `.mjs`
- **数字分级（RULE-05）**：代码/配置直读与命令实跑 = OBSERVED；由 OBSERVED 推导 = DERIVED；估计/未跑 = PROXY/UNAVAILABLE。本报告不含任何"已验证提分"收益数字。

---

## ① 执行摘要

**总体健康度评级：B−（架构与语义治理强，发布工程与安全默认值偏弱）。**

项目的**核心语义治理是真实且扎实的**：新 `score-center` 引擎在 RULE-05~11 上基本合规——OBSERVED/PROXY 三层分列打标、`null≠0`、`expectedBenefitIsEstimate`、遗忘风险"无数据=null 不等于风险"、`UserKnowledgeMastery` 唯一写方 + version OCC、39 个迁移线性可重放且破坏性操作仅限标准 enum 演化并带内联回滚。审计文档在 RULE-11 上自律（v13 报告明写 "Verified Score Gain / 30d = UNVERIFIED"）。这些不是表面功夫，是逐模块读码确认的。

但**当前 HEAD 不具备生产发布条件**，阻塞项集中在"验证闭环失效"与"安全负默认"：

**最关键的 8 个问题（按发布阻断度排序）：**

1. **TEST-001（P1）｜测试门禁实际是红的，账本却记绿**：本机实跑 `npm test` = **exit 1，2607 用例 / 2603 通过 / 2 失败 / 2 跳过**（`test/transfer-probe-service.test.js:215`、`:231`）。根因是**定时炸弹测试**——测试把时钟钉在 `2026-09-12`，而服务 `transfer-probe.service.ts:122` 用运行时 `new Date()`，日期推进后投递窗口已过。账本反复记录的 `2607/2605/0/2 exit 0` 在当前日期不可复现。
2. **CICD-001（P1）｜活跃分支上 CI 从不运行**：`.github/workflows/deploy-pages.yml:4-7` 只在陈旧分支 `codex/deployment-ready` 触发。上面那 2 个失败在 `feature/v3-product-refactor` 上没有任何 CI 拦截，PR/push 无质量门。
3. **SEC-01（P1）｜JWT/邀请码密钥静默回退到源码公开硬编码值**：`auth.service.ts:240-245`、`invitation.service.ts:211-216` 在 `NODE_ENV` 非 production/staging 时回退 `'development-only-change-this-secret'`。HMAC-SHA256 对称签名，密钥已随仓库公开，可本地自签 `{role:'admin'}` 的合法 token。容器路径因 `NODE_ENV=production` 缓解，但 `railway.toml` 不设 `NODE_ENV`，裸进程/拼写错误的部署会落入公开密钥分支。
4. **SEC-02（P1）｜RoleGuard 缺省放行**：`role.guard.ts:21` 未标 `@Roles()` 的路由直接 `return true`，不查 token、不查用户。当前路由都逐一标注（未发现已暴露匿名路由），但这是"靠每个 handler 记得写装饰器"的脆弱负默认，一次遗漏即成未授权端点。
5. **DEP-02（P1）｜生产 compose 出厂明文 HTTP**：`compose.production.yml:72,87` 默认 `ALLOW_INSECURE_HTTP_IP=true`、`WEB_ORIGIN=http://${PUBLIC_IP}`，跳过"WEB_ORIGIN 必须 https"校验。默认出厂栈跑在公网 IP 明文 HTTP 上，登录/refresh token/JWT 全程可被中间人窃听。
6. **EV-1 + SHAR-01（P1×2）｜"无证据"被读成"薄弱"，两套引擎同病**：新引擎 `repository.ts:34` 冷启动中性先验 `mastery=0.5` 恰好低于 `LOW_MASTERY` 阈值 0.55、`recentAccuracy=0.55<0.65`，零作答节点被折算成正向薄弱信号（priority.ts:53-60,127-128）；旧引擎 `learning.ts:657-666` 对从未练习知识点用考频/重要度伪造 masteryRate≈36–50、`wrongRate` 未知→1、weaknessScore≈142，排进"最薄弱前 5"。两者都违反 RULE-06/07，把 absence 当 positive claim。
7. **DOC-001（P1）｜项目基线文档约一半失真**：`PROJECT_CONTEXT.md` 基线停在 2026-08-05（commit `333ec3c`），称 **28 model / 20 迁移 / 35 测试**，实测 **51 / 39 / 393**。`ARCHITECTURE.md:12` 同样写"20 迁移"。
8. **EV-3 / BACK-1（P2，需 Owner）｜自评与 EMA 方向倒挂**：`selfScore≥0.6` 计 correct 流入掌握度 EMA（§5.4 已注册未修）；EMA 错误目标≈0.38，低掌握度节点**答错反而涨掌握度**（已知生产语义，影子分析已观测）。

**发布就绪度判断：暂缓（NOT READY）。** 无 P0、无数据损坏、无已暴露的可直接接管生产的漏洞（SEC-01 在容器默认路径被缓解），但：测试套件当前为红、CI 在活跃分支不运行、安全负默认未 fail-closed、文档基线失真约一半。**建议在任何生产发布前，先关闭第 1–5 项（测试红 + CI 空转 + 三项安全默认），其余 P1 紧随其后。**

---

## ② 审计方法、范围与门禁证据

### 方法
按 AGENTS.md §1 事实唯一来源 = 实际代码/配置/Prisma/迁移/git/测试。审计切为 4 个并行分片，各分片端到端"读取→分析→交叉验证→标准化发现"，再由 Organizer 跨片去重、合并、定级。

### 门禁实跑结果（RULE-15 五态，全部本机实跑）

| # | 门禁 | 命令 | 退出码 | 五态 | 实测摘要 |
|---|---|---|---|---|---|
| 1 | 单测/契约 | `npm test`（先 build:shared 再 node:test） | **1** | **FAIL** | `# tests 2607 / # pass 2603 / # fail 2 / # cancelled 0 / # skipped 2 / # todo 0`；失败用例 = TEST-001 |
| 2 | API 构建 | `npm run build:api` | 0 | **PASS** | tsc + nest build 无错误 |
| 3 | Web 构建 | `npm run build:web` | 0 | **PASS** | vite build 成功；仅 chunk 体积告警（index.js 1655KB / gzip 235KB），非失败 |
| 4 | 开发环境校验 | `npm run validate:env:development` | 0 | **PASS** | `Environment validation passed for development.` |
| 5 | PG 集成 E2E | `npm run test:integration:postgres` | — | **BLOCKED（NOT RUN）** | 需 `compose.test.yml up` 真实 PG；Docker 29.2.0 在但未起库，不在被要求的 4 门禁内 |

> 未运行项声明：29 个 `scripts/integration-*.mjs`（真实 PG+HTTP 套件）未跑；lint 未跑（仓库本就无 lint 配置，AGENTS.md 明示）；未做 `npm install`、未连生产/staging。`npm audit` 未运行，CVE 项标 **UNAVAILABLE**，不构成"无已知漏洞"结论。
> 静态门禁排查（grep 全 `test/` 与 `scripts/`）：`.only(`=0、`.todo(`=0、`describe.only/it.only`=0；`.skip(` 仅 1 处（TEST-004）。未发现为凑绿而删改既有断言的痕迹。

### 覆盖范围
12 个审计域全部有人覆盖：①鉴权安全 ②study 核心 ③题库/导入 ④提分证据链 ⑤shared 引擎 ⑥前端 API/mock ⑦前端 UI/状态 ⑧数据层 ⑨测试门禁 ⑩部署/CI ⑪依赖供应链 ⑫文档与仓库卫生。

---

## ③ 12 个域分节发现

### 域 1 · 鉴权与安全

**SEC-01 ｜ P1 ｜ 安全 ｜ JWT/邀请码密钥静默回退源码公开硬编码值**
证据：`apps/api/src/auth/auth.service.ts:240-245`（`return 'development-only-change-this-secret'`）、`invitation.service.ts:211-216`。生产强校验仅在 `NODE_ENV==='production'||'staging'` 执行（`main.ts:19`，要求 JWT_SECRET≥32 字符）。
影响：HMAC-SHA256 对称签名，密钥随仓库公开；任一"NODE_ENV 非 production/staging 但对公网暴露"的实例，攻击者可本地自签 `{sub:<任意id>, role:'admin'}` 绕过全部 `@Roles('admin')`。容器路径缓解（`Dockerfile:43`、`compose.production.yml:69` 均设 production）；`railway.toml` 不设 NODE_ENV。
建议：默认分支改 `throw`，删除源码内公开密钥常量；强校验改为"非显式 dev/test 即强制"；补"无 JWT_SECRET 时自签 token 必须 401"集成断言。

**SEC-02 ｜ P1 ｜ 安全 ｜ RoleGuard 缺省放行，未标 @Roles() 的路由 = 完全无认证**
证据：`apps/api/src/auth/role.guard.ts:16-21`（`if (!allowedRoles?.length) return true;`）。
影响：负默认模型。当前 study/score-anchor/questions 路由均逐一显式标注（OBSERVED），未发现已暴露匿名路由（PROXY：仅静态阅读，未做运行时全量路由枚举）；但一次遗漏即成未授权端点。
建议：反转默认——无角色元数据默认 401，显式白名单 login/register/health/demo-login。

**SEC-03 ｜ P2 ｜ 安全/数据隔离 ｜ 教师授权进程内 Map 缓存 + 启动无条件 upsert 演示 teacher-001/admin-001**
证据：`teacher-student-authorization.repository.ts:17`（`authorizations = new Map`）、`:42-51`（启动对生产 User 表 upsert `teacher-001`/`admin-001`）。
影响：多副本下副本间授权不一致（B 上 grant 的授权读不到）；每次启动在生产 User 表写两个无 passwordHash 账号，若 `ALLOW_DEMO_AUTH=true` 误开，demo-login 直接给出这两个身份的 token。
建议：授权判断每次查库（已有先例 `score-anchor.service.ts:306`）或加 TTL；移除生产启动 upsert，仅纯内存 demo 模式注入。

**SEC-04 ｜ P2 ｜ 安全 ｜ demo-login 边界完全依赖环境变量正确**
证据：`auth.service.ts:74-81`、`:93-95`。生产 compose 正确设 `ALLOW_DEMO_AUTH="false"`，但该防护纯靠人工变量正确。
建议：`NODE_ENV=production` 时 demo-login 从路由层不可用；启动期 `production && ALLOW_DEMO_AUTH=true → 拒绝启动`。

**SEC-05 ｜ P3 ｜ 输入校验 ｜ login 用未类型化 body，绕过全局 ValidationPipe**
证据：`auth.controller.ts:23`（`@Body() input: { email?: string; password?: string }`），对比 register 用 `RegisterAccountDto`。service 层仍手工校验 400，未发现可利用绕过。
建议：定义 `LoginDto`。

**SEC-06 ｜ P3 ｜ 凭据卫生 ｜ 本地 .env.development 含真实 DeepSeek/Jina key（已 gitignore 未入库）**
证据：`git ls-files` 仅跟踪 4 个 example 模板；`.env.development` tracked=False 且已被 `.gitignore:4` 忽略；但文件内含真实 `AI_API_KEY=sk-...`（DeepSeek）、`EMBEDDING_API_KEY=jina_...`（Jina）。**未泄漏到仓库，不构成 P0/P1**。
建议：视为已暴露凭据，轮换 DeepSeek/Jina key。

**正向确认（已核查无问题）**：自研 HMAC-SHA256 无 alg confusion（签名前按 header.payload 重算比对、不读 header alg）；`timingSafeEqual` 比对；refresh token 仅存 HMAC 哈希、单次使用即吊销、30 天过期、改密级联吊销；scrypt + 16 字节随机盐；横向越权主路径 `study.controller.ts:872-891` 本人/教师授权/admin 三级；CORS 按 `WEB_ORIGIN` 白名单非 `*`；所有 raw SQL 为 Prisma 参数化 tagged template，无字符串拼接；第三方 key 均来自 `process.env`，日志仅记是否配置、未见 key 原文入日志。

---

### 域 2 · 后端 study 核心正确性

**BACK-1 ｜ P2 ｜ 正确性（已知在途，RULE-14）｜ EMA 低分区间"答错反升掌握度"**
证据：`packages/shared/src/score-center/mastery.ts:19-22`（`targetForAttempt(false,d=1)≈0.38`）、`:36`（EMA）；写方 `apps/api/src/score-center/service.ts:263-275`。当前 mastery 低于错误目标时，`target-mastery>0`，一次答错把 mastery 往上拉，与"答错→更弱"语义相反。影子分析已观测（低分区中位 Δ +0.0229）。
建议：答错目标引入"不高于当前 mastery"下界——**改动判题/掌握度语义，触发 RULE-14 STOP，需 Owner 批准**。

**BACK-2 ｜ P3 ｜ RULE-06 ｜ 冷启动 overallAccuracyRate 伪造为 55**
证据：`recommendation.service.ts:259`（`totalAttempts>0 ? ... : 55`）；消费 `practice-set-recommendation.adapter.ts:84`。零作答用户被赋 55%，命中"薄弱专题突破"文案；不直接展示，reason 文案已诚实写"证据不足"。
建议：无数据时该字段为 `null`/`insufficient_data`。

**BACK-3 ｜ P3 ｜ 错误处理 ｜ 空 catch 静默降级周调整且无日志**
证据：`study.service.ts:1226`（`} catch { weeklyAdjustment = undefined; }`）。不伪造数字但排障不可见。
建议：catch 内 `logger.warn`。

**正向确认**：`submitPaper`/`submitPracticeSet`/`submitStageAssessment` 均串行 await（p15-concurrent-mastery-fix，避免同节点 OCC 重试耗尽）；`createPracticeRecordWithReceipt`（:3199）pending receipt + requestHash 校验 + 冲突 409 + 处理中 425 + 同处一个 `$transaction`（:3228）；缓存刷新失败走 `logger.error`（:488）非静默。

---

### 域 3 · 题库 questions/import

**IMP-1 ｜ P3 ｜ 数据卫生 ｜ 永久资产事务外复制，回滚留孤儿**
证据：`import-confirmation.service.ts:42`（`preparePromotions` 在 `$transaction` 前复制永久副本），注释明示"后续 sweep 清理"。未观察到绑定孤儿的自动 sweep。
建议：确认 cleanup 覆盖"未被 Question.importedQuestionId 引用的 permanent 资产"。

**IMP-2 ｜ P2 ｜ 启动顺序 ｜ 全新库"先导入后启动"崩溃风险（文档已登记 open）**
证据：`PROJECT_CONTEXT.md` §8 登记为 P1。导入本身有状态机/幂等保护，本审计未复现该启动路径。
建议：维持登记，由 Owner 在部署轨道关闭。

**正向确认**：版本化"历史不改写"（`questions.service.ts:246-260` PATCH 事务内旧行 `isCurrent=false`、新建 version+1 行）；导入确认 Serializable 隔离 + `FOR UPDATE` 行锁 + 幂等键 replay-or-reject + `pg_advisory_xact_lock` 去重（`import-confirmation.service.ts:119,222,170,128`）；候选审核走 revision OCC。未发现半提交/无幂等/历史被改写类 P0/P1。

---

### 域 4 · 提分证据链后端（RULE-05~11）

**EV-1 ｜ P1 ｜ RULE-06/07 ｜ 冷启动中性先验 0.5 恰低于 LOW_MASTERY 阈值，零证据节点被读成薄弱**
证据：`score-center/repository.ts:34-42`（`NEUTRAL_MASTERY={mastery:0.5,accuracy:0.55,recentAccuracy:0.55,attempts:0}`）；`recommendation.service.ts:198`（无行时 `neutralMastery()`）；`score-center/priority.ts:53-60`（`mastery ?? 0.5`、`recentAccuracy ?? 0.55`）、`:127-128`（`LOW_MASTERY` 在 <0.55、`LOW_ACCURACY` 在 <0.65）。
影响：零作答节点得 mastery=0.5 < 0.55、recentAccuracy=0.55 < 0.65 → 落入薄弱区间并抬高排序。当前 `recommendation.service.ts:249` 只取 `.breakdown`、reasons 未落学生文案，故定 P1 而非 P0。
建议：attempts=0 节点在 weakness/reason 层显式 `insufficient_data`，不参与阈值判定——**改推荐语义，RULE-14 STOP**。

**EV-2 ｜ P2 ｜ RULE-06（边界可接受）｜ 持久化中性掌握度 0.5/0.55**
证据：`repository.ts:34`；`mastery.ts:68-73`（`attempts<=0` 返回 `untouched`）。中性值仅首答创建时产生、不预写库、读侧 attempts=0 挡成 untouched。
建议：维持现状，确保读侧不把 attempts=0 行当"测得 50%"。

**EV-3 ｜ P2 ｜ RULE-08/§5.4（已注册）｜ 自评 selfScore≥0.6 计 correct 流入掌握度 EMA**
证据：`study.service.ts:3413-3414`（`correct = (selfScore/maxScore)>=0.6`）、`:3439`（`gradingMode:'self_assessed'`）。失分侧已把 self_report 单列 PROXY（`score-loss.service.ts:113`），但掌握度 EMA 仍把 self_assessed correct 当客观作答。
建议：长期用 rubric 评分替换自评；掌握度写入对 self_assessed 降权/不进 PRIMARY——**判题/掌握度语义，RULE-14 STOP**。

**正向确认（合规，不计发现）**：OBSERVED/PROXY 分列（`error-diagnosis.ts:184-185`）；未定价不出数（`score-loss.service.ts:112` `?? null`、守恒违例拒绝、append-only）；expectedBenefit 诚实（`score-opportunity.ts:298-300` `IsEstimate:true,kind:'PROXY',calibrated:false`）；遗忘无数据=null（`forgetting-risk.ts:95-113`）；prediction 标 PROXY、outcome 需 teacher/admin 一步 verified（`score-anchor.service.ts:374,474`）；`userKnowledgeMastery` 全仓仅 `repository.ts:153/171` 两处写（唯一写方，RULE-09）；全仓未发现把 expected/recoverable/mastery-gain 称"已验证提分"（RULE-11 干净）；未发现 `?? 0.75` 合成默认。

---

### 域 5 · shared 引擎纯函数

**SHAR-01 ｜ P1 ｜ RULE-06/07 ｜ 旧引擎对未练习知识点伪造 masteryRate 并判 weak**
证据：`learning.ts:657-659`（attempts=0 时 `masteryRate = max(10, round((frequency+importance)*6))` ≈36–50）、`:665`（`wrongRate = attempts ? ... : 1`）、`:666`（weaknessScore≈142）、`:695-698`（weakPoints 降序取前 5）。
影响：从未练过的知识点得看似实测的 masteryRate、判 weak、进"最薄弱前 5"并进入计划/推荐。新引擎 `mastery.ts:68` 已正确返回 `untouched`，旧引擎未对齐。
建议：attempts=0 置 `null`/no-evidence 桶，或随 SHAR-05 退休旧引擎。

**SHAR-02 ｜ P2 ｜ RULE-11 ｜ estimatedGain 以"预计提分空间 N 分"呈现，缺"仅为估算"免责**
证据：`learning.ts:704`、`:717`（summary 直写"预计提分空间 ${estimatedGain} 分"）。同文件 `estimatePredictedScore`（:775）与 score-opportunity 均有"仅为估算"限定，此处缺失。
建议：summary 追加"（估算，非已验证提分）"。

**SHAR-03 ｜ P2（已知在途）｜ 正确性 ｜ 同 BACK-1 EMA 答错目标倒挂**（交叉引用，不单列）。

**SHAR-04 ｜ P3 ｜ 可复算性 ｜ shared 纯函数内含时钟与随机源**
证据：`learning.ts:192,201,540`（Date.now）、`plan.ts:97`（缺省回退墙钟）、`nodeMastery.ts:223,349`、`ai-tutor.ts:232,258`（Math.random 兜底 ID）。`recommendation.ts` 已用 `input.meta.now` 确定性注入（好）。
建议：`now` 改必填或文档标注 plan.ts 非纯；随机 ID 改内容哈希。

**SHAR-05 ｜ P2（已知 P2-2）｜ RULE-09 ｜ 掌握度/推荐双引擎并存**
证据：经典闭环（`learning.ts` KnowledgePoint 粗粒度 16 点）vs 新引擎（`score-center` KnowledgeNode + UserKnowledgeMastery）。ARCHITECTURE §10 已列 P2-2，统一进行中。另 `learning.ts:195` 多知识点题只记首点（已记 P2）。
建议：继续 P2-2 统一；完成前两表面标注来源引擎。

**SHAR-06 ｜ P3 ｜ 数据一致性 ｜ 趋势 overall 层缺快照补 0，subject 层补 null**
证据：`nodeMastery.ts:277-278`（空桶 `averageMastery=0`）vs `:313-315`（subject 层 null）。
建议：overall 空桶改 null。

---

### 域 6 · 前端 API 边界与 mock

**FEAPI-01 ｜ P2 ｜ RULE-06 ｜ 预测器仍 `currentScore ?? 0` / `targetScore ?? 100`**
证据：`StudentProgressOverview.tsx:72,81`、`ReportSummaryPanel.tsx:73`；同文件 `:66` remainingDays 已正确 `?? null` 且未知时 `predicted=null`（:67），另两个未修。未填当前分时从 0 起算，bestEstimate 被严重低估。
建议：currentScore 为 null 时同样 withhold 预测。

**FEAPI-02 ｜ P2 ｜ 数据一致性 ｜ 未设置分数渲染成 0**
证据：`DiagnosticSummary.tsx:59-60`、`StudentProgressOverview.tsx:197`。未填显示"0"而非"--"。
建议：null 时显示"--"/"未设置"。

**FEAPI-03 ｜ P3 ｜ 仓库卫生 ｜ client.ts 重复且死代码的 isStaticDemoMode**
证据：`client.ts:139-143` 复制 `env.ts:20-24`，grep 无人从 client 导入。
建议：删除副本，统一从 env.ts 导入。

**FEAPI-04 ｜ P3 ｜ mock 边界 ｜ setOverview 在 data=null 时以 mock 为底**
证据：`useDashboardOverviewData.ts:46`（`base = current.data ?? createMockOverview()`）。生产失败后窄窗内可能把 mock 派生当 ready 渲染。
建议：data=null 且非 mock 模式时阻断乐观更新。

**正向确认（本仓库最强部分）**：`env.ts` mock 门禁严格——`isStaticDemoMode()` 要求 hostname 以 `github.io` 结尾**且**无 `VITE_API_BASE_URL`；`isMockAllowed()` 仅静态演示或 DEV 放行，生产/预发不会误开；每个 endpoint 均 `if(!response.ok) throw`，无静默回退；`LearningInsightsCard.tsx:68-88` 显式"绝不回退 mock"；mock 与真实响应共用同一 TS 类型。

---

### 域 7 · 前端 UI/状态

**FEUI-01 ｜ P2（已知 P2）｜ 可访问性 ｜ 演示横幅醒目度不足**
证据：`App.tsx:1427-1431`（`role="status"` 顶部小字）。生产 error 走另一条不串。
建议：做常驻高对比 ribbon 标"演示数据"。

**FEUI-02 ｜ P2（已知 P2-3）｜ 可维护性 ｜ App→StudentSections ~30+ props prop drilling**
证据：`App.tsx:1438-1489`；App.tsx 约 78KB/1700+ 行。无路由/状态库，跨 section 状态全在 App 层向下透传。新组件 `LearningInsightsCard` 自包含取数是正确方向。
建议：按 workspace 抽 context 或轻量状态层。

**FEUI-03 ｜ P3 ｜ 可维护性 ｜ window.location.hash 充当"路由"**
证据：`LearningInsightsCard.tsx:100`。无真实 URL 路由，后退/刷新/深链不恢复。
建议：引入最小路由。

**FEUI-04 ｜ P3 ｜ 语义（低）｜ 入学向导预填 examYear=次年、remainingDays=120**
证据：`OnboardingWizard.tsx:17,20`。用户可改的表单预填，非持久化编造。
建议：标注为建议值；剩余天数由考试日期推导。

**正向确认**：localStorage 键各自单一所有者；AI 答疑只传真实 `questionId` + 已判答案（`App.tsx:974-977`），不把未验证数据当上下文；认证刷新单飞防并发消费一次性 refresh token。

---

### 域 8 · 数据层（Prisma schema 与迁移）

**DATA-01 ｜ P2 ｜ 数据一致性（已登记）｜ 掌握度双轨并存**
证据：`KnowledgePoint`（无持久化掌握度列）与 `UserKnowledgeMastery`（`@@unique([userId,knowledgeNodeId])`）两套关系并存。与 SHAR-05 交叉确认；全仓仅 `score-center/repository.ts:153/171` 写 UserKnowledgeMastery，无第二写方。
建议：维持 P2-2 统一；收敛前禁止任一路径把对方值回填为事实（RULE-07）。

**DATA-02 ｜ P3 ｜ 部署健壮性 ｜ 无 DATABASE_URL 时各模块自行降级、行为不一致**
证据：`prisma.service.ts:7-12`；20+ 处 repository `get enabled()` 守卫；`health.controller.ts:53` 暴露 `dataSource:'memory-api'`。未发现生产静默回退 mock（生产必设 DATABASE_URL），但"缺库即内存演示"是全局隐式行为，且与登录 503 行为不一致。
建议：`NODE_ENV=production && 缺 DATABASE_URL → 硬失败`，统一"缺库即拒启动"。

**DATA-03 ｜ 正向确认（PROXY 待运行时验证）｜ 迁移链线性、破坏性操作有限、null≠0 合规**
证据（OBSERVED）：39 迁移时间戳单调递增（20260712072349→20260918000000）无重复/分叉；破坏性语句仅标准 enum 演化（DROP TYPE + RENAME）与 DROP INDEX IF EXISTS，其余 DROP 均为注释内 Rollback 说明；`Question.maxScore Float?`（注释"null=未定价≠0"）、`questionSubtype?`；167 处 `onDelete` 策略合理（import Restrict / 派生 Cascade / 可空 SetNull）；RuntimeState 已迁入正式表，无 JSON 文件持久化残留。**迁移与 schema 的运行时一致性为 PROXY——未跑 `prisma migrate diff/status`，不宣称数据库实际可迁移。**

---

### 域 9 · 测试与门禁真实性

**TEST-001 ｜ P1 ｜ RULE-15 ｜ npm test 当前为 FAIL（定时炸弹测试）**
证据：实跑 `# fail 2`，失败 `test/transfer-probe-service.test.js:215`（`0!==1` deliveredCount）、`:231`（级联 TypeError）。测试时钟钉在 `:30` `NOW=2026-09-12T04:00Z`，服务 `transfer-probe.service.ts:122` 用运行时 `new Date()`。单独复跑确定性复现（11 用例 9 过 2 败）；未推送提交只改 docs/CSV/导入脚本，故失败在已推送树即存在，**非本轮代码回归**。
建议：给 TransferProbeService 注入可替换时钟；修完重跑 `npm test` 并把真实计数写回账本。

**TEST-002 ｜ P2 ｜ RULE-02 相邻 ｜ 空心"发布门槛"断言**
证据：`test/v4-evaluation-v3.test.js:305` 自称 release gate (V4-15)，函数体只有 `assert.ok(true)`，从未数用例，永远通过。
建议：改为真实统计用例数并断言 ≥60，或删除假门槛。

**TEST-003 ｜ P3 ｜ 弱断言 ｜ 死填充 `assert.ok(true)`**
证据：`test/recommendation-honesty.test.js:113`。建议删除。

**TEST-004 ｜ P3 ｜ 覆盖被环境吞没 ｜ 条件性 skip 静默丢覆盖**
证据：`test/question-import-storage-behavior.test.js:224`。建议跳过时打印 stderr 并在 CI 汇总可见。

**TEST-005 ｜ P2 ｜ RULE-03 ｜ PG E2E 覆盖结构与已知债务**
证据：74 脚本中 52 个连 PG、61 个走 HTTP；29 个 `integration-*.mjs` 中含 401 断言 19、403 断言 8、幂等断言 17（主干有覆盖但不普遍）；`scripts/integration-postgres.mjs` ~1261 行有 2026-09-07 起的预存失败债务（本任务未复跑）。
建议："每个新写路径至少一条拒绝路径断言"做成 checklist；复跑 postgres 套件确认债务现状。

---

### 域 10 · 部署 / CI / 配置

**CICD-001 ｜ P1 ｜ CI 空转 ｜ 活跃分支上 CI 从不运行**
证据：`.github/workflows/deploy-pages.yml:4-7` 触发器仅 `codex/deployment-ready` + `workflow_dispatch`。workflow 本身不空壳（postgres:16 service、npm test、integration、build、docker build 俱全），但只在陈旧分支触发。
建议：触发分支改 `feature/v3-product-refactor` 或加 PR trigger——**CI 配置变更，账本已标注需 Owner 决策（RULE-14）**。

**DEP-02 ｜ P1 ｜ 安全/传输 ｜ 生产 compose 出厂明文 HTTP**
证据：`compose.production.yml:72,87`（`WEB_ORIGIN:-http://${PUBLIC_IP}`、`ALLOW_INSECURE_HTTP_IP:-true`）；`public-environment.ts:59-69` 为真时跳过 https 校验。
建议：`ALLOW_INSECURE_HTTP_IP` 默认 false；WEB_ORIGIN 不设 http 默认值，缺失即拒启动。

**CICD-002 / DEP-01 ｜ P2 ｜ 部署漂移 ｜ 多目标并存、无单一权威生产源**
证据：根目录 Dockerfile、Dockerfile.web、compose.production.yml、compose.https.yml、vercel.json、netlify.toml、railway.toml、server.js 并存；vercel/netlify 配置逐字重复；railway.toml 未声明 JWT_SECRET/WEB_ORIGIN/DATABASE_URL 注入约定，易落入 SEC-01 无密钥分支。
建议：docs 定一份部署拓扑（API/静态前端/备份/HTTPS 各归谁），其余标归档/候选。

**正向确认**：feature flag 自律——`TRANSFER_PROBE_ENABLED` 默认 false（pool=0）、`MASTERY_SEMANTICS` 刻意缺席（C1 OFF）、`ALLOW_DEMO_AUTH="false"`。

---

### 域 11 · 依赖与供应链

**DEP-03 ｜ P3 ｜ 安全头 ｜ 静态托管缺 HSTS/CSP**
证据：`vercel.json:15-18`、`netlify.toml:16-19` 仅 X-Frame-Options/nosniff/Referrer-Policy。
建议：上 HTTPS 后补 HSTS；按内联资源补宽松 CSP。

**正向确认**：lockfile 在位；根 postinstall 仅 `build:shared`，无 `rm -rf`/`curl|sh`/硬编码内网；Docker 用 `npm ci --ignore-scripts` 防脚本投毒；74 个脚本 spawn 均为测试/编排无外部输入拼 shell；依赖版本区间合理（NestJS 10.4/Prisma 5.18/React 18.3/Vite 5.4）。**CVE 为 UNAVAILABLE（未跑 npm audit）**；`engines.node` 未声明（容器钉 node:22-alpine，本地/CI 大版本差异为 P3 观察项）。

---

### 域 12 · 文档与代码一致性 + 仓库卫生

**DOC-001 ｜ P1 ｜ 文档失真 ｜ PROJECT_CONTEXT/ARCHITECTURE 基线约一半失真**
证据：`PROJECT_CONTEXT.md:33/91/93`（基线 2026-08-05 `333ec3c`）称 28 model/20 迁移/35 测试；实测 51/39/393。`ARCHITECTURE.md:12` 同写"20 迁移"。
建议：更新规模行并刷新"最后核对基线"日期/commit。

**DOC-002 ｜ P2 ｜ 状态账本失真 ｜ HEAD 行与实测不符**
证据：`current-sprint.md:3` 权威块称 local==origin==`88b8da5d`；实测本地 HEAD=`73c607a5` 领先 1 个未推送提交。
建议：按 RULE-16 补一行当前本地 HEAD 与"领先 origin N 个提交"。

**DOC-003 ｜ P3 ｜ 次要地图失真 ｜ CLAUDE.md 陈旧数字**
证据：`CLAUDE.md:109` "46 models"（实际 51）。建议刷新或标注"以代码为准"。

**DOC-004 ｜ P2 ｜ 仓库卫生 ｜ theme 优化产物被提交进仓库根**
证据（git ls-files 验证 TRACKED）：`OPTIMIZATION_COMPLETE.txt`、`theme-preview.html`、`theme-optimization-report.md`、`README_THEME_OPTIMIZATION.md`、`THEME_OPTIMIZATION_COMPLETE.md`。
建议：移入 `docs/` 子目录或从版本库移除。

**DOC-005 ｜ P3 ｜ 仓库卫生（正向）｜ .gitignore 未提交改动恰当**
证据：`git diff .gitignore` 仅追加 `AGENTS.local.md`/`CLAUDE.local.md`；本地 `*local*.log` 已被 `*-local.log` 规则正确忽略。无需处理。

**审计夸大排查（正向）**：`v13-baseline-report.md:8,214` 明写"不构成 Verified Score Gain 声明"；`v13-score-improvement-gap-analysis.md:193` 记 "Verified Score Gain / 30d = UNVERIFIED"；current-sprint 通篇区分 `CODE READY`/`DEPLOYED`/`DEPLOYMENT PENDING`（RULE-13）。**未发现把 PROXY 称 verified gain、或把 CODE READY 称 DEPLOYED 的当前夸大表述。**

---

## ④ 问题汇总表（P0→P3）

| 编号 | 域 | 严重度 | 类别 | 标题 | 证据位置 |
|---|---|---|---|---|---|
| — | — | P0 | — | **无 P0** | — |
| SEC-01 | 1 | P1 | 安全 | JWT/邀请码密钥回退源码公开硬编码值，可本地自签 admin token | auth.service.ts:240-245; invitation.service.ts:211-216 |
| SEC-02 | 1 | P1 | 安全 | RoleGuard 缺省放行，未标 @Roles() 路由完全无认证 | role.guard.ts:16-21 |
| DEP-02 | 10 | P1 | 安全/传输 | 生产 compose 出厂明文 HTTP + ALLOW_INSECURE_HTTP_IP 默认 true | compose.production.yml:72,87 |
| EV-1 | 4 | P1 | 语义契约 | 冷启动先验 0.5 恰低于阈值，零证据节点被读成薄弱 | repository.ts:34; recommendation.service.ts:198; priority.ts:53-60,127-128 |
| SHAR-01 | 5 | P1 | 数据一致性 | 旧引擎对未练习知识点伪造 masteryRate 并判 weak 进前 5 | learning.ts:657-666,695-698 |
| TEST-001 | 9 | P1 | 门禁真实性 | npm test 实际 FAIL（2 定时炸弹失败），账本"0/exit0"不可复现 | transfer-probe-service.test.js:215,231,30; transfer-probe.service.ts:122 |
| CICD-001 | 10 | P1 | CI | 活跃分支 feature/v3-product-refactor 上 CI 从不运行 | deploy-pages.yml:4-7 |
| DOC-001 | 12 | P1 | 文档失真 | PROJECT_CONTEXT/ARCHITECTURE 28/20/35 vs 实测 51/39/393 | PROJECT_CONTEXT.md:33,91,93; ARCHITECTURE.md:12 |
| SEC-03 | 1 | P2 | 安全/隔离 | 教师授权进程内 Map + 启动 upsert 演示 teacher/admin 到生产库 | teacher-student-authorization.repository.ts:17,42-51 |
| SEC-04 | 1 | P2 | 安全 | demo-login 边界完全依赖环境变量正确 | auth.service.ts:74-81,93-95 |
| DATA-01 | 8 | P2 | 数据一致性 | 掌握度双轨并存（KnowledgePoint vs UserKnowledgeMastery） | schema; score-center/repository.ts:153,171 |
| DATA-02 | 8 | P3 | 部署健壮性 | 无 DATABASE_URL 时各模块自行降级、行为不一致 | prisma.service.ts:7-12; health.controller.ts:53 |
| DEP-01/CICD-002 | 10/11 | P2 | 部署漂移 | 多部署目标并存无权威源；railway.toml 未注环境变量 | 根目录部署配置文件群 |
| BACK-1/SHAR-03 | 2/5 | P2 | 正确性 | EMA 低分区间答错反升掌握度（已知在途） | mastery.ts:19-22,36 |
| BACK-2 | 2 | P3 | 语义 | 冷启动 overallAccuracyRate 伪造 55 | recommendation.service.ts:259 |
| IMP-1 | 3 | P3 | 数据卫生 | 永久资产事务外复制，孤儿依赖后续 sweep | import-confirmation.service.ts:42 |
| IMP-2 | 3 | P2 | 启动顺序 | 全新库"先导入后启动"崩溃风险（已登记 open） | PROJECT_CONTEXT.md §8 |
| EV-2 | 4 | P2 | 语义 | 持久化中性掌握度 0.5/0.55（边界可接受） | repository.ts:34; mastery.ts:68-73 |
| EV-3 | 4 | P2 | 语义 | 自评 selfScore≥0.6 计 correct 流入掌握度 EMA | study.service.ts:3413-3414,3439 |
| SHAR-02 | 5 | P2 | 语义 | estimatedGain"预计提分空间"缺估算免责（RULE-11） | learning.ts:704,717 |
| SHAR-04 | 5 | P3 | 可复算性 | shared 纯函数内含 Date.now/Math.random | learning.ts:192,540; plan.ts:97; ai-tutor.ts:232 |
| SHAR-06 | 5 | P3 | 数据一致性 | 趋势 overall 层缺快照补 0，subject 层补 null | nodeMastery.ts:277-278,313-315 |
| FEAPI-01 | 6 | P2 | 语义 | 预测器仍 currentScore ?? 0 / targetScore ?? 100 | StudentProgressOverview.tsx:72,81; ReportSummaryPanel.tsx:73 |
| FEAPI-02 | 6 | P2 | 数据一致性 | 未设置分数渲染成 0 | DiagnosticSummary.tsx:59-60 |
| FEAPI-03 | 6 | P3 | 仓库卫生 | client.ts 重复且死代码 isStaticDemoMode | client.ts:139-143 |
| FEAPI-04 | 6 | P3 | mock 边界 | setOverview 在 data=null 时以 mock 为底 | useDashboardOverviewData.ts:46 |
| FEUI-01 | 7 | P2 | 可访问性 | 演示横幅醒目度不足 | App.tsx:1427-1431 |
| FEUI-02 | 7 | P2 | 可维护性 | App→StudentSections ~30+ props prop drilling | App.tsx:1438-1489 |
| FEUI-03 | 7 | P3 | 可维护性 | window.location.hash 充当路由 | LearningInsightsCard.tsx:100 |
| FEUI-04 | 7 | P3 | 语义 | 入学向导预填 examYear+1 / remainingDays 120 | OnboardingWizard.tsx:17,20 |
| TEST-002 | 9 | P2 | 门禁 | v4-evaluation-v3 发布门槛实为 assert.ok(true) | v4-evaluation-v3.test.js:305 |
| TEST-003 | 9 | P3 | 弱断言 | 死填充 assert.ok(true) | recommendation-honesty.test.js:113 |
| TEST-004 | 9 | P3 | 覆盖 | 条件性 skip 静默丢覆盖 | question-import-storage-behavior.test.js:224 |
| TEST-005 | 9 | P2 | RULE-03 | PG E2E 拒绝路径覆盖不普遍 + 预存 postgres 失败债务 | scripts/integration-*.mjs 统计; integration-postgres.mjs:~1261 |
| CICD-003/DEP-02 | 10 | P3 | 安全姿态 | 生产默认允许不安全 HTTP（与 DEP-02 同根，A 评 P1/D 评 P3） | compose.production.yml:87 |
| DOC-002 | 12 | P2 | 账本失真 | 账本称 local==origin==88b8da5d，实际 73c607a5 领先 1 提交 | current-sprint.md:3 |
| DOC-003 | 12 | P3 | 地图失真 | CLAUDE.md "46 models"（实际 51） | CLAUDE.md:109 |
| DOC-004 | 12 | P2 | 仓库卫生 | theme 优化产物被提交进仓库根 | OPTIMIZATION_COMPLETE.txt 等（已 TRACKED） |
| DOC-005 | 12 | P3 | 仓库卫生（正向） | .gitignore 改动恰当 | git diff .gitignore |
| SEC-05 | 1 | P3 | 输入校验 | login 未用 DTO | auth.controller.ts:23 |
| SEC-06 | 1 | P3 | 凭据 | 本地 .env.development 含真实 key（已 gitignore，建议轮换） | .env.development |
| DEP-03 | 11 | P3 | 安全头 | 静态托管缺 HSTS/CSP | vercel.json:15-18; netlify.toml:16-19 |

合计：**P0 = 0；P1 = 8；P2 = 21；P3 = 16**（去重合并 DEP-02/CICD-003、BACK-1/SHAR-03、DATA-01/SHAR-05 后）。

---

## ⑤ Top 风险与跨层根因

### 根因 1："无证据"被读成"薄弱"——冷启动语义在两套引擎与前端三处失配（RULE-06/07 集群）
- 新引擎冷启动中性先验 0.5 恰好低于 LOW 阈值（EV-1）；旧引擎对未练习节点伪造 masteryRate（SHAR-01）；前端仍 `?? 0`/`?? 100` 喂预测器、未填分渲染成 0（FEAPI-01/02）；冷启动 accuracyRate=55（BACK-2）。
- **共同根因**：系统在"首次作答前"缺少一个统一的 `insufficient_data / untouched` 显式态，各层用不同的近似默认值（0.5、0.55、55、0、100）各自猜测。新 score-center 引擎在遗忘/机会模块已做对（null≠风险、缺因子排除而非按 0 计），但旧闭环引擎与前端未对齐。
- **治理建议**：统一"无证据"语义为一等公民（untouched/insufficient_data），新引擎作基准，旧引擎与前端逐路径对齐。

### 根因 2：安全"配置对了才安全"——默认值全是宽松的
- SEC-01（密钥回退硬编码）、SEC-02（guard 缺省放行）、DEP-02（明文 HTTP 默认开）、SEC-03（启动 upsert 演示账号）、SEC-04（demo-login 靠变量正确）。所有缓解都依赖运维把环境变量配对，无 fail-closed 默认。
- **治理建议**：反转默认——未配置即拒启动/即 401/即 https，把"安全"从"记得配"变成"不配就死"。

### 根因 3：验证闭环失效——绿的声称不匹配红的现实
- TEST-001（npm test 实际红但账本记绿）+ CICD-001（CI 不在活跃分支跑）+ DOC-001/DOC-002（文档/账本失真）。项目有极详尽的自报告纪律（DEPLOYMENT PENDING、CODE READY、五态标记），但当前测试门是红的且无人拦截，账本的"零回归"基线在日期推进后自然腐化。
- **治理建议**：先把测试门修绿并让 CI 在活跃分支真跑，账本的"绿基线"才有意义；时钟类测试必须注入可替换时钟。

### 正向面（须保留的资产）
新 score-center 引擎的语义纪律（OBSERVED/PROXY 分列、null≠0、唯一写方、RULE-11 干净）、导入链的 Serializable+行锁+幂等、并发提交的串行化修复、前端 mock 门禁、迁移链的线性与内联回滚——这些是项目真正的质量底座，整改时不要为"快速上线"牺牲。

---

## ⑥ 整改路线图

### 立即（发布前必须，1 个迭代内）
1. **TEST-001**：注入可替换时钟修 transfer-probe 测试，`npm test` 回到绿，把真实计数写回账本。
2. **CICD-001**：把 CI 触发分支改到 `feature/v3-product-refactor`（**RULE-14：CI 配置变更需 Owner 决策**）。
3. **SEC-01**：删除源码内公开密钥常量，未配置 `JWT_SECRET` 即拒启动；补 401 拒绝路径断言。
4. **SEC-02**：RoleGuard 反转默认，无角色元数据即 401，显式白名单公开路由。
5. **DEP-02**：`ALLOW_INSECURE_HTTP_IP` 默认 false，WEB_ORIGIN 缺失即拒启动。
6. **SEC-06**：轮换本地真实 DeepSeek/Jina key。

### 短期（一个季度内）
7. **EV-1 / SHAR-01 / FEAPI-01 / FEAPI-02**：统一"无证据=untouched/insufficient_data"语义，对齐旧引擎与前端（EV-1 改推荐语义属 **RULE-14 STOP**，需 Owner 确认）。
8. **DOC-001 / DOC-002 / DOC-003**：刷新 PROJECT_CONTEXT/ARCHITECTURE/CLAUDE.md 规模基线与当前 HEAD。
9. **SEC-03 / SEC-04**：授权改查库/TTL，移除生产启动 upsert 演示账号，demo-login 在 production 路由层不可用。
10. **TEST-002 / TEST-005**：做实 V4-15 发布门槛；补齐拒绝路径断言 checklist；复跑 postgres 集成确认预存债务。
11. **DOC-004**：theme 产物从仓库根移走。
12. **DATA-02**：缺 DATABASE_URL 时 production 硬失败。

### 中期（需 Owner Gate，跨阶段）
13. **BACK-1 / EV-3**：EMA 答错目标"只降不升"、自评降权出 PRIMARY——**判题/掌握度语义，RULE-14 STOP**。
14. **DATA-01 / SHAR-05**：掌握度双轨统一（既定 P2-2）——**RULE-14 STOP**。
15. **CICD-002**：定一份权威部署拓扑，归档冗余目标。
16. **SHAR-02 / SHAR-04 / SHAR-06 / FEUI-02**：措辞免责、纯函数时钟注入、趋势空桶 null 化、前端状态层重构。

### RULE-14 STOP 项汇总（必须 Owner 决策，不得 Agent 擅自继续）
- 改推荐/掌握度/判题语义（EV-1、BACK-1、EV-3、DATA-01 收敛）；
- 改 CI 触发分支（CICD-001）；
- 任何 schema/迁移/语义/生产行为/feature flag 变更（本次只读审计未触发）。

---

## ⑦ 附录：未覆盖项与局限

### 未覆盖盲区
- 29 个 `scripts/integration-*.mjs`（真实 PG+HTTP 套件）未跑（需起 PG 容器）；`test:integration:postgres` 的预存失败债务（~1261 行）未复跑确认。
- 未跑 `docker compose -f compose.*.yml config` 渲染校验；未验证 Railway/Vercel/Netlify 实际部署行为。
- 未跑 lint（仓库本无配置）；未跑 `npm audit`（CVE = UNAVAILABLE）；未做 `npm install`、未连生产/staging。
- 未对 transfer-probe 做更深行为根因（仅定位到时钟依赖）；迁移与 schema 的运行时一致性为 PROXY（未跑 `prisma migrate diff/status`）。
- 安全越权为静态阅读结论（PROXY）：未做运行时全量路由枚举/未授权请求实测。

### 局限声明
- 本报告为 2026-09-21 时点快照。测试"绿基线"随日期/代码演进，时钟类测试会再次腐化（TEST-001 的同类风险）。
- 所有 P 级为审计员基于代码证据的判断，非生产事故；发布决策应结合 Owner 对产品阶段的判断。
- 未触碰任何他属在途未跟踪文件。

### 命令输出摘要
- `git rev-parse --abbrev-ref HEAD` → `feature/v3-product-refactor`；`--short HEAD` → `73c607a5`
- `npm test` → exit 1，`# tests 2607 / # pass 2603 / # fail 2 / # skipped 2`
- `npm run build:api` → exit 0
- `npm run build:web` → exit 0（chunk 体积告警）
- `npm run validate:env:development` → exit 0，`Environment validation passed for development.`
- 规模计数：model 51 / 迁移 39 / API ts 273 / Web ts(x) 193 / shared ts 62 / 测试 393 / scripts 74

---

*报告完。本报告自身按 RULE-15 如实标记门禁五态，未把未跑项标为通过；收益类数字一律未写成事实。*

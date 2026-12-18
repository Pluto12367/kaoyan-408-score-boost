# 408 智能提分系统 — 测试覆盖与门禁实测报告（TEST_COVERAGE_REPORT）

- **审计基准**：`2026-11-27`｜`feature/python-ai-service` @ `729e120d`
- **纪律声明**：严格遵守 `AGENTS.md` §11 RULE-04 & RULE-15。所有状态仅用 **`PASS` / `FAIL` / `SKIPPED` / `BLOCKED` / `UNVERIFIED`** 五态，拒绝把沙箱替代运行报成全量 `PASS`。

---

## 1. 本轮现场实跑验证门禁总表（OBSERVED）

| 门禁名称 | 实跑命令 | 退出码 | 五态判定 | 实测摘要与真实边界说明 |
|---|---|---|---|---|
| **TS Shared + API 编译** | `npm run build:api` | `0` | **`PASS`** | `@kaoyan408/shared` + `@kaoyan408/api` `tsc` / Nest 构建无错误 |
| **TS Shared + Web 构建** | `npm run build:web` | `0` | **`PASS`** | Vite 5.4.21 成功构建 `2277 modules`；仅存在既有动态/静态混合导入提示及 chunk 体积注意，无报错 |
| **开发环境配置校验** | `npm run validate:env:development` | `0` | **`PASS`** | `Environment validation passed for development.` |
| **Node 单测/契约套件** | `npm test`（411 文件） | `1` | **`FAIL`**（沙箱环境受限） | **实测：`2754 tests / 2747 pass / 4 fail / 3 skipped / 135.9s`**。<br>• **4 项 FAIL 全在 `test/question-import-http.test.js:69,75,83,93`**：Windows 沙箱拒绝本地环回端口监听请求（`connect EACCES 127.0.0.1:53684`）。<br>• **3 项 SKIP**：①`qpdf/Poppler` 缺省二进制；②Windows 沙箱 `EPERM symlink` 限制（`rejects a linked data root before creating private child directories in its target`）；③PG 并发测试因未配置真实 PG 跳过（对比工作树参考基线 `docs/qa/2026-11-25/npm-test-baseline.log` 为 2752/2754/0/2） |
| **Python 同步单测 & M5 Shadow** | `.venv\Scripts\python.exe -m pytest -q backend-python/tests/test_config.py backend-python/tests/test_m5_shadow_*.py` + `test_rag_core.py -k "not test_search"` | `0` | **`SUBSTITUTE GATE` (`PASS` on 141 sync cases)** | 合并实测 **`141 passed, 5 skipped`**（`132 passed, 5 skipped in 0.51s` + `9 passed, 4 deselected in 0.09s`；5 条 skip 为 `test_mastery_chain` 刻意复用的链式标记，零丢失覆盖；127 案例金标准除 13 条 V8/CPython `1-ULP exp()` `~7e-16` 差异外全部位级一致） |
| **Python 全量/异步 HTTP 契约** | `pytest -v backend-python/tests`（共 196 用例） | 挂起取消 | **`BLOCKED`**（沙箱阻塞） | 在本机 Windows 沙箱下实测 `asyncio.run(asyncio.sleep(0.01))` 即阻塞超 60 秒（Win Python 3.14 沙箱对事件循环底层连接拦截）；导致除上述已跑的 141 通过 + 5 跳过外，余下 **50 条用例**（`test_ai_endpoint.py` 6、`test_ai_provider.py` 11、`test_coach_agent.py` 11、`test_health.py` 9、`test_rag_endpoint.py` 5、`test_responses.py` 4 及 `test_rag_core.py` 4 条 `test_search_*` 异步检索用例）未能在沙箱完成运行，需在宿主机终端复跑补证 |
| **Python Ruff 代码规范检查** | `.venv\Scripts\python.exe -m ruff check --config backend-python/pyproject.toml backend-python/app` / 全目录含 `tests` | `0` (`app`) / `1` (`tests`) | **`PASS` (`app`) / `FAIL` (`app+tests`)** | **`backend-python/app/` 为 0 错误**；但包含 `backend-python/tests/` 时实测报错 **9 处 `I001`（import 未排序）**。证明 `docs/migration/09` & `10` 中“ruff 0 错误”仅覆盖了部分范围或已漂移 |
| **PostgreSQL + 真实 HTTP 集成 (RULE-03)** | `npm run test:integration:postgres` 及 32 个 `scripts/integration-*.mjs` | 未执行 | **`BLOCKED`** | `docker ps` 在沙箱报 `Access is denied`（npipe `docker_engine` 无法访问），且本地端口 `5432/55432/55433/6379` 均关闭 (`False`)；PG 真实 E2E 完全无法在当前受限沙箱执行 |
| **RAG 实库离线评测 & 真实 DeepSeek 外呼** | `eval_rag.py` / Live API | 未执行 | **`UNVERIFIED`** | 缺少运行中数据库与外部真实 `AI_API_KEY` |
| **TS/Web Lint & 浏览器 E2E** | 无脚本 / `verify:ui` | 未执行 | **`UNVERIFIED`** | 根目录 `package.json` **未配置 ESLint / Prettier**；前端无 Playwright/Vitest 组件运行时，UI 回归主要依靠 `test/` 下源码字符串正则契约测试 |

---

## 2. 模块测试覆盖质量解剖

1. **`packages/shared`（覆盖率最高，质量可靠）**：
   - 覆盖判题、FSRS-4.5、EMA 掌握度、推荐优先级、今日计划编排、记忆卡密度调度、大题 rubric 解析、防注入清洗；并经 Python `m5_golden.json` 127 案例跨语言互证。
2. **`apps/api`（单测+脚本混合，强项在脚本集成、弱项在静态/并发覆盖）**：
   - 403 `.js` + 8 `.mjs` 测试文件中，包含大量业务语义契约断言与对 `apps/api/dist` 的模块单测；**32 个 `scripts/integration-*.mjs`** 在有测试库时对 `score-anchor`、`memory-card`、`review-mastery`、`real-exam-import` 具备真实 PG + HTTP 端到端验证。
   - **盲区**：`test/` 依赖手工 Mock/In-memory 占多数，对 `StudyService` 5664 行内部的**跨用户内存污染**（TD-01）、**OCC `P2034` 真实并发冲突**（`StudyPlan` 并发脚本常因无库 SKIP）、**`AiTutorService` 指标漏记**均缺测试钉死。
3. **`backend-python`（架构规范，契约强于真实联调）**：
   - 11 个测试文件共计 **196 个用例**：`config`(9)、`health`(9)、`responses`(4)、`ai_endpoint`(6)、`ai_provider`(11)、`rag_core`(13)、`rag_endpoint`(5)、`coach_agent`(11)、`m5_shadow_mastery`(45)、`m5_shadow_plan`(36)、`m5_shadow_fsrs`(47)。
   - **盲区（致命漏洞逃逸根因）**：
     - **`test_rag_endpoint.py` 全程注入 `FakeRagService`**，未触发真实的 `RagService` + `RemoteEmbedder`，因此 **未测出 `rag/service.py:89,104` 漏 `await` 的崩溃 Bug 与 TTL 不刷新 Bug**；
     - **`test_coach_agent.py` 未测试恶意工具参数携带他人 `userId`**（放过了 `agents/service.py:127-138` 的 IDOR），也未专门断言无库或有库但 `model_error` 时故障降级查询 `list_weak_nodes` 必失败（被 `except` 吞掉）。
4. **`apps/web`（最薄弱一环）**：
   - 缺少 React Testing Library / Vitest / Playwright 交互单测，现有大量 UI 契约通过 `readFileSync` 读取 `.tsx` 检查字符/prop 命名实现，易脆弱但难测实际 DOM 交互、网络竞态、token 过期重放及 SSE 断流。

---

## 3. 建议优先补充的回归测试清单（TDD 先行落地顺序）

1. **P0 跨用户与安全红线**：
   - `StudyService.getRecommendedReviewResources` 跨用户隔离测试（TS）；
   - `AgentService` 工具参数传异构 `userId` 时被强行忽略/拦截的回归测试 + fallback 正确传入 `user_id` 的断言（Python）；
   - `RagService` 注入异步 `FakeAsyncEmbedder`（模拟 `RemoteEmbedder`）与 TTL 过期重载回归测试（Python）。
2. **P1 真实环境复跑与双端闭环**：
   - 在宿主机终端（非受限沙箱）拉起 `compose.test.yml` 后执行全量 `pytest`（补齐 50 条异步用例）、`npm test`（消去 4 条 EACCES）以及 `npm run test:integration:postgres`、`test:integration:memory-card`、`test:integration:ai-estimate`。
3. **P1 RAG 离线评测基准**：
   - 用 PG 测试库真题标注集跑通 `eval_rag.py` 输出 baseline，再在修复英文 Token 丢失 bug 后二次跑出 Hit@k / MRR 提升对比数据（作为 `KB-L02` 面试实证）。

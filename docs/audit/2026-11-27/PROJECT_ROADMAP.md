# 408 智能提分系统 — 优化与个人能力演进路线图（PROJECT_ROADMAP）

- **制定基准**：`2026-11-27`｜平衡目标：**项目真实提分与工程可靠性（P0–P3） + Owner Python/AI 工程面试能力落地（`docs/career/COMPETENCY_MATRIX.md`）+ 408 考研复习时间守恒（每周 7–10 小时）**
- **迁移编号声明**（按 `AGENTS.md` §10.2）：Python 迁移继续使用 **`PY-M0`…`PY-M6`**，工作流沿用 **`WF-M0`…`WF-M2`**，不与既有任务冲突。

---

## 一、全局优化阶段规划（P0 → P3）

```
[Batch 0: 无需改业务代码的环境核验与首道练习]
   └── 宿主机复跑异步 pytest/PG 集成 + 完成 INT-001 (KB-H02 导读与口答)
         ↓
[Stage 1 (P0): 安全与正确性止血 — 2~3 周]
   ├── 1.1 修跨用户推荐泄漏 (TD-01) + Python Agent IDOR/降级崩溃 (TD-02) + RAG async/TTL bug (TD-03)
   ├── 1.2 统一可用 AI 默认模型 (TD-04) + 完成 PY-M6-b1（AI_BRIDGE 接入统一传输层，Owner 按 A/B 协作实现）
   └── 1.3 修复 RAG 英文分词丢弃 Bug (TD-05) 并产出 eval_rag 前后定量基准
         ↓ (需 Owner 对语义/迁移审批 STOP Gate)
[Stage 2 (P1): 核心提分语义纠偏 & 工程稳固 — 3~4 周]
   ├── 2.1 Mastery 语义纠偏（接通 estimateRetention、冷启动 null != 0、自评隔离，TD-06）
   ├── 2.2 掌握度 OCC `P2034` 冲突重试 + `RoleGuard` Fail-Closed + JWT/HTTPS 生产安全收口 (TD-08/TD-12)
   └── 2.3 PY-M6-b2：Python Coach 补齐 StudentContext 只读聚合 + Redis 幂等键/限流 (`aiQuotaByUser` 迁移，TD-09/10)
         ↓
[Stage 3 (P2): AI 工程深度与可观测 — 2~3 周]
   ├── 3.1 RAG 升级：pgvector + BM25/向量混合召回 + RRF/轻量 Reranker
   ├── 3.2 ContextualCoach 消融双查 `getSnapshot` (TD-11) + DeepSeek SSE 流式透传评估落地
   └── 3.3 StudyService 只读路径逐步无状态剥离 (TD-09)
         ↓
[Stage 4 (P3): 面试交付与部署闭环 — 1~2 周]
   ├── 4.1 CI 流水线（build + unit + pytest + ruff + 仅 tests import 修复，TD-13）
   ├── 4.2 2C2G 生产容器内存压测与 Python/Redis Sidecar 上线 Runbook (TD-14)
   └── 4.3 全模块无 AI 面试验收与项目深挖简历沉淀 (KB-R01)
```

---

## 二、每次开发的强制门槛与需要 Owner 审批的事项（STOP Gate，RULE-14）

在进入编码前，以下动作 **必须由 Owner 明确批准**，Agent 不得越权决定：
1. **代码修改放行与首批修复清单批准**（Phase 1 只读审计结束 → 启动 Stage 1）。
2. **Score / Mastery 语义修改批准（TD-06）**：涉及 `applyReview` 启用时间衰变 `estimateRetention`、冷启动 `0.5`/`0.55` 改诚实未测态、以及综合题自评退出 `UserKnowledgeMastery` 主更新（触及 RULE-08 / RULE-14）。
3. **`AI_BACKEND=python` 流量切换开关批准（`PY-M6-b1` / `b2`）**：生产环境变量变更及真实 `AI_API_KEY` 配置（建议立即轮换 2026-09 曾在日志出现过的旧 Key）。
4. **修复 `embedding` 英文分词变更（TD-05）**：因会改变既有向量检索分布与 `test_rag_core.py` 对齐假设，需批准后同步重跑双端对齐测试。
5. **涉及数据库表结构/Redis 生产容器变更**：如引入 `pgvector` 扩展迁移或生产 `compose.production.yml` 增加 Python/Redis 容器分配（2C2G VM 需评估是否升级或限制单 worker 内存）。

---

## 三、结合考研的双轨时间管理与能力培养计划（每周 7–10 小时）

| 时段粒度 | 每周投入 | 项目研发与学习结合点（对照 `COMPETENCY_MATRIX.md`） | 考研 408 协同联动（一举两得） |
|---|---|---|---|
| **工作日碎片 ×4**（每晚 30–45 min） | 2.5–3 h | 1 个核心文件/Bug 深度阅读（先看懂代码调用链，做 A/B 类小练习或 TDD RED 用例），比如排查 `RagService` 协程与 TTL | 用系统自身刷 408 错题/记忆卡，同时以“真实重度用户”视角记录产品体验缺陷 |
| **周中完整块 ×1**（1.5 h） | 1.5 h | 完成 1 个面试知识点“无 AI 验收”（如 `KB-H02` 两跳认证、`KB-B02` asyncio 取消与阻塞、`KB-F03` 事务 OCC） | 把 408 操作系统（进程/线程/锁）、计网（HTTP/TCP/TLS）、数据结构与数据库（索引/事务）直接映射到项目排障提问中 |
| **周末主开发块 ×1**（3–4 h） | 3–4 h | 执行本周唯一核心工程迭代（Design Gate 评审 → Owner 动手编写关键模块/测试 → Agent 审查补全 → PG 实测验证 → 更新 `学习与开发记录.md`） | 若当周临近 408 模考/冲刺阶段，可无痛降级为仅保底 2 小时面试复盘，绝不拖垮主线备考 |

---

## 四、近期可立即执行（低风险/零代码改造）与后续首批开发清单

1. **立即执行（今天即可开始，无风险）**：
   - 在你的本地宿主终端（脱离受限沙箱）跑通 3 条基线核对命令，补齐沙箱阻塞证据：
     - `.\backend-python\.venv\Scripts\python.exe -m pytest -q backend-python/tests -c backend-python/pyproject.toml`（核对全部 196 条含异步用例）
     - `npm test`（核对 4 条 `question-import-http.test.js` 通过态）
     - 启动 `npm run db:test:up` 后跑 `npm run test:integration:postgres`
   - 在当前会话完成 **`INT-001`（`docs/career/INTERVIEW_QUESTIONS.md`）**：按题面“从现有 `POST /ai/tutor-reply` 追到模型再返回，标出登录用户身份的来源、提示词构造、模型 JSON 解析与候选桥接切入点，并对候选 Python 路线说明两跳分别校验什么”，由你独立用自己的话作答并追问验收，点亮 `KB-H02` 技能卡。
2. **批准后首批实施任务（Stage 1，预计 1–2 周内消化）**：
   - **Task 1 (P0, 0.5d)**：修补 `StudyService` 跨用户泄漏（TD-01）+ Python Agent 越权与降级死代码（TD-02），由你亲手写出对应的 Pytest / Node 越权拒绝断言（`KB-B03` + `KB-N01`）。
   - **Task 2 (P0, 1d)**：修复 Python RAG 远程 Embedder 缺 `await` 与 TTL 刷不新问题（TD-03），作为 `KB-B02` (`asyncio`) 的一线实战教材。
   - **Task 3 (P0/P1, 2–3d)**：推进已批准启动的 **`PY-M6-b1`**：统一 `AI_BRIDGE` 到 `AiTutorService` / 底层传输，解决 `deepseek-v4-flash` 失效默认配置，验证真实双服务联合调用与超时回退（`KB-H01` + `KB-H03` + `KB-B01`）。

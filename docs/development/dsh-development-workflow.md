# 用 DeepSeek Harness (dsh) 开发本项目的标准流程

> **历史说明（2026-11-25）**：当前主 Agent 入口已切换为 Orca。本文记录 2026-09-17 的 DSH 0.1.5-rc.1 流程，仅作历史参考；不要按文中的端口与插件配置直接操作。Orca 工作流待补充。

> 本文档是「用 dsh + 已装插件」做本项目开发的**可执行流程**，服从 `AGENTS.md`（及其
> `AGENTS.local.md` overlay）的规约。插件只是叠在项目规约之上的工具，**不是替代它**。
>
> 最后更新：2026-09-17（dsh core 0.1.5-rc.1，web profile，14+1 个 bundle）

---

## 核心原则

1. **先服从 AGENTS.md**。开工前读规约、输出 PROTOCOL CHECK、每次只做一件事、不顺手改无关文件、
   不自动 commit/push/建分支——这些是项目红线，插件只能增强，不能违反。
2. **插件分工**（web profile 已装）：

| 插件 | 在本项目开发流程里的角色 | 状态 |
|---|---|---|
| 灵枢记忆（dsh-memory） | 跨会话记忆（已配 MDCG_TOKEN，可写） | ✅ 可写 |
| dsh-taskboard | 任务台账，对齐已有 `.worktrees/` 习惯 | 可选 |
| dsh-cost-meter | 盯成本 | 自动 |
| modsearch | 联网查最新库/文档 | 自动（免配置） |
| **dsh-post-check** | **改完即查类型错误**（只查 apps/web） | ✅ 已装 |
| dsh-answer-reviewer | LLM 打分质检（每回合多调一次模型） | 建议关 |
| dsh-closedloop-mode | 实验性闭环协议 | 保持默认关 |

---

## 完整流程

### 第 0 步：起服务、选对工作目录

```powershell
cd C:\Users\Lenovo\.dsh
npx --yes @deepseek-ai/dsh web
```

- 起在 `127.0.0.1:3080`，自动开浏览器。
- **必须把会话工作目录设成 `D:\计算机考研提分系统`**——这是下面 post-check、灵枢、规约注入
  全部生效的前提（post-check 的 checker `cwd: 'apps/web'` 是相对这个工作区根解析的）。
- 一进项目目录，dsh 自动注入 `AGENTS.md` + `AGENTS.local.md`（本地 overlay，不提交 git）。

### 第 1 步：让 agent 读规约、输出 PROTOCOL CHECK

- `AGENTS.local.md` 已把「开工必读 `docs/current-sprint.md` → `docs/PROJECT_CONTEXT.md` /
  `docs/ARCHITECTURE.md` → 输出 PROTOCOL CHECK」前置成默认动作。
- 手动兜底：任务开头贴「先读 AGENTS.md + docs/current-sprint.md，输出 PROTOCOL CHECK」。
- 判断它真做了没：看回复开头有没有 `PROTOCOL CHECK` 那段结构化输出。

### 第 2 步：任务看板开卡（对齐已有 worktree 习惯）

- 当前分支 `feature/v3-product-refactor`，子任务各开一张卡。
- 复杂/并行需求 → worktree 隔离（与项目 `.worktrees/` 同思路）。
- ⚠️ AGENTS.md §11 红线：**不自动 commit/push/建分支**——taskboard 的 worktree 模式会做这些，
  必须显式允许。

### 第 3 步：单任务会话，让 agent 干活

- 一个会话只干一件事（AGENTS.md 第 3 条），多个需求回第 2 步开卡。
- 自动生效的三层增强：
  - **联网** → modsearch 自动接管。
  - **改完即查** → dsh-post-check 每改一次 `apps/web` 下的 `.ts`/`.tsx`，立刻跑 tsc 把错误喂回下一轮。
  - **跨会话记忆** → 明说「记住：…」，灵枢沉淀成 `.md` 节点；但下次用之前仍按 AGENTS.md 第 1 条
    落地前 grep/读代码验证，别让记忆凌驾于代码事实。

### 第 4 步：验证门禁（五词如实标记）

AGENTS.md 第 7 条要求如实标记 `PASS/FAIL/SKIPPED/BLOCKED/UNVERIFIED`，禁止谎报 PASS：

```plaintext
npm run build:api / build:web      # 类型 + 构建
npm test                            # node --test 单测
npm run test:integration:postgres   # 受影响模块的集成测试（先 db:test:up）
```

### 第 5 步：验收 + 汇报

- Task Board 看结构化报告，✓ 或 ✗ 退回。
- 对照 AGENTS.md 第 8 条：汇报含修改文件、验证结果（附命令+输出摘要）、遗留风险、下一步。

---

## dsh-post-check 的当前配置（2026-09-17）

装在 `web` profile，只查 `apps/web`（当前分支主改前端）。配置在
`C:\Users\Lenovo\.dsh\profiles\web\cordis.patch.yml` 的 `post-check` 段：

```yaml
- id: post-check
  config:
    tools: [write, edit, str_replace_editor]
    maxDiagnosticChars: 4000
    checkers:
      - name: tsc-web
        extensions: ['.ts', '.tsx']
        argv: ['C:/nvm4w/nodejs/node.exe', 'D:/计算机考研提分系统/node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.json']
        cwd: 'apps/web'
        cleanExitCodes: [0]
        timeoutMs: 120000
        graceMs: 5000
        streams: ['stdout']
```

**为什么 argv 这么写**（关键，换人配会踩坑）：dsh 的 subprocess 在 Windows 下走
`CreateProcessW`（不经 shell），只补 `.com`/`.exe` 扩展名、不补 `.cmd`。项目 tsc 是
`node_modules/.bin/tsc`（无扩展名 Node 脚本）+ `tsc.cmd` 包装，裸名 `tsc`/`npx` 都会失败。
所以用 **node.exe 绝对路径 + `typescript/bin/tsc`（JS 入口）**。

**扩展策略**（当前只查 apps/web，后续要扩展时）：
- 查 `apps/api`：它用 `nest build`（非纯 tsc），单文件类型检查要另配，不能简单套用 tsc。
- 查 `packages/shared`：可加第二个 checker，`cwd: 'packages/shared'`。
- ⚠️ checker 的 `cwd` 是**固定值**（不按文件动态选包），且按「文件后缀」认领而非目录归属，
  多 checker 并存时改一个文件可能被多个 checker 跑，需警惕跨包误报。

---

## 两个「要不要开」的决策

- **dsh-answer-reviewer**：本项目验证体系已很严（几十个 verify/integration 脚本），
  它那套 LLM 打分是弱补充 + 每回合多调一次模型（额外花钱+翻倍延迟）。
  日常关或调低阈值（`127.0.0.1:3987`）；写对外交付物时再开。
- **dsh-closedloop-mode**：实验性「最优律闭环」，会彻底改工作方式。保持默认关；
  做「正确性要求极高、要可证明」的活（提分算法那类）才考虑，先读它 README 再小范围试点。

---

## 一句话总结

```
起 dsh → 选 D:\计算机考研提分系统 → agent 读规约输出 PROTOCOL CHECK → 开卡
     → 单任务会话干活（联网/改完即查/跨会话记忆自动生效）→ 跑验证门禁如实标记 → 验收汇报
```

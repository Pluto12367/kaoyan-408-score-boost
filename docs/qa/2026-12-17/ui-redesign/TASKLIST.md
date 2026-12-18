# UI-REDESIGN-001 任务清单

> 状态入口。只在阶段推进时更新，不复制历史。证据统一存放在
> `docs/qa/2026-12-17/ui-audit/`（截图 + manifest）与本目录（报告/原型）。

## 阶段状态

| 阶段 | 内容 | 状态 | 证据 |
| --- | --- | --- | --- |
| P-1 | 工具评估（Skills/组件库/自动化） | DONE | 会话决策记录（不安装任何全局工具；使用系统 Chrome + CDP；不引入组件库） |
| Phase 1 | 全面审计（真实数据、真实浏览器、桌面+移动） | DONE | `AUDIT-PHASE1.md`、`../ui-audit/`（22 页 × 2 视口截图、22 份页面文本、manifest.json） |
| Phase 2 | 三方向设计体系 + 可运行原型（3 方向 × 3 页面） | DONE | `design/ui-redesign-001/`；`../ui-redesign-shots/`（13 张截图 + manifest） |
| Phase 3 | 原型截图对比 + 推荐 + Owner 选择 | DONE（Owner 已选 C） | `PHASE3-COMPARISON.md`；C 70% + A 20% + B 10%，品牌 `#2F5BE0` |
| Phase 4 | 正式改造（Design Tokens、壳体、分批页面） | IN PROGRESS | 见下方批次表 |
| Phase 5 | 分批测试与精修 | PENDING | — |
| Phase 6 | `408-design-system` Skill | DONE（并入 `.qoder/skills/408-product-design/`） | `SKILL.md` + `references/` |

## Phase 4 批次

| 批次 | 内容 | 状态 | 证据 |
| --- | --- | --- | --- |
| 4.0 | Skill、tokens v3、侧栏/顶栏壳体、账号抽屉、页面 h1 | DONE | `../ui-redesign-after/r1-shell/`、`r1-inspect2/` |
| 4.1 | 学习首页、训练室、错题复盘 | DONE | `../ui-redesign-after/r2-core/` |
| 4.2 | 知识体系（目录优先、图谱为第二视图 + 降级） | DONE | `../ui-redesign-after/r5-knowledge/`：桌面 2,519→1,504px，移动 4,858→3,070px |
| 4.3 | 学习分析（摘要 → 诊断 → 明细分层） | DONE（未达 ≤3 屏） | `r6-final/`：桌面 11,042→9,159px，移动 21,758→17,759px |
| 4.4 | 登录、遗忘复习、测评/模考、AI 助教、教师/管理端 | PARTIAL（登录样式已改，文案待 Owner） | `r4-batches/auth-*.png` |
| 4.5 | 深色主题、对比度、键盘/焦点、`aria-live` 收口 | PENDING | — |

## 审计环境（本地，非生产）

- 开发数据库：Docker 容器 `kaoyan408-dev-pg`（端口 5432，复用已有卷 `kaoyan408-dev-pgdata-v2`）。
- API：`:3000`（`node dist/main.js`，后台任务）；Web：Vite `:5173`。
- 审计账号：`student@dev.local`。**仅为本地开发库**将该账号密码重置为一个已知审计口令（直接更新 `User.passwordHash`，无代码、无 Schema 变更）。
- `p005-isolated` 测试库仍在 `:55432`，未改动。
- 未提交、未推送任何代码；未执行生产部署。

## 新增未跟踪文件

- `scripts/audit-ui-capture.mjs`（只读 CDP 截图/度量脚本）
- `docs/qa/2026-12-17/ui-audit/*`（截图与 manifest）
- `docs/qa/2026-12-17/ui-redesign/*`（本目录）
- `design/ui-redesign-001/*`（Phase 2 原型）

## 决策记录

- D1：不安装 UI UX Pro Max / Impeccable / shadcn 等外部方案。理由：技能来源与许可证无法在离线环境下可靠核验；项目无 lint/格式化链；引入组件库会与现有 8k 行 CSS + token 体系冲突。自动化采用系统 Chrome + CDP（零依赖）。
- D2：审计只读。不改业务代码、不改 Schema、不动 `AI_BACKEND`、不触碰其他 Agent 在途文件。
- D3：审计截图使用真实 PostgreSQL 数据会话（非演示数据），以覆盖真实内容长度与空态。
- D4：Phase 2 原型为独立静态 HTML（无构建、无外链字体/脚本），确保 Owner 双击即可打开对比。
- D5：正式改造必须等 Owner 在 Phase 3 选定方向后进行（AGENTS.md RULE-01 / 用户要求）。

## 证据入库范围

- 入库：文本报告、各轮 manifest、每阶段代表截图（桌面首屏）。
- 不入库：完整 794 张全页截图约 193MB，保留在本地工作区 `docs/qa/2026-12-17/`；需要时再单独打包或使用 Git LFS。

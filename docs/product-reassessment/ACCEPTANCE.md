# ACCEPTANCE · PRODUCT-REASSESSMENT-001

> 证据按任务追加；未执行/无法执行项必须标 UNVERIFIED/BLOCKED。

## 基线

- HEAD：`42be17dc`（`feature/python-ai-service`）
- 实施前 Node 全量基线：3116 tests / 3114 pass / 0 fail / 2 skipped
- 工作区：已有他人未提交文档与个人文件，未触碰。

## B1 / B3 / B4 / B5 前端重构证据

- B1.1–B1.4 修复：`normalizeRoleSection` 保留 `report`/`plan`/`mock-exam`；`TeacherLayout allow=['teacher']`；移动底栏 `repeat(5)`；`focusReport` 支持 `report`。
- B3 五项一级导航：首页/学习/训练/复习/分析；AI 助教独立入口（顶栏 `ai-assistant-entry` + 侧栏 `role-navigation-ai`）；旧 hash section 通过 `studentCompatSections` 与 `studentCenterTabsFor` 保留兼容。
- B3.3 首页：`StudentSections.tsx` dashboard 仅渲染 `<StudentHome />`；移除首页重复 Launchpad/ScoreLedger/Profile/旧建议卡片。
- B4 核心能力可达：
  - 学习：知识目录（含图谱/详情抽屉）、学习计划（`TodayPlan`/`StudyPlanOverview`）
  - 训练：题库训练、真题训练、阶段测评（`TestSection mode='assessment'`）、模拟考试（`StudentLaunchpad`）
  - 复习：错题本（含到期与变式）、记忆卡
  - 分析：学情分析/报告（`ReportWorkspace` + `ScoreLedgerCard`，`TestSection mode='report'`）
- B5 展示层治理：`TestSection` 按 `mode` 拆分测评/报告；教师端移除 AI 占位导航；保持底层 API/权限/历史数据不变。
- B2 主题：Light 默认，Dark 与 system 偏好，旧 A/B/C/D 映射（A→dark，B/C/D→light）；`applyTheme` 写入 `data-theme="c"`（Light）/`"a"`（Dark）。

## 验证命令与真实结果（2026-12-16）

| 门禁 | 命令 | 结果 | 标记 |
|---|---|---|---|
| 定向导航/主题/UI 契约测试 | `node --test test/product-reassessment-navigation.test.js test/theme-preference.test.js ...` | 85/85 PASS（7 个文件） | PASS |
| 全量 Node 回归 | `npm test` | 3121 tests / 3119 pass / 0 fail / 2 skipped（duration 133.8s） | PASS |
| Web 类型检查与构建 | `npm run build:web` | `✓ built in 10.25s`，exit 0（仅既有 chunk >500kB 警告） | PASS |
| API 类型检查与构建 | `npm run build:api` | shared + nest build exit 0 | PASS |
| Prisma Schema/迁移变更检查 | `git diff --name-only -- apps/api/prisma` | 空输出（无变更） | PASS |
| UI 自动化脚本 | `npm run verify:ui` | 6/6 文案检查通过；注册模式与字段、React root、无横向溢出检查通过；exit 0 | PASS |
| B7 学生完整路径（桌面/移动、Light/Dark、窄屏 tabs、失败重试、旧 hash、教师报告） | `LOGIN_EMAIL=... LOGIN_PASSWORD=... TEACHER_EMAIL=... TEACHER_PASSWORD=... APP_URL=http://127.0.0.1:4173 node scripts/verify-product-reassessment-b7.mjs` | 57 项检查 / 0 失败；19 张截图；`assets/b7-evidence/report.json` | PASS |
| 真机、人工视觉/对比度评审、目标环境与生产验证 | — | 未执行；本地浏览器模拟不等同于真机/生产 | UNVERIFIED |

## 主题与响应式检查

- Light 默认与 Dark/system/旧值映射：`test/theme-preference.test.js` 覆盖（PASS）。
- B7 桌面/移动浏览器验证：点击“深色”后 `data-theme=a`、`resolvedTheme=dark` 且 body 背景色变化；点击“浅色”恢复 `data-theme=c`；“跟随系统”写入 `themePreference=system`（PASS）。
- 移动底部导航 5 列：`test/product-reassessment-navigation.test.js` 与 `test/mobile-nav-ui.test.js` 覆盖（PASS）。
- B7 移动 390×844 验证：底栏 5 项均在视口内；学习/训练/复习中心 tabs 可切换；`student-center-tabs` 使用 `overflow-x:auto`；各检查点页面宽度均等于视口宽度（PASS）。
- 视觉对比度与真机渲染：未做人工评审，标 UNVERIFIED。

## B6 工程检查结论

- 模块依赖：本轮未新增依赖，未改 `package.json`/`package-lock.json`。
- 路由兼容：旧 section（`dashboard`、`plan`、`question`、`real-exam`、`test`、`wrong-book`、`memory-card`、`report`、`ai`、`score-center` 等）均保留别名/映射。
- 主题一致性：Light/Dark 统一通过 `data-theme` 与 token；旧 theme 值兼容映射。
- 组件复用：新增 `.student-center-tabs`、`.role-navigation-ai`、`.ai-assistant-entry` 复用既有 token 与状态组件（`ModuleResourceState` 等）。
- 技术债务：`scripts/verify-ui.mjs` 文案断言过期；主 bundle 仍有 >500kB chunk 警告；`env.ts` 的 DEV mock 回退为既有设计。
- 后端治理待办（未实施）：见 `TASKS.md` 末节。

## B7 浏览器证据（2026-12-16）

- 隔离环境：Docker `p005-isolated`（PostgreSQL 16，127.0.0.1:55432，tmpfs）+ `apps/api/dist/main.js`（NODE_ENV=test，PORT=3000，heap 512MB）+ `node server.js`（当前 Web 构建，PORT=4173）。
- 虚拟账号：`browser-verify-p005trial@integration.test`（学生）、`teacher-p005@integration.test`（教师）；仅用于隔离测试库。
- 桌面 1440×1000 与移动 390×844 均完成：登录 → 首页今日任务 → 训练提交 → 错题重做 → 分析报告 → 刷新恢复。
- 57 项检查 0 失败：五项一级入口、AI 独立入口、首页唯一主行动、今日任务行、训练答题反馈、错题重做模式、报告 tabs、刷新会话/报告恢复、Light/Dark/system、旧 `#/plan`/`#/test`/`#/score-center`、请求失败提示与重试、教师“班级学情报告”可达。
- 移动端额外检查：底栏 5 列不溢出；学习计划/阶段测评/模拟考试/题库训练/记忆卡/错题本 tabs 可切换；各检查点无页面级横向溢出。
- 3 条 console error 均为失败路径测试刻意阻断 `*/dashboard/overview*` 后产生的预期网络错误；解除阻断并点击“重试”后恢复 `API · postgresql` 与报告工作区。
- 证据目录：`assets/b7-evidence/`（19 张 PNG + `report.json`）。
- 未覆盖：真机、人工视觉/对比度评审、目标环境与生产验证（UNVERIFIED）。

## 截图产物

- `assets/render-desktop.png` / `assets/render-mobile.png`：当前构建登录页（Light）。
- `assets/b7-evidence/desktop-01-home-light.png` / `mobile-01-home-light.png`：学生首页（Light）。
- `assets/b7-evidence/desktop-06-dark.png` / `mobile-06-dark.png`：学生分析报告（Dark）。
- `assets/b7-evidence/desktop-08-request-failure.png` / `mobile-08-request-failure.png`：请求失败提示与重试入口。
- `assets/b7-evidence/desktop-10-teacher-report.png`：教师“班级学情报告”可达证据。
- 其余训练提交、错题重做、刷新恢复、重试恢复截图见 `assets/b7-evidence/`。

## Owner 最终体验验收清单

1. 启动本地 PostgreSQL/API 与 Web，使用学生账号登录，确认底栏/侧栏为 首页/学习/训练/复习/分析 五项 + AI 助教入口。
2. 确认首页只有一个主要学习行动（PrimaryLearningActionCard），今日任务/待复习/学习摘要可见。
3. 依次进入学习、训练、复习、分析及各自中心 tabs，确认原有能力可达且不重算掌握度/证据。
4. 切换 Light / Dark / 跟随系统，并验证旧主题值（a/b/c/d）映射。
5. 移动端宽度检查：底栏 5 列不换行、无横向溢出，中心 tabs 可横向滚动。
6. 直接访问旧 hash 路由（如 `#/report`、`#/plan`、`#/test`、`#/score-center`），确认兼容映射。
7. 教师账号确认“学情报告”可达；管理员账号确认不再重复渲染教师工作区。
8. 检查错误/空/缺测状态是否展示明确提示且无静默 mock 回退。

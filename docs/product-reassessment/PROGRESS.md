# PROGRESS · PRODUCT-REASSESSMENT-001

## 2026-12-16（最终）

- 基线：`feature/python-ai-service` @ `42be17dc`；保护已有未提交文档与个人文件。
- 完成 R1 只读审计并交付 `PRODUCT-REASSESSMENT-001-FINAL-REPORT.md`。
- 建立 `docs/product-reassessment/` 账本。
- B0 基线：`build:web` 通过；登录页桌面/移动截图已生成（`assets/render-desktop.png`、`assets/render-mobile.png`）；学生首页截图因无本地完整 API/DB 标 UNVERIFIED。
- B1 确定性修复已完成并 VERIFIED：教师学情报告可达；管理端不再重复渲染教师工作区；移动底栏 5 列；report/test 路由归一修复；回归测试通过。
- B2 原型与 Design System：完成方案 A/B/C 比较与选择（方案 B：5 项一级导航 + 中心内二级 tabs），保存 `PROTOTYPE.md`；`DESIGN.md` 补充 Light/Dark token 与 IA/响应式规则；`build:web` 通过。
- B3 产品框架：实施五项一级导航、旧路由兼容、首页单主行动（仅 `StudentHome`）、四项状态组件沿用；不重算掌握度/证据。
- B4 核心页面：学习/训练/复习/分析各中心能力全部可达（含知识目录/图谱/计划、题库/真题/阶段测评/模拟考试、错题/到期/记忆卡/变式、诊断/掌握度/报告/历史）。
- B5 重复治理：收敛首页重复卡片与 AI 入口；`TestSection` 拆分 assessment/report 模式；隐藏教师 AI 占位导航；保留底层能力与接口。
- B6 工程检查：无 Prisma Schema/迁移改动；无新增依赖；路由/主题/响应式静态与测试检查通过；记录 `verify:ui` 旧文案脚本债务与主 chunk 体积警告；生成后端治理待办。
- B7 最终体验：隔离 PostgreSQL + 真实 API + 当前 Web 构建下，桌面 1440×1000 与移动 390×844 均完成登录 → 首页今日任务 → 训练提交 → 错题重做 → 分析报告 → 刷新恢复；57 项检查 0 失败；五项入口、AI 独立入口、旧 hash、Light/Dark/system、窄屏中心 tabs、无页面横向溢出、请求失败提示与重试、教师报告均验证；19 张截图与 `report.json` 见 `assets/b7-evidence/`。
- 全量验证：`npm test` 3121 tests / 3119 pass / 0 fail / 2 skipped；`npm run build:web` PASS；`npm run build:api` PASS；`npm run verify:ui` PASS（仅更新过期文案定位，行为检查保留）。

## 剩余风险

- 真机、人工视觉/对比度评审与生产环境验证仍为 UNVERIFIED（B7 本地浏览器模拟不等同于真机/生产验收）。
- 目标试用环境的邀请码、数据恢复与反馈入口冒烟需在获得目标 URL/授权账号后执行；本地隔离环境证据不能替代目标环境证据。
- 修正后的 UI 自动化脚本（`scripts/verify-ui.mjs`）已验证；主 bundle 仍有 >500kB chunk 警告（既有问题）。
- 历史页面中分散的状态组件未全量迁移到统一封装（B3.4 仅保障新/改页面沿用四态）。
- 高风险后端治理待办未实施（见 `TASKS.md` 末节）。

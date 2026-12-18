# TASKS · PRODUCT-REASSESSMENT-001

> 状态：PENDING / IN_PROGRESS / IMPLEMENTED / VERIFIED / BLOCKED

| ID | 任务 | 依赖 | 修改范围 | 状态 | 验收条件 / 测试命令 | 实际结果 | 剩余风险 |
|---|---|---|---|---|---|---|---|
| B0.1 | 建立任务账本与基线记录 | — | `docs/product-reassessment/*` | VERIFIED | 文件存在；HEAD/工作区已记录 | HEAD `42be17dc`；已有他人未提交文档，未触碰 | 无 |
| B0.2 | 当前版本构建/测试与截图基线 | B0.1 | 只读命令/截图产物 | IMPLEMENTED | `build:web`、定向测试、桌面/移动截图 | `build:web` PASS；全量 `npm test` 3119 pass/0 fail/2 skipped；`assets/render-desktop.png`/`render-mobile.png` 为当前登录页 | 学生首页截图 UNVERIFIED（无本地完整 API/DB） |
| B1.1 | 教师学情报告可达 | B0.2 | `RoleNavigation.tsx` | VERIFIED | 教师点击 `report` 保留 `report` 且允许 | `normalizeRoleSection` 不再归一 report；定向测试 PASS | 无 |
| B1.2 | 管理端不重复渲染教师工作区 | B1.1 | `RoleLayouts.tsx` | VERIFIED | admin 不再渲染 TeacherLayout | `TeacherLayout allow=['teacher']`；测试 PASS | 无 |
| B1.3 | 移动端导航布局 | B1.1 | `RoleNavigation.tsx`、`styles.css` | VERIFIED | 5 项导航不换行/不溢出 | `.bottom-nav` 改为 repeat(5)；测试 PASS | 真机 UNVERIFIED |
| B1.4 | 报告/测试路由归一修复 | B1.1 | `RoleNavigation.tsx`、`App.tsx` | VERIFIED | `report` 不再归一为 `test`；旧 `#/report` 可用 | `normalizeRoleSection` 保留 report；focusReport 支持 report | 无 |
| B1.5 | 导航/路由回归测试 | B1.1–B1.4 | `test/product-reassessment-navigation.test.js` 等 | VERIFIED | 定向 + 全量 `npm test` | 定向 85 条 PASS；全量 3121 tests / 3119 pass / 0 fail / 2 skipped | 无 |
| B2.1 | Light/Dark token 与旧主题兼容映射 | B1 | `themePreference.ts`、`useTheme.ts`、`ThemeToggle.tsx`、CSS token | VERIFIED | Light 默认、Dark、system、旧主题映射、测试 | `theme-preference.test.js` PASS；旧 A/B/C/D 映射已覆盖；B7 桌面/移动浏览器验证 Light/Dark/system 与背景色变化 PASS | 真机/人工对比度 UNVERIFIED |
| B2.2 | 新版导航/首页原型与选择理由 | B2.1 | `PROTOTYPE.md` + 截图 | VERIFIED | 候选比较、线框、选择理由、截图 | `PROTOTYPE.md`；`assets/b7-evidence/desktop-01-home-light.png`、`mobile-01-home-light.png` 为学生首页桌面/移动截图 | 真机 UNVERIFIED |
| B2.3 | 统一 Design System 组件/规范 | B2.1 | `DESIGN.md`、`components/ui/*`、CSS | IMPLEMENTED | token/组件/状态规范落地 | DESIGN.md 补充 Light/Dark/IA/响应式/状态规则；核心页面未全量重写 | 逐页视觉迁移待后续 |
| B3.1 | 五项一级导航 + 旧路由兼容 | B1.5 | `RoleNavigation.tsx`、`StudentSections.tsx`、`App.tsx` | VERIFIED | 首页/学习/训练/复习/分析可达；旧 hash 映射 | 5 项导航、中心 tabs、旧 hash 保留；定向测试 PASS | 页面可达性需浏览器人工验证 |
| B3.2 | 桌面/移动端布局重构 | B3.1 | `styles.css`、布局组件 | VERIFIED | 桌面侧栏、移动底部导航、无溢出 | 桌面 sticky 保持；移动 5 列；测试 PASS | 真机/当前工作区视觉 UNVERIFIED |
| B3.3 | 首页信息层级与唯一主行动 | B3.1 | `StudentSections.tsx`、`StudentHome.tsx` | VERIFIED | 首页仅 StudentHome；唯一 PrimaryLearningActionCard；任务/复习/摘要 | 移除首页重复 Launchpad/ScoreLedger/Profile/旧建议；B7 桌面/移动验证 `primaryCount=1` 且今日任务行可见 | 真机 UNVERIFIED |
| B3.4 | 加载/空/错误/缺测状态统一 | B3.3 | `ModuleResourceState` 等 | IMPLEMENTED | 四态统一、无 mock 回退 | 现有组件已提供四态；新页面沿用；未全量替换历史页面 | 历史组件分散 |
| B4.1 | 学习中心页面改造 | B3.1 | 知识目录/图谱/计划/详情 | IMPLEMENTED | 全部可达，原有能力保留 | 学习 tab：知识目录/学习计划；知识图谱与详情在知识目录内；PASS 定向 | 需浏览器交互验证 |
| B4.2 | 训练中心页面改造 | B3.1 | 推荐/专项/自由/真题/测评/模考 | IMPLEMENTED | 全部可达，不改变判题/会话语义 | 训练 tab：题库训练/真题/阶段测评/模拟考试；PASS 定向 | 专项训练复用推荐训练 |
| B4.3 | 复习中心页面改造 | B3.1 | 错题/到期/记忆卡/变式 | IMPLEMENTED | 全部可达，复习语义不变 | 复习 tab：错题本/记忆卡；到期与变式在错题工作区；PASS 定向 | 需浏览器交互验证 |
| B4.4 | 分析中心页面改造 | B3.1 | 诊断/掌握度/薄弱点/报告/历史 | IMPLEMENTED | 全部可达，口径不变 | 分析 tab：学情分析（ReportWorkspace）+ ScoreLedgerCard；TestSection 已拆分 review/assessment mode | 需浏览器交互验证 |
| B5.1 | 合并重复页面入口 | B3.1 | 前端展示层 | IMPLEMENTED | 首页/导航重复入口减少 | 首页重复卡片移除；AI 入口统一；旧路由保留 | 详情页仍需逐页检查 |
| B5.2 | 统一 AI Tutor/Contextual Coach 体验 | B5.1 | 前端 AI 展示层 | IMPLEMENTED | 单一 AI 入口与上下文一致 | 顶栏 `ai-assistant-entry` + 侧栏 `role-navigation-ai` 统一入口；Tutor/Coach 内部样式未重写 | 后续可统一组件样式 |
| B5.3 | 统一诊断/报告展示入口 | B5.1 | 展示层 | VERIFIED | 诊断/报告入口收敛 | TestSection 增加 mode；阶段测评只在训练，报告只在分析 | 旧 API 保留 |
| B5.4 | 隐藏实验/影子/占位入口 | B5.1 | 前端导航/展示层 | IMPLEMENTED | 非必要入口隐藏，底层能力保留 | 移除教师 AI 占位导航；实验入口不在主导航；底层保留 | 首页折叠区仍有实验卡片，可按需隐藏 |
| B6.1 | 工程检查 | B2–B5 | 只读检查 + 文档 | VERIFIED | 依赖/路由/主题/组件/无障碍/债务检查 | 无 schema/迁移改动；无新增依赖；`verify:ui` 过期文案定位已修正且行为检查保留，PASS；路由/主题/响应式/复用检查完成，见 `ACCEPTANCE.md` | chunk >500kB 警告；真机/人工对比度 UNVERIFIED |
| B6.2 | 全量回归/构建 | B6.1 | 测试/构建 | VERIFIED | `npm test`、`build:web`、`build:api` | 全量 `npm test` 3121 tests / 3119 pass / 0 fail / 2 skipped；`build:web` PASS；`build:api` PASS | 无 |
| B7.1 | 最终体验验证 | B6.2 | 浏览器/截图/记录 | VERIFIED | 完整路径；不可执行项标 UNVERIFIED | 隔离 PG+API+Web 下桌面/移动完整路径 57 项检查 0 失败；五项入口、旧 hash、教师报告、双主题、窄屏 tabs、失败重试、刷新恢复 PASS；19 张截图见 `assets/b7-evidence/` | 真机、人工视觉、目标环境与生产验证 UNVERIFIED |

## 后续高风险后端治理待办（不自行实施）

- StudyService 6447 行拆分 / 无状态读路径 / 内存态跨实例一致性。
- 授权缓存按需查库、resolveUserId 统一、`submitPaper` 单事务。
- 后端诊断/计划只读模型合并；API 兼容下线计划。
- CI PR 门禁；`verify-ui.mjs` 旧文案断言已适配（B6/B7 完成）；`current-sprint.md` 账本瘦身。

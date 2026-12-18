# UI-REDESIGN-001 Phase 4.0 设计来源与取舍

日期：2026-12-17。只读调研，未安装任何 Skill/CLI/组件库，未执行远程脚本。

## 1. 来源清单

| 来源 | 版本/抓取 | 许可证 | 采用 | 不采用 |
|---|---|---|---|---|
| [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | main @ a998fdd（2026-12-17） | MIT | 交付前检查清单：对比度 4.5:1、可见焦点、reduced-motion、375/768/1024/1440 断点、无 emoji 图标 | 其设计系统生成器与 80 套风格库（与既定方向冲突，且体量大） |
| [anthropics/skills · frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) | main @ c82f95b（2026-12-17） | Apache-2.0 | 主题先行的设计计划；衬线/无衬线分工；≤80ch 行宽；结构即信息；克制动效；自我批评 | 其"每项目独特视觉"的营销取向（本产品需要长期一致的安静界面） |
| [pbakaus/impeccable](https://github.com/pbakaus/impeccable) | main @ e3f7ad8（2026-12-17） | Apache-2.0 | design token 结构（颜色/字体/圆角/间距/组件）；"金色只做首饰"式的强调色纪律；反 AI 味清单 | 安装器、live mode、检测器 CLI（会改动项目/全局配置） |
| [Dammyjay93/interface-design](https://github.com/Dammyjay93/interface-design) | main @ 2f9be32（2026-12-17） | MIT | 4px 网格、按钮高度与间距成体系、把决策持久化到项目文件、仪表盘优先于营销页 | 其全局安装方式 |
| [Vercel Web Interface Guidelines](https://vercel.com/design/guidelines) | 页面为 living doc（2026-12-17 抓取） | 未声明 | 键盘/焦点、44px 触控、移动输入 ≥16px、状态完整、tabular-nums、不靠颜色、`prefers-reduced-motion`、无 `transition: all` | Vercel 品牌特定规则（Title Case、`&` 代替 and 等） |
| [shadcn/ui](https://ui.shadcn.com/docs) | 文档站（2026-12-17 抓取） | MIT（仓库） | "组件是项目代码"的治理思路；组合式接口；CSS 变量主题；空态/错误态组件命名参考 | 不引入其组件代码或 Tailwind（项目无 Tailwind，8k 行 CSS 自成一系） |

## 2. 安全与许可结论

- 四个仓库均为宽松许可证（MIT/Apache-2.0），允许借鉴与再实现；本项目不复制源代码，只吸收原则。
- 所有 Skill/CLI 安装器都以 Agent 权限执行任意代码；本轮**未安装、未运行**。若未来安装，需单独审查安装脚本、网络请求与写入路径。
- Vercel 指南未声明许可证，仅吸收通用可用性原则，不复制文本。

## 3. 提炼为本项目规范

1. Token 先行：颜色/字号/间距/圆角/阴影全部语义化（`tokens.md`）。
2. 单一品牌蓝 + 学科标识色，禁止多套主题（`anti-patterns.md`）。
3. 一屏一主行动；数据结构服务决策（`page-patterns.md`）。
4. 可访问性作为质量底线，不作为加分项（`responsive-accessibility.md`）。
5. 数据诚实：未知/样本不足/估算分列（`learning-ux.md`）。
6. 反 AI 味：去渐变、去玻璃、去装饰编号、去逐块入场（`anti-patterns.md`）。

## 4. 与既有文档的关系

- `DESIGN.md` v2.0 仍描述旧的 A/B/C/D 四主题；Phase 4 将更新为 v3.0（浅色/深色 + 本 Skill 的 token 表）。
- 本 Skill 与 `DESIGN.md` 冲突时，以更新后的 `DESIGN.md` 与代码为准；Agent 规则仍以根 `AGENTS.md` 为唯一入口。

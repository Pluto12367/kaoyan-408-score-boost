---
name: 408-product-design
description: 408 考研提分系统 Web 端的产品设计与 UI 验收规范。用于新增或修改学生端/教师端/管理端页面、调整布局导航、Design Tokens、组件样式、数据可视化、响应式与可访问性，或评审界面是否符合"专注学习"设计方向（C 70% + A 20% + B 10%，品牌蓝 #2F5BE0）。不用于后端/API/Schema 设计。
---

# 408 产品设计规范

## 何时使用

- 新增页面、重排信息架构、修改应用壳层/导航。
- 改颜色、字体、间距、圆角、阴影、图表、空态/错误态。
- 评审 UI 是否达标（`references/acceptance-checklist.md`）。
- 判断某个视觉手法是否属于本项目禁止的反模式。

不适用：API 契约、Prisma Schema、评分/掌握度算法。那些以 `AGENTS.md` 为准。

## 先读什么

按任务只读需要的文件，不要一次全读：

| 任务 | 读取 |
|---|---|
| 产品定位、气质、视觉语言 | `references/product-and-visual-language.md` |
| 色板、字体、间距、圆角、阴影 token | `references/tokens.md` |
| 应用壳、导航、页面骨架 | `references/layout-and-navigation.md` |
| 按钮/输入/卡片/表格/状态组件 | `references/components.md` |
| 学习首页、训练、复盘、知识、分析页面模式 | `references/page-patterns.md` |
| 学习场景的文案、空态、数据诚实性 | `references/learning-ux.md` |
| 图表与掌握度/正确率展示 | `references/data-visualization.md` |
| 断点、触控、键盘、对比度 | `references/responsive-accessibility.md` |
| 交付前验收 | `references/acceptance-checklist.md` |
| 禁止手法 | `references/anti-patterns.md` |

## 十条硬规则

1. **一屏一个主行动**：学习首页与训练页只能有一个视觉最强的主按钮；相互矛盾的下一步必须先消除。
2. **只用语义 token**：TSX 禁止硬编码 hex/rgb；CSS 优先 `var(--*)`。新颜色先加语义 token，再使用。
3. **单一品牌蓝**：`--primary: #2F5BE0`。四门学科色只做小面积标识（chip/dot/line），禁止演变成四套主题。
4. **暖纸面浅色 + 可选夜间深色**：两套共享同一 token 结构；禁止为深色单独写一套布局或组件。
5. **数据诚实**：未知显示 `--` 或"样本不足"，不得用 0、默认值或估算补齐；估算必须标"估算/PROXY"，不得称为已验证提分。
6. **目录优先**：知识体系先保证目录、检索、学习路径可用；图谱是辅助视图，必须有异常降级。
7. **减少 chrome**：账号、主题、API 状态等系统信息不得占据内容区主位；桌面外壳高度目标 ≤ 200px，移动 ≤ 160px。
8. **可读性优先**：题干用衬线、正文用无衬线；正文行宽 ≤ 72ch；正文字号 ≥ 14px，功能性文字 ≥ 12px。
9. **动效只解释因果**：优先 CSS/transform/opacity；禁止 `transition: all`；尊重 `prefers-reduced-motion`。
10. **先验证再汇报**：真实浏览器桌面+移动截图、构建、测试；未跑的标 `SKIPPED`/`BLOCKED`，不得标 `PASS`。

## 交付流程

1. 只读审计：找到现状、重复组件、硬编码、矛盾数据（`path:line`）。
2. 设计：说明改动范围、非目标、token 影响、回滚方式。
3. 实现：先壳层与 token，再共享组件，再页面；每批可独立回滚。
4. 验证：`build:web` + 相关测试 + 真实浏览器截图（桌面 1440、移动 390、浅色/深色）。
5. 记录：更新任务清单与 `docs/current-sprint.md`（只写当前状态）。

## 与项目规则的关系

`AGENTS.md` 是唯一规则入口，本 Skill 只定义"长什么样"。冲突时以 `AGENTS.md` 为准；成本、评分、掌握度语义以 `docs/development/` 下契约文档为准。

# Design Tokens v3

唯一来源：`apps/web/src/styles.css` 的 `:root`（浅色）与 `html[data-theme="a"]`（深色）。组件只消费变量。

## 颜色（浅色，默认）

```css
:root {
  /* 纸面 */
  --bg: #f5f3ee;
  --bg-deep: #ece9e1;
  --surface: #fffdf9;
  --surface-soft: #faf7f0;
  --surface-soft-2: #f3efe6;
  --line: #e5dfd3;
  --line-faint: #ede8de;
  --line-strong: #d6cfc1;

  /* 文字 */
  --text: #1d2a2d;
  --text-strong: #122024;
  --text-body: #38474a;
  --text-secondary: #5a6a6d;
  --text-muted: #78878a;
  --text-on-primary: #ffffff;

  /* 品牌（唯一） */
  --primary: #2f5be0;
  --primary-hover: #2447b8;
  --primary-strong: #1b3a96;
  --primary-soft: #edf1fd;
  --primary-faint: #f4f6fe;
  --primary-line: #cdd8f7;
  --focus-ring: #2f5be0;

  /* 状态 */
  --success: #15803d;
  --success-soft: #edf7f0;
  --warning: #b45309;
  --warning-soft: #fdf3e7;
  --danger: #b91c1c;
  --danger-soft: #fdeeee;
  --info: #1d4ed8;
  --info-soft: #eef2fd;

  /* 辅助强调（学习/证据） */
  --teal: #0f766e;
  --teal-soft: #eef7f5;

  /* 学科标识（只做小面积） */
  --subject-ds: #2f5be0;
  --subject-co: #0e7490;
  --subject-os: #b45309;
  --subject-net: #6b4fbb;

  /* 图表 */
  --chart-1: #2f5be0;
  --chart-2: #0f766e;
  --chart-3: #b45309;
  --chart-4: #6b4fbb;
  --chart-neutral: #c9c2b4;
  --chart-grid: #e5dfd3;
}
```

旧 token 兼容：`--amber*` → `--warning*`，`--green*` → `--success*`，`--red*` → `--danger*`，`--info-strong` 保留。迁移期内两套并存，但新代码只用新名。

## 深色（可选夜间模式）

只覆盖变量，不覆盖布局与组件选择器：

```css
html[data-theme="a"] {
  --bg: #0e141b;
  --bg-deep: #0a1016;
  --surface: #151d26;
  --surface-soft: #1b242f;
  --surface-soft-2: #202b37;
  --line: #2a3644;
  --line-faint: #223040;
  --line-strong: #3a4a5c;
  --text: #e6ecf3;
  --text-strong: #f4f7fb;
  --text-body: #c6d0dc;
  --text-secondary: #a7b4c4;
  --text-muted: #8896a8;
  --primary: #6e8dff;
  --primary-hover: #8aa3ff;
  --primary-strong: #b7c6ff;
  --primary-soft: rgb(110 141 255 / 14%);
  --primary-faint: rgb(110 141 255 / 9%);
  --primary-line: #33456b;
  --success: #4ade80;
  --warning: #f0b45e;
  --danger: #f87171;
  --teal: #34c7b5;
  --subject-ds: #6e8dff;
  --subject-co: #35b6cf;
  --subject-os: #e0a05a;
  --subject-net: #a48bf0;
  --chart-grid: #2a3644;
}
```

夜间模式必须保留现有深色模式的核心可用性（对比度、图表可读、表单不刺眼）。

## 字体

```css
--font-sans: Inter, "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif;
--font-serif: "Noto Serif SC", "Songti SC", "STSong", Georgia, serif;
--font-mono: ui-monospace, "Cascadia Code", Consolas, monospace;
```

- 标题/正文/控件：sans。
- 题干、首页焦点标题、复盘错因原句：serif。
- 数字对比场景加 `font-variant-numeric: tabular-nums`；等宽只用于代码与短数字，不用于整段 UI。

字号阶梯：12 / 13 / 14 / 16 / 18 / 22 / 28 / 34。正文 ≥ 14，功能性说明 ≥ 12。

## 间距、圆角、阴影

```css
--space-1: 4px; --space-2: 8px; --space-3: 12px;
--space-4: 16px; --space-5: 24px; --space-6: 32px;

--radius-xs: 4px; --radius-sm: 6px; --radius: 8px;
--radius-lg: 12px; --radius-xl: 16px; --radius-pill: 999px;

--shadow-card: 0 1px 2px rgb(29 42 45 / 4%), 0 8px 24px rgb(29 42 45 / 6%);
--shadow-overlay: 0 24px 64px rgb(10 16 22 / 22%);
```

历史 `--radius-2xl: 18px`、`--radius-lg: 12px` 在触碰时收敛到 16/12；不为单页新增间距值。

## 使用规则

- 禁止 `#fff`/`#000` 直接写进 TSX；CSS 内也优先 token。
- 同一语义只允许一个 token：不要新增 `--blue-2` 这类视觉名。
- 渐变只允许作为极弱的背景过渡（≤ 8% 色差），不用于按钮、文字、边框。
- 阴影只表达层级；卡片默认 1px 边框 + 极浅阴影，深色主题可去掉阴影。

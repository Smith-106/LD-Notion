# UI 设计系统

LD-Notion 采用**现代极简工作台（Notion / Linear 质感）**视觉语言：克制的中性灰阶表面层级、低噪音 1px 细边框、统一的靛蓝强调色（`#4f46e5` / `#818cf8`）、等宽数字排版（`tabular-nums`）与统一的 1.8px 线性 SVG 图标库，跨 Linux.do 主面板、Notion 悬浮 AI 助手、通用/知乎网页剪藏面板、安全确认弹窗、撤销提示与 Chrome MV3 扩展 Popup 共享一致的设计 Token 与亮/暗主题体系。

## 模块结构

| 模块 | 职责 |
|------|------|
| `src/ui/design-system.js` | 全局 Token 定义、亮/暗主题管理与共享基础组件样式（含 `.ldb-theme-btn`、表单、按钮、弹窗、撤销 Toast、首次引导卡） |
| `src/ui/icons.js` | 统一线性 SVG 图标库（1.8px 描边，继承 `currentColor`，标记 `aria-hidden="true"`） |
| `src/ui/chat-styles.js` | AI 对话区专属样式（欢迎卡、快捷芯片、对话气泡、行内与围栏代码块、输入条、打字指示器），经 `DesignSystem.getChatCSS()` 注入 |
| `src/ui/styles.js` | Linux.do 主面板专属布局与视图样式 |
| `src/ui/notion-site-ui.js` / `src/ui/generic-ui.js` | Notion 悬浮 AI 面板与通用/知乎剪藏面板样式 |
| `scripts/extension/extension-surfaces.js` | Chrome MV3 扩展 Popup（对齐同一套亮/暗 Token 与线性图标语言） |

## 设计 Token 架构

### Token 作用域

所有 `--ldb-ui-*` token 定义在以下作用域上，确保跨形态所有面板与浮层均能继承（含 `color-scheme: light` / `color-scheme: dark` 以保证原生复选框、单选框、下拉框与滚动条在暗色模式下自然融色）：

```css
.ldb-panel,
.ldb-notion-panel,
.gclip-panel,
.ldb-notion-float-btn,
.ldb-mini-btn,
.gclip-float-btn,
.ldb-undo-toast,
.ldb-confirm-overlay,
.ldb-confirm-dialog {
    --ldb-ui-*: ...;
}
```

### 核心语义 Token

| Token | 亮色值 | 暗色值 | 用途 |
|-------|--------|--------|------|
| `--ldb-ui-font` | `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", ...` | (同) | 系统无衬线字体栈 |
| `--ldb-ui-font-mono` | `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace` | (同) | 代码块与回调地址等宽字体 |
| `--ldb-ui-radius` | `12px` | (同) | 面板与弹窗主圆角 |
| `--ldb-ui-radius-md` | `10px` | (同) | 卡片与聊天容器圆角 |
| `--ldb-ui-radius-sm` | `8px` | (同) | 按钮与输入框圆角 |
| `--ldb-ui-radius-xs` | `6px` | (同) | 图标按钮与小徽章圆角 |
| `--ldb-ui-text` | `#111827` | `#f3f4f6` | 主文本 |
| `--ldb-ui-muted` | `#525866` | `#9ca3af` | 次要文本（WCAG AA ≥ 4.5:1） |
| `--ldb-ui-border` | `rgba(17, 24, 39, 0.10)` | `rgba(255, 255, 255, 0.10)` | 1px 精致分割边框 |
| `--ldb-ui-surface` | `rgba(255, 255, 255, 0.96)` | `rgba(20, 21, 26, 0.96)` | 主面板表面 |
| `--ldb-ui-surface-2` | `rgba(249, 250, 251, 0.96)` | `rgba(26, 28, 35, 0.96)` | 顶栏、卡片、输入控件表面 |
| `--ldb-ui-surface-3` | `rgba(243, 244, 246, 0.96)` | `rgba(14, 15, 19, 0.94)` | 聊天底槽、代码块、悬停表面 |
| `--ldb-ui-accent` | `#4f46e5` | `#818cf8` | 文本、图标、选中态、聚焦环强调色 |
| `--ldb-ui-accent-2` | `#4338ca` | `#a5b4fc` | 次强调色 |
| `--ldb-ui-on-accent` | `#ffffff` | `#0f172a` | 强调色前景校验配对 |
| `--ldb-ui-btn-bg` | `#4f46e5` | `#4f46e5` | 主操作按钮、FAB 与用户气泡背景（亮/暗品牌一致） |
| `--ldb-ui-btn-bg-hover` | `#4338ca` | `#5850ec` | 主按钮悬停态（对纯白对比度 ≥ 5.45:1） |
| `--ldb-ui-btn-text` | `#ffffff` | `#ffffff` | 主按钮、FAB 与用户气泡前景文字 |
| `--ldb-ui-success` | `#15803d` | `#4ade80` | 成功态 |
| `--ldb-ui-warning` | `#b45309` | `#fbbf24` | 警告态 |
| `--ldb-ui-danger` | `#dc2626` | `#f87171` | 危险/错误态 |
| `--ldb-ui-badge-teal` | `#0f766e` | `#2dd4bf` | Userscript 运行模式徽章 |
| `--ldb-ui-badge-blue` | `#4338ca` | `#a5b4fc` | Extension 运行模式徽章 |
| `--ldb-ui-focus-ring` | `rgba(79, 70, 229, 0.34)` | `rgba(129, 140, 248, 0.40)` | 键盘聚焦环 |

### 层级（z-index）与间距 Token

| Token | 值 | 用途 |
|-------|-----|------|
| `--ldb-ui-z-index-panel` | `2147483640` | 主面板层 |
| `--ldb-ui-z-index-panel-top` | `2147483641` | 主面板收起浮钮与确认弹窗遮罩层 |
| `--ldb-ui-z-index-overlay` | `2147483646` | Notion 与通用剪藏浮窗层 |
| `--ldb-ui-z-index-float` | `2147483647` | 浮动按钮与撤销提示 Toast 层（始终高于遮罩） |
| `--ldb-ui-spacing-3xs` ~ `3xl` | `2px` / `4px` / `6px` / `8px` / `10px` / `12px` / `14px` / `18px` | 统一间距阶梯 |
| `--ldb-ui-font-scale` | `1`（范围 `0.85`–`1.4`） | 全端字号动态缩放因子（经 `ldb_font_scale` 持久化并同步至扩展 Popup） |
| `--ldb-ui-font-size-xs` ~ `2xl` | `calc(12.5px..24px * var(--ldb-ui-font-scale, 1))` | 统一可缩放字号阶梯（桌面中文舒适阅读档） |
| `--ldb-ui-disabled-opacity` | `0.54` | 禁用态透明度 |

> **硬编码零容忍门禁**：`node scripts/verify-contrast-tokens.js` 自动校验亮/暗双主题全部 30 组 WCAG 2.2 AA（≥ 4.5:1）前景色/背景色配对，并确保令牌块之外零原始 `#hex`/`rgb`/`rgba` 色值、零硬编码 `z-index`、零裸 `outline: none`。

## 主题切换与字号调节

- **三态循环**：`auto`（跟随系统）→ `light`（亮色）→ `dark`（暗色），真实 DOM 按钮渲染对应线性 SVG（`contrast` / `sun` / `moon`）并写入 `data-theme-mode` 与 `aria-label`
- **手动切换**：`DesignSystem.toggleTheme()` 同步更新所有 `[data-ldb-root]` 的 `data-ldb-theme="dark|light"`
- **实时字号调节（`85%`–`140%`）**：`DesignSystem.setFontScale()` / `stepFontScale()` / `cycleFontScale()` 写入 `--ldb-ui-font-scale` 并自动按比例延展面板宽度；支持所有面板顶栏 `A` 按钮（`.ldb-font-btn`）一键在 `90% / 100% / 115% / 130%` 间循环，亦可在主面板「设置」页通过 `A-` / 滑块（`5%` 步进）/ `A+` 与 4 档预设精细微调
- **持久化与跨端同步**：分别经 `Storage.set(CONFIG.STORAGE_KEYS.THEME_PREFERENCE)` 与 `Storage.set(CONFIG.STORAGE_KEYS.FONT_SCALE)` 持久化，Chrome 扩展 Popup 启动时自动读取 `ldb_theme_preference` 与 `ldb_font_scale` 并支持在 Popup 内直接切换同步
- **系统回退**：`auto` 模式下通过 `@media (prefers-color-scheme: dark)` 与 `matchMedia` 监听自动响应系统外观变化

## 交互状态与微动效规范

- **`:hover`**：平滑过渡至 `--ldb-ui-btn-bg-hover` 或 `--ldb-ui-surface-3`，不使用刺眼渐变或过度缩放
- **`:active`**：轻微按压反馈（`transform: scale(0.98)` / FAB `scale(0.96)`）
- **`:focus-visible`**：统一 `outline: 2px solid transparent` + `box-shadow: 0 0 0 3px var(--ldb-ui-focus-ring)`，配合 `@media (forced-colors: active)` 高对比度模式显式 `outline: 2px solid Highlight`
- **折叠箭头**：由 `[aria-expanded="true"] > .ldb-arrow` 驱动 SVG Chevron 90° 平滑旋转，不再用 JS 拼接 `▶`/`▼` 字符
- **危险确认弹窗**：全宽 3px 底部倒计时进度条 + 倒计时禁用中性态 + 名称校验输入 + Tab 焦点陷阱与关闭还原焦点
- **减少动画**：`@media (prefers-reduced-motion: reduce)` 统一关闭全部面板、按钮、箭头、旋转加载器与打字指示器动效

## 可访问性与安全规范

- 所有动态 `innerHTML` 插值必须经 `Utils.escapeHtml()` 转义；`ChatUI.safeMarkdown()` 先全文转义再解析围栏代码块（`.ldb-chat-codeblock`）、行内代码与加粗，杜绝 XSS
- 表单 `<label>` 均通过 `for` 关联控件或包裹控件；异步状态区域统一标记 `aria-live="polite"`
- 持久化状态文本使用 `.ldb-status-text` 语义类，全局临时状态栏经 `showStatus()` 展示并在重入前清理旧定时器
- `src/auth/` 等非 UI 层禁止导入 `src/ui/`；OAuth 授权按钮通过内部 `<span data-ldb-auth-label>` 更新文本以保留按钮内的线性 SVG 图标

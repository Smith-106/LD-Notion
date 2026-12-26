## [3.20.1] - 2026-12-26

### feat & ux (桌面中文字号放大、全端实时可调字号系统与排版细节精修)

- **默认字号升级（桌面中文舒适阅读档）**：
  - 将基础字号阶梯整体放大 `+2px`（`xs 12.5px` / `sm 14px` / `md 15px` / `lg 16.5px` / `xl 22px` / `2xl 24px`），并同步适度加宽主面板、Notion 侧栏、通用剪藏与扩展 Popup 基础宽度，显著提升桌面高分屏中文可读性。
- **全端实时可调字号系统（`85%`–`140%`）**：
  - 在 `src/ui/design-system.js` 新增 `--ldb-ui-font-scale` 缩放因子及 `normalizeFontScale` / `getFontScale` / `setFontScale` / `stepFontScale` / `cycleFontScale` / `bindFontControls` 接口，全量字号与面板宽度（`clamp(..., calc(... * var(--ldb-ui-font-scale, 1)), ...)`）实时联动；面板内 DOM 查询严格作用域至 `[data-ldb-root]`（遵循 `ARCH-08`）。
  - 在 `src/config/index.js` 新增 `STORAGE_KEYS.FONT_SCALE`（`ldb_font_scale`），同步接入 `scripts/extension/content-storage-shim.js`（MV3 跨站存储水合）与 `src/sync/SyncSerializer.js`。
  - **顶栏一键切换**：Linux.do 主面板、Notion 悬浮面板、通用/知乎剪藏面板与 Chrome MV3 扩展 Popup 顶栏均新增 `T` 线性 SVG 按钮，一键在 `小 90% / 标准 100% / 大 115% / 超大 130%` 间循环切换并持久化同步。
  - **设置页精细微调**：主面板「设置」页顶部新增「界面字体大小」控制卡，支持 `A-` / 滑块（`85%`–`140%`，`5%` 步进）/ `A+` 及 4 档快捷预设实时预览。
- **排版细节精修**：
  - 修复 AI 对话输入框在大字号下 2 行占位符被纵向裁切的问题（`rows="2"` + `min-height: calc(54px * var(--ldb-ui-font-scale, 1))`）；扩展确认弹窗基准宽至 `480px` 消除正文单字孤行；优化通用剪藏 Redirect URI 展示与认证提示断句。
- **验证**：15 张 Light/Dark 实机 Chromium 截图独立视觉复检通过（主面板 `9.4/10`、跨端界面 `9.6/10`，`0 Critical / 0 Major`）；新增可调字号全路径单测于 `tests/ux-craft-a11y.test.js`；Vitest 140 文件 / 2105 用例 + legacy 三件套、`verify:delivery`（13 维度）、`verify:e2e`（5/5 Chromium 双形态）、`verify-contrast-tokens.js`、`perf-baseline.js`、6 端版本与 `SHA256SUMS.txt` 复验及 `docs:build` 全绿通过。

## [3.20.0] - 2026-12-26

### feat, style & ux (全端 Notion / Linear 现代极简视觉重构、线性 SVG 图标库与体验升级)

- **全局设计系统与线性 SVG 图标库**：
  - 新增 `src/ui/icons.js`（`Icons.svg()` / `Icons.chevron()`），以 `1.8px` 描边线性 SVG 全面替换面板、快捷芯片、状态栏与操作按钮中的零散 Emoji。
  - 重构 `src/ui/design-system.js` 的 Light / Dark 中性层级、1px 细腻描边、Indigo 品牌主色（`#4f46e5` / `#818cf8`）与实心主按钮/悬浮球令牌（`--ldb-ui-btn-bg` / `--ldb-ui-btn-text`），补充 `color-scheme: light/dark` 适配原生 `<select>` / 滚动条 / 复选框，抽取跨端共享 `.ldb-theme-btn`、`.ldb-checkbox-group`、`.ldb-help-details` 与纯原生系统字体栈（零外部字体依赖）。
  - 同步更新 `docs/concepts/design-system.md` 设计系统规范文档。
- **Linux.do 主面板重组与信息减噪**：
  - 升级 `src/ui/styles.js`、`src/ui/panel-template.js`、`src/ui/bookmark-list.js`、`src/ui/report-onboarding.js`、`src/ui/workspace-insight.js` 及事件绑定（`events.js` / `ai-bindings.js` / `export-bindings.js`）：采用卡片化层级、`tabular-nums` 等宽计数与全宽均衡的同步中心卡片，将 6 个次级可视化入口折叠进 `<details>` 抽屉，精简引导与结果报告卡片层次。
- **AI 对话面板与 Markdown 排版升级**：
  - 拆分 `src/ui/chat-styles.js` 并升级 `src/ui/ai-chat-ui.js`：主面板对话区高度扩展至 `clamp(350px, 54vh, 520px)`，优化助手气泡阴影、输入框与发送按钮基线对齐，缩短输入框占位符消除单行截断。
  - 升级 XSS 安全 `ChatUI.safeMarkdown()`，支持围栏代码块（`.ldb-chat-codeblock`）、行内 `<code>`（`box-decoration-break: clone`）、粗体与换行，并补充单元测试（`tests/ux-craft-a11y.test.js`）。
- **跨端视觉一致（Notion / 通用剪藏 / MV3 Popup / 鉴权按钮）**：
  - 统一 `src/ui/notion-site-ui.js` 与 `src/ui/generic-ui.js` 的 48px 深 Indigo 悬浮球、`flex-column` 吸顶顶栏、100% 满宽表单输入、等宽 Redirect URI 输入框、可折叠 OAuth 说明 `<details>` 与 CSS 箭头旋转动效。
  - `src/auth/index.js` 通过 `[data-ldb-auth-label]` 精准更新授权按钮文字以保留 SVG 锁图标（严格遵循 `ARCH-01` 零 UI 反向依赖）。
  - 重构 `scripts/extension/extension-surfaces.js` 的 MV3 Extension Popup 为同套 Light / Dark 令牌、SVG 行动卡片与 hover 箭头反馈。
- **危险确认弹窗与撤销 Toast 微交互**：
  - `src/security/index.js` 为 `ConfirmationDialog` 接入线性警示 SVG 图标、底部满宽 3px 猩红倒计时条并修复 `offsetWidth` 强制重排时序；`src/ui/main-ui.js` 移除扩展安装提示多余倒计时；`UndoManager` 浮条层级置于 `--ldb-ui-z-index-float` 严格高于确认弹窗遮罩并自带 3px 倒计时条。
- **文档与测试卫生清理**：
  - 同步包含上一提交（`eec37b3`）对 `README.md`、`TUTORIAL.md`、`docs/architecture/security.md` 历史过时描述及 `tests/e2e/userscript-a11y-leak.spec.js` 未使用参数的清理。
- **验证**：15 张 Light/Dark 实机 Chromium 截图独立视觉验收通过（主面板 9.2/10、跨端界面 9.3/10，0 Critical / 0 Major）；Vitest 140 文件 / 2104 用例 + legacy 三件套、`verify:delivery`（13 维度）、`verify:e2e`（5/5 Chromium 双形态）、`verify-contrast-tokens.js`（30 组 WCAG 2.2 AA `>=4.5:1`）、`perf-baseline.js`、6 端版本与 `SHA256SUMS.txt` 复验及 `docs:build` 全绿通过。

## [3.19.0] - 2026-12-26

### feat, fix & security (北极星 M1–M6 全面成熟度升级、MV3 对等、Playwright 双形态 E2E 与干净检出 CI 修复)

- **M1 存储韧性与发布完整性**：
  - 新增 `src/storage/corrupt-quarantine.js`（`CorruptQuarantine`），`DedupStore` / `SyncState` 遇到损坏 JSON 或非法结构时先转存隔离键（最多保留 3 份）并发出告警事件，消除静默覆写；`GM_setValue` 写失败保留脏标记并发出 `storage:write-failed` 以便恢复重试。
  - 新增 `src/storage/SchemaRegistry.js`（幂等版本迁移与账本淘汰契约声明）、`src/utils/backup-crypto.js`（纯 WebCrypto `PBKDF2` + `AES-256-GCM`）与 `src/storage/StorageBackup.js`（默认剥离全部 `REDACT_IN_LOGS` 敏感凭证的脱敏导出、口令加密备份与一键恢复回滚）。
  - 新增 `scripts/verify-release-integrity.js`，验证 6 端版本号一致性（`package.json`、`package-lock.json`、`build.js`、`src/config/index.js`、`chrome-extension-full/manifest.json`、根目录与 `dist/` 单文件 userscript）并生成/复验 `SHA256SUMS.txt`；`SHA256SUMS.txt` 加入 `.gitignore`，仅在本地复验与 CI/Release 流水线中动态生成并作为 Release 资产发布。
- **M2 Chrome MV3 代码生成对等与最小权限收窄**：
  - 拆分 `scripts/extension/background-lease-shim.js`、`content-storage-shim.js` 与 `icon-generator.js`；将 `content_scripts.matches` 收窄至显式站点（Linux.do / Notion / OAuth 共享回调页 / 知乎），通用网页改为 `activeTab` + `chrome.scripting`（`LD_NOTION_INJECT_GENERIC_TAB`）按需注入。
  - 新增 `optional_host_permissions: ["https://*/*"]` 与 `LD_NOTION_REQUEST_HOST_PERMISSION` 支持自定义 HTTPS AI 代理运行期按需授权；补齐 `*.zhimg.com` 知乎图片主机权限；补齐 64KB 存储分片读写、跨 Tab 原子租约仲裁（`LD_NOTION_LEASE_OP`）与 `GM_xmlhttpRequest_abort` 主动取消。
- **M3a 4 源业务同步完整性与分片写入幂等**：
  - `collectDatabaseUrls`、`BookmarkAutoImporter.fetchTrackedPages`、`LinuxDoAPI.fetchAllBookmarks`/`fetchBookmarksSince`、`WorkspaceService.fetchWorkspace`/`fetchWorkspaceStaged` 全部透传分页 `truncated`/`totalFetched`/`nextCursor` 元数据，消除静默截断，并在截断时阻断误归档。
  - 新增 `src/api/chunked-write.js` 与 `src/bridge/bookmark-sync-helpers.js`：4 条 Notion 分片写入路径补齐失败孤儿页自动归档清理与 `keepPartialOnFailure` + `resumeState` 断点续写；书签导出账本统一收束至 10,000 条容量上限（严格零 90d TTL）并逐条 checkpoint；`BookmarkAutoImporter` 全写操作经 `GuardedWrite` 收束；`reconcileWorkspaceExports` 统一覆盖 linuxdo / bookmark / zhihu / generic 4 源；`LinuxDoAPI` 遵循 429 `Retry-After`；`ZhihuAPI._parseVoteCount` 支持 `万`/`k`/`M` 并透传 `imgMode`。
- **M3b AI 安全闭环与 `ARCH-10` 静态护栏**：
  - `scripts/arch-guard.js` 新增流敏感规则 `ARCH-10`，强制 `src/ai/**` 下 6 条 `_textToBlocks`/`textToBlocks` 写入路径前置 `AISchema.sanitizeAIMarkdown`，并修补 `NOTION_WRITE_METHOD_RX` 写守卫漏网。
  - `BlockConverter` 补齐行内富文本（粗体/斜体/代码/安全链接，拦截 `javascript:` 与内网 SSRF）、任务列表 `to_do` 与 Markdown 表格解析；`AISchema` 升级平衡括号 JSON 扫描器与 `toolCall` 校验；`AgentExecutor` 新增墙钟超时、累计 Token 预算、键序无关重复调用振荡、上下文滑动裁剪与真 `AbortSignal`（贯通至底层 `GM_xmlhttpRequest.abort()`）五重熔断器；`fetchOpenAIModels` 放宽过滤兼容 Claude/Gemini/DeepSeek/o4 等对话模型。
- **M4 UX 工艺、WCAG 2.2 AA 无障碍与 Popup 对等**：
  - 新增 `scripts/verify-contrast-tokens.js`（WCAG 2.2 AA `>=4.5:1`、零原始色值、零硬编码 `z-index`、`forced-colors` 校验）、`src/security/ui-a11y-helpers.js` 与 `src/ui/report-onboarding.js`。
  - `DesignSystem` 三态主题图标去歧义；`ConfirmationDialog` 补齐 `<label for>`、循环 Tab 焦点陷阱与关闭焦点还原；`UndoManager` 补齐 ARIA 语义、主题同步与悬停暂停；`panel-template` 全量 `<label>` 关联与 20 步上限对齐；新增首次引导清单、按 `ErrorModel` 分组的可恢复报告与失败项一键重试；Extension Popup 补齐主题令牌、真实 OAuth 状态识别及持久化意图 + `tab-ready` 握手。
- **M5 真实无头 Chromium 双形态 E2E 与 CI 加固**：
  - 新增 `playwright.config.js`、`scripts/verify-e2e.js`（`npm run verify:e2e`，fail-loudly 零静默跳过）与 `tests/e2e/{userscript-a11y-leak,extension-mv3}.spec.js`，实测 `forced-colors: active` 焦点环、`ConfirmationDialog` 焦点陷阱、OAuth 回调快照与 4 源对账、50x UI 挂载/销毁零 DOM 与监听器泄漏，以及真实加载 `chrome-extension-full/` MV3 扩展。
  - `.github/workflows/verify.yml` 接入 Playwright Chromium、`npm audit --audit-level=high`、`verify-contrast-tokens.js`、反向 `--negative-check`、`verify:e2e`、`perf-baseline.js`（10k 账本 `<50ms`）与 6 端版本/SHA256SUMS 校验；`.github/workflows/build-extension-release.yml` 自动生成并随 Release 上传 `SHA256SUMS.txt`。
- **M6 清理守卫、干净检出 CI 修复与文档同步**：
  - 清理已退役 `CredentialVault` 死代码（保留敏感键读取与 `REDACT_IN_LOGS` 脱敏）、升级 `UpdateChecker.compareVersions` 完整遵循 SemVer 2.0.0 §11 预发布比较。
  - **修复干净检出 CI 必败缺陷**：`tests/odyssey-review-high.test.js` 改用 `scripts/extension/extension-surfaces.js` 导出的 `buildBackgroundScript()`，消除 `verify:baseline` 在 `build:extension` 之前直接读取 gitignored `chrome-extension-full/background.js` 引发的 `ENOENT`；`tests/e2e/userscript-a11y-leak.spec.js` 改为动态读取 `package.json` 版本号。
  - 同步更新 `AGENTS.md`、`README.md`、`docs/`（消除扩展宽注入与已退役保险箱的过时描述，补齐 `ARCH-10`、`verify:e2e`、对比度、性能基准与 `SHA256SUMS.txt` 说明）。
- **验证**：Vitest 140 文件 / 2101 用例 + legacy 三件套、`verify:arch`（`ARCH-01~ARCH-10` 0 违规）、干净检出模拟 `verify:delivery`、`verify:e2e`（5/5 Chromium 双形态通过）、`verify-contrast-tokens.js`、`perf-baseline.js`、6 端版本与 `SHA256SUMS.txt` 复验、反向 `--negative-check`、`docs:build` 与 `npm audit` 全绿通过。

## [3.18.0] - 2026-12-10

### feat & security (架构深化、静态护栏 `ARCH-01~ARCH-09` 与全仓 P0–P2 安全加固)

- **架构深化与确定性静态护栏**：
  - 新增无头工作区领域层 `src/workspace/`（`index.js` 仅暴露 `buildWorkspaceArtifact` / `generateWorkspaceAI` / `publishWorkspaceToNotion` / `reconcileWorkspaceExports` / `createDefaultWorkspacePorts` 5 个公开接口，外部依赖与受守卫 Notion 写入统一经 `src/workspace/ports.js` 注入）；拆分 `scripts/build-extension.js` 为 3 个子模块；全仓跨层循环依赖与非 UI 层反向依赖 `src/ui` 归零。
  - 新增 `scripts/arch-guard.js` 与 `scripts/arch-lexer.js`（`npm run verify:arch`，随 `verify:baseline` 自动执行），强制落地 `ARCH-01~ARCH-09`：全仓 0 个 >1500 LOC 文件、新文件 <=800 LOC、历史大文件与 Bucket B DOM 耦合只降不升、禁止新增 `#ldb-*/#gclip-*` 全局文档查询（`ARCH-08`）、禁止 Notion `url` 属性写入使用弱正则绕过 `UrlValidator`（`ARCH-09`）。
- **全仓安全加固（P0–P2 深度审计闭环 + 3 轮对抗 Diff 复审）**：
  - **CI/CD 与更新通道**：`.github/workflows/{build-extension-release,deploy-docs,verify}.yml` 全量固定 40 位 Commit SHA Action、经 `env:` 隔离用户输入并拆分 `contents:write` Job；userscript `@updateURL`/`@downloadURL` 迁至 `releases/latest/download/LinuxDo-Bookmarks-to-Notion.user.js`；升级 `devDependencies` 消除已知漏洞（`npm audit` 0 漏洞）。
  - **MV3 扩展边界**：`background.js` 代理强制 `sender.id`/origin 校验、方法白名单、本地端口收窄至 Obsidian、`*.amazonaws.com` 移入 `NO_REDIRECT_HOSTS`、响应大小/超时硬上限，且封堵尾点主机名绕过与 `fcdn.*/fd.*` 公网域 IPv6 误判；独立扩展禁用 Main World CustomEvent 书签桥，Popup 改纯隔离世界回调并收紧扩展 CSP；防雪崩归档守卫。
  - **DOM / 认证 / SSRF**：敏感操作统一校验 `e.isTrusted === false`，`ChatUI` 通过 `setRoot(panel)` 实现面板级作用域查询（覆盖 `MainUI` 与 `NotionSiteUI`）；油猴沙箱阻断 `globalThis` 穿透；`NotionOAuth` 在 `exchangeToken` 前原子消费 `state` 防重放；`UrlValidator` 入口拒控制字符/userinfo、剥离多尾点、阻断无点单标签内网主机并用 8 组 16-bit IPv6 位掩码拦截 `2002::/16`、`::/96`、`fec0::/10` 与云元数据域；所有 Notion `url` 写入点统一经 `validatePageExternalUrl`，外链请求强制 `anonymous: true`。
  - **AI 五层防线与内容安全**：`AgentExecutor` 计划执行保留 `_fromLLM`/`requireConfirm` 并在确认框展示真实 intent 与目标参数，`replacePageMarkdown` 纳入 `DANGEROUS_OPERATIONS`，`update_page_property` 统一经 `AISchema.validatePropertyName`（封堵数组/原型键绕过）；新增单遍 O(N) 栈状态机 `AISchema.sanitizeAIMarkdown`（CommonMark §2.2 CRLF/CR 归一化、§4.5 严格围栏闭合、单行代码跨度校验与超深嵌套 fail-closed），阻断 Markdown 图片外泄、嵌套复活与 ReDoS。
  - **数据完整性与审计脱敏**：`CredentialVault` / `OperationLog` 补齐刷新令牌、JWT、URL 查询参数/Hash 与深层 JSON 凭证脱敏；`GuardedWrite` 隔离并发不同 actor 且无 guard 时 fail-closed；`SyncCrypto`/`SyncSerializer`/`SyncEngine` 强化 salt/IV/迭代下限校验、数值越界拒收与高危键确认；`GenericExporter.stripHtml` 消除 ReDoS；`PageFileExporter` 强消毒并移除 `unsafe-inline`。
- **代码质量与工程卫生**：
  - 完成四维度深度代码审查（零残留修复 + 批量导出 `body` 透传回归补测）与六维度系统优化；`build.js` 保留 `/*! ... */` 合法注释锚点兼容 `--minify`；清理遗留 `.maestroignore` 并忽略本地 `.evolve/` 与 `/wiki/` 工作目录。
- **验证**：vitest 全量 + legacy 三件套、`verify:arch`（`ARCH-01~ARCH-09` 0 违规）、`verify:delivery` 13 维度、`docs:build` 与 `npm audit` 全绿通过。

## [3.17.0] - 2026-09-25

### feat (GitHub 收藏源全移除)

- **删除**：GitHub 收藏导入全链下线 —— 独占模块 7 个（GitHubAdapter/GitHubAPI/GitHubExporter/GitHubAutoImporter/github-oauth/github-obsidian-service/github-obsidian-export）+ 独占测试 4 个 + `verify-github-no-callback.js` 验收脚本；面板 GitHub 分区/来源切换/自动导入配置、SITES.GITHUB、`@connect github.com`（Device Flow 下线）一并删除。
- **保留**：UpdateChecker 自身更新检查（走 `api.github.com` releases，非收藏功能）+ `api.github.com` @connect + `smith-106.github.io` OAuth 回调页 + `GITHUB_*` 存储键只读兼容（历史残留剪枝，`github-*` 同步状态静默丢弃，与 v3.15 RSS 移除同口径）。
- **文档**：删 `docs/integrations/github.md` 并修 nav/sidebar；README/TUTORIAL/docs 全仓去 GitHub 采集引用；`features/sources.md` 改为书签导入专页。
- **验证**：vitest 全量 + legacy 三件套全绿；`verify:build`/`verify:delivery` 全链通过。

## [3.16.6] - 2026-09-25

### fix (设备码常驻 + 自动复制)

- **根因**：v3.16.5 的 `onUserCode` 显示设备码正确，但进入轮询后第一次 `onStatus(pending)` 即裸 `setStatus` 覆盖状态行，设备码一闪即失；`slow_down` 同理。用户截图正处 pending 阶段（Device Activation 页已开但面板无码）。
- **修复**：`ai-bindings.js` 闭包保留 `currentUserCode/currentVerificationUri`，pending/slow_down 经 `renderUserCodeStatus(..., phase)` 带码重渲染；helper 新增 `<strong>` 高亮 + 自动复制剪贴板（三级静默降级）；`build.js` 补 `@grant GM_setClipboard`；面板 + docs 文案同步。
- **验证**：`verify:github-no-callback` 12 项通过（R5 新增）；device-flow 单测 16 项 + events-deep 7 项通过；全量 + delivery 全链通过。

## [3.16.5] - 2026-09-24

### fix (设备码可点击直达)

- **问题**：`window.open` 被拦截时用户看不到设备码、没有授权页面入口。
- **修复**：新增 `GitHubOAuth.renderUserCodeStatus`（`src/auth/github-oauth.js`）——代码 textContent 赋值 + 官方直达链接（href 白名单 `github.com/login/device` 前缀）；`ai-bindings.js` 改调 helper；单测 +4 项；验收脚本新增 R4。
- **验证**：`verify:github-no-callback` 10 项通过；vitest 全量 111 文件/1862 用例全绿；`verify:build`/`verify:delivery` 全链通过。

## [3.16.4] - 2026-09-24

### fix (GitHub Device Flow @connect 白名单补 github.com)

- **问题**：Device Flow 直连 `github.com/login/device/code` + `/login/oauth/access_token`（主域），旧白名单仅 `api.github.com`（数据接口），Tampermonkey 拦截报 `not part of @connect list`。
- **修复**：`build.js` 补 `// @connect github.com`；`scripts/build-extension.js` 双 profile 补 `https://github.com/*`；验收脚本新增 R0 断言。background `ALLOWED_HOSTS` 早已含 `github.com`，不动。
- **验证**：`verify:github-no-callback` 9 项通过；vitest 全量 111 文件/1858 用例全绿；`verify:build`/`verify:delivery` 全链通过。

## [3.16.3] - 2026-09-24

### docs (GitHub OAuth Callback URL 随便填修正)

- **修正**：GitHub 表单要求 Callback URL 非空——随便填一个 https 地址即可（如 `https://smith-106.github.io/LD-Notion/`），Device Flow 全程不发送 `redirect_uri`、不用它；与 Notion OAuth（需登记真实共享回调 `oauth-callback`）不同，不会出现双回调窗口。修正 v3.16.2「无需填写」的错误说法。
- **改动**：`src/auth/github-oauth.js` 缺 Client ID 错误文案 + `src/ui/panel-template.js` 面板提示 + `docs/integrations/github.md` + README + `scripts/verify-github-no-callback.js` R3 断言。
- **验证**：`verify:github-no-callback` 7 项通过；vitest 全量 111 文件/1858 用例全绿；`verify:build` 全链通过。

## [3.16.2] - 2026-09-24

### docs (GitHub OAuth 无需回调地址答疑)

- **结论**：GitHub Device Flow 全程不发送 `redirect_uri`（源码 `src/auth/github-oauth.js` 全文件零 redirect 出现：device_code 申请 + user_code 展示 + 轮询换 token 三步），创建 OAuth App 时无需填写 Authorization callback URL；与 Notion OAuth（Authorization Code + 共享回调 `oauth-callback`）不同，不会出现双回调窗口（Notion 双窗口根因为 `window.open` 返回 null 误判再开一窗，v3.14.0 已修 `src/auth/index.js:850`）。
- **改动**：面板提示文案（`src/ui/panel-template.js`，静态字面量）+ `docs/integrations/github.md` 第 1 步同步说明。
- **验证**：`github-oauth-device-flow` 7 项通过；vitest 全量 111 文件/1858 用例 + legacy 三件套全绿；`verify:build`/`verify:delivery` 全链通过。

## [3.16.1] - 2026-09-24

### fix (对齐后「已加载/待导出」计数同步更新)

- **问题**：按快照对齐本地账本成功后，「已加载 497 个，待导出 228 个（本地）」计数与列表徽标未同步更新 —— `renderBookmarkList` 分块 rAF 行徽标晚到，计数文案停留旧值。
- **修复**：`alignLedgerToSnapshot` 成功路径追加 `updateSelectCount` + 分歧条刷新；`recomputeExportStatusFromNotion` 同样显式补一次计数刷新；拒绝路径不改计数不改账本。
- **验证**：`ledger-snapshot-align` +2 项；vitest 全绿 + legacy 三件套全绿；`verify:build`/`verify:delivery` 全链通过。

## [3.16.0] - 2026-09-24

### feat (当前页面 → 本地文件 + 发布到 linux.do，对齐 LDStatus Pro，通用站可用)

- **本地文件导出**：新增 `src/export/page-file.js`（`PageFileExporter`）：知乎 / linux.do 话题页（`fetchAllPosts` 装配）/ 通用页（`GenericExtractor`）三路由 markdown 装配 + `.md/.html/.json` 文件载荷 + 文件名消毒（Windows 非法字符→`_`，截断 80）+ Blob 本地下载。GenericUI 面板「💾 存文件」（格式下拉）+ 主面板「📄 当前页面」区块；纯本地写不经 Guard，成功落 clipper 账本。
- **发布到 linux.do**：`LinuxDoAPI.postJson/createTopic/replyToTopic`（新话题/回复；401/403/429 短路，422 原文透出；仅 linux.do 域名）；`linuxdo.publish` 登记 Guard level=1（`execute` 闸门 + 二次确认 + 审计 `linuxdo.post.published`，raw 永不进审计）；正文超限/标题过短客户端前置校验（title≥5、raw 10..60000）。
- **验证**：新增 `tests/page-file-publish.test.js` 23 项；vitest 111 文件/1856 用例 + legacy 三件套全绿；`verify:build` PASS（root≡dist）。

## [3.15.1] - 2026-09-24

### fix (本地账本 vs Notion 快照分歧可视化 + 安全对齐)

- **问题**：Notion 为空但本地模式显示「已加载 N 个，待导出 M 个」—— 本地账本（Notion/Obsidian 共用导出账本 + 对账回填 + 历史残留）与 Notion 实际内容天然可分歧，旧 UI 只给计数、无分歧解释、无选择性对齐入口。
- **分歧可视化**：新增 `computeLedgerSnapshotDiff`（纯函数，仅覆盖当前已加载列表）+「按 Notion 重算」透出 `ledgerOnly/ledgerOnlyCount` + 设置区新增常驻分歧提示条。
- **安全对齐**：新增「按快照对齐本地账本（去残留）」按钮 + `alignLedgerToSnapshot`—— 仅 unmark 当前列表中「账本有记、快照缺失」项（LinuxDo 经 `unmarkTopicExported`、GitHub 经 `unmarkExported/unmarkGistExported`）；无快照/空快照(0 records)/空列表直接拒绝；执行前列前 8 项预览二次确认 + query 权限闸门 + 审计落盘；仅改本地账本、不删 Notion 内容、未加载来源不受影响。
- **验证**：新增 `tests/ledger-snapshot-align.test.js` 6 项；vitest 110 文件/1833 用例 + legacy 三件套全绿；`verify:build` PASS。

## [3.15.0] - 2026-09-24

### fix + BREAKING

- **帖子导出链路修复**：`getRequestOpts` 显式 `credentials:include` + Accept/X-Requested-With/Discourse-Present/Discourse-Logged-In 四头（修复 Tampermonkey 沙箱 cookie 丢失致 bookmarks.json 403/401“无法导出帖子”）；`_getUsername` 补 current-user 链 + Ember `Discourse.User.current()` 探测；新增 `resolveTopicId`（Post 收藏 `bookmarkable_id`=postId 误用致 `/t/{postId}.json` 404，统一纠正），export/import/adapter/UI 六处统一口径；401 可行动提示，404 单次不重试
- **BREAKING RSS 源移除**：删除 `src/bridge/RSSAutoImporter.js`、`src/adapter/RSSAdapter.js`、`tests/rss-importer.test.js`、`tests/quality-rss-fullflow.test.js`；配置键/STORAGE_KEYS/默认值/同步间隔 RSS 项同步删除；存量 RSS 同步状态由 `_load` 自动剪枝，`ldb_rss_feed_urls` 保留 BLACKLIST 硬拦截，历史导出账本保留防重复导出
- **文档对齐**：Notion 写入默认 2022-06-28（markdown/comments 端点 2026-03-11）；Obsidian REST 契约核对无变更
- **验证**：vitest 109 文件/1827 用例 + legacy 三件套全绿；`verify:build`/`verify:delivery` 全链通过；标准条款逐项映射见 `verification-evidence/MAPPING.md`

## [3.14.35] - 2026-09-19

### test + chore

- 深度行为测试补齐 `tests/handlers-deep.test.js`(30)+ `tests/tools-deep.test.js`(11)+ `tests/events-deep.test.js`(6)——ISS-20260914-003 测试负集全部落地，测试基线 1834 → 1881
- maestro 清理：kg sync(869 nodes/2504 edges)、本地 session 产物/缓存/scratch 清理、docs VitePress 产物清理；远程 tracked 无冗余(.gitignore 完备覆盖 dist/扩展/缓存)

## [3.14.34] - 2026-09-19

### feat (observability 泛化 —— AI 与业务路径观测补齐)

- **AI token 用量埋点**(ISS-20260728-020/OBS-001)：`_chatRequest`/`requestAgentChat` 新增可选 `onUsage` 回调，2xx 时提取 `result.usage`（此前 `extractResponse` 只取 content 丢弃 usage）；`AgentTrace.create` 初始化 `usage{prompt,completion,total,calls,missing}`，`recordUsage` 归一化 OpenAI/Claude/Gemini 三 provider 字段差异，`runAgentLoop` 逐次累计落 `trace.usage`
- **业务批量操作结构化 trace**(ISS-20260728-018/OBS-002)：新增 `src/security/BatchTrace.js`（泛化 AgentTrace 模式到非 AI 路径，GM JSON FIFO rotate MAX_TRACES=30，聚合计数+per-item 摘要+耗时+脱敏）；接入 `BookmarkExporter.exportBookmarks`(actor=user)与 `BookmarkAutoImporter.run`(actor=system，成功/异常双路径 persist)，与逐项 OperationLog 互补

### test

- 测试负集第二批 `tests/negative-set-ai-submodules-r2.test.js`(35 用例)+ `tests/batch-trace.test.js`(18)+ `tests/ai-trace.test.js` recordUsage(+8)：ai/utils 纯函数、ui/style-manager、ai/tools 输入校验与委托契约（发现 AGENT_TOOLS 归一化 assistant_result）、ui/events* 拆分后委托、ai/handlers 确定性早退
- 深度行为测试 `tests/handlers-deep.test.js`(30)+ `tests/tools-deep.test.js`(11)+ `tests/events-deep.test.js`(6)：query/batch/pageCrud handlers 正向/边界/异常、write-tools 写入编排与 Markdown 失败回退、ui/events* DOM 级绑定(Proxy refs 兜底)。stub 机制: NotionAPI vi.spyOn+deps getter 单例 spyOn+OperationGuard.setLevel 写 GM mock——ISS-20260914-003 测试负集全部落地。测试基线 1773 → 1881

## [3.14.33] - 2026-09-18

### refactor (M3 大文件拆分 milestone 波次4-10 —— 4/4 全部达标)

- `ai/index.js` 2678 → 1376 LOC（✓ <1500）：`AI_WELCOME_ENTRY_POINTS`/`AIWelcomeUI`/`ChatUI` 提取至 `src/ui/ai-chat-ui.js`（消除 ISS-016 层级倒置，回边 lazy accessor）、`AIClassifier` 提取至 `src/ai/ai-classifier.js`、`QUICK_INTENT_*` 纯数据提取至 `src/ai/quick-intent.js`
- `ui/main-ui.js` 2980 → 1497 LOC（✓ <1500）：工作区协作包/洞察报告/保存到 Notion/可视化摘要 ~640 LOC 并入 `workspace-insight.js`（`UI.`→`UI().` lazy accessor）；GitHub→Obsidian/Notion 导出转发壳提取至 `src/ui/github-obsidian-export.js`
- `ui/events.js` 2387 → 1481 LOC（✓ <1500）：AI 对话绑定提取至 `src/ui/events/ai-bindings.js`（`bindAISection`）、导出+Obsidian+日志+去重数据管理提取至 `src/ui/events/export-bindings.js`（`bindExport`），ctx 注入共享闭包助手
- `auth/index.js` 1645 → 1155 LOC（✓ <1500，波次2）：`CredentialVault` → `src/auth/credential-vault.js`
- 拆分模式统一：提取域块 → 新模块 → `Object.assign`/`ctx` mixin → lazy accessor 回边 → 源断言守卫更新路径保断言；每波 `node --check` + 0 加载期环 + 定向测试 + `npm run build` + 独立提交

## [3.14.32] - 2026-09-18

### perf

- **浏览器书签导出并发化**(ISS-20260728-017)：`BookmarkExporter.exportBookmarks` 由串行 `for+await+sleep` 改为 `CONCURRENCY=3` 分批并发（对齐 `BookmarkAutoImporter.processInBatches`）；`Promise.allSettled` 失败隔离、认证终态 fail-fast（v3.14.5/v3.14.7 语义保留）、批间 `REQUEST_DELAY` 节流保留用户配置意图。基线实测 2.54× 提速（1200ms → 473ms，N=30 @40ms 往返）

### fix

- **Clipper（知乎/通用页）远端对账**(ISS-20260914-001)：新增 `GenericExporter.checkClipperRemote` 三态——远端「链接」索引为 ground truth，远端命中→exported+回写账本、远端可达未命中→本地账本 hit 被覆盖（换库/重建库不阻断，与 GitHub/LinuxDo/Bookmark dedup-state 修复同构）、远端不可达/缺凭证→降级本地 DedupStore 旧语义防误放行

### refactor (M3 大文件拆分 milestone 波次1-3)

- `ui/main-ui.js` 2980 → 2165 LOC：`createPanel` 815 LOC innerHTML 模板提取至 `src/ui/panel-template.js`(`renderPanel`)
- `auth/index.js` 1645 → 1156 LOC（✓ <1500 达标）：`CredentialVault` 490 LOC 提取至 `src/auth/credential-vault.js`
- `ai/index.js` 2678 → 2166 LOC：`AIService` 515 LOC 提取至 `src/ai/ai-service.js`
- 勘误固化：「13 静态顶层 require 环」实为 0 加载期环（AST 排除函数体扫描）——deps.js/events.js/workspace-*/bookmark-list 回流均为函数内 lazy require（AGENTS.md 认可的运行时缓解）；验收口径已 spec 化

### test

- 新增 `tests/bookmark-exporter-concurrency.test.js`(6)、`tests/clipper-remote-reconcile.test.js`(7)、`tests/negative-set-ai-submodules.test.js`(13，ISS-20260914-003 负集：payload-builders/paginate/content 转发壳)；测试基线 1747 → 1773

### chore

- 新增 `scripts/perf-baseline.js` 可重复性能基线（renderPanel/buildBookmarkItemHtml/exportBookmarks 并发收益）；`verify:delivery` 13 维度全过

## [3.14.31] - 2026-09-18

### docs (两条已交付特性此前无文档)

- **GitHub OAuth Device Flow 入档**：`docs/integrations/github.md` 新增 Authorization 章节——Client ID 获取（OAuth App 无需 Callback URL）→ 面板填写 → GitHub 页面输入一次性用户代码 → Token 自动回填；含 scope `repo gist`、设备码 15 分钟时效、6 类错误码处置表，以及"纯前端内嵌 secret 等同于公开泄漏"的 secret-free 设计理由。`docs/features/sources.md` 与 README「GitHub 导入」同步补授权步骤
- **浏览器书签写回整理入档**：`docs/integrations/bookmarks.md` 新增 Write-back organize 章节——scan 只读扫描（重复判定 / 失效链接探测 / 可选 AI 归类）→ preview 确认 → backup → 仅移动零删除 → 撤销按原 parentId 回滚；含 `bookmarks.organize` 等级 2、桥接白名单不提供 remove、失效检测 500 / AI 归类 50 / 撤销记录 FIFO 5000 上限。README「浏览器书签导入」同步补步骤

### chore (维护)

- 修正 `package-lock.json` 版本漂移（3.14.28 → 与 `package.json` 对齐）：此前发布未同步 lockfile
- 仓库整洁化：清理本地临时脚本/日志/快照与过期打包 zip、可再生构建产物（dist、chrome-extension-full、docs 构建输出）与测试产物，释放 8MB；远程核对零冗余（分支仅 main、tag↔Release 一一对应、268 个跟踪文件无垃圾）

## [3.14.30] - 2026-09-14

### quality (两轮 auto-test 行为缝隙扩充 + 全库深审修复)

**测试基线 1747 用例 / 103 文件**（此前 1701 / 98，+46 用例 / +5 文件；r5+r6 新增 7 场景 30 用例全绿，六轮累计 40 场景）

- L2 集成：Agent 工具行为缝隙（update_page_property 参数守卫+原型链保留键+五型分派、search_workspace 过滤构建+10 页上限、query_database 筛选映射+排序回退+safeLimit）；pageCrud 编排层（handleMove 守卫+解析回退+源目标拦截+批量失败聚合、handleCopy、handleCompound 多步中断+跳过语义）
- L1 单元：meta-tools 注册表契约（description/params/level/execute 形状守护，agent-executor 权限过滤前提）
- 契约固化：AGENT_TOOLS.execute 生产 envelope（assistant_result）断言面 —— 工具函数模块加载后原地包裹为隐式契约，测试顶部显式加载保证确定性
- 负集方法论升级：覆盖矩阵按层归因（API 层有覆盖≠编排层有覆盖），模块名匹配会漏层间缝隙
- 全电池验收（r6）：静态分析+L1-L3+UI 回归+生产构建+安全扫描+依赖审计九维全过，npm audit 0，runtime deps 0

**fix**

- 书签整理失效判定键域统一：探测/查表/去重统一 normalized 键，修复 normalized 等价副本（尾斜杠/追踪参数等）漏判失效错归「重复书签」（odyssey-review 全库深审发现，含回归锁）
- GitHub Device Flow 轮询死线绑定设备码 expires_in（min(maxPollMs, expires_in)），提前过期不再空转到服务端裁决（含回归锁）

---


### quality (三轮 quality-auto-test 质量基线扩充 + 依赖安全)

**测试基线 1701 用例 / 98 文件**（此前 1643 / 87，累计 +58 用例 / +11 文件，35 场景三轮迭代全绿）

- L1 单元：ai/utils 4 纯函数模块契约（payload SSRF 闸门 / NaN 守卫 / checkbox 严格真值）、AgentTrace 截断+FIFO rotate、enrichBookmark AI 失败降级与成本闸门预占
- L2 集成：三导入器 run() 全流程（LinuxDo/GitHub/Bookmark）、RSS 全流程（snapshot+needsUpdate 契约）、NotionAPI 传输层网络边界（429 退避/认证终态短路/畸形 JSON/buildUrl 路径穿越）、Exporter.exportTopic Guard 链、NameResolver 三段解析、GitHubAdapter 水位 newest-first 短路契约
- L3 端到端：分槽租约互斥、Guard→API→账本管线、对账回填→账本→计数链传播
- 零生产源码缺陷（35 场景 0 bug；3+4+2=9 处测试夹具缺陷经源码核对修正）

**fix**

- `CONFIG.SCRIPT_VERSION` 版本兜底漂移修复（3.14.17 → 3.14.29）：UpdateChecker 在 GM_info 缺失时的回退版本此前落后 12 个发布

**security**

- devDependencies 工具链漏洞清零（npm audit 5→0：nanoid/postcss high、vitest/@vitest/mocker moderate、esbuild low；vitest 4.1.8 → 4.1.11，运行时依赖保持为 0）

---

# 更新日志

## [3.14.28] - 2026-09-14

### feat (GitHub OAuth 免手动创建 Token + 浏览器书签写回整理)

**GitHub OAuth Device Flow（授权即可，免手动创建 PAT）**

- 新增 `GitHubOAuth` 模块：Device Flow 纯前端 secret-free 授权（device code 申请 → 用户代码展示 → 轮询 pending/slow_down/expired 分类）——GitHub auth-code 交换强制 client_secret 且不支持 PKCE 纯公开客户端，Device Flow 是官方唯一无需 secret 的路径
- GitHub 面板新增「🔗 通过 GitHub 授权（推荐）」主路径 + OAuth Client ID 配置项（github.com/settings/developers 注册 OAuth App 即可，公开信息）；授权成功自动填入 Token 输入框；手动粘贴 PAT 保留兑底（与 Notion 的 OAuth+manual 双路径一致）
- 错误分类可行动化：Client ID 无效/设备码过期/用户拒绝/限流降速均有精确提示；诊断日志仅含 client_id/error code（REDACT_IN_LOGS 纪律）

**浏览器书签写回整理（移动优先，零删除）**

- 书签 Tab 新增「🧹 整理书签」：① 重复书签去重（同 URL 归一化后保留最早一条）② 失效链接检测（HEAD→GET 退避重试，并发 5，单次上限 500）③ 根目录散落书签 AI 归类进现有顶层文件夹（可选，需 AI Key）
- 安全链：扫描(只读) → 预览确认 → 自动全量备份(JSON 下载) → 二次确认 → 执行 → 审计日志 → 「↩️撤销整理」一键回滚
- 零删除设计：扩展桥接白名单仅放行 ensureFolder/move，remove/update 直接拒绝——所有整理动作只移动到「LD-Notion 整理/」文件夹，物理删除由用户在浏览器手动完成；OperationGuard `bookmarks.organize`(高级权限)收束
- 仅 Chrome 扩展模式可用（userscript 无浏览器书签写权限）

### test

- +16 回归用例（OAuth Device Flow 6 + 书签整理 10）；vitest 1639/1639 全绿

## [3.14.27] - 2026-09-14

### fix (自动去重对账 Notion 实际状态 + GitHub 邮箱用户名守卫)

**背景**：用户换库/重建库后自动去重假跳过——去重与状态发现以本地账本为唯一事实源，而账本全局键(无目标库作用域)且换库不重置；GitHub/LinuxDo 不查 Notion 实际状态，与 Bookmark/RSS 的远端索引判定不对称；Bookmark/RSS 对账又硬依赖固定属性名，手建库缺属性时 400 硬失败无法自举。

- **对账式判重(远端索引 ground truth)**：新增 `NotionAPI.collectDatabaseUrls`(分页拉取目标库「链接」属性→归一 Set)；GitHub/LinuxDo/Bookmark 手动路径导出前对账——远端命中→跳过，**远端未命中→导出(账本残留不阻断)**，查询失败→降级账本(防重复轰炸)
- **手建库自举容错**：Bookmark/RSS 对账查询对属性缺失 400(validation_error) 容错为空索引——首轮导出自动补建 schema，不再永久阻断自动导入
- **GitHub 邮箱用户名精确指引**：`_wrapUserScoped404` 对邮箱形用户名给专门提示(登录邮箱≠API handle)；run() 无 Token+邮箱形用户名**快速失败**，不发网络请求
- 测试：+7 回归用例(对账三态/分页归一/自举容错/邮箱守卫)；vitest 1623/1623 全绿

## [3.14.26] - 2026-09-13

### fix (Notion 资源共享引导体验增强)

**背景**：用户反馈链路实证：Notion 集成「身份认证(OAuth/API Key)」与「资源共享(连接/Connect)」两层模型易混淆，授权成功后仍因未连接目标库而 404；且已配置目标被删除进回收站后，面板警告无法引导用户定位该库（回收站页面无连接选项，API 404 与未共享不可区分）。

- **不可见警告内嵌直达定位链接**：`buildConfiguredTargetWarning` 追加 `https://www.notion.so/{canonicalId}`（dash-less 归一），一键定位已配置库后执行连接
- **OAuth 成功态预防提示**：授权成功即提示「授权只解决身份认证，集成默认看不到任何库——目标库仍需在库页面 ••• → 连接 勾选本集成」
- **目标切换即时重算警告**：`renderWorkspaceTip` 单一来源（刷新尾 + onchange 共用）+ 暂存最近工作区数据——选中新库瞬间警告消失，切页面模式时 DB 警告自动失效，消除「警告说导出失败、验证却成功」的自相矛盾显示
- 测试：不可见警告 URL 归一断言；vitest 1615/1615 全绿

## [3.14.25] - 2026-09-13

### fix (GitHub 静默失效根因修复 + 四导入器 errors 契约统一)

**背景**：用户报 GitHub 全功能(仓库自动导入/导出/版本检查)静默无响应、userscript+扩展双形态同失效。控制台实证复合根因：GitHub 用户名配置无效(或已改名)且未填 Token → 未认证 `GET /users/{username}/starred` 404「资源不存在」；而 runner 吞错后正常返回，按钮绿显「完成：新增 0 条」，真实错误仅落控制台与弱化状态区——用户感知为「完全无反应」。同一吞错型经 3 层泛化扫描证实存在于全部四个导入器；另 Linux.do 轮询自 9/5 起「无法获取当前用户名」连续失败(论坛前端环境变更致 DOM 探测全空)。

- **GitHub 404/401 可行动指引**：`_fetchPaginated` 新增 401 专门分支(Token 无效/过期指引)；`_wrapUserScoped404` 仅对未认证用户域 404 追加「用户名「X」可能不存在或已改名：请修正用户名，或填写 Token 改用认证接口」——token 路径(/user/*)的 404 与用户名无关，不 enrich 防误导
- **runner errors 契约 4/4**：`{importedCount, failedCount, errors}` 全出口统一(GitHub/LinuxDo/Bookmark/RSS)——配置守卫与 catch 不再吞错，`bindImportNow` 对 errors 非空红显首条；租约竞争/页面隐藏等跳过语义保持原样(瞬态竞争不误报为故障)
- **LinuxDo 用户名 API 第 5 探测**：新增 `getCurrentLinuxDoUsernameAsync`——同步 4 探测(URL/meta/头像/Discourse 全局)全空时走 cookie 认证 `/session/current.json`(Discourse 标准端点，DOM 无关，15s AbortController)，修复论坛前端升级/CDN 匿名缓存页导致的轮询连续失败
- **OAuth 授权单窗口**：`startAuthorization` 移除双 `window.open`，消除部分环境双授权弹窗(nonoopener 规范语义误判)，T31/T32 回归锁
- **刷新目标可见性交叉校验**：手动刷新工作区列表时就地校验已配置目标是否在本次可见列表(`canonicalNotionId` 两态归一比较)，不可见目标不再延迟到导出 404 才暴露；4 个刷新表面接入
- **UpdateChecker 审计**：语义充分(手动 toast 全覆盖 + 自动失败持久化渲染「上次检查失败」)，无缺陷
- 测试：+15 回归用例(404 指引/401 分支/run 契约/导入器契约/API 探测/目标校验)；vitest 1615/1615 全绿

## [3.14.24] - 2026-09-13

### fix (收藏列表 404 与 0 数据库提示同口径指引)

**背景**：用户报「加载收藏列表不能正常工作」时同时看到已存目标 404 与「✅ 获取到 0 个数据库」成功提示——两条正交路径的输出叠加：加载收藏不调 Notion，404 来自点对点 `/databases/{id}` 调用；而 0 数据库成功提示未告知用户根因（目标数据库未共享给 OAuth 集成）。

- **新增 `MSG.WORKSPACE_NO_DATABASES_HINT`**（`src/config/index.js`）：单一来源的集成共享行动指引文案
- **4 处渲染点接入**：`src/ui/events.js`（工作区目标刷新 + AI 面板）、`src/ui/generic-ui.js`、`src/ui/notion-site-ui.js`——0 数据库时就地附加指引，与 404 notFoundHint 同口径
- **4 个新测试用例**（`tests/notion-oauth.test.js`）：锁定 0 数据库场景的指引输出

## [3.14.23] - 2026-09-12

### fix (出口面判据单一来源收束 + 变异锁清零)

**方法**：在 wave29 九格复审（三模型 × 三出口面）基础上，把修复区间与全文件的**变异幸存者**当作"未验证行为面"逐条收敛：可观测者补契约测试杀死，不可观测者以差分语料证明等效后退役。

- **标签取值单一来源** `DomSpec.tagOf`：`obsidian.js` 表格行/单元格过滤、`DOMToNotion.js` 行采集、单元格采集、容器子节点分派共 5 处各自内联 `child.nodeType === Node.ELEMENT_NODE && child.tagName`——两个条件任一缺漏即把文本节点当元素处理（或反向静默丢行）。收束为单一原语（非元素 / 无 `tagName` / 无节点统一得 `""`）
- **单元格标签集单一来源** `DomSpec.TABLE_CELL_TAGS`：两出口各自的 `["td", "th"]` 字面量（含 `includes` 与 `has` 两种写法）收束为一个 `Set`
- **死初始化清理**：`obsidian.js` 的 `let needBreak` / `let needSeparator` 以 `undefined` 初始化，首项由块边界判据置位（原 `false` 初值不可观测）；续行缩进由 `i === 0 || !/^ {2}/.test(line)` 三元反义改为 `i > 0 && /^ {2}/.test(line)` 正向判据（同一映射，可读性与变异可锁性更好）

### test

- 新增 `tests/mutation-gap-lock.test.js`（62 例）：`DomSpec` 判据原语（类名容器 / 附件 / 媒体地址回退 / 文本回退）、`obsidian` 传输层（三入口错误串精确形态、路径与 URL 校验分支、`ok` 值）、`obsidian` Markdown 出口（`<pre>` 内 `<code>`、链接媒体字面化、`buildPostCallout`）、`DOMToNotion` 媒体分派与列表/表格/灯箱边界、段落归一化与透明下钻
- `tests/dom-exit-surface.test.js` 追加 2 例（恰 2000 字符合并边界、无 `section` 表直属行）→ **170 例**；全量 **1594 例 / 82 文件** + legacy 三件套全绿（`npm test`）
- 变异锁运行器默认契约测试集纳入 `tests/mutation-gap-lock.test.js`（此前新补的杀死用例未被运行器计入，`SURVIVED` 数虚高）
- 新增等效性校验器 `scripts/verify-mutation-equivalence.js`（`npm run verify:mutation:equivalence <mutation-log>`）：对日志中每条 `SURVIVED` 切口在固定语料（约 370 项可观测输出）上做**原始 vs 变异**差分——逐字节一致才判定为等效变异并允许退役，否则以非零退出并列出可观测切口
- 变异深跑（`src/api/{DomSpec,obsidian,DOMToNotion}.js`，stride 1）：KILLED 337 / SURVIVED 16 / INVALID 0（353 切口，用时 935s）；幸存 16 条全部经等效性校验器判定 EQUIVALENT（exit 0）；改动区间 5 切口 → KILLED 4 / 等效 1（`obsidian.js:176` 续行缩进映射，i=0 分支不可达）
- 交付链：`node build.js` + `verify:build`（root ≡ dist）+ `verify:equivalence` + `verify:delivery` 全绿

## [3.14.22] - 2026-09-12

### fix (双出口内容保真：wave29 三模型九格共识复审确认的 16 项缺陷)

**方法**：三模型（deepseek-v4-flash / GLM-5.3-flash / qwen3.8-flash）× 三出口面分片（Markdown 转义链 / Notion 遍历与富文本 / 表格与容器）共 9 格独立复审，每格独立读源并给出可构造输入；35 条原始 FINDING 去重后由只读探针（与契约测试同款 DOM/DOMParser 桩）逐条实证：确认 **16 项**、驳回误报 1 项（`mdLiteral` 行首判据“漏孤立 \r”—— JS `m` 标志的 `^` 本就匹配 `\r` 之后位置，探针实测转义已生效）。

- **元信息容器 `.meta`**（本轮最高共识，7 格）：跳过判据原内联在 Notion 出口，Markdown 出口把源页 CSS 隐藏的图片文件名/尺寸当正文导出——判据收束到 `DomSpec.isMetaNode`（两出口 + 内联路径同口径）
- **表格行采集**（`DomSpec.collectTableRows`）：Notion 侧原按源序只取**首个** `thead`（第二个 `thead` 的行静默丢失）且 `tfoot` 按源序，Markdown 侧按浏览器序——两出口行序/行数不一致；统一为浏览器渲染序 `thead → tbody → tfoot`（含全部段）
- **富文本上下文内的 `<hr>`**：引用/列表项/单元格/标题内的分隔线在 Notion 侧零产出（Markdown 侧有 `---`）——以 `DomSpec.HR_TEXT` 补可见标记，两出口一致
- **`<a>` / 附件名回退**：原取裸 `textContent`，链接内非渲染元素（`<a href><script>…</script></a>`）的 JS 源码成为可见链接文本与附件标题——改走 `DomSpec.textWithBreaks` 剪枝
- **嵌套未匹配容器的块级边界**：`<div>a<div>b</div>c</div>` 的内层容器出栈后未落缓冲，与后续文本并成同一段（`"a" | "bc"`）——容器进出均落缓冲（Markdown 侧同为 `a`/`b`/`c` 三段）
- **透明下钻的 code 片段空白**：`<div><code>  x  </code></div>` 被边界裁剪吞掉首尾空格（`<p>` 路径与 Markdown 出口均保留）——code 注解片段豁免边界裁剪
- **Markdown 出口**：
  - `<a>` 内 video/audio/iframe 时整段标签被**二次转义**（`2*3*4` → 可见 `2\*3\*4`）且合法的嵌套图片被字面化——改为媒体分支自身字面化（`_literalLink`），文本节点只转义一次
  - 空 `<code>` 注入字面反引号（两个空 `<code>` 之间的内容还会被吞成代码跨度、中间斜体丢失）；行内 code 首尾空格被 CommonMark §6.3 各剥一个——空内容零产出 + 首尾空格补位
  - 内联强调跨块级子节点（`<strong>a<hr>b</strong>`）定界符跨空行失配、字面 `**` 泄漏——按行包裹（结构行不包裹）
  - 空块级子节点丢块边界致词融合（`<div>Hello<div></div>World</div>` → `HelloWorld`）
  - `<pre>` 内容自身的行首换行被吞（Notion 侧保留）；`<pre>` 内媒体整体丢弃（Notion 侧经 `_cookCode` 补发兄弟块保留）
  - `<aside class="quote">` 无内层 `blockquote` 时引用语义丢失
  - 表格单元格注入块级结构符（`<ul>` → `- a`、嵌套表 → 字面 `| inner | | --- |`）——单元格改按单行上下文投影块级子节点

### test

- 出口面契约测试新增 **18 例**（逐项锁定上述 16 项），`tests/dom-exit-surface.test.js` 168 例；全量 **1530 例 / 81 文件** + legacy 三件套全绿
- 出口面清单（`SURFACE_INVENTORY`）登记 3 条新判据（`isMetaNode` / `collectTableRows` / `HR_TEXT`）并纳入「单一判据」自检
- 新增仓库内可复现变异锁运行器 `scripts/verify-mutation.js`（`npm run verify:mutation`）：单一切口、语法不合法记 `INVALID` 不计入 `SURVIVED`、逐条打印 `file:line:col op => KILLED|SURVIVED`；本轮改动区间 65 切口 → KILLED 57 / 其余 8 条为行为不可观测的等效变异（逐条退役理由见 `docs/architecture/content-fidelity.md`「等效变异退役清单」）
- 交付链：`node build.js` + `verify:build`（root ≡ dist）+ `verify:equivalence` + `verify:delivery` 全绿

## [Unreleased]

## [3.14.21] - 2026-09-12

### fix (双出口内容保真：14 轮三模型共识审计与修复)

**背景**：同一篇帖子经「Notion 出口」与「Markdown(Obsidian) 出口」导出时，可见内容必须一致。源文里的字面字符（`*` `_` `~` `` ` `` `[` `]` `<` `&` `|`、行首 `#`/`>`/`-`/`数字.`）此前会被 CommonMark/GFM 渲染器当作**结构**解析（强调、标题、引用、列表、分隔线、表格、实体引用），用户的字面内容被静默改写或丢失。本次以「每个视角三模型共同完成」的共识审计方式连续查找并修复至零发现。

- **转义链闭环**（`Utils.mdText` / `mdLiteral` / `mdLabel` / `mdUrl` / `mdLink`）：
  - 字符集补全：反引号（行内 code）、`&`（实体引用 `&amp;` / `&#x3C;b&#x3E;` 被解码）、`|`（GFM 表格分隔）
  - 行首结构符：`>` `#` `=`、`-{2,}` 整行、`-`/`+`/`*` 后跟空白或串尾、`数字.`/`数字)`；行尾判据补 `$`（位于字符串末尾的单 `-` 行仍构成 setext 下划线）；**连字符混合间距分隔线**（`-- --`、`-- -`、`--\t--` 等合计 ≥3 个 `-` 夹杂空白的合法 thematic break 此前整体漏配）
  - `mdUrl` 百分号编码 + 反斜杠转义（避免带括号的 Wikipedia 条目 404）
- **媒体容器分派**（`DOMToNotion`）：`lightbox-wrapper` / `image-wrapper` 与 `.md-table` 容器改为**按文档序逐子节点分派**——原实现把整容器交给 `_cookLightbox`，容器内 `<a class="lightbox">` 包裹的图片被整体跳过（正文丢图，与 Markdown 出口不对称）；容器内直系 emoji 图与「地址被拒 + 有 alt」图改走文本载体判定，不再把「前 🎉 后」拆成三个块
- **段落归一化**：跨片段边界空白按 HTML 空白折叠规则收敛（`<div>a <strong>b </strong> c</div>` 不再渲染出双空格，同时保留 `<br>` 产生的空行）；折叠产生的空片段不再下发（避免 Notion 400）
- **跳过表**：`object` / `embed` / `canvas` 纳入 `DomSpec.SKIP_TAGS`（此前其内容以文档对象副本进入正文）
- **Markdown 出口**：表格单元格竖线转义改为幂等 lookbehind（与行内 code 跨度口径一致）、列表项行边界与续行缩进、caption 与表头间空行、`<ol start>` / `<li value>` 支持 0/负值

### test

- 出口面契约测试：**1512 例 / 81 文件**全绿；新增 `tests/dom-exit-surface.test.js` 锁定「三个出口面共用同一判据（`DomSpec`）」与逐轮修复形态
- 变异测试：**286 条**锁定（KILLED 286 / SURVIVED 0），覆盖转义链、容器分派、归一化、截断与跳过路径
- 交付链：`node build.js` + `verify:build`（root ≡ dist）+ `verify:equivalence` + `verify:delivery` 全绿

### docs

- 新增《双出口内容保真》文档页：出口面清单、转义链规范锚点表、媒体容器分派口径与**已知边界**（记录不修项及理由）

## [3.14.20] - 2026-09-10

### fix (debug goal-mode 第2轮: Agent Loop 100% 必炸运行时缺陷)

- **Agent Loop 全路径修复**（实测抓到）：`agent-executor.js` 将 deps.js 的 getter 函数 `getState: ChatState`/`getService: AIService` 误当对象直接 `.method()` 调用（5 处 `updateLastMessage` + 2 处 `requestChat/requestAgentChat`）——自 v3.10.0（8db1dec AI 域拆分）起，任何非帮助/问候类消息（意图解析→executeIntent/Agent Loop 全路径）100% 报「❌ 处理失败: ChatState2.updateLastMessage is not a function」。修复：统一补 getter 调用 `ChatState()`/`AIService()`，对齐文件内既有 `AI()` 惯例

### test

- 回归守卫 +2：agent-executor 源码禁裸 getter 调用（ChatState/AIService 直接 `.method` 即报）+ deps getter 返回真对象断言（860 全绿）

## [3.14.19] - 2026-09-10

### fix (debug: 浮层可见性诞生缺陷 + 错误文案可诊断化)

- **确认对话框可见性修复**（debug 实测定案）：`.ldb-confirm-overlay` 自 v2.5.0 引入起从未有 CSS 定义，对话框裸 block 流式追加到 body 末尾，linux.do 等无限流长页面下落在视口外（实测页面底部横条 0,1101 2545×114）——清空对话/关闭面板/删除模板等所有确认类操作对用户表现为「按键失效」且无任何控制台报错；v3.14.7 将清空对话从原生 confirm 迁移至此后症状暴露。修复：BASE CSS 补全屏 fixed 遮罩 + 居中卡片 + 全套子元素样式（z-index 2147483641 高于面板），使用现有 --ldb-ui-* token 支持亮暗主题
- **撤销 toast 同型缺陷修复**：UndoManager 的 `.ldb-undo-toast` 同样无布局样式（仅 token 声明）——删除后撤销提示同样掉到页面底部不可见，用户删错内容无法撤销；补右下角 fixed 定位 + `.visible` 淡入淡出（对齐 hideToast 300ms）+ 进度条纯 CSS 5s 倒计时动画（对齐 CONFIG.API.UNDO_TIMEOUT）
- **AI 请求/上传下载错误文案可诊断化**：GM_xmlhttpRequest onerror 参数为对象，ai/index.js 三 provider 与 notion-upload.js 上传/下载共 5 处裸 `${error}` 串化成「网络请求失败： [object Object]」吞掉真实原因；新增 `Utils.formatRequestError`（对象字段提取 → 字符串原样 → JSON 兼底），用户可自见真实网络错误

### test

- 回归守卫 +3：formatRequestError 行为断言 / BASE CSS 遮罩存在且 z-index 可覆盖面板 / onerror 禁止裸串化（858 全绿）

## [3.14.18] - 2026-09-09

### fix (odyssey 三轮审计修复: debug 双 bug + codebase review 三项 + UI 后端契约对账)

- **跨 tab 导出互斥补全**（debug CC-04）：手动导出路径补跨 tab 租约——此前仅自动同步有租约，手动导出在多 tab 场景可并发写同一 Notion 库；与既有 4 租约入口同构
- **AI 面板接线恢复 + 404 行动指引**（debug）：修复 AI 面板控件接线断裂；404 错误分类补充「未共享页面」场景指引（页面未分享给集成时给出明确下一步）
- **GitHub 导出租约早获取泄漏**（review F3/high）：`exportGitHubSelectedToNotion` 租约获取移至全部可抛前置校验之后——配置错误时不再泄漏 60s 租约阻塞后续重试
- **上传 promise 永挂**（review F1/medium）：`uploadFileContent` FileReader.onload 内 throw 改 reject（事件回调 throw 被吞 → await 永挂）；与 `sendFilePart` 对齐
- **multipart 文件名注入面**（review F2/low）：上传 multipart Content-Disposition 文件名剥离引号/CRLF
- **通用导出链接 url 白名单**（uibackend U1/low）：`GenericExporter` 链接属性补 http(s) 公网校验（与 BookmarkExporter hy3 / RSS XN-03 对称）；契约测试 +5
- **UI 后端契约四面全对账零错配**（uibackend）：80 控件 0 死选项 / 108 存储键 0 孤键 / 26 select 值域 0 错配 / 6 buildProperties×schema 全对齐——附写入路径五形态枚举法与出口面统一枚举法两条方法沉淀
- 测试 +11（回归租约/上传/文件名/url 白名单）；版本 bump 3.14.18

## [3.14.17] - 2026-09-08

### feat (错误处理可行动化 + 失败路径可见性 — 三模型共识 P0-1~4)

- **错误分类 + 可行动文案**：新增 `src/errors/ErrorModel.js`（纯函数 `classifyError`/`annotateError`/`summarize`）——所有 Notion API 错误统一分类（认证/权限/限流/超时/服务端/资源/未知），导出报告失败区顶部附「💡 建议」下一步动作；测试断言错误分类键不锁文案（+22 用例）
- **429 重试可视化**：限流重试耗尽后错误携带 `retryCount`，文案提示「已自动重试 N 次仍被限流，请调大请求间隔」
- **401/403 →「重新授权」一键直达**：认证中止横幅新增「🔄 重新授权」按钮（OAuth 已配置时显示），点击直接打开 Notion 授权页，无需翻设置
- **Database ID 前置识别（warn-only）**：验证配置时若粘贴 notion.so 链接自动识别并提示 32 位数据库 ID，避免拿链接原文请求等 15s 超时才暴露
- **guard.denied 聚合可见**：浏览器书签 / RSS 自动同步中权限不足的跳过项独立计数（不再混入 failed），批次结束状态与通知显示「N 项因权限不足跳过（可在设置中提升权限级别）」，审计仍逐条保留
- 版本 bump 3.14.17

## [3.14.16] - 2026-09-08

### feat (认证方式显式选择 + 导出状态依据)

- **认证方式单选**：Notion 配置新增「使用 API Key（Internal）」/「使用公开 OAuth」；选择立即 `setAuthMode`，状态行显示「当前启用：…」；非活动分区弱化但仍可预填。API Key 与 OAuth 都可填写，**只有所选模式**会被导出 / `getAccessToken` 使用
- **修复脚枪**：`setManualApiKey` 保存非空 Key 不再静默翻 `manual`（单选为唯一真相源）；一键授权成功仍自动切到 OAuth
- **导出状态依据**：设置「本地账本」（默认）|「Notion 工作区」；Notion 模式只读查工作区快照链接（无快照则全部待导出并提示刷新）；提供「按 Notion 重算导出状态」（不改本地账本）
- 主面板 / Notion 站内面板 / 通用剪藏面板同步认证方式控件；版本 bump 3.14.16

## [3.14.15] - 2026-09-08

### fix (Notion OAuth 安全收窄, 三模型共识 A+B+C)

- 回调页移除冗余 postMessage(payload,'*') 通道(脚本走 document-start 快照捕获, 无 message 监听方, 减少授权码暴露面)
- validateOAuthRedirectUri 宽松白名单: 共享回调 / *.notion.so / localhost 直通, 自定义 https 回调放行并按 CUSTOM 提醒(不误伤)
- 扩展 contentScriptMatches 收窄为 https://smith-106.github.io/LD-Notion/*(与 userscript @match 路径级对齐)


## [3.14.14] - 2026-09-08

### fix (Notion OAuth Redirect URI → 共享 GitHub Pages 回调)

**根因**：Notion「New connection」表单拒绝登记 `https://www.notion.so/`（“Enter a valid redirect URI”）。旧默认依赖在 Notion 页面拦截 `?code=`，已不可用。

**修复**：
- 默认 `CONFIG.DEFAULTS.notionOauthRedirectUri` → `https://smith-106.github.io/LD-Notion/oauth-callback`（VitePress `base: /LD-Notion/` + `cleanUrls: true`，无尾斜杠；`matchesRedirectUri` 仍容忍尾斜杠）
- 新增文档站着陆页 `docs/oauth-callback.md`（中文成功/失败 UI、延迟清理 query、可选 `postMessage`）
- userscript `@match` 与扩展 content script 覆盖 `smith-106.github.io`，以便回调页运行
- 面板提示 / README / TUTORIAL / docs 同步：全体用户共用 Pages 回调，无需自建网站；个人 Client ID/Secret 模型不变
- 版本 bump 3.14.14

## [3.14.13] - 2026-09-07

### fix (更新路径 token invalid · 401 风暴消除 · 三模型 9 视角复核共识)

**根因**：更新/自动导入路径（Bookmark/RSS）`buildSettings` 在 run 开头构建 `settings.apiKey` 快照并整轮复用——OAuth 续签后后续项仍直发失效 token，逐项 401 + 续签风暴；`processInBatches` 用 allSettled 吞掉 rejected；`setupDatabaseProperties`（GET /databases，token 失效最常见首触点）错误包装丢弃认证标记。

**修复**：
- **逐项重读 token**：`processBookmark`/`_syncSingleRssItem` 每项开工前经 `NotionOAuth.getAccessToken("")` 重读（对齐导出路径 v3.14.7 模式）；归档阶段 `processDeleted` 同款
- **isAuthTerminal fail-fast**：终态错误抛原错误（透传 authCode）→ allSettled rejected 检查中止整批 → 外层 catch 按 authCode 分支场景文案；仅信 `error.isAuthTerminal === true` 标记，不误杀瞬态（冷却期/非 JSON 网关/5xx 均无标记）
- **账本先行落盘（H1）**：fail-fast 前 `flushExported`——中止轮已建页的导出事实（不可再生账本）仅存内存，页面重载后丢失 → 手动导出去重失效 → 重复建页
- **setup 首触点透传（M3）**：`setupDatabaseProperties` catch 返回 `isAuthTerminal`/`authCode`，两 importer 包装错误同款透传
- **clearConnection 无条件清残留（P1-4）**：manual 模式下 OAuth 残留 access_token 也清（断开授权后定时更新不再直发残留 token 401）；清除按钮/toast 文案明示「清除全部本地凭据(含手动 API Key)」
- **版本 bump 3.14.13**（UpdateChecker 依赖 `CONFIG.SCRIPT_VERSION` 比对）
- 回归：`tests/update-token-failfast.test.js` +8（fail-fast 请求数/负向 400 不中止/flush 落盘断言/watermark 重试保留/setup 透传/clearConnection 双模式）

## [3.14.12] - 2026-09-07

### fix (token invalid 误判 · 粘贴污染 · 空 token 预检)

**修复**：
- 空 token 预检：`NotionAPI.request` 发请求前检查，空则抛 `EMPTY_TOKEN`（非终态）不发注定失败的请求
- 401 细分：仅官方认证 code（`unauthorized`/`invalid_bearer_token`）判终态，代理/网关 401 非终态；终态错误透传 authCode（`export/index.js`、`github-obsidian-service.js`）
- key 清洗：`getAccessToken`/`setManualApiKey` 剥不可见字符+换行制表符；`validateManualApiKey` 格式软校验（`secret_`/`ntn_` 前缀，不匹配仅警告不阻断）
- UI 中止横幅按 authCode 分支文案，去误导性「无法自动续签」；docs/faq + guide/notion 补 token 前缀说明
- 回归：`tests/auth-failfast.test.js` +3（空 token 预检/代理 401 非终态/官方 401 终态+authCode）、`tests/notion-oauth.test.js` +1

## [3.14.11] - 2026-09-07

### fix (对账 DedupStore batch 槽残留 → 自动去重/「待导出」复发)

**根因**：`reconcileExportedFromWorkspace` 在 strict 模式总会 `beginBatch("linuxdo")`，但仅在 `linuxdoDirty`（有新回填）时 `endBatch`。刷新工作区零命中（账本已对齐的常见路径）留下打开的 batch 槽；此后手动/自动导出的 `markTopicExported` → `DedupStore.markSeen` 只写内存，页面重载后导出事实丢失 → UI 再显示「待导出」、自动去重跳过失效。

**修复**：
- 只要开过 linuxdo batch，finally 无条件 `endBatch`，并清空 `Storage._exportedTopicsCache`
- `LinuxDoAdapter.getDedupKey` 改为裸 `topicId`，与 `Storage.isTopicExported` / 导出账本键空间对齐（消除 SyncCoordinator 过滤层双轨）；`normalize` 同时接受 `raw.id`
- 回归：`tests/reconcile-export.test.js` R-REC-03

### fix (dedup skip keys / dual ledger / batch clear)

Confirmed NEW bugs beyond PR #17 (reconcile beginBatch leak):

1. **GitHubAutoImporter** missed `isExported` / `isGistExported` filter (manual `GitHubExporter` had it). After UI「重置增量基线」, auto-sync re-created Notion pages for already-exported repos/gists.
2. **RSS `allow_duplicates`** (按 Feed + ID 保留重复) ignored by SyncCoordinator: `getDedupKey` was always `rss:{id}`, so same GUID across feeds was mis-deduped. Added `buildDedupStoreKey` + adapter alignment. Also mark DedupStore on **unchanged** (dateless items otherwise re-entered `newItems` every run).
3. **BookmarkExporter.clearExportedRecords** only cleared `BOOKMARK_EXPORTED`; left `DedupStore("bookmark")` orphans → clear UI lied about「可再导出」for SyncCoordinator path.
4. **DedupStore.clearSeen** inside an open batch was undone by `endBatch` rebase (merge with on-disk fresh revived wiped keys). `wiped` flag skips revive.

### fix (userscript dedup batch unmark 复活 + Discourse slug 对账)

**Confirmed beyond #17/#18** (不重复 reconcile zero-hit endBatch / clearSeen wiped / GitHubAutoImporter isExported / RSS allow_duplicates):

1. **DedupStore batch `unmarkSeen` 被 endBatch rebase 复活** —— 旧逻辑把 `cache.set` 全量并入 fresh；batch 内删除的键仍在盘上 → 「重新导出」后刷新仍显示已导出。修复：`dirtyKeys` 仅写本批 mark + `deleted` 墓碑在 flush 时从 fresh 删除（兼容 #18 `wiped`）。
2. **工作区对账 Discourse slug 链接不命中** —— Notion「链接」常为 `/t/slug/id`，本地索引 `/t/{id}`；`normalizeWorkspaceInsightUrl` 对 `linux.do` 归一到裸 topic id。
3. **GitHubAutoImporter 导出 flush 无 finally** —— 与 `GitHubExporter` CC-10 对齐，异常路径也落盘已导出账本。
4. **fix-p1 rebase 用例 GM 键假绿** —— `ldb_dedup_*` 从未被生产使用；改为 `DedupStore.keyFor`。

### fix (userscript · OAuth 续签快照遮蔽 + 知乎/通用 clipper 去重)

- **OAuth `resolveRequestToken`**：`NotionAPI.request` / 文件分片上传在可自动续签时始终读 Storage 最新 access token，禁止调用方 `settings.apiKey` 快照遮蔽续签结果（AutoImporter / GitHubAutoImporter 批量中项 401→二次续签→`invalid_grant` 整批中止）。手动 Token 模式仍尊重传入覆盖。LinuxDo/GitHub AutoImporter `buildSettings` 对齐 `getAccessToken`，每项开工前重读 token。
- **知乎/通用 clipper mark-after-success**：`GenericExporter.markClipperExported` 与 Adapter `getDedupKey` 同构写入 DedupStore；`GenericUI.doExport` / Obsidian 导出成功后落账；已导出再次导出经 ConfirmationDialog 确认，避免连点重复建页。
- 回归：`tests/oauth-request-token.test.js`、`tests/clipper-dedup-mark.test.js`

### fix (userscript hunt round 5 — beyond #17–#20)

- **ConfirmationDialog `countdown:0`**: OK stayed disabled ~1s because enable only ran inside `setInterval` (first tick after 1000ms). Zero countdown now finishes immediately.
- **Clipper URL alternate keys**: ZhihuAdapter / GenericAdapter `getDedupKey` + `normalize`, and `GenericExporter.enrichMeta` URL, now use `Utils.normalizeDedupUrl` (strip hash + tracking query) so the same Zhihu answer / page shares one DedupStore key.
- **UpdateChecker fallback**: replace ancient stub `3.4.5` with `CONFIG.SCRIPT_VERSION` (aligned to package / userscript @version) when `GM_info.script.version` is absent.

## [3.14.10] - 2026-09-07

### fix (userscript 一键授权 OAuth 回调竞态)

**根因（userscript 专属）**：`@run-at document-idle` + ~1.5MB 包体解析，晚于 Notion SPA 的 `history.replaceState` 清掉 `?code&state`，`handleRedirectCallback` 读不到授权码 → 一键授权看似无法完成。发起页亦未监听授权完成态 GM 键，回调成功后仍停在「等待回调」。

**修复**：
- userscript 改 `@run-at document-start`；`main.js` 启动即 `NotionOAuth.captureCallbackSnapshot()`
- `handleRedirectCallback` 优先消费快照（即使 live URL 已被 SPA 清参）
- `installCrossPageWatchers` 增补 API Key / auth mode / refresh / meta / pending / notice，发起页即时刷新
- `matchesRedirectUri` 与诊断函数对齐：非根路径尾斜杠不敏感
- 回归：legacy T29/T30 + vitest `oauth-callback-snapshot.test.js`


## [3.14.9] - 2026-09-07

### fix (gist + dangling-refs CI + ConfirmationDialog)

- treat `gist.github.com` as GitHub in SiteDetector; add userscript `@match` + extension content-script match
- harden `tests/scan-dangling-refs.js` (export/DI/lazy `require().X`); wire into `verify:baseline` (exit 1 on new dangling refs)
- fix ConfirmationDialog import miss in `src/ai/agent-executor.js`


## [3.14.8] - 2026-09-07

### fix delivery leftover

- verify STRICT + win32 + negative restore
- ConfirmationDialog queue/close; generic save warning; GitHub Notion pause/cancel
- docs: userscript no longer matches arbitrary pages; list @match; extension still generic


## [3.14.7] - 2026-09-06

### 修复（31 条 UI 审计发现全量修复 + 导出几分钟后 token invalid 全部失败根因修复）

**根因（三模型共识确认）**：导出进行几分钟后全部报「Notion API 错误: API token is invalid.」由四因素叠加——`isAuthTerminalError` 消息子串匹配把瞬态续签失败误判为终态致 fail-fast 中止整批；导出循环固定 `settings.apiKey` 快照遮蔽 OAuth 续签后的新 token（每项 401 + 续签风暴）；终态降级只清 refresh_token 残留过期 access token（下次导出首项即报错）；站设置空输入保存误清 token 并翻 manual 模式。

**修复**：
- **token invalid 根因（P0）**：`isAuthTerminalError` 只信 `error.isAuthTerminal === true` 标记（export/index.js + BookmarkExporter + github-obsidian-service 三处）；导出循环每项开工前 `getAccessToken("")` 重解析最新 token（settings.liveApiKey 透传）；终态降级清残留 NOTION_API_KEY；站设置仅显式编辑时清 token；`setManualApiKey` 空值不翻 manual（保 OAuth 续签）；`_persistProvidedSensitiveEntries` 改 REDACT_IN_LOGS 明文落盘；新增 2 回归测试（突变验证旧实现 2 failed→修复全绿）
- **High（P1）**：导出按钮 disabled 提前到首个 await 前 + 校验失败恢复 + GitHub 导出 SyncLock 重入守卫；Obsidian writeNote/writeImage 登记 OPERATION_LEVELS level=1，4 裸调点统一经 OperationGuard；工作区洞察 prompt JSON 序列化改 `isolateContent` 隔离
- **Medium（P2）**：ConfirmationDialog 重入闸门 + 统一 cleanup + ARIA（role/aria-modal/焦点）；DesignSystem.applyTheme 公开 + 三面板创建后重应用；GitHubAutoImporter finally 补 emit；showStatus/showProgress 判空 + 清残留定时器；中心摘要刷新链状态；权限变更后刷新导出目标摘要；GitHub 自动导入未配置回滚；oplog 防抖；loadConfig 恢复手动 DB 输入框可见性
- **Low（P3）**：option 值转义×3；原生 confirm 改 ConfirmationDialog×2；删除 events.js 重复折叠绑定死代码（恢复 source 两区折叠持久化）；硬编码 rgba 换令牌（design-system 新增 danger/success/warning alpha 变体×8）；PanelResize.resetSize 注册表分发；savedTab 白名单防选择器注入；renderInstallLink 转义 + rel=noopener；时间线 label 转义；加载后经 readiness 判定导出按钮；聊天容器 aria-live；mini 按钮 aria-label；.ldb-highlight 样式补定义；Obsidian 指引文案与实机 UI 对齐；renderVisualSummary 微任务合并防抖动；AI_TEMPLATES 容量上限 50
- **验证**：vitest 38 文件 755 用例 + legacy 三件套全绿；verify:baseline/build/delivery EXIT=0（295 PASS）

**升级说明**：涉及认证续签与凭证落盘语义变化，安装后请重新授权 Notion（OAuth 一键授权或填入 API Key）。

[3.14.7]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.14.7

## [3.14.6] - 2026-09-06

### 修复（三模型共识审计 51 条发现全量修复 · 安全/并发/存储/同步）

**根因**：上一审计 Session（maestro-20260906-trimodel-consensus-audit-20260905-201412）发现 51 条问题（2C/8H/17M/24L），涵盖 OAuth 跨页状态失效、批量导出认证失败不中止、凭证落盘未脱敏、AI 输入隔离不完整、Gemini 多轮 role 契约违例、通配 DNS SSRF、存储回写竞态、导出账本 TTL 静默遗忘、同步 payload 超限整包拒绝等。

**修复**：
- **安全（S/XN 类 16 条）**：OAuth 跨 tab 续签租约（修「更新后 Key 失效」根因）；CredentialVault 保险箱退役后凭证 GM 明文 + 审计全链路脱敏，AgentTrace 落盘前 finalResponse/userInput/preview/errors 脱敏（接线测试补防回归）；AI 输入隔离逐字符 `<`/`>` 转义防 `</user_input>` 标签逃逸；Gemini contents[].role 仅 user/model（assistant→model 映射防 400）；通配 DNS 后缀 5 类静态拒绝 + 非规范 IP 字面量（整数/0x/0b/八进制/前导零）纵深防御，前导零判定收窄至末段纯数字形态防合法域名误拒
- **并发（CC 类 7 条）**：批量导出/自动导入遇认证终态 fail-fast（6 处循环，剩余项 skipped 可续传，账本先落盘）；DedupStore beginBatch 幂等 + endBatch 单次 flush rebase（消除 O(N²) 与双 tab 竞争）；SyncState 定时器句柄/挂起布尔拆分
- **存储（DC 类 8 条）**：导出事实账本容量上限淘汰（10000 条最旧淘汰，禁时间 TTL——v3.14.3 根因修正）；去重 URL 键源 90 天 TTL；markSeen 时间合并；sha256 代理项 UTF-8 编码对齐 TextEncoder（高位孤立项 U+FFFD）；sync 模块编译期剪枝（`false ? require("./sync") : null` 源字面量路线）
- **同步（DC 类 6 条）**：单源行 payload ≤2000 字符硬限（超限按 ts 降序截断）；id 键源只投递 ts ≥ now-90d 新鲜条目；RSS 聚合状态按当前键集剪枝；SyncEngine 权限不足审计语义统一（denied/cancelled 区分）
- **修复验证**：fix-p0/p1/p2 契约测试 55 用例（含 Run#7 review 闭环新增 4 条：persist 脱敏接线、Gemini role 映射、XN-02 前导零回归）；全量 vitest 38 文件 754 用例 + legacy 三件套全绿；verify:delivery 13 维度全链 EXIT=0

**升级说明**：涉及持久化存储键与 OAuth 状态语义变化，安装后请重新授权 Notion（OAuth 一键授权或填入 API Key），并点击「刷新工作区」对齐本地账本；此前被 90 天窗口遗忘的导出记录不再发生（容量上限淘汰）。

[3.14.6]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.14.6

## [3.14.5] - 2026-09-06

### 修复（批量导出遇失效 Token 逐项全量失败 · 认证终态 fail-fast）

**根因**：批量导出循环对每一项独立 try/catch,Notion 401（API token is invalid 且无法自动续签）作为普通错误逐项记录——系统性认证失败时批次不中止,464 个收藏逐个发出注定失败的请求,全部报「Notion API 错误: API token is invalid.」,既污染失败报告又浪费时间与请求配额,且报告无法区分「需要重新授权」与「个别项目失败」。

**修复**：
- **认证终态标记**：`NotionAPI.request` 对 401 终态（token 无效且不可续签、OAuth 续签失败如 invalid_grant/invalid_client、官方 unauthorized code）抛出带 `isAuthTerminal` 标记的错误；400 校验错误与 429 限流重试语义不变
- **批量循环 fail-fast**：LinuxDo 批量导出（`Exporter.exportBookmarks`）、自动导入（`AutoImporter`）、浏览器书签导出（`BookmarkExporter.exportBookmarks`）、GitHub→Notion 导出、LinuxDo→Obsidian 导出、GitHub→Obsidian 导出共 6 处循环遇认证终态立即中止批次：已失败项保留在 failed,剩余项进 skipped（可续传）,已成功项的导出账本先落盘不丢失
- **报告与状态引导**：导出报告顶部显示「⛔ 已中止导出：Notion 认证失败」横幅与修复指引（检查 API Key / 重新 OAuth 授权后再次导出即可续传剩余项）;Obsidian 导出中止提示检查 API 地址与 Key;自动导入状态与同步状态记录 lastOutcome=aborted
- **测试**：新增 `tests/auth-failfast.test.js` 6 用例（401 终态标记/OAuth 续签失败标记/400 不误伤/429 重试不变/批量中止时 notion 请求次数=1 而非 N/锁释放）

**升级说明**：遇到此报告后请在主面板检查 Notion API Key（或重新一键授权）,再点击导出——已成功项不会重复导出,仅续传剩余项。

[3.14.5]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.14.5

## [3.14.4] - 2026-09-05

### 修复（v3.14.3 三模型共识审查发现：对账 LinuxDo 死代码 + 同步投影过期拒绝 + 写回 O(N²)）

**根因**：v3.14.3 的对账回填对 LinuxDo 项实际无效——Discourse 原始 bookmark 对象无 `url` 字段（仅含带 slug 的 `bookmarkable_url`），旧实现读 `bookmark.url` 恒为空 → LinuxDo 对账永不命中，主报修场景（471 项待导出）未真正修复；另有两项审查发现：多端同步采用约 90 天后必然整包拒绝（本地账本永久保留后，validateRemote 的 90 天 ts 校验对任一过期条目即拒整包）；对账/导出循环内逐条写账本违反写侧 O(N²) 禁令。

**修复**：
- **对账 LinuxDo 死代码**：LinuxDo 项改按 `topic_id` 构造规范 URL（`https://linux.do/t/{topicId}`，与导出写入“链接”属性同法）参与匹配；数据源改 `getCombinedVisualBookmarks()` 覆盖 LinuxDo+GitHub 两源（旧版只查当前激活源）；回填后刷新列表徽标
- **同步投影过期裁剪**（多端同步）：本地导出账本永久保留不变，同步投影只投递新鲜条目（ts ≥ now-90d），消除 validateRemote 整包拒绝回归；单源行 payload 超 2000 字符（Notion rich_text 上限）时按时间降序保留最新条目并记审计事件
- **写回 O(N²) 消除**：对账回填与 GitHub→Obsidian 导出循环内仅 mutate 内存缓存，循环末单次 flush（LinuxDo 经 DedupStore beginBatch/endBatch，GitHub 经 flushExported/flushGistsExported）
- **GitHub「重新导出」入口**：已导出的 GitHub 仓库/Gist 项现可一键移除导出记录重新入列（修复对账误标后无恢复路径，此前只能清空全部账本）
- **治理文本同步**：AGENTS.md 与 coding-conventions 规范条目更新为「导出账本容量上限 / 去重账本时间 TTL」分类正模式（原 90 天 TTL 正模式正是本次根因的规范源头）

**升级说明**：安装后重新点击「刷新工作区」即可对账（需先在对应页签加载过收藏列表；LinuxDo 项需 Notion 页面存在“链接”属性且在扫描页数范围内）。

## [3.14.3] - 2026-09-05

### Fix (API Key invalid after update / vault retired / commit 049bf46)

No v3.14.2 GitHub tag existed; this is the first tagged release containing the vault retirement (SENSITIVE_KEYS cleared, GM plaintext). See historical 3.14.2 excerpt below.


### 修复（导出账本 90 天 TTL 误删 · “已导出内容反复显示待导出”根因）

**根因**：导出账本（LinuxDo 帖文 / GitHub 仓库与 Gist / 浏览器书签）在每次写回时按 90 天时间 TTL 全局淘汰，超过 90 天的已导出记录被静默遗忘；判定“是否已导出”只查本地账本、从不与 Notion 工作区页面核对 → 已导出的内容被 UI 重新判为“待导出”，列表反复显示（用户报告：Notion 已存在 837 页，本地仍显示 471 项待导出）。此外 Obsidian 导出路径（LinuxDo 帖文 / GitHub 仓库）成功写入后从不记录账本，导出的内容下次仍显示“待导出”。

**修复**：
- 导出账本淘汰策略由「90 天时间 TTL」改为「容量上限淘汰」：仅当单账本超过 10000 条时淘汰最旧条目，导出事实不再因时间流逝丢失；URL 键源去重账本（bookmark/rss/zhihu/generic）保留时间 TTL 防无界增长（DedupStore / GitHubAPI / BookmarkExporter 三处同构）
- Obsidian 导出成功即写入已导出账本（LinuxDo 帖文 `markTopicExported`；GitHub 仓库/Gist `markExportedAndFlush`/`markGistExportedAndFlush`），与 Notion 导出路径对称
- 工作区扫描后自动对账回填：Notion 页面“链接”属性与本地已加载项 URL 归一化精确匹配，命中即回写已导出账本（仅 strict 去重模式回填 LinuxDo，allow_duplicates 语义不被对账破坏）；扫描完成状态栏提示识别数量

**升级说明**：安装后重新点击「刷新工作区」即可把 Notion 中已存在的内容与本地账本对齐（需本地收藏列表已加载；LinuxDo 链接属性匹配依赖 v3.14.4 对账修复）。此前被 90 天窗口遗忘的导出记录，符合条件者（Notion 页面带“链接”属性且在扫描范围内）经对账恢复识别。

[3.14.4]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.14.4
[3.14.3]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.14.3
[3.14.1]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.14.1

## [3.14.2] - 2026-09-05 (untagged orphan; see 3.14.3 for vault fix 049bf46)

### 修复（每次更新后 API Key 失效 · 保险箱会话锁定根因）

**根因**：凭证保险箱解锁态（`_unlocked`/`_sessionCache`）为模块内存态，每次页面加载即重置为锁定；Tampermonkey 更新脚本强制重载页面 → 保险箱重新锁定 → AI/GitHub/Obsidian 敏感键在锁定态下读取返回空 → 功能报“未配置 API Key”，看似凭证失效。数据并未丢失（密文仍在 GM 存储），但必须手动重新解锁才能恢复。

**修复（同 v3.12.0 OAuth 三键先例，R1 同根）**：
- 清空 `SENSITIVE_KEYS`（AI_API_KEY / AI_BASE_URL / GITHUB_TOKEN / OBS_API_KEY / OBS_API_URL 全部移出保险箱），改走 GM 明文存储
- 页面加载（含脚本更新重载）后敏感键立即可读，不再要求解锁保险箱
- 审计日志仍由 `REDACT_IN_LOGS`（8 键超集）统一脱敏，不含真实凭证
- 移除 3 处面板“解锁/锁定保险箱” UI 区块与 `attachControls` 绑定，提示文案改为“凭证保存在浏览器本地（GM 存储），脚本更新后无需重新输入”
- `NotionOAuth.getStatus` 不再出现“解锁保险箱后可使用已保存配置”分支

**升级说明**：此前已存入加密保险箱的 AI/GitHub/Obsidian 凭证无法自动解密回读（密文需口令），升级后请在各面板重新输入一次即可；此后更新脚本不再失效。

## [3.14.1] - 2026-09-05

### 修复（安全审计 8 项 · 一键授权 · 跨设备多端同步）

本版包含 3 个提交：跨设备多端同步（e2fa34c）、一键授权「客户端 ID 缺失或不完整」根因修复（54800ae）、全盘安全审计收尾（a0115a4）。

**跨设备多端同步（feat e2fa34c）**
- 新增多端同步 9 模块：跨设备状态合并、四类去重修复（GitHub 仓库 / 书签 / 帖文 / AI 会话）、同步水位统一管理
- 多端同步为可选能力,默认关闭（feature flag 控制）,不影响现有单机工作流

**一键授权（fix 54800ae）**
- 修复一键授权「客户端 ID 缺失或不完整」根因：`normalizeCandidates` 双形状兼容（数组 / 单对象），消除授权流程初始化竞态

**安全审计（fix a0115a4 · 8 项）**
- 循环依赖消除：提取共享依赖（`src/utils/sha256.js` 新增），security 层不再反向依赖 ui 层顶层导出
- 安全随机值统一 `crypto.getRandomValues`（boundary/token/eventId/文件名），消除 `Math.random()` 隐患
- SHA-256 单向哈希指纹（`apiKeyHash` 等缓存指纹），替代明文 key 子串
- fetch 超时 + 退避重试规范化（AbortController + clearTimeout 防泄漏）
- 存储键 TTL/容量上限补充（去重集合 90 天自动淘汰）
- JSON 映射缓存消除 O(N²)（顶层缓存引用 + 单次序列化）
- OperationGuard 权限缺口修复、审计日志脱敏强化

## [3.14.0] - 2026-09-04

### 修复（UI 可控制能力审计 30 项 · 三模型共识 F-UI-01~45 + 同步链状态修复）

本轮对 UI 全部可控制能力做三模型共识审计（deepseek-v4-flash / GLM-5.3-flash / hy3,共 45 项发现 F-UI-01~45），闭环 30 项，含 4 项 P0 功能瘫痪级缺陷；修复后经 browse 实机验证 12 项 PASS。其余 15 项（ARIA/键盘可达/Undo 多槽等 UX 债）列入后续版本。

**P0（4 项,功能瘫痪级）**
- **F-UI-01** ConfirmationDialog 不支持 onConfirm/confirmText →「重新导出」「删除模板」确认后静默失效 → 补齐回调与按钮文案支持
- **F-UI-02** 定时轮询只推进增量水位不写 Notion,Linux.do/GitHub 新增项被永久跳过 → SyncScheduler 按源调 AutoImporter.run()
- **F-UI-03** 自动同步间隔配置失效（UI 写 `*_AUTO_IMPORT_INTERVAL`,调度器读 `SYNC_INTERVAL_*`）→ start 显式传间隔
- **F-UI-22** 视图页「保存到 Notion」按钮无 loading/重入保护,重复点击创建重复页面 → 禁用态 + 保存中提示

**P1（18 项）**
- F-UI-04 AgentTrace 调用链 UI 入口 / F-UI-05 各来源独立「立即导入」按钮 / F-UI-06 孤儿 ChatUI 折叠绑定清理
- F-UI-07 权限指示 + 审计开关入口 / F-UI-08 Obsidian 配置 + 测试连接入口 / F-UI-09 关闭确认对话框
- F-UI-10 假启用回写修正 / F-UI-11 主题三态 auto 入口 / F-UI-12 6 折叠区 + 日志面板展开持久化
- F-UI-13 refresh 走 UICommandService 边界 / F-UI-14 已选计数剔除已导出项 / F-UI-15 空状态 CTA 按来源区分
- F-UI-16 测试连接文案统一 / F-UI-17 诊断信息增强 / F-UI-18 面板尺寸/浮钮位置重置入口
- F-UI-19 cacheRefs 孤儿引用清理 / F-UI-20 deleteBlock 死能力登记 / F-UI-21 BOOKMARK_IMPORT_FOLDERS 死存储键删除

**P2（8 项）**
- F-UI-23 主导出按钮禁用提前 / F-UI-31 同步链状态持久化回显 / F-UI-32 收藏 Tab 空状态引导
- F-UI-33 AI 忙时提示 / F-UI-35 导出目标/授权/权限可见指示 / F-UI-36 书签跳转入口
- F-UI-38 notion-site 配置统一保存 / F-UI-45 反馈双写

**安全与鉴权（随本批提交）**
- 一键授权 `normalizeCandidates` 双形状兼容、OperationGuard 权限缺口修复、新增 `target-discovery`/`coordination` 模块

**收尾修复（随本版发布）**
- SyncState facade 补 `getSourceState`/`updateSourceState`/`forceFlush` 委托,修复同步链状态回显 `renderSyncChainStatus` TypeError（F-UI-31 依赖）及同类委托完整性缺口;新增 facade 契约测试（tests/sync-state-facade.test.js）
- 关闭面板确认文案改为「关闭后可通过刷新页面重新打开」（原文案承诺的悬浮按钮在 destroy 后不存在）

### 验证

- `npm test`:29 个测试文件 593 用例 + legacy 三件套 252 用例全部通过
- `npm run verify:delivery`:13 维全链检查 EXIT=0
- browse 实机验证:12 项 PASS（含 P0 四项、同步链状态回显、反馈双写等）

[3.14.0]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.14.0

## [3.13.0] - 2026-09-04

### 修复（F-01~F-05 五连修复 · 稳定性与数据管理闭环）

本轮集中修复 5 类用户可见问题：空状态导入按钮失效、筛选设置丢失、AI 批分类崩溃、增量同步基线不可重置、本地去重/导出记录无法管理。三模型共识审计（deepseek-v4 / GLM-5.2 / hy3）发现并交叉验证，修复后经 browse 实机验证全部通过。

**F-01 空状态导入按钮死控件**
- 空书签列表「导入浏览器书签」按钮调用 `ChatUI.sendMessage("import-bookmarks-from-browser")`，但 `sendMessage` 忽略入参 → 点击无任何反应。→ 改为先向聊天输入框注入指令文本再发送，并新增「正在导入」状态提示；AI 面板未就绪时给出明确错误提示

**F-02 筛选/参数控件即时持久化**
- 12 个筛选与参数控件（仅主楼/仅楼主、楼层范围起止、图片模式、请求间隔、导出并发、图片筛选、用户/包含/排除关键词、最小长度）此前仅在点击导出时才写入存储，调整后未导出即丢失。→ 全部控件新增 `change` 事件即时持久化，改动即生效

**F-03 AIClassifier 跨闭包裸引用崩溃 + 批分类暂停/取消**
- `batch.js`/`content.js`/`write-tools.js` 三处 handler 层裸引用 `AIClassifier`（esbuild 闭包外自由变量恒为 `ReferenceError`）→ 批量分类/内容提取必然崩溃。→ 新增 `deps.getClassifier()` lazy 获取统一修复
- 批分类循环新增 `isPaused`/`isCancelled` 标志位支持；主面板与 Notion 站点面板新增常驻「⏸️ 暂停分类 / ✕ 取消分类」按钮，取消时保留已完成部分并给出汇总

**F-04 SyncState 基线重置**
- 增量同步基线（watermark）此前无任何 UI 入口可重置，误同步/数据回退后无法恢复全量扫描。→ 新增 `SyncState.resetSourceState(sourceType)`（清空 watermark/lastOutcome，下次同步退化为全量）；工作区洞察每个来源卡片新增「重置基线」按钮，GitHub 按子类型逐个重置

**F-05 数据管理区**
- 去重/已导出记录此前只能靠控制台 `GM_setValue` 清理。→ 设置面板新增「数据管理」区：实时统计 Linux.do 去重、GitHub 已导出（仓库+Gist）、书签已导出记录数，三个按钮经确认后一键清除（清存储键 + 失效内存缓存），清除后对应来源可再次导出

### 验证

- `npm test`：26 个测试文件、557 个用例全部通过（vitest + legacy 三件套）
- `node build.js`：单文件产物构建成功，产物版本标记 v3.13.0
- browse 实机验证：F-01~F-05 六项 PASS（空态导入、筛选持久化、分类控制按钮、重置基线、数据管理区、Notion 配置链路）

## [3.12.0] - 2026-08-25

### 修复（Notion OAuth 自动授权失效 · 三模型共识根因闭环）

Notion OAuth 一键授权此前在回调页与自动续签场景必然失败：OAuth 三键（Client Secret / Refresh Token / Access Token）被锁入「每次页面加载即重新锁定」的凭证保险箱，而 OAuth 授权回调与续签天然发生在全新页面，锁定态下读空 → 用 code 换 token 必败。三模型共识诊断（R1/R2'/R3）后调整凭证存储模型。

**根因与修复**:
- **R1 跨页回调必败**：保险箱会话态（`_unlocked` / `_sessionCache`）为模块内存态，每次页面加载即重置为锁定；回调页读 `Client Secret` / `refresh_token` 恒为空 → `exchangeToken` 抛「缺少 Client Secret」。→ OAuth 三键移出 `CredentialVault.SENSITIVE_KEYS`（8 → 5 键），改走 GM 明文存储，跨页可读
- **R2' 迁移陷阱**：旧 `migrateLegacy` 会把明文 OAuth 键吞入保险箱并删除明文副本，连兜底也被清掉。→ 脱敏后明文保留，不再二次迁移
- **R3 新用户写门槛**：未初始化保险箱时 `CredentialVault.set()` 抛错，新用户连 Client Secret 都无法保存。→ 脱离后走 `Storage.set`，未初始化保险箱也能完成配置

**安全与审计**:
- 新增 `REDACT_IN_LOGS` 超集（原敏感键 + OAuth 三键，共 8 键）；`OperationLog.redactSensitiveFields` 从 `SENSITIVE_KEYS` 切换为 `REDACT_IN_LOGS`——OAuth 密钥虽改明文存储，审计日志仍一律 `***REDACTED***` 脱敏

**健壮性**:
- `handleRedirectCallback` 新增 pendingState 10 分钟 TTL：陈旧 code/state 残留不再重放干扰后续授权，超时自动清理 URL 参数

**升级说明**：此前已迁入保险箱的 OAuth 凭据无法自动回读（vault 不再含 OAuth 键），升级后如遇 OAuth 字段为空，重新输入一次 Client Secret 并重新授权即可。

### 验证

- `npm test`：557/557 用例全绿（vitest + legacy 三件套），新增回归覆盖：保险箱锁定态下回调交换成功（R1）、未初始化保险箱可保存 Client Secret（R3）、legacy 迁移保留 OAuth 明文（R2'）、pending TTL 过期清理、`REDACT_IN_LOGS` 超集断言
- `node build.js`：单文件产物同步（含 `REDACT_IN_LOGS` 与 TTL 逻辑）

## [3.11.0] - 2026-08-24

### 新增（Odyssey UI 六维审计修复 · 三模型复审闭环）

本轮完成桌面/平板/移动、键盘、触屏、动效六维审计，闭环 18 项问题（含三模型共识复审 F1–F8）。

**运行时缺陷修复（High）**:
- LinuxDo 页面移除 GenericUI 重复初始化，「双浮动图标」消失
- 「重新导出」按钮内联 onclick 三重失效 → 改事件委托，并恢复破坏性覆盖前的确认弹窗
- 最小化恢复误用 `display:block` 破坏面板 flex 布局 → 修正为 `flex`
- 空书签 CTA 引用未导入的 `ChatUI` 致 ReferenceError → 补齐导入
- gclip 面板新增 max-height 视口钳制，内容不再溢出屏幕

**交互与触屏**:
- 拖拽全面迁移 pointer events + setPointerCapture + touch-action（面板/浮钮/缩放手柄触屏可用），消除 document.onmousemove 相互覆盖
- Esc 关闭统一走 togglePanel；主面板 Esc 最小化带输入法组合/输入控件/确认弹窗三重守卫
- gclip 关闭过渡竞态以取消闭包兑底；reduced-motion 下同步隐藏
- 面板 resize 重写：恢复视口钳制、分轴 ARIA slider；浮钮位置恢复钘制

**响应式与可访问性**:
- 新增 480px 抽屉式面板与 768px 平板断点；媒体查询源顺序级联修正
- 38 处 label↔input 显式关联；aria-expanded 初始态、progressbar 数值属性、tablist 方向标注、typing-dots reduced-motion 适配
- 浮钮统一 52px、主题按钮 30px 对齐头部按钮

**清理与一致性**:
- 删除死代码（dark-alpha 非法位置声明/.minimized）；硬编码色令牌化；重复 class 合并；非法负 var() 修正；零值条形渲染 0 宽

### 验证

- `npm test`：556 vitest + legacy 三件套全部通过
- `npm run build`：单文件产物 1374.6 KB（较 v3.10.0 +0.66%，低于 5% 审查阈值）
- Odyssey Review 三模型独立复审：Security/Performance 维度零发现

[3.13.0]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.13.0
[3.12.0]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.12.0
[3.11.0]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.11.0
[3.10.0]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.10.0

## [3.10.0] - 2026-08-02

### 新增（全量 UI/UX 改进循环）

本轮通过完整的 UX 改进管线（scan → diagnose → implement → test）扫描 12 个 UI 文件，识别 27 个交互/体验问题并修复 26 个。

**运行时缺陷修复（Critical）**:
- 修复 `notion-site-ui.js` 中 `BookmarkBridge` 未导入导致的 `ReferenceError`（面板初始化崩溃）
- 修复 `design-system.js` 中 4 个 CSS 变量自引用（`--x: var(--x)`）→ 禁用按钮不变灰、warning/danger 按钮背景透明
- 修复 `events.js` 中乱码错误提示（UTF-8/GBK 编码损坏）

**交互与状态**:
- 浮动按钮拖拽新增 4px 距离阈值，消除微抖动吞没点击（「按钮无响应」假象）
- GitHub 类型复选框取消全选后自动回同步「stars」，消除 UI 与实际存储状态失同步
- 浏览器书签导入移除误导性 loading 按钮态，改用状态栏提示

**错误健壮性**:
- 统一同步改为每源独立 try/catch + 聚合报告，单源失败不再中断其余源
- 导出时图片下载失败计入汇总（不再静默吞掉）
- 修正通用面板错误引导文案指向正确位置

**可访问性（7 项）**:
- 状态容器新增 `aria-live="polite"` + `aria-atomic`（Notion/通用/工作区面板）
- 设置折叠区改为 `<button>` + `aria-expanded` + Enter/Space 键盘支持
- Tabs 新增 `role="tablist"` + 方向键/Home/End 导航
- 面板 resize 手柄新增键盘调整（ARIA slider）
- Toggle switch 新增 `:focus-visible` 焦点环
- 触控目标优化至 ≥44px

**错误预防与用户控制**:
- 重新导出、删除模板等破坏性操作新增 `ConfirmationDialog` 确认
- 修复 Escape 键被 `stopPropagation` 阻断；通用面板新增 Esc 关闭

**反馈打磨**:
- 保存设置新增 loading 态 + 成功 toast
- 空书签状态新增「导入浏览器书签」CTA
- 已导出复选框禁用时新增原因 tooltip

### 变更

- `AgentTrace`：trace ID 生成从 `Math.random()` 迁移到 `crypto.getRandomValues`（安全随机值规范）
- `GitHubAutoImporter._exportViaGitHubExporter`：返回值从填充空对象数组改为携带 `itemKey`/`title` 的条目数组（返回值标识字段契约）
- `main.js`：移除 `typeof UI !== "undefined"` 跨闭包反模式检查（esbuild 打包后恒 false）

### 验证

- 556/556 vitest 用例 + legacy 三件套全部通过
- 单文件 Userscript 输出保持不变（零部署）
- 无新增跨模块循环依赖；构建产物经 grep 逐项核验修复生效

---

## [3.9.0] - 2026-08-02

### 新增（UI 设计系统增强）

**Design Token 体系扩展**:
- 新增 accent alpha 变体系列（`--ldb-ui-accent-alpha-08` ~ `--ldb-ui-accent-alpha-45`），替代硬编码 rgba 值
- 新增 dark mode accent alpha 变体（`--ldb-ui-accent-dark-alpha-10` ~ `--ldb-ui-accent-dark-alpha-22`）
- 新增 Motion tokens（`--ldb-ui-ease-out/in`、`--ldb-ui-duration-instant/fast/normal/slow/entrance`）
- 新增 Neutral overlay token（`--ldb-ui-neutral-overlay: 148, 163, 184`），统一 slate-400 半透明用法

### 变更

- `styles.js`: 全部 `rgba(148,163,184,α)` 硬编码迁移到 `color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent N%)`
- `styles.js`: 过渡动画统一使用 motion tokens（duration + easing）替代魔法数字
- `--ldb-ui-white` 微调为品牌色调 `rgb(253, 253, 255)`（视觉 1:1 不变）
- 新增 `:focus-visible` 样式（toggle-section 等交互元素），提升键盘可访问性
- 触控目标尺寸优化（generic-ui / notion-site-ui）

### 验证

- Build: 单文件 Userscript 输出不变
- 设计 token 向后兼容（纯 CSS 变量新增，无破坏性变更）

[3.9.0]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.9.0

---

## [3.8.0] - 2026-08-01

### 架构重构（F4/F5）

**巨石文件拆分**:
- `src/ai/Handlers.js`: 2277 LOC → 48 LOC shell + 4 域文件 (query/pageCrud/content/batch)
- `src/ai/AgentTools.js`: 1712 LOC → 21 LOC shell + 3 域文件 (read/write/meta)
- `src/api/index.js`: 1801 LOC → 696 LOC + 4 新模块 (constants/DOMToNotion/obsidian/notion-upload)
- `src/ui/main-ui.js`: -292 行（部分提取到 workspace-insight/github-obsidian-export）

**循环依赖消除**:
- 新增 `src/coordination/event-bus.js`（零依赖事件总线）
- `security/index.js`: 删除 `_resolveUI`，OperationLog/UndoManager 改走事件总线
- `import/bridge`: 5 个文件 Pattern A 通知类调用迁移到事件总线
- `adapter/BookmarkAdapter`: 双 require 统一为 lazy accessor

**新增模块**:
- `src/ai/deps.js`: 中央依赖访问器（消除 ai 内部循环）
- `src/ai/utils/`: 4 个纯函数工具集 (payload-builders/format-helpers/block-helpers/result-helpers)
- `src/import/github-obsidian-service.js`: GitHubAutoImporter 服务调用提取

### 测试
- 新增 41 个基线测试（api-modules.test.js + main-ui-baseline.test.js）
- 总计: 556 tests passed

### 验证
- Build: 1351.9 KB
- verify:delivery: Chrome Extension + Userscript 双形态通过

---

## [3.7.8] - 2026-07-24

### 新增（安全加固 — ISS-20260723-009, CWE-94/918）

**AI 输出 schema 校验层** — AI 返回的属性名/值/URL 直接写入 Notion，prompt injection 可经 AI 输出写入恶意 URL 或异常属性，本次统一校验：

- **新增 `src/ai/schema.js`（AISchema 校验层）**：
  - `validatePageExternalUrl`（转发 UrlValidator，SSRF 防御）
  - `validatePropertyName`（白名单 [中英数字+下划线/连字符/空格] + 截断 ≤64 + 拒 Notion 保留名 title/created_time/last_edited_time/created_by/last_edited_by/url/path/Name）
  - `validatePropertyType`（类型白名单，拒 relation/people/files 等系统关联字段）
  - `validatePropertyValue`（title/rich_text ≤2000、select ≤100、number isFinite+|v|<1e15、date ISO8601、checkbox Boolean）
  - `validateEmoji`（≤32 + 拒控制字符）
  - `sanitizeObjectValue`（对象值白名单，拒 relation/people/created_by/created_time/last_edited_time 等系统字段）
  - `validateExtractToDatabaseSchema`（properties/entries 需 Array，非数组返明确 reason，不再 TypeError 被吞）
  - `parseAIJson`（统一入口：正则提取 + JSON.parse + 按 name 路由校验，消除 7 消费点重复 `jsonMatch+JSON.parse+try-catch` 三段式，为 ai/index.js 拆分 ISS-010 预留接缝）

- **`src/security/UrlValidator.js` 新增 `validatePageExternalUrl`**：http(s) 协议（拒 javascript:/data:/file:）+ `_isPrivateHost` 拒 10.x/172.16-31/192.168/169.254/127/localhost。防 Notion 服务端抓取 external.url 触发云元数据 SSRF（169.254.169.254）

- **`src/ai/index.js` 7 消费点接入**：`_buildPageIconPayload`/`_buildPageCoverPayload`（icon/cover URL + emoji 校验，非法跳过字段）；`_normalizeNotionProperties`（属性名 + 对象值白名单 + number isFinite + rich_text 截断）；`_buildPropertyValuePayload`（按 type 校验值）；`handleExtractToDatabase`（parseAIJson 统一入口 + 属性名/类型校验 + failedCount 回显）；`parseIntent`（intent 白名单 + compound steps 上限 20）；`handleEditContent`（content_updates old_str/new_str 结构校验，非法进 fallbackReason）

### 修复（sibling — S_GENERALIZE 发现，cross-phase loop）

**DOMToNotion SSRF sibling（CWE-918）**：`src/api/index.js` 的 `DOMToNotion` 7 处 external.url 消费点（`_cookLightbox`/`_cookAttachment`/`_cookVideo`/`_cookAudio`/`_cookImage`/`_cookParagraph` 内 img+attachment）把 `full = Utils.absoluteUrl(帖子 HTML 的 src/href)` 直写 Notion `external.url`。帖子作者可写 `<img src="http://169.254.169.254/...">`，导入时 Notion 服务端抓取触发 SSRF/云元数据。来源与 AI 输出不同（帖子 HTML vs AI 输出）但同漏洞模式同触发点。加 `_safeExternalUrl` helper（复用 `validatePageExternalUrl`），7 处全部接入，合法外网 CDN 图片/附件不受影响（`_isPrivateHost` 只拒内网）

### 说明

- 本次为纯安全加固（AI 输出 schema 校验 + DOMToNotion SSRF sibling），无新功能、无运行时行为变化（除安全校验的设计行为对齐：AI 输出 URL/属性非法时跳过该字段不中断流程，导入帖子含内网图时该图静默跳过）
- 严格遵守锁定约束：单文件 Userscript 输出不变、纯客户端架构、向后兼容
- 新增 `tests/ai-schema.test.js` 32 契约用例（SSRF 防御 + 属性名 + 类型 + 值 + emoji + 对象值 + 结构 + parseAIJson）
- ISS-20260723-009 完成；ISS-20260723-010（ai/index.js 7090 行巨石拆分 + LinuxDoAPI 迁回 extract）deferred，parseAIJson 已为其预留接缝
- S_GENERALIZE 首轮 grep `external:{url}` 漏报 `_cookImage`（L412），二轮全量 grep `Utils.absoluteUrl` 补获第 7 处 + `serializeRichText` link（L476，归 safe：写 rich_text.link.url 非 Notion 服务端抓取点）

### 验证

- `npm run verify:baseline`：18 个测试文件、384 个用例全部通过（+32 ai-schema 契约），legacy 全绿，EXIT=0 零回归
- `node build.js`：零警告构建，单文件产物 1290.5 KB（+11.1 KB），关键锚点校验通过

[3.7.8]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.8

## [3.7.7] - 2026-07-23

### 修复（odyssey-improve 全项目 6 维度审计）

**安全**:
- **XSS 渲染未转义 (CWE-79)**：4 处 innerHTML 拼接补 escapeHtml — main-ui/notion-site-ui 的 AI 模型 option value+文本、events 模板 icon、security 确认对话框 hint itemName（同块 placeholder 已转义，hint 行遗漏）
- **删页绕 OperationGuard (CWE-862/639)**：BookmarkAutoImporter 自动同步归档已删除书签时直连 `NotionAPI.deletePage` 绕过 Guard（deletePage level 2）。改为 `OperationGuard.canExecute` 权限闸门，权限不足跳过归档并记 `guard.denied` 审计，不裸调

**可靠**:
- **节流失效**：BookmarkAutoImporter `processInBatches` 延迟条件引用外层页面对象 `index`（非遍历 `itemIndex`），`对象<数字→NaN→恒 false` 致 REQUEST_DELAY 永不生效，高书签量打 Notion API 触发 429。改名 `pageIndex` + 用 `itemIndex`
- **并发取任务**：`import/index.js` worker `nextIndex++` 改 `remaining.shift()`，对齐 export 层显式任务队列（并发安全锁定约束跟进）
- **RSS 单 feed 阻断**：RSSAutoImporter 新增 `fetchFeedWithRetry`（2 次指数退避重试），`loadCurrentItems` 单 feed 失败 catch continue，不再因单 feed 抖动阻断整次 RSS 同步
- **GitHub 分页数据丢失**：`_fetchPaginated` onerror/ontimeout 时若已拉到部分页则 partial resolve 保留已拉数据（否则整次 reject 丢弃前 N 页，下次从旧 watermark 重拉全部放大流量）

**性能**:
- **escapeHtml 热路径**：改纯字符串替换（`& < > "` 转义，保持 `!text` falsy 语义与 `textContent+innerHTML` 一致），消除每次调用创建一次性 DOM 节点；60 处批量渲染调用放大 GC

**可维护**:
- **死导入清理**：ui 层 5 文件（style-manager/index/styles/design-system/panel-resize）整段复制未用的 extract/export/import 导入块清理（~45 行死导入，ISS-008 同类遗留）
- **isHttpUrl 语义分歧**：BookmarkAdapter fallback 正则 `/^https?:/.test` 对齐主实现 `/^https?:\/\//i`（缺 `//` 与 `i` 标志）
- **ISS-007 注入路径测试**：adapter-contract 补 lazy bridge accessor 注入主路径测试（此前契约测试只 import adapter 对象不 import 注册器，注入主路径零覆盖，仅 fallback 被测）

### 说明

- 本次为纯质量加固（odyssey-improve 6 维度审计 high+medium 修复），无新功能、无运行时行为变化（除安全/可靠修复的设计行为对齐），严格遵守锁定约束：单文件 Userscript 输出不变、纯客户端架构、向后兼容
- `notion-oauth.test.js` BookmarkAutoImporter.run 测试设 `PERMISSION_LEVEL=2`（归档=deletePage level 2 新安全语义），新增权限不足跳过归档回归测试（CWE-862/639）
- deferred 2 issue：ISS-20260723-009（AI 输出 schema 校验层 CWE-94）、ISS-20260723-010（ai/index.js 7090 行巨石拆分 + LinuxDoAPI 迁回 extract）
- reliability agent 报 `markExported` 丢失更新经核实为误判（JS 单线程同步读改写无 await 间隔即无竞态），已记 safe 并持久化判据 spec S-20260723-iebd

### 验证

- `npm run verify:baseline`：17 个测试文件、352 个用例全部通过（+2 ISS-007 注入 + CWE-862 回归），legacy 全绿，logic 40/0
- `node build.js`：零警告构建，单文件产物 1279.4 KB（-2.3 KB），关键锚点校验通过

[3.7.7]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.7

## [3.7.6] - 2026-07-18

### 重构

- **UICommandService 分层迁移**：将 UI 命令分发协调器从 `src/extract/index.js` 迁至独立 `src/coordination/UICommandService.js`，extract 层回归数据抽取职责，仅导出 `ZhihuAPI`/`GenericExtractor`/`WorkspaceService`。消除 extract 层承担 UI 命令分发（`select_ai_target`/`refresh_workspace_targets`/`fetch_ai_models`/`save_command_boundary_settings` 等）的分层违规，及 extract → import/export/ai 的多向耦合（ISS-20260718-008）
- **adapter 结构性循环消除**：`BookmarkAdapter`/`RSSAdapter` 不再顶部 `require("../bridge")`，改由 `src/adapter/index.js` 注册时注入 `_bridgeAccessor` lazy accessor，运行时解析 bridge 模块。消除 `adapter/index → BookmarkAdapter → bridge → BookmarkAutoImporter → SyncCoordinator → adapter/index` 加载期循环（ISS-20260718-007）

### 说明

- 本次为模块边界整理（纯 refactor），无运行时行为变化，严格遵守锁定约束：单文件 Userscript 输出不变、纯客户端架构、向后兼容
- 源码层 extract 不再导出 UICommandService（验证通过）；产物层 esbuild 为 coordination 生成独立 `require_UICommandService` 工厂
- `tests/legacy-harness.js` 的 `FACTORY_NAMES` 列表补充 `require_UICommandService`，使 legacy 测试经 harness 仍能取到 UICommandService
- adapter 契约测试未注入 `_bridgeAccessor` 时走 fallback 顶层 require，保持向后兼容

### 验证

- `npm run verify:baseline`：17 个测试文件、350 个用例全部通过，legacy 全绿，logic 40/0
- `node build.js`：零警告构建，单文件产物，关键锚点校验通过

[3.7.6]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.6

## [3.7.5] - 2026-06-24

### 新增

- **UI 设计 Token 体系完善**：`src/ui/design-system.js` 新增 28 个 CSS 变量 token，覆盖 spacing（3xs~3xl）、font-size（xs~2xl）、z-index（panel/panel-top/overlay/float）、radius（2xs/md/pill）、white、bright（warning/success/danger）、disabled（opacity/cursor）系列，建立完整的主题无关 token 层级
- **就地状态文本语义类**：新增 `.ldb-status-text` 及修饰符（`--danger/--success/--warning/--accent/--muted`），替代内联 `color` 样式，用于测试按钮旁等持久状态显示
- **可访问性补全**：12 处图标按钮（主题切换、最小化、关闭、刷新、浮动按钮）补全 `aria-label`；2 处状态容器（`#ldb-status-container`、`#ldb-obs-test-status`）补全 `aria-live="polite"`

### 变更

- **CSS 硬编码消除**：4 个 UI 文件（styles/main-ui/generic-ui/notion-site-ui）共 325 处硬编码值收敛为 `var(--ldb-ui-*)` 引用（hex 颜色 9、border-radius 30、spacing 201、font-size 74、z-index 6、rgba focus-ring 5），视觉数值 1:1 保留
- **disabled 样式 token 化**：`design-system.js` 中 5 处 `opacity: 0.65` 与 5 处 `cursor: not-allowed` 字面量替换为 `var(--ldb-ui-disabled-opacity)` / `var(--ldb-ui-disabled-cursor)`
- **错误展示统一**：10 处 `innerHTML` 内联 `color` 状态文本（events.js 的 `obsTestStatus`、main-ui.js 与 notion-site-ui.js 的 `bmStatus`）收敛为 `.ldb-status-text` 语义类，保留就地持久显示语义
- `package.json`、`build.js` 与根目录 `.user.js` 的 `@version` 同步递增到 `3.7.5`

### 验证

- `npm test`：17 个测试文件、349 个用例全部通过
- `node build.js`：零警告构建，单文件产物 1263.2 KB
- 收敛 grep：hex/border-radius/font-size/opacity/innerHTML+color/DEFAULTS-snake_case 均为 0

### 说明

- 本次为 UI/UX 一致性优化（非改版），严格遵守路线图锁定约束：单文件 Userscript 输出不变、纯客户端架构、向后兼容
- TASK-004（数据契约对齐）与 TASK-005（状态管理）经核验现有代码已实质满足，未引入 `normalizeValue` 与 `state-manager.js`，避免过度工程

[3.7.5]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.5

## [3.7.4] - 2026-06-24

### 修复

- **循环依赖消除**：将 `UrlValidator` 从 `src/security/index.js` 提取到独立模块 `src/security/UrlValidator.js`，消除 `src/api/index.js` ↔ `src/security/index.js` circular dependency，测试输出中相关警告消失
- **XSS 防护**：`src/export/index.js` 的 `post.cooked` 文本提取改用 `DOMParser` 解析后读取 `textContent`，避免直接 `innerHTML` 赋值不可信 HTML
- **Extension SSRF 加固**：background service worker 的 URL 白名单校验增加协议检查，非本地地址必须使用 `https:` 协议和默认 443 端口
- **弱随机数消除**：`src/api/index.js` 的 multipart boundary 和 `src/ui/events.js` 的 Obsidian 图片文件名均改用 `crypto.getRandomValues` 生成
- **并发安全**：`Exporter.exportBookmarks` 的 worker 调度改用显式任务队列 `remaining.shift()`，替代共享 `nextIndex++`
- **变量作用域修复**：`src/ui/main-ui.js` 补充声明 `const provider = AIService.PROVIDERS[aiService]`，避免使用未声明变量
- **空 catch 块补日志**：`src/bridge/BookmarkExporter.js` 和 `src/ai/index.js` 中的空 catch 块统一添加 `console.warn` 日志，保留原有回退行为

### 变更

- `package.json`、`build.js` 与根目录 `.user.js` 的 `@version` 同步递增到 `3.7.4`

### 验证

- `npm test`：17 个测试文件、349 个用例全部通过
- `node build.js`：零警告构建

[3.7.4]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.4

## [3.7.3] - 2026-06-22

### 修复

- 并发：`Exporter.exportBookmarks` 和 `AutoImporter.run` 的并发 worker `nextIndex` 改为 `++nextIndex` 原子操作，消除 race condition（COR-001/COR-002）
- 正确性：`BookmarkAutoImporter.processBookmark`/`processDeleted` 参数名 `index` shadow 外层页索引对象，重命名为 `itemIndex`（COR-015/COR-016）
- 正确性：`DedupStore.clearSeen` 在 batch 模式下无条件执行 `GM_deleteValue`，加 `return` 跳过（COR-003）
- 正确性：`DOMToNotion` 表格空行 `Math.max()` 返回 `-Infinity`，加 `Math.max(1, ...)` 下限（COR-018）
- 正确性：`ObsidianAPI` 三个方法缺少 `timeout`/`ontimeout`，请求挂起（COR-019）
- 最佳实践：`UndoManager.hideToast` 未清理旧 `setTimeout`，新 toast 被误删（BP-015）
- 最佳实践：`bridge/index.js` 用 `var` 声明构建标记，改为 `const`（BP-003）
- 最佳实践：`SyncState.buildWatermark` 用 `Array.includes` O(n²) 改为 `Set.has` O(1)（BP-012）

### 安全

- **API key 泄露防护**：新增 `UrlValidator` 工具
  - AI 请求 `baseUrl` 白名单校验（`api.openai.com`/`api.anthropic.com`/`generativelanguage.googleapis.com`）或 HTTPS 非内网域名
  - Obsidian API URL 仅允许本地地址（`127.0.0.1`/`localhost`/`::1`）
  - `_isPrivateHost` 拦截 `10.x`/`172.16-31.x`/`192.168.x`/`169.254.x` 私有网段（SEC-001/SEC-002）
- OAuth state token `Math.random()` 回退改为抛出错误，强制使用 `crypto.getRandomValues`（SEC-005）
- `OperationLog` event ID 从 `Math.random()` 改为 `crypto.getRandomValues`（SEC-015）
- `apiKeyHash` 从直接截取后 8 位改为 djb2 hash，避免部分暴露 API key（SEC-011）

### 重构

- **UI 模块拆分**：`src/ui/index.js`（~9700 行）拆分为 8 个独立模块 + re-export 入口
  - `ui/style-manager.js` / `ui/design-system.js` / `ui/panel-resize.js`
  - `ui/notion-site-ui.js` / `ui/styles.js` / `ui/events.js`
  - `ui/main-ui.js` / `ui/generic-ui.js`
- **超长方法拆分**：
  - `GitHubAutoImporter.run`（287 行 → 50 行）拆为 5 个私有方法（MNT-001）
  - `RSSAutoImporter.run`（195 行 → 60 行）拆为 3 个私有方法（MNT-002）
  - `DOMToNotion.cookedToBlocks`（290 行 → 90 行）拆为 13 个元素处理器（MNT-003）
- **AI 模块分区**：`src/ai/index.js`（~7000 行）添加 7 个分区注释，因深度交叉依赖暂无法物理拆分

### 变更

- `package.json`、`build.js` 与根目录 `.user.js` 的 `@version` 同步递增到 `3.7.3`
- `AIService` 8 处 baseUrl 标准化合并为 `_normalizeBaseUrl`，内置 URL 安全校验

### 验证

- `npm test`：17 个测试文件、349 个用例全部通过
- `node build.js`：零警告构建
- 代码质量审查 85 个 findings，15 个已修复（2 critical, 5 high, 6 medium, 2 low）

[3.7.3]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.3

## [3.7.2] - 2026-06-20

### 修复

- 安全：`showStatus` 两处 `innerHTML` 注入加 `Utils.escapeHtml` 防 XSS
- 安全：Obsidian 测试状态 `innerHTML` 加 `escapeHtml`
- 健壮性：`showProgress` `total=0` 时 percent 归零而非 NaN（除零防护）
- 健壮性：`showStatus` 加 `clearTimeout` 防新消息被旧定时器清除
- 防重入：`exportBtn`/`obsExportBtn` 加 `disabled` 防双击
- DOM 爆炸：失败项截断 20 条 + 错误文本截断 120 字符
- CSS：27 处双 `class=""` 合并为单一 class 属性
- CSS：添加 `.ldb-report-*` 7 个缺失类定义
- 响应式：三面板加 `max-width: calc(100vw - 32px)`
- Token：添加 `--ldb-ui-badge-teal/blue` 替代硬编码色值
- 可访问性：6 个 `toggle-section` 加 `aria-expanded`/`aria-controls`/`role`/`tabindex`/keyboard
- 可访问性：tab 面板加 `role=tablist/tab/tabpanel` + `aria-selected`

### 变更

- `package.json`、`build.js` 与根目录 `.user.js` 的 `@version` 同步递增到 `3.7.2`

### 验证

- `npm test`：17 个测试文件、349 个用例全部通过
- `node build.js`：零警告构建
- 10/10 critical findings 已修复

[3.7.2]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.2

## [3.7.1] - 2026-06-18

### 修复

- 性能：优化工作区可视化模型构建，将 `databases.find` 改为 `databasesMap.get`，合并多次 `records.forEach` 为单次遍历，减少大工作区下的 CPU 开销
- 代码质量：同步更新 `src/ui/index.js` 与根目录 `.user.js` 对应实现

### 变更

- `package.json`、`build.js` 与根目录 `.user.js` 的 `@version` 同步递增到 `3.7.1`

### 验证

- `npm test`：17 个测试文件、349 个用例全部通过
- `npm run verify:delivery`：构建、扩展、等价性、UI 静态验证全部通过
- `node --check LinuxDo-Bookmarks-to-Notion.user.js`：语法检查通过

[3.7.1]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.1

## [3.7.0] - 2026-06-17

### 新增

- 扩展测试覆盖率：新增 263 个用例，覆盖 SyncStateV2、DedupStore、Config、OperationLog、AIService、RSS/Atom 解析、GitHub/书签/通用导出等 17 个模块，总计 349/349 用例通过，收敛判定 PASS，置信度 0.85
- 交付前 13 维度检查：覆盖需求、测试有效性、回归、代码质量、异常处理、安全、性能、兼容性、数据迁移、部署、监控/日志、回滚、文档/交接

### 修复

- 安全：收紧 Userscript 权限域，将 `@match *://*/*` 与 `@connect *` 替换为显式域名与 `@include` 正则白名单，降低横向请求风险
- 架构：完成 P1 架构升级，消除 SyncState V1/V2 双写，引入 V1→V2 facade 迁移与 SyncLock 解决 `export`↔`bridge` 循环依赖
- 性能：修复 PERF-004，`DedupStore` 批量模式改为 `queueMicrotask` 防抖写入，减少 GM_setValue IPC 次数
- 代码质量：拆分 god module，修复 COR-008/COR-012/SEC-006 遗漏项；删除 dead code (`src/ui/SyncSettings.js`)，清理未使用导入与重复对象键

### 变更

- `package.json`、`build.js` 与根目录 `.user.js` 的 `@version` 同步递增到 `3.7.0`
- `package-lock.json` 同步更新 `esbuild@^0.28.1` 与 `vitest@^4.1.8`

### 验证

- `npm test`：17 个测试文件、349 个用例全部通过
- `node build.js`：零警告构建
- `node --check LinuxDo-Bookmarks-to-Notion.user.js`：语法检查通过

[3.7.0]: https://github.com/Smith-106/LD-Notion/releases/tag/v3.7.0

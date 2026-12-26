"use strict";

// 依赖引入
const { CONFIG, MSG } = require("../config");
const { Utils } = require("../utils");
const { Storage } = require("../storage");
const { CredentialVault, NotionOAuth, TargetState } = require("../auth");
const { buildConfiguredTargetWarning } = require("../auth/target-discovery");
const { SiteDetector, HTMLToMarkdown, ObsidianAPI } = require("../api");
const { OperationGuard, ConfirmationDialog } = require("../security");
const { ZhihuAPI, GenericExtractor } = require("../extract");
const { UICommandService } = require("../coordination/UICommandService");
const { LinuxDoAPI, GenericExporter, PageFileExporter } = require("../export");
const { getAISettings } = require("../ai");
const { StyleManager } = require("./style-manager");
const { DesignSystem } = require("./design-system");
const { PanelResize } = require("./panel-resize");
const ErrorModel = require("../errors/ErrorModel");

const GenericUI = {
    panel: null,
    floatBtn: null,
    isExporting: false,

    // 注入样式
    injectStyles: () => {
        DesignSystem.ensureBase();
        StyleManager.injectOnce(DesignSystem.STYLE_IDS.GENERIC, `
            /* LDB_UI_GENERIC */
            .gclip-float-btn {
                position: fixed;
                bottom: 24px;
                right: 24px;
                width: 52px;
                height: 52px;
                border-radius: var(--ldb-ui-radius-pill);
                background: linear-gradient(135deg, var(--ldb-ui-accent) 0%, var(--ldb-ui-accent-2) 100%);
                color: var(--ldb-ui-on-accent);
                border: 1px solid var(--ldb-ui-focus-ring);
                cursor: pointer;
                box-shadow: var(--ldb-ui-shadow-sm);
                z-index: var(--ldb-ui-z-index-float);
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: var(--ldb-ui-font-size-2xl);
                /* Intentional: panel entrance timing per design spec v3.1 */
                transition: transform 0.18s var(--ldb-ui-ease-out), box-shadow 0.18s var(--ldb-ui-ease-out);
                user-select: none;
            }

            .gclip-float-btn:hover {
                transform: translateY(-1px) scale(1.03);
                box-shadow: var(--ldb-ui-shadow);
            }

            .gclip-float-btn.exporting {
                background: linear-gradient(135deg, var(--ldb-ui-warning-bright), var(--ldb-ui-warning));
                border-color: var(--ldb-ui-warning-alpha-35);
                animation: gclip-pulse 1.2s infinite;
            }

            .gclip-float-btn.success {
                background: linear-gradient(135deg, var(--ldb-ui-success-bright), var(--ldb-ui-success));
                border-color: var(--ldb-ui-success-alpha-35);
            }

            .gclip-float-btn.error {
                background: linear-gradient(135deg, var(--ldb-ui-danger-bright), var(--ldb-ui-danger));
                border-color: var(--ldb-ui-danger-alpha-35);
            }

            @keyframes gclip-pulse {
                0%, 100% { opacity: 1; }
                50% { opacity: 0.6; }
            }

            .gclip-panel {
                position: fixed;
                bottom: 84px;
                right: 24px;
                width: 320px;
                max-width: calc(100vw - 32px);
                max-height: calc(100vh - 100px);
                z-index: var(--ldb-ui-z-index-overlay);
                display: none;
                overflow: hidden;
                transform: translateY(12px);
                opacity: 0;
                /* Intentional: panel exit timing per design spec v3.1 */
                transition: transform 0.22s var(--ldb-ui-ease-out), opacity 0.22s var(--ldb-ui-ease-out);
            }

            .gclip-panel.visible {
                display: block;
                transform: translateY(0);
                opacity: 1;
            }

            .gclip-panel-body {
                overflow-y: auto;
                max-height: calc(100vh - 160px);
            }

            .gclip-panel-header {
                background: linear-gradient(135deg, var(--ldb-ui-accent) 0%, var(--ldb-ui-accent-2) 100%);
                color: var(--ldb-ui-on-accent);
            }
            .gclip-panel-header .close-btn {
                border-color: color-mix(in srgb, var(--ldb-ui-on-accent) 22%, transparent);
                background: color-mix(in srgb, var(--ldb-ui-on-accent) 14%, transparent);
                color: var(--ldb-ui-on-accent);
            }
            .gclip-panel-header .close-btn:hover {
                background: color-mix(in srgb, var(--ldb-ui-on-accent) 22%, transparent);
            }

            .gclip-preview {
                border: 1px solid var(--ldb-ui-border);
                border-radius: var(--ldb-ui-radius-md);
                padding: var(--ldb-ui-spacing-lg) var(--ldb-ui-spacing-xl);
                background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 92%);
                margin-bottom: var(--ldb-ui-spacing-xl);
            }

            .gclip-preview .title {
                font-size: var(--ldb-ui-font-size-md);
                font-weight: 700;
                line-height: 1.45;
                color: var(--ldb-ui-text);
                /* 20260914 odyssey-ui 泛化: 同书签标题防溢出（页面标题任意字符） */
                overflow-wrap: anywhere;
            }

            .gclip-preview .meta {
                margin-top: var(--ldb-ui-spacing-xs);
                font-size: var(--ldb-ui-font-size-sm);
                color: var(--ldb-ui-muted);
            }

            .gclip-status {
                margin-top: var(--ldb-ui-spacing-lg);
                padding: var(--ldb-ui-spacing-lg) var(--ldb-ui-spacing-xl);
                border-radius: var(--ldb-ui-radius-md);
                border: 1px solid var(--ldb-ui-border);
                font-size: var(--ldb-ui-font-size-sm);
                display: none;
            }

            .gclip-status.info {
                display: block;
                border-color: var(--ldb-ui-accent-alpha-30);
                background: var(--ldb-ui-accent-alpha-10);
                color: var(--ldb-ui-text);
            }

            .gclip-status.success {
                display: block;
                border-color: var(--ldb-ui-success-alpha-35);
                background: var(--ldb-ui-success-alpha-12);
                color: var(--ldb-ui-text);
            }

            .gclip-status.error {
                display: block;
                border-color: var(--ldb-ui-danger-alpha-35);
                background: var(--ldb-ui-danger-alpha-12b);
                color: var(--ldb-ui-text);
            }

            /* P3(glm, 主 agent 复核): 基础规则 display:none, 仅 info/success/error 有展示规则,
               showStatus(..., "warning") 因此静默不可见——补齐警告样式。 */
            .gclip-status.warning {
                display: block;
                border-color: var(--ldb-ui-warning-alpha-35);
                background: color-mix(in srgb, var(--ldb-ui-warning) 12%, transparent);
                color: var(--ldb-ui-text);
            }

            .gclip-btn-primary {
                /* alias for .gclip-btn */
            }

            .gclip-btn-setup {
                border: 1px solid var(--ldb-ui-border);
                background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 88%);
                color: var(--ldb-ui-text);
                font-weight: 650;
            }
        `);
    },

    // 创建浮动按钮
    createFloatButton: () => {
        const btn = document.createElement("button");
        btn.className = "gclip-float-btn";
        btn.setAttribute("data-ldb-root", "");
        btn.innerHTML = "📎";
        btn.title = "导出到 Notion";
        btn.setAttribute("aria-label", "导出到 Notion");
        btn.addEventListener("click", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            if (GenericUI.isExporting) return;
            GenericUI.togglePanel();
        });
        document.body.appendChild(btn);
        GenericUI.floatBtn = btn;
        // v3.14.7 (REV-05 UI-09): 动态创建后重应用主题偏好
        DesignSystem.applyTheme();
        return btn;
    },

    // 创建设置面板
    createPanel: () => {
        const panel = document.createElement("div");
        panel.className = "gclip-panel";
        panel.setAttribute("data-ldb-root", "");

        const exportState = TargetState.getExportState();
        // v3.14.13 (F-06): 直读 Storage 改统一入口 getAccessToken(清洗不可见字符+换行),
        // 避免粘贴污染值使 isConfigured 误判已配置。
        const apiKey = NotionOAuth.getAccessToken();
        const dbId = exportState.databaseId;
        const parentPageId = exportState.parentPageId;
        const exportType = exportState.targetType;
        const imgMode = Storage.get(CONFIG.STORAGE_KEYS.IMG_MODE, CONFIG.DEFAULTS.imgMode);
        const meta = GenericExtractor.extractMeta();
        // F-UI-08:Obsidian 配置预填
        const obsUrl = Storage.get(CONFIG.STORAGE_KEYS.OBS_API_URL, CONFIG.DEFAULTS.obsApiUrl);
        const obsDir = Storage.get(CONFIG.STORAGE_KEYS.OBS_DIR, CONFIG.DEFAULTS.obsDir);

        // 根据导出类型判断是否已配置完成
        const targetId = exportType === "page" ? parentPageId : dbId;
        const isConfigured = !!(apiKey && targetId);

        panel.innerHTML = `
            <div class="gclip-panel-header">
                <span>📎 导出到 Notion</span>
                <button class="close-btn" id="gclip-close" aria-label="关闭导出面板">✕</button>
            </div>
            <div class="gclip-panel-body">
                <div class="gclip-preview">
                    <div class="title">${Utils.escapeHtml(meta.title)}</div>
                    <div class="meta">
                        ${meta.author ? `作者: ${Utils.escapeHtml(meta.author)}<br>` : ""}
                        ${meta.siteName ? `来源: ${Utils.escapeHtml(meta.siteName)}` : ""}
                        ${meta.publishDate ? ` · ${Utils.escapeHtml(String(meta.publishDate))}` : ""}
                    </div>
                </div>

                <div id="gclip-settings" style="display: ${isConfigured ? 'none' : 'block'};">
                    <div class="gclip-field">
                        <label>认证方式</label>
                        <div style="display:flex;flex-wrap:wrap;gap:var(--ldb-ui-spacing-lg);align-items:center;margin-top:var(--ldb-ui-spacing-xs);" role="radiogroup" aria-label="Notion 认证方式">
                            <label style="display:inline-flex;align-items:center;gap:var(--ldb-ui-spacing-sm);font-size:var(--ldb-ui-font-size-sm);cursor:pointer;">
                                <input type="radio" name="gclip-auth-mode" data-ldb-auth-mode="manual" id="gclip-auth-mode-manual" value="manual">
                                <span>使用 API Key（Internal）</span>
                            </label>
                            <label style="display:inline-flex;align-items:center;gap:var(--ldb-ui-spacing-sm);font-size:var(--ldb-ui-font-size-sm);cursor:pointer;">
                                <input type="radio" name="gclip-auth-mode" data-ldb-auth-mode="oauth" id="gclip-auth-mode-oauth" value="oauth">
                                <span>使用公开 OAuth</span>
                            </label>
                        </div>
                        <div data-ldb-auth-mode-status id="gclip-auth-mode-status" style="font-size:var(--ldb-ui-font-size-xs);color:var(--ldb-ui-muted);margin-top:var(--ldb-ui-spacing-sm);">当前启用：API Key</div>
                        <div style="font-size:var(--ldb-ui-font-size-xs);color:var(--ldb-ui-muted);margin-top:var(--ldb-ui-spacing-xs);">API Key 与 OAuth 凭证都可预先填写，但只有所选模式会被导出使用。</div>
                    </div>
                    <div class="gclip-field" data-ldb-auth-section="manual" id="gclip-auth-section-manual">
                        <label for="gclip-api-key-input">Notion API Key</label>
                        <div style="display:flex;align-items:center;gap:var(--ldb-ui-spacing-md);">
                            <input type="password" id="gclip-api-key-input" class="gclip-input" placeholder="${CredentialVault.getFieldPlaceholder(CONFIG.STORAGE_KEYS.NOTION_API_KEY, 'secret_...')}" value="" style="flex:1;font-size:var(--ldb-ui-font-size-sm);" autocomplete="off" />
                            <button class="gclip-btn" id="gclip-save-api-key" style="padding:var(--ldb-ui-spacing-xs) var(--ldb-ui-spacing-xl);font-size:var(--ldb-ui-font-size-sm);">保存</button>
                        </div>
                    </div>
                    <div class="gclip-field" data-ldb-auth-section="oauth" id="gclip-auth-section-oauth">
                        <label>Notion OAuth（公开集成）</label>
                        <input type="text" id="gclip-oauth-client-id" class="gclip-input" placeholder="Client ID" aria-label="OAuth Client ID">
                        <input type="password" id="gclip-oauth-client-secret" class="gclip-input" placeholder="Client Secret" aria-label="OAuth Client Secret" style="margin-top:var(--ldb-ui-spacing-md);">
                        <input type="text" id="gclip-oauth-redirect-uri" class="gclip-input" placeholder="Redirect URI" aria-label="OAuth Redirect URI" style="margin-top:var(--ldb-ui-spacing-md);">
                        <div style="display:flex;gap:var(--ldb-ui-spacing-md);flex-wrap:wrap;margin-top:var(--ldb-ui-spacing-md);">
                            <button class="gclip-btn gclip-btn-primary" id="gclip-oauth-authorize" style="padding:var(--ldb-ui-spacing-xs) var(--ldb-ui-spacing-xl);font-size:var(--ldb-ui-font-size-sm);">🔐 一键授权</button>
                            <button class="gclip-btn gclip-btn-secondary" id="gclip-oauth-clear" style="padding:var(--ldb-ui-spacing-xs) var(--ldb-ui-spacing-xl);font-size:var(--ldb-ui-font-size-sm);">断开授权</button>
                        </div>
                        <div id="gclip-oauth-status" style="font-size:var(--ldb-ui-font-size-xs);color:var(--ldb-ui-muted);margin-top:var(--ldb-ui-spacing-sm);"></div>
                        <div style="font-size:var(--ldb-ui-font-size-xs);color:var(--ldb-ui-muted);margin-top:var(--ldb-ui-spacing-xs);">公开 OAuth 适合个人自建集成；Redirect URI 推荐共享回调 https://smith-106.github.io/LD-Notion/oauth-callback（与 Notion 后台一致；勿填 https://www.notion.so/），且集成通过 Notion 审核后授权链接才生效。若授权页提示「客户端 ID 缺失或不完整」，请核对 Client ID 为完整 UUID。敏感凭证保存在浏览器本地（GM 存储），脚本更新后无需重新输入。</div>
                    </div>
                    <div class="gclip-field">
                        <label for="gclip-export-type">导出目标类型</label>
                        <select id="gclip-export-type">
                            <option value="database" ${exportType === "database" ? "selected" : ""}>数据库</option>
                            <option value="page" ${exportType === "page" ? "selected" : ""}>页面（子页面）</option>
                        </select>
                    </div>
                    <div class="gclip-field">
                        <label id="gclip-target-label" for="gclip-target-select">${exportType === "page" ? "父页面" : "数据库"}</label>
                        <div style="display:flex;align-items:center;gap:var(--ldb-ui-spacing-md);">
                            <select id="gclip-target-select" class="gclip-input" style="flex:1;">
                                <option value="">未选择</option>
                            </select>
                            <button class="gclip-btn" id="gclip-refresh-workspace" style="padding:var(--ldb-ui-spacing-xs) var(--ldb-ui-spacing-xl);font-size:var(--ldb-ui-font-size-sm);white-space:nowrap;">刷新</button>
                        </div>
                        <div id="gclip-target-tip" style="font-size:var(--ldb-ui-font-size-xs);color:var(--ldb-ui-muted);margin-top:var(--ldb-ui-spacing-xs);">优先从工作区列表选择，失败时可手动输入 ID</div>
                    </div>
                    <div class="gclip-field" id="gclip-manual-target-wrap" style="display:none;">
                        <label for="gclip-target-id">手动输入 ID（高级）</label>
                        <input type="text" id="gclip-target-id" value="" placeholder="32位ID">
                    </div>
                    <div class="gclip-field" style="margin-top:calc(-1 * var(--ldb-ui-spacing-xs));">
                        <button class="gclip-btn gclip-btn-secondary" id="gclip-toggle-manual-target" style="padding:var(--ldb-ui-spacing-xs) var(--ldb-ui-spacing-lg);font-size:var(--ldb-ui-font-size-sm);">高级：手动输入 ID</button>
                    </div>
                    <div class="gclip-field">
                        <label for="gclip-img-mode">图片处理</label>
                        <select id="gclip-img-mode">
                            <option value="external" ${imgMode === "external" ? "selected" : ""}>外链引用</option>
                            <option value="upload" ${imgMode === "upload" ? "selected" : ""}>上传到 Notion</option>
                            <option value="skip" ${imgMode === "skip" ? "selected" : ""}>跳过图片</option>
                        </select>
                    </div>
                    <!-- F-UI-08:Obsidian 配置入口(此前仅提示去 Linux.do 页面配置,本站无法配置) -->
                    <div class="gclip-field">
                        <label>Obsidian（Local REST API）</label>
                        <input type="text" id="gclip-obs-url" class="gclip-input" placeholder="http://127.0.0.1:27123" value="${Utils.escapeHtml(obsUrl)}" aria-label="Obsidian API 地址">
                        <input type="password" id="gclip-obs-key" class="gclip-input" placeholder="API Key" aria-label="Obsidian API Key" style="margin-top:var(--ldb-ui-spacing-md);" autocomplete="off">
                        <input type="text" id="gclip-obs-dir" class="gclip-input" placeholder="目标目录（如 notes）" value="${Utils.escapeHtml(obsDir)}" aria-label="Obsidian 目标目录" style="margin-top:var(--ldb-ui-spacing-md);">
                        <div style="display:flex;gap:var(--ldb-ui-spacing-md);margin-top:var(--ldb-ui-spacing-md);">
                            <button class="gclip-btn gclip-btn-primary" id="gclip-save-obs" style="padding:var(--ldb-ui-spacing-xs) var(--ldb-ui-spacing-xl);font-size:var(--ldb-ui-font-size-sm);">保存 Obsidian 配置</button>
                            <button class="gclip-btn gclip-btn-secondary" id="gclip-test-obs" style="padding:var(--ldb-ui-spacing-xs) var(--ldb-ui-spacing-xl);font-size:var(--ldb-ui-font-size-sm);">测试连接</button>
                        </div>
                        <div id="gclip-obs-status" style="font-size:var(--ldb-ui-font-size-xs);color:var(--ldb-ui-muted);margin-top:var(--ldb-ui-spacing-sm);"></div>
                    </div>
                    <button class="gclip-btn gclip-btn-primary" id="gclip-save-settings">保存配置</button>
                </div>

                <button class="gclip-btn gclip-btn-primary" id="gclip-export" style="display: ${isConfigured ? 'block' : 'none'};">
                    导出当前页面
                </button>
                <button class="gclip-btn gclip-btn-secondary" id="gclip-obs-export" style="display: block;">
                    导出到 Obsidian
                </button>
                <!-- v3.16.0: 存为本地文件（.md/.html/.json，通用站可用，不经 Notion/Obsidian） -->
                <div class="gclip-field" id="gclip-file-wrap" style="margin-top: var(--ldb-ui-spacing-md);">
                    <label for="gclip-file-format">存为本地文件</label>
                    <div style="display:flex;gap:var(--ldb-ui-spacing-md);align-items:center;">
                        <select id="gclip-file-format" class="gclip-input" style="flex:1;" aria-label="本地文件格式">
                            <option value="md">Markdown（.md）</option>
                            <option value="html">网页存档（.html）</option>
                            <option value="json">数据（.json）</option>
                        </select>
                        <button class="gclip-btn gclip-btn-secondary" id="gclip-save-file" style="white-space:nowrap;">💾 存文件</button>
                    </div>
                </div>
                <!-- v3.16.0: 发布到 linux.do（仅 linux.do 域名可用，经 Guard + 二次确认） -->
                <div class="gclip-field" id="gclip-publish-wrap" style="margin-top: var(--ldb-ui-spacing-md);">
                    <label>发布到 linux.do</label>
                    <div style="display:flex;gap:var(--ldb-ui-spacing-md);align-items:center;">
                        <select id="gclip-publish-mode" class="gclip-input" style="flex:1;" aria-label="发布模式">
                            <option value="topic">发新话题</option>
                            <option value="reply">回复话题</option>
                        </select>
                        <button class="gclip-btn gclip-btn-secondary" id="gclip-publish" style="white-space:nowrap;">📮 发布</button>
                    </div>
                    <input type="text" id="gclip-publish-title" class="gclip-input" placeholder="新话题标题（回复模式可空）" aria-label="发布标题" style="margin-top:var(--ldb-ui-spacing-md);">
                    <input type="text" id="gclip-publish-topic" class="gclip-input" placeholder="回复话题 ID（发新话题可空）" aria-label="回复话题 ID" style="margin-top:var(--ldb-ui-spacing-md);" inputmode="numeric">
                    <input type="text" id="gclip-publish-category" class="gclip-input" placeholder="分类 ID（可选，留空用站点默认）" aria-label="分类 ID" style="margin-top:var(--ldb-ui-spacing-md);" inputmode="numeric">
                </div>
                <button class="gclip-btn gclip-btn-setup" id="gclip-show-settings" style="display: ${isConfigured ? 'block' : 'none'};">
                    修改配置
                </button>

                <div class="gclip-status" id="gclip-status" aria-live="polite"></div>
                <!-- F-UI-07:权限级别只读指示 -->
                <div style="font-size:var(--ldb-ui-font-size-xs);color:var(--ldb-ui-muted);margin-top:var(--ldb-ui-spacing-sm);" id="gclip-permission-level"></div>
            </div>
        `;

        document.body.appendChild(panel);
        GenericUI.panel = panel;
        // v3.14.7 (REV-05 UI-09): 动态创建后重应用主题偏好
        DesignSystem.applyTheme();

        // 绑定事件
        GenericUI.bindEvents();

        // 初始化导出目标 UI（延迟至用户实际打开面板再加载工作区目标列表，
        // 避免任意第三方网页在页面加载即读取用户 Notion 数据库/页面标题与 UUID）
        panel.querySelector("#gclip-export-type").value = exportType;
        panel.querySelector("#gclip-target-label").textContent = exportType === "page" ? "父页面" : "数据库";
        panel.querySelector("#gclip-target-id").value = targetId;
        GenericUI._targetsLoaded = false;
        NotionOAuth.syncApiKeyInputs();
        return panel;
    },

    // 拒绝页面脚本合成的不可信事件（isTrusted === false）；单测无 event 桩时放行
    _isUntrustedEvent: (event) => Boolean(event && event.isTrusted === false),

    updateTargetSelectOptions: (databases = [], pages = []) => {
        const panel = GenericUI.panel;
        if (!panel) return;

        const select = panel.querySelector("#gclip-target-select");
        const exportType = panel.querySelector("#gclip-export-type")?.value || "database";
        if (!select) return;

        const exportState = TargetState.getExportState();
        const restoreValue = exportType === CONFIG.EXPORT_TARGET_TYPES.PAGE
            ? (exportState.parentPageId ? `page:${exportState.parentPageId}` : "")
            : exportState.databaseId;
        // P4 收敛(c14): 刷新期间用户的新选择(仍在新列表中)不得被持久化旧值覆盖
        const currentSelection = select.value;

        let options = '<option value="">未选择</option>';
        const known = new Set();

        if (exportType === "page") {
            const workspacePages = pages.filter(p => p.parent === "workspace");
            workspacePages.forEach(page => {
                const value = `page:${page.id}`;
                known.add(value);
                options += `<option value="${Utils.escapeHtml(value)}">📄 ${Utils.escapeHtml(page.title || "未命名页面")}</option>`;
            });
        } else {
            databases.forEach(db => {
                known.add(db.id);
                options += `<option value="${Utils.escapeHtml(db.id)}">📁 ${Utils.escapeHtml(db.title || "未命名数据库")}</option>`;
            });
        }

        if (restoreValue && !known.has(restoreValue)) {
            const shortId = restoreValue.replace(/^page:/, "");
            // v3.14.7 (REV-18 UI-01): restoreValue 为手输 ID 可含引号——value 属性转义防属性逃逸
            options += `<option value="${Utils.escapeHtml(restoreValue)}">已配置 (ID: ${Utils.escapeHtml(shortId.slice(0, 8))}...)</option>`;
        }

        select.innerHTML = options;
        if (restoreValue) {
            select.value = restoreValue;
        }
        if (currentSelection && known.has(currentSelection)) {
            select.value = currentSelection;
        }
    },

    refreshWorkspaceTargets: async (apiKey, silent = false) => {
        const panel = GenericUI.panel;
        if (!panel) return;
        // P3 共识(glm+qwen): 无请求序号——晚到响应会重建目标下拉并回填持久化旧值,
        // 覆盖用户在网络等待期间的新选择。
        const epoch = (GenericUI._workspaceTargetsEpoch || 0) + 1;
        GenericUI._workspaceTargetsEpoch = epoch;
        const isStale = () => epoch !== GenericUI._workspaceTargetsEpoch;

        const refreshBtn = panel.querySelector("#gclip-refresh-workspace");
        const tip = panel.querySelector("#gclip-target-tip");

        if (!apiKey) {
            if (!silent) GenericUI.showStatus(MSG.SETUP_NOTION_KEY, "error");
            return;
        }

        if (refreshBtn) {
            refreshBtn.disabled = true;
            refreshBtn.textContent = "刷新中";
        }
        if (tip) {
            tip.textContent = "正在获取数据库列表...";
        }

        try {
            const { workspaceData } = await UICommandService.execute("refresh_workspace_targets", {
                apiKey,
                includePages: true,
                onProgress: (progress) => {
                    // P4 收敛(c14): 陈旧请求不得写状态栏
                    if (!tip || isStale()) return;
                    if (progress.phase === "databases") {
                        tip.textContent = `正在获取数据库列表... 已加载 ${progress.loaded} 个`;
                    } else if (progress.phase === "pages") {
                        tip.textContent = `数据库已就绪，正在获取页面... 已加载 ${progress.loaded} 个`;
                    }
                },
                onWorkspaceData: (workspaceData, meta) => {
                    if (isStale()) return;
                    GenericUI.updateTargetSelectOptions(workspaceData.databases, workspaceData.pages);
                    if (tip && meta.phase === "databases") {
                        tip.textContent = `✅ 已加载 ${workspaceData.databases.length} 个数据库，可先选择目标；页面列表继续加载中...`;
                    }
                },
            });

            if (isStale()) return;
            GenericUI.updateTargetSelectOptions(workspaceData.databases, workspaceData.pages);
            if (tip) {
                // v3.14.18 (debug-odyssey): 0 数据库时附可行动指引(与主面板刷新同口径)
                const noDbHint = workspaceData.databases.length === 0 ? MSG.WORKSPACE_NO_DATABASES_HINT : "";
                // odyssey-debug 20260913: 刷新时就地校验已配置目标可见性
                const targetWarn = buildConfiguredTargetWarning({
                    configuredDatabaseId: panel.querySelector("#gclip-target-select")?.value
                        || panel.querySelector("#gclip-target-id")?.value?.trim(),
                    databases: workspaceData.databases,
                });
                tip.textContent = `已加载 ${workspaceData.databases.length} 个数据库，${workspaceData.pages.filter(p => p.parent === "workspace").length} 个页面${noDbHint}${targetWarn}`;
            }
        } catch (error) {
            // P4 收敛(c14): 陈旧请求的失败不得覆盖最新刷新状态
            if (tip && !isStale()) {
                tip.textContent = `加载失败：${error.message}`;
            }
        } finally {
            if (refreshBtn && !isStale()) {
                refreshBtn.disabled = false;
                refreshBtn.textContent = "刷新";
            }
        }
    },

    loadTargetOptionsFromCache: (apiKey) => {
        const panel = GenericUI.panel;
        if (!panel) return;

        const tip = panel.querySelector("#gclip-target-tip");
        let databases = [];
        let pages = [];

        const raw = Storage.get(CONFIG.STORAGE_KEYS.WORKSPACE_PAGES, "{}");
        try {
            const wsData = JSON.parse(raw);
            const keyHash = apiKey ? Utils.apiKeyHash(apiKey) : "";
            const cacheValid = !apiKey || !wsData.apiKeyHash || wsData.apiKeyHash === keyHash;
            if (cacheValid) {
                databases = wsData.databases || [];
                pages = wsData.pages || [];
            }
        } catch { /* workspace cache invalid */ }

        GenericUI.updateTargetSelectOptions(databases, pages);

        if (tip) {
            if (databases.length > 0 || pages.length > 0) {
                tip.textContent = "已加载缓存工作区列表，可点击刷新更新";
            } else {
                tip.textContent = "优先从工作区列表选择，失败时可手动输入 ID";
            }
        }
    },

    // 绑定面板事件
    bindEvents: () => {
        const panel = GenericUI.panel;

        // 关闭按钮
        panel.querySelector("#gclip-close").addEventListener("click", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            GenericUI.togglePanel(false);
        });

        // 导出类型切换（S_CONFIRM RES-02：防宿主页面伪造 change 事件枚举工作区缓存目标）
        panel.querySelector("#gclip-export-type").addEventListener("change", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            const isPage = panel.querySelector("#gclip-export-type").value === "page";
            panel.querySelector("#gclip-target-label").textContent = isPage ? "父页面" : "数据库";
            // P4 收敛(c14): 手输目标 ID 属于旧类型 —— 不清空会把数据库 ID 当父页面 ID 保存
            panel.querySelector("#gclip-target-id").value = "";
            GenericUI.loadTargetOptionsFromCache(NotionOAuth.getAccessToken(panel.querySelector("#gclip-api-key-input").value.trim()));
        });

        // 刷新工作区目标列表
        panel.querySelector("#gclip-refresh-workspace").addEventListener("click", async (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            try {
                const keyInput = panel.querySelector("#gclip-api-key-input").value.trim();
                const apiKey = NotionOAuth.getAccessToken(keyInput);
                await GenericUI.refreshWorkspaceTargets(apiKey);
            } catch (error) {
                console.error("[LD-Notion] 刷新工作区目标失败:", error);
                GenericUI.showStatus(`刷新工作区目标失败: ${error?.message || error}`, "error");
            }
        });

        // 手动输入开关
        panel.querySelector("#gclip-toggle-manual-target").addEventListener("click", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            const wrap = panel.querySelector("#gclip-manual-target-wrap");
            const visible = wrap.style.display !== "none";
            wrap.style.display = visible ? "none" : "block";
        });

        // 保存 API Key（从面板内密码输入框读取，避免使用可被宿主页面拦截的 prompt()）
        panel.querySelector("#gclip-save-api-key").addEventListener("click", async (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            const key = panel.querySelector("#gclip-api-key-input").value.trim();
            if (key) {
                try {
                    await NotionOAuth.setManualApiKey(key);
                    panel.querySelector("#gclip-api-key-input").value = "";
                    NotionOAuth.syncApiKeyInputs();
                    GenericUI.showStatus("API Key 已保存", "success");
                } catch (error) {
                    GenericUI.showStatus(`API Key 保存失败: ${error.message}`, "error");
                }
            } else {
                GenericUI.showStatus("请输入 API Key", "error");
            }
        });

        // F-UI-08:Obsidian 配置保存/测试(本站直接配置,不再要求跳转 Linux.do 页面)
        const obsStatusEl = panel.querySelector("#gclip-obs-status");
        panel.querySelector("#gclip-save-obs").addEventListener("click", async (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            const url = panel.querySelector("#gclip-obs-url").value.trim();
            const key = panel.querySelector("#gclip-obs-key").value.trim();
            const dir = panel.querySelector("#gclip-obs-dir").value.trim();
            if (!url || !key) {
                obsStatusEl.textContent = "请填写 Obsidian API 地址和 Key";
                obsStatusEl.style.color = "var(--ldb-ui-danger)";
                return;
            }
            // v3.14.7 (REV-08): setSecret 已随 v3.14.2 保险箱退役删除, 恒抛 TypeError——
            // 改走统一明文存储入口 CredentialVault.set(非敏感键直落 GM 明文, 审计由 REDACT_IN_LOGS 脱敏)
            // P4 收敛(c14): URL/目录必须在 Key 落盘成功之后才写 —— 否则 Key 失败会留下新 URL + 旧 Key
            try {
                await CredentialVault.set(CONFIG.STORAGE_KEYS.OBS_API_KEY, key);
                Storage.set(CONFIG.STORAGE_KEYS.OBS_API_URL, url);
                Storage.set(CONFIG.STORAGE_KEYS.OBS_DIR, dir || CONFIG.DEFAULTS.obsDir);
            } catch (error) {
                // P4 收敛(c14): 存储失败须可见 —— 异常此前直接逃逸 click 监听
                obsStatusEl.textContent = `❌ 保存失败: ${error.message}`;
                obsStatusEl.style.color = "var(--ldb-ui-danger)";
                return;
            }
            panel.querySelector("#gclip-obs-key").value = "";
            obsStatusEl.textContent = "✅ Obsidian 配置已保存";
            obsStatusEl.style.color = "var(--ldb-ui-success)";
        });
        panel.querySelector("#gclip-test-obs").addEventListener("click", async (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            const url = panel.querySelector("#gclip-obs-url").value.trim();
            const key = panel.querySelector("#gclip-obs-key").value.trim()
                || Storage.get(CONFIG.STORAGE_KEYS.OBS_API_KEY, "");
            if (!url || !key) {
                obsStatusEl.textContent = "请填写 Obsidian API 地址和 Key";
                obsStatusEl.style.color = "var(--ldb-ui-danger)";
                return;
            }
            obsStatusEl.textContent = "连接中...";
            obsStatusEl.style.color = "";
            try {
                const result = await ObsidianAPI.testConnection(url, key);
                obsStatusEl.textContent = result.ok ? "✅ 连接成功" : `❌ ${result.error}`;
                obsStatusEl.style.color = result.ok ? "var(--ldb-ui-success)" : "var(--ldb-ui-danger)";
            } catch (e) {
                obsStatusEl.textContent = `❌ ${e.message}`;
                obsStatusEl.style.color = "var(--ldb-ui-danger)";
            }
        });

        // 保存配置
        panel.querySelector("#gclip-save-settings").addEventListener("click", async (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            // 仅当用户主动输入了新 key 时才更新（不从 DOM 预填，防止泄漏）
            const liveKey = panel.querySelector("#gclip-api-key-input").value.trim();
            if (liveKey) {
                // P4 收敛(c14): 保存凭证失败须可见 —— 异常此前直接逃逸 async 监听器且后续配置不保存
                try {
                    await NotionOAuth.setManualApiKey(liveKey);
                } catch (error) {
                    return GenericUI.showStatus(`保存 API Key 失败: ${error.message}`, "error");
                }
                panel.querySelector("#gclip-api-key-input").value = "";
                NotionOAuth.syncApiKeyInputs();
            }
            const apiKey = NotionOAuth.getAccessToken();
            const exportType = panel.querySelector("#gclip-export-type").value;
            const selectValue = panel.querySelector("#gclip-target-select")?.value || "";
            const manualTargetId = panel.querySelector("#gclip-target-id").value.trim().replace(/-/g, "");
            const selectedTargetId = selectValue.startsWith("page:") ? selectValue.slice(5) : selectValue;
            const targetId = (selectedTargetId || manualTargetId).replace(/-/g, "");
            const imgMode = panel.querySelector("#gclip-img-mode").value;

            if (!apiKey) return GenericUI.showStatus(MSG.SETUP_NOTION_KEY, "error");
            if (!targetId) return GenericUI.showStatus("请先选择目标，或手动输入 ID", "error");

            if (exportType === "database") {
                GenericUI.showStatus("正在配置数据库属性...", "info");
            }
            const saveResult = await UICommandService.execute("save_command_boundary_settings", {
                scope: "generic-export-target",
                liveApiKey: liveKey,
                apiKey,
                exportType,
                targetId,
                imgMode,
                autoSetupDatabaseProperties: exportType === "database",
            }).catch((error) => {
                // P4 收敛(c14): 保存失败须可见 —— 异常此前直接逃逸 click 监听(无任何提示)
                GenericUI.showStatus(`保存失败: ${error.message}`, "error");
                return null;
            });
            if (!saveResult) return;
            const { setupResult } = saveResult;
            // v3.14.8: 目标已写入 TargetState；即便 setupDatabaseProperties 失败也进入导出区并警告
            GenericUI.loadTargetOptionsFromCache(apiKey);
            panel.querySelector("#gclip-settings").style.display = "none";
            panel.querySelector("#gclip-export").style.display = "block";
            panel.querySelector("#gclip-show-settings").style.display = "block";
            if (setupResult && !setupResult.success) {
                const detail = setupResult.message || setupResult.error || "未知错误";
                GenericUI.showStatus(`目标已保存，但数据库属性配置失败: ${detail}（仍可尝试导出）`, "warning");
                return;
            }
            GenericUI.showStatus("配置已保存", "success");
        });

        if (typeof GenericUI._oauthControlsDispose === "function") {
            GenericUI._oauthControlsDispose();
        }
        GenericUI._oauthControlsDispose = NotionOAuth.attachControls({
            root: panel,
            selectors: {
                clientIdInput: "#gclip-oauth-client-id",
                clientSecretInput: "#gclip-oauth-client-secret",
                redirectUriInput: "#gclip-oauth-redirect-uri",
                authorizeBtn: "#gclip-oauth-authorize",
                clearBtn: "#gclip-oauth-clear",
                statusEl: "#gclip-oauth-status",
            },
            notify: (message, type) => GenericUI.showStatus(message, type),
        });
        NotionOAuth.syncApiKeyInputs();

        // F-UI-07:权限级别只读指示
        const permEl = panel.querySelector("#gclip-permission-level");
        if (permEl) {
            const level = OperationGuard.getLevel();
            const names = { 0: "只读", 1: "标准", 2: "高级", 3: "管理员" };
            permEl.textContent = `🛡️ 权限级别 ${level}（${names[level] || "未知"}）`;
        }

        // 显示设置（不在 DOM 中预填 API Key，防止第三方页面读取）
        panel.querySelector("#gclip-show-settings").addEventListener("click", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            const settings = panel.querySelector("#gclip-settings");
            const showing = settings.style.display === "none";
            if (showing) {
                const exportState = TargetState.getExportState();
                const exportType = exportState.targetType;
                panel.querySelector("#gclip-export-type").value = exportType;
                panel.querySelector("#gclip-target-label").textContent = exportType === "page" ? "父页面" : "数据库";

                panel.querySelector("#gclip-target-id").value = exportState.targetId;

                const apiKey = NotionOAuth.getAccessToken();
                GenericUI.loadTargetOptionsFromCache(apiKey);
                if (apiKey) {
                    GenericUI.refreshWorkspaceTargets(apiKey, true);
                }
                NotionOAuth.syncApiKeyInputs();
                // API Key 不预填到 DOM，用户需手动输入或留空使用已保存配置
            }
            settings.style.display = showing ? "block" : "none";
        });

        // 导出按钮
        panel.querySelector("#gclip-export").addEventListener("click", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            GenericUI.doExport();
        });

        // v3.16.0: 存为本地文件（知乎 / linux.do 话题页 / 通用页同口径经 PageFileExporter；
        // 纯本地写不经 Guard，与书签备份/工作区报告下载先例同口径；成功同样落 clipper 账本）
        panel.querySelector("#gclip-save-file").addEventListener("click", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            GenericUI.saveCurrentPageToFile();
        });

        // v3.16.0: 发布到 linux.do（仅 linux.do 域名可用；Guard + 二次确认 + 审计）
        panel.querySelector("#gclip-publish").addEventListener("click", (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            GenericUI.publishCurrentPageToLinuxDo();
        });

        // 导出到 Obsidian
        panel.querySelector("#gclip-obs-export").addEventListener("click", async (e) => {
            if (GenericUI._isUntrustedEvent(e)) return;
            if (GenericUI.isExporting) return;
            GenericUI.isExporting = true;

            // P4 收敛(c14): 前置步骤(读配置/DOM 查询/状态渲染)纳入 try ——
            // 此前任一抛错都会跳过 finally, isExporting 永久 true 导致导出永久不可用
            let btn = null;
            try {
                const obsUrl = Storage.get(CONFIG.STORAGE_KEYS.OBS_API_URL, CONFIG.DEFAULTS.obsApiUrl);
                const obsKey = Storage.get(CONFIG.STORAGE_KEYS.OBS_API_KEY, CONFIG.DEFAULTS.obsApiKey);
                const obsDir = Storage.get(CONFIG.STORAGE_KEYS.OBS_DIR, CONFIG.DEFAULTS.obsDir);

                if (!obsUrl || !obsKey) {
                    // v3.14.7 (REV-30 UI-26): 文案与实机 UI 对齐——gclip 面板现已直接配置
                    // Obsidian API(上方「保存 Obsidian 配置」区块), 不再跳转 Linux.do 论坛。
                    GenericUI.showStatus("请先配置 Obsidian：在上方「Obsidian（Local REST API）」区块填写 API 地址与 Key 并保存", "error");
                    return;
                }

                btn = GenericUI.panel.querySelector("#gclip-obs-export");
                if (btn) {
                    btn.disabled = true;
                    btn.textContent = "导出中...";
                }
                GenericUI.showStatus("正在提取页面内容...", "info");
                const content = SiteDetector.detect() === SiteDetector.SITES.ZHIHU
                    ? ZhihuAPI.extractContent()
                    : null;

                let md = "";
                let title = document.title || "未命名页面";

                if (content) {
                    title = content.title || title;
                    const meta = { title, url: location.href, author: content.author };
                    md = HTMLToMarkdown.buildFrontmatter(meta);
                    // P4 收敛(c14): 标题/作者为页面不可信内容 —— 经 mdText/mdLink 净化防链接结构破坏与注入
                    md += `> [!info] 页面信息\n> - **来源**: 知乎\n> - **链接**: ${Utils.mdLink(title, location.href)}\n> - **作者**: ${Utils.mdText(content.author || "未知")}\n> - **导出时间**: ${new Date().toLocaleString("zh-CN")}\n\n`;

                    if (content.detail) md += HTMLToMarkdown.convert(content.detail) + "\n\n";
                    if (content.html) md += HTMLToMarkdown.convert(content.html) + "\n\n";
                    if (content.answers) {
                        content.answers.forEach((ans, i) => {
                            md += `> [!note]+ #${i + 1} ${Utils.mdText(ans.author || "匿名")} · 👍 ${ans.voteCount}\n`;
                            const lines = HTMLToMarkdown.convert(ans.html || "").trim().split("\n");
                            md += lines.map(l => `> ${l}`).join("\n") + "\n\n";
                        });
                    }
                } else {
                    const meta = { title, url: location.href };
                    md = HTMLToMarkdown.buildFrontmatter(meta);
                    md += `> [!info] 页面信息\n> - **链接**: ${Utils.mdLink(title, location.href)}\n> - **导出时间**: ${new Date().toLocaleString("zh-CN")}\n\n`;
                    const body = document.querySelector("article") || document.querySelector("main") || document.body;
                    md += HTMLToMarkdown.convert(body.innerHTML) + "\n";
                }

                const fileName = title.replace(/[\\/:*?"<>|]/g, "_").substring(0, 100);
                // REV-L02: Obsidian 写入统一走 OperationGuard.execute，补齐成功/失败完整审计轨迹
                await OperationGuard.execute(
                    "obsidian.writeNote",
                    async () => {
                        const noteResult = await ObsidianAPI.writeNote(obsUrl, obsKey, `${obsDir}/${fileName}.md`, md);
                        if (!noteResult.ok) throw new Error(noteResult.error);
                        return noteResult;
                    },
                    { itemName: title, trigger: "user_requested_write", source: "generic-ui" }
                );

                // 与 Notion clipper 同账本：Obsidian 成功也 markSeen，避免 UI「待导出」/重复建页
                GenericExporter.markClipperExported({
                    url: location.href,
                    source: SiteDetector.detect() === SiteDetector.SITES.ZHIHU ? "知乎" : "",
                });
                GenericUI.showStatus(`Obsidian 导出成功：${title}`, "success");
            } catch (error) {
                GenericUI.showStatus(`Obsidian 导出失败: ${error.message}`, "error");
            } finally {
                GenericUI.isExporting = false;
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = "导出到 Obsidian";
                }
            }
        });
    },

    // 执行导出
    doExport: async () => {
        if (GenericUI.isExporting) return;
        // P3(dsf, 主 agent 复核): 提前占位——确认弹窗挂起期间守卫此前失效, 双击会并行两次导出。
        GenericUI.isExporting = true;

        // P4 收敛(c14): 前置步骤(去重确认/DOM 查询/状态渲染)纳入 try ——
        // 此前任一抛错都会跳过 finally, isExporting 永久 true
        let btn = null;
        let floatBtn = null;
        try {
            // 去重前置：已导出过则确认是否仍要再建页（clipper 此前零 markSeen → 连点必重复）
            const previewMeta = {
                url: typeof location !== "undefined" ? location.href : "",
                source: SiteDetector.detect() === SiteDetector.SITES.ZHIHU ? "知乎" : "",
            };
            // ISS-20260914-001: 远端「链接」索引为 ground truth —— 换库/重建库后本地账本残留
            // 不得再阻断导出(与 Bookmark/GitHub/LinuxDo dedup-state 修复同构)。远端不可达时
            // 降级本地 DedupStore(旧语义)。远端命中时回写账本(下轮免查询, 计数收敛)。
            let clipperExported = GenericExporter.isClipperExported(previewMeta);
            const preApiKey = NotionOAuth.getAccessToken("");
            const preTarget = TargetState.getExportState();
            if (preApiKey && preTarget.databaseId) {
                const remote = await GenericExporter.checkClipperRemote(preApiKey, preTarget.databaseId, previewMeta);
                if (remote.remote) {
                    clipperExported = remote.exported;
                    if (remote.exported) {
                        try { GenericExporter.markClipperExported(previewMeta); } catch (_) {}
                    }
                } // remote.remote===null → 保留本地账本判定(降级)
            }
            if (clipperExported) {
                const ok = await ConfirmationDialog.show({
                    title: "已导出过",
                    message: "该页面已在导出账本中。再次导出将在 Notion 新建页面，是否继续？",
                    confirmText: "仍要导出",
                    countdown: 0,
                });
                if (!ok) {
                    GenericUI.showStatus("已取消：页面此前已导出", "info");
                    return;
                }
            }

            btn = GenericUI.panel.querySelector("#gclip-export");
            floatBtn = GenericUI.floatBtn;
            if (btn) {
                btn.disabled = true;
                btn.textContent = "导出中...";
            }
            // P3(dsf, 主 agent 复核): 清理上一轮未触发的恢复定时器, 避免晚到回调冲掉本轮状态
            clearTimeout(GenericUI._floatResetTimer);
            if (floatBtn) floatBtn.className = "gclip-float-btn exporting";
            GenericUI.showStatus("正在提取页面内容...", "info");

            const apiKey = NotionOAuth.getAccessToken("");
            const exportState = TargetState.getExportState();
            const imgMode = Storage.get(CONFIG.STORAGE_KEYS.IMG_MODE, CONFIG.DEFAULTS.imgMode);
            const aiSettings = getAISettings();

            const settings = {
                apiKey,
                exportTargetType: exportState.targetType,
                databaseId: exportState.databaseId,
                parentPageId: exportState.parentPageId,
                imgMode,
                aiApiKey: aiSettings?.aiApiKey || Storage.get(CONFIG.STORAGE_KEYS.AI_API_KEY, ""),
                aiService: aiSettings?.aiService || Storage.get(CONFIG.STORAGE_KEYS.AI_SERVICE, CONFIG.DEFAULTS.aiService),
                aiModel: aiSettings?.aiModel || Storage.get(CONFIG.STORAGE_KEYS.AI_MODEL, ""),
                aiBaseUrl: aiSettings?.aiBaseUrl || Storage.get(CONFIG.STORAGE_KEYS.AI_BASE_URL, ""),
                categories: aiSettings?.categories || Utils.parseAICategories(Storage.get(CONFIG.STORAGE_KEYS.AI_CATEGORIES, CONFIG.DEFAULTS.aiCategories)),
            };

            GenericUI.showStatus("正在导出到 Notion...", "info");
            const { page, meta } = await GenericExporter.exportCurrentPage(settings);
            // P4 收敛(c14): 页面已在 Notion 创建 —— 本地账本标记失败不得报「导出失败」,
            // 否则用户重试会创建重复页面(标记失败仅影响本地去重)
            try {
                GenericExporter.markClipperExported(meta);
            } catch (markError) {
                console.warn("[LD-Notion] 导出账本标记失败(页面已创建):", markError);
            }

            floatBtn.className = "gclip-float-btn success";
            GenericUI.showStatus(`导出成功: ${meta.title}`, "success");

            // 3 秒后恢复按钮状态(句柄可清理, 防晚到回调覆盖下一轮)
            clearTimeout(GenericUI._floatResetTimer);
            GenericUI._floatResetTimer = setTimeout(() => {
                floatBtn.className = "gclip-float-btn";
            }, 3000);
        } catch (error) {
            if (floatBtn) floatBtn.className = "gclip-float-btn error";
            GenericUI.showStatus(`导出失败: ${ErrorModel.summarize(error)}`, "error");
            clearTimeout(GenericUI._floatResetTimer);
            GenericUI._floatResetTimer = setTimeout(() => {
                if (floatBtn) floatBtn.className = "gclip-float-btn";
            }, 3000);
        } finally {
            GenericUI.isExporting = false;
            if (btn) {
                btn.disabled = false;
                btn.textContent = "导出当前页面";
            }
        }
    },

    // v3.16.0: 存为本地文件 —— 当前页面 → .md/.html/.json（知乎/linux.do/通用站通用，
    // 不经 Notion/Obsidian）。纯本地写不经 Guard；成功落 clipper 账本（与 Notion/Obsidian
    // 导出同账本，避免已存文件又被记为待导出）。
    saveCurrentPageToFile: async () => {
        if (GenericUI.isExporting) return;
        GenericUI.isExporting = true;
        let btn = null;
        try {
            btn = GenericUI.panel.querySelector("#gclip-save-file");
            if (btn) { btn.disabled = true; btn.textContent = "保存中..."; }
            const format = GenericUI.panel.querySelector("#gclip-file-format")?.value || "md";
            GenericUI.showStatus("正在提取页面内容...", "info");
            const built = await PageFileExporter.buildCurrentPage();
            // html 格式优先使用来源专用装配正文（保留多楼层/知乎完整回答），仅无 bodyHtml 时回退通用提取
            let bodyHtml = built?.bodyHtml || "";
            if (format === "html" && !bodyHtml) {
                const contentEl = GenericExtractor.extractContent();
                bodyHtml = contentEl ? contentEl.innerHTML : "";
            }
            const payload = PageFileExporter.buildFilePayload(built, format, bodyHtml);
            PageFileExporter.downloadFile(payload.filename, payload.content, payload.mime);
            try { GenericExporter.markClipperExported(built.meta || {}); } catch (markError) {
                console.warn("[LD-Notion] 存文件账本标记失败(文件已下载):", markError);
            }
            GenericUI.showStatus(`已保存本地文件：${payload.filename}`, "success");
        } catch (error) {
            GenericUI.showStatus(`存文件失败: ${error.message}`, "error");
        } finally {
            GenericUI.isExporting = false;
            if (btn) { btn.disabled = false; btn.textContent = "💾 存文件"; }
        }
    },

    // v3.16.0: 发布当前页到 linux.do —— 仅 linux.do 域名可用（跨站调用直接拒绝）。
    // 经 OperationGuard.execute("linuxdo.publish")（权限检查 + 用户二次确认 + 审计，正文
    // raw 永不进审计）；服务端 422/401/403/429 由 LinuxDoAPI.postJson 转为可行动错误。
    // 成功同样落 clipper 账本。
    publishCurrentPageToLinuxDo: async () => {
        if (GenericUI.isExporting) return;
        const hostname = window.location.hostname || "";
        if (hostname !== "linux.do" && !hostname.endsWith(".linux.do")) {
            GenericUI.showStatus("发布到 linux.do 仅可在 linux.do 站点使用（当前页为站外，内容请先存为本地文件再手动发布）", "error");
            return;
        }
        GenericUI.isExporting = true;
        let btn = null;
        try {
            btn = GenericUI.panel.querySelector("#gclip-publish");
            if (btn) { btn.disabled = true; btn.textContent = "发布中..."; }
            const mode = GenericUI.panel.querySelector("#gclip-publish-mode")?.value || "topic";
            const titleInput = (GenericUI.panel.querySelector("#gclip-publish-title")?.value || "").trim();
            const topicInput = (GenericUI.panel.querySelector("#gclip-publish-topic")?.value || "").trim();
            const categoryInput = (GenericUI.panel.querySelector("#gclip-publish-category")?.value || "").trim();
            GenericUI.showStatus("正在提取页面内容...", "info");
            const built = await PageFileExporter.buildCurrentPage();
            const raw = built.markdown || "";
            const title = titleInput || built.meta?.title || document.title || "无标题";
            let params;
            try {
                params = PageFileExporter.buildPublishParams({
                    mode, title, raw, category: categoryInput, topicId: topicInput,
                });
            } catch (paramError) {
                GenericUI.showStatus(`发布参数有误: ${paramError.message}`, "error");
                return;
            }
            const itemName = mode === "reply" ? `回复话题 ${params.topic_id}` : `新话题《${params.title}》`;
            const ok = await ConfirmationDialog.show({
                title: "发布到 linux.do",
                message: mode === "reply"
                    ? `将以当前登录身份回复话题 ${params.topic_id}（正文约 ${params.raw.length} 字），发布后不可由脚本撤回，是否继续？`
                    : `将以当前登录身份在 linux.do 发布新话题《${params.title}》（正文约 ${params.raw.length} 字），发布后不可由脚本撤回，是否继续？`,
                itemName,
                confirmText: "确认发布",
                countdown: 0,
            });
            if (!ok) { GenericUI.showStatus("已取消发布", "info"); return; }
            GenericUI.showStatus(mode === "reply" ? "正在回复话题..." : "正在发布新话题...", "info");
            const result = await OperationGuard.execute("linuxdo.publish", async () => {
                return mode === "reply"
                    ? LinuxDoAPI.replyToTopic(params)
                    : LinuxDoAPI.createTopic(params);
            }, {
                itemName,
                trigger: "user_requested_write",
                linuxdoTopicId: mode === "reply" ? params.topic_id : "",
                linuxdoCategory: mode === "topic" ? (params.category || "") : "",
            });
            try { GenericExporter.markClipperExported(built.meta || {}); } catch (markError) {
                console.warn("[LD-Notion] 发帖账本标记失败(帖子已发布):", markError);
            }
            const link = result.topicId ? `https://linux.do/t/${result.topicId}` : "";
            GenericUI.showStatus(link ? `发布成功：${link}` : "发布成功", "success");
        } catch (error) {
            GenericUI.showStatus(`发布失败: ${error.message}`, "error");
        } finally {
            GenericUI.isExporting = false;
            if (btn) { btn.disabled = false; btn.textContent = "📮 发布"; }
        }
    },

    // 惰性初始化面板 + 拉伸手柄（IMP-M12）：首次打开或展示状态时按需创建 DOM，避免常驻页面首屏无谓建树
    ensurePanel: () => {
        if (GenericUI.panel) return GenericUI.panel;
        if (typeof document === "undefined" || !document.body) return null;
        GenericUI.createPanel();
        if (GenericUI.panel) {
            PanelResize.makeResizable(GenericUI.panel, {
                edges: ["l", "t", "tl"],
                storageKey: CONFIG.STORAGE_KEYS.PANEL_SIZE_GENERIC,
                minWidth: 260,
                minHeight: 200,
            });
        }
        return GenericUI.panel;
    },

    // 显示状态（清空文本保留宿主元素，与 MainUI/NotionSiteUI 一致）
    showStatus: (message, type = "info") => {
        if (!GenericUI.panel) GenericUI.ensurePanel();
        if (!GenericUI.panel) return;
        const el = GenericUI.panel.querySelector("#gclip-status");
        if (!el) return;
        el.setAttribute("aria-live", "polite");
        el.setAttribute("aria-atomic", "true");
        el.textContent = message;
        el.className = `gclip-status ${type}`;
        if (el._statusTimer) clearTimeout(el._statusTimer);
        el._statusTimer = setTimeout(() => {
            if (el) { el.textContent = ""; el.className = "gclip-status"; }
        }, type === "error" ? 10000 : 3000);
    },

    // 切换面板显示
    togglePanel: (show) => {
        if (show === false && !GenericUI.panel) return;
        if (!GenericUI.panel) GenericUI.ensurePanel();
        if (!GenericUI.panel) return;
        const isVisible = GenericUI.panel.classList.contains("visible");
        const shouldShow = show !== undefined ? show : !isVisible;
        if (GenericUI._cancelPendingClose) {
            GenericUI._cancelPendingClose();
            GenericUI._cancelPendingClose = null;
        }
        if (shouldShow) {
            if (!GenericUI._targetsLoaded) {
                GenericUI._targetsLoaded = true;
                const apiKeyForOpen = NotionOAuth.getAccessToken();
                GenericUI.loadTargetOptionsFromCache(apiKeyForOpen);
                if (apiKeyForOpen) GenericUI.refreshWorkspaceTargets(apiKeyForOpen, true);
            }
            GenericUI.panel.style.display = "block";
            GenericUI.panel.setAttribute("aria-expanded", "true");
            GenericUI.panel.offsetHeight;
            GenericUI.panel.classList.add("visible");
            if (!GenericUI._escHandler) {
                GenericUI._escHandler = (e) => { if (e.key === "Escape") GenericUI.togglePanel(false); };
                document.addEventListener("keydown", GenericUI._escHandler);
            }
        } else {
            GenericUI.panel.classList.remove("visible");
            GenericUI.panel.setAttribute("aria-expanded", "false");
            const panel = GenericUI.panel;
            const escRef = GenericUI._escHandler;
            const cleanupClose = () => {
                panel.style.display = "none";
                if (escRef) document.removeEventListener("keydown", escRef);
                GenericUI._escHandler = null;
                GenericUI._cancelPendingClose = null;
            };
            const prefersReduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            if (prefersReduced) {
                cleanupClose();
            } else {
                let closed = false;
                let timer = null;
                const finish = () => {
                    if (closed) return;
                    closed = true;
                    panel.removeEventListener("transitionend", onEnd);
                    clearTimeout(timer);
                    cleanupClose();
                };
                const onEnd = (e) => { if (!closed && (e.propertyName === "opacity" || e.propertyName === "transform")) finish(); };
                panel.addEventListener("transitionend", onEnd);
                timer = setTimeout(finish, 300);
                GenericUI._cancelPendingClose = () => { closed = true; panel.removeEventListener("transitionend", onEnd); clearTimeout(timer); };
            }
        }
    },

    // OAuth 授权后自动目标发现回显（知乎与通用站共用 GenericUI）
    applyPostAuthTarget: (payload = {}) => {
        const action = payload.action || "";
        if (action === "autofill") {
            const title = payload.title ? String(payload.title) : "";
            GenericUI.showStatus(`✅ 授权成功，已自动选择数据库${title ? `「${title}」` : ""}，可直接导出当前页面。`, "success");
        } else if (action === "needs_choice") {
            const count = payload.count || (Array.isArray(payload.candidates) ? payload.candidates.length : 0);
            GenericUI.showStatus(`✅ 授权成功，发现 ${count} 个可访问数据库，请在设置中选择导出目标。`, "info");
        } else if (action === "empty") {
            GenericUI.showStatus("✅ 授权成功，但集成尚未获得数据库访问权。请在 Notion 目标库页面右上角 ⋯ → Connections → 添加本集成。", "info");
        } else if (action === "failed") {
            GenericUI.showStatus(`授权成功，但自动发现目标失败：${payload.message || payload.reason || "未知错误"}。`, "error");
        }
    },

    // 初始化（首屏仅注入样式与悬浮球，面板延迟至首次交互 ensurePanel 构建）
    init: () => {
        if (!document.body) return;
        GenericUI.injectStyles();
        GenericUI.createFloatButton();
    },

    // M6: 完整生命周期清理（移除浮钮/面板、注销 Esc 监听、定时器、OAuth 控件与 PanelResize 注册）
    destroy: () => {
        if (typeof GenericUI._cancelPendingClose === "function") {
            GenericUI._cancelPendingClose();
            GenericUI._cancelPendingClose = null;
        }
        if (GenericUI._escHandler) {
            document.removeEventListener("keydown", GenericUI._escHandler);
            GenericUI._escHandler = null;
        }
        if (GenericUI._floatResetTimer) {
            clearTimeout(GenericUI._floatResetTimer);
            GenericUI._floatResetTimer = null;
        }
        const statusEl = GenericUI.panel?.querySelector?.("#gclip-status");
        if (statusEl?._statusTimer) {
            clearTimeout(statusEl._statusTimer);
            statusEl._statusTimer = null;
        }
        if (typeof GenericUI._oauthControlsDispose === "function") {
            GenericUI._oauthControlsDispose();
            GenericUI._oauthControlsDispose = null;
        }
        PanelResize.unregister(CONFIG.STORAGE_KEYS.PANEL_SIZE_GENERIC);
        GenericUI.panel?.remove?.();
        GenericUI.panel = null;
        GenericUI.floatBtn?.remove?.();
        GenericUI.floatBtn = null;
        GenericUI._targetsLoaded = false;
        GenericUI.isExporting = false;
    },
};

module.exports = { GenericUI };

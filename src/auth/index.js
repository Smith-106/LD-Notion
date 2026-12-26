"use strict";

const { CONFIG, MSG } = require("../config");
const { Utils } = require("../utils");
const { Storage, SyncState } = require("../storage");
const {
    describeExchangeError,
    describeRedirectUriMismatch,
} = require("./target-discovery");
const { CredentialVault } = require("./credential-vault"); // M3: 提取自本文件(auth/credential-vault.js),反向 require 再导出

// 隐形字符(零宽空格/连接符/BOM/词连接符/bidi 标记/软连字符)——复制粘贴时易混入,Notion 端无法解析
const INVISIBLE_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/g;
// Notion 公开集成 OAuth Client ID 为 UUID(版本无关,不钉死 version nibble)
const CLIENT_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


const TargetState = {
    _AI_TARGET_MISSING: "__ldb_ai_target_missing__",

    normalizeNotionId: (value) => {
        const extracted = Utils.extractNotionId(value);
        if (extracted) return extracted;
        return String(value || "").trim().replace(/-/g, "").toLowerCase();
    },

    normalizeAITarget: (value) => {
        const raw = String(value || "").trim();
        if (!raw) return "";
        if (raw === "__all__") return "__all__";
        if (raw.startsWith("page:")) {
            const pageId = TargetState.normalizeNotionId(raw.slice(5));
            return pageId ? `page:${pageId}` : "";
        }
        return TargetState.normalizeNotionId(raw);
    },

    parseAITarget: (value) => {
        const normalized = TargetState.normalizeAITarget(value);
        if (normalized === "__all__") {
            return { value: "__all__", mode: "all", databaseId: "", pageId: "" };
        }
        if (normalized.startsWith("page:")) {
            return { value: normalized, mode: "page", databaseId: "", pageId: normalized.slice(5) };
        }
        if (normalized) {
            return { value: normalized, mode: "database", databaseId: normalized, pageId: "" };
        }
        return { value: "", mode: "default", databaseId: "", pageId: "" };
    },

    getStoredAITarget: () => {
        const rawValue = Storage.get(CONFIG.STORAGE_KEYS.AI_TARGET_DB, TargetState._AI_TARGET_MISSING);
        if (rawValue === TargetState._AI_TARGET_MISSING) {
            return {
                exists: false,
                rawValue: "",
                state: TargetState.parseAITarget(""),
            };
        }
        const normalized = TargetState.normalizeAITarget(rawValue);
        return {
            exists: true,
            rawValue: normalized,
            state: TargetState.parseAITarget(normalized),
        };
    },

    getDisplayAITargetState: () => {
        const stored = TargetState.getStoredAITarget();
        if (stored.exists) return stored.state;
        const legacyDatabaseId = TargetState.normalizeNotionId(Storage.get(CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID, ""));
        return legacyDatabaseId ? TargetState.parseAITarget(legacyDatabaseId) : stored.state;
    },

    getEffectiveAITargetState: ({ fallbackDatabaseId = "" } = {}) => {
        const stored = TargetState.getStoredAITarget();
        if (stored.state.mode !== "default") return stored.state;
        const fallbackId = TargetState.normalizeNotionId(fallbackDatabaseId)
            || TargetState.normalizeNotionId(Storage.get(CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID, ""));
        return fallbackId ? TargetState.parseAITarget(fallbackId) : stored.state;
    },

    getEffectiveAIDatabaseId: ({ fallbackDatabaseId = "", targetValue } = {}) => {
        const state = typeof targetValue === "undefined"
            ? TargetState.getEffectiveAITargetState({ fallbackDatabaseId })
            : TargetState.parseAITarget(targetValue);
        if (state.mode === "database") return state.databaseId;
        return TargetState.normalizeNotionId(fallbackDatabaseId)
            || TargetState.normalizeNotionId(Storage.get(CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID, ""));
    },

    setAITarget: (value) => {
        const normalized = TargetState.normalizeAITarget(value);
        Storage.set(CONFIG.STORAGE_KEYS.AI_TARGET_DB, normalized);
        return TargetState.parseAITarget(normalized);
    },

    getExportState: () => {
        const targetType = Storage.get(CONFIG.STORAGE_KEYS.EXPORT_TARGET_TYPE, CONFIG.DEFAULTS.exportTargetType)
            === CONFIG.EXPORT_TARGET_TYPES.PAGE
            ? CONFIG.EXPORT_TARGET_TYPES.PAGE
            : CONFIG.EXPORT_TARGET_TYPES.DATABASE;
        const databaseId = TargetState.normalizeNotionId(Storage.get(CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID, ""));
        const parentPageId = TargetState.normalizeNotionId(Storage.get(CONFIG.STORAGE_KEYS.PARENT_PAGE_ID, ""));
        return {
            targetType,
            databaseId,
            parentPageId,
            targetId: targetType === CONFIG.EXPORT_TARGET_TYPES.PAGE ? parentPageId : databaseId,
            selectValue: targetType === CONFIG.EXPORT_TARGET_TYPES.PAGE
                ? (parentPageId ? `page:${parentPageId}` : "")
                : databaseId,
        };
    },

    setExportTargetType: (targetType) => {
        const normalized = targetType === CONFIG.EXPORT_TARGET_TYPES.PAGE
            ? CONFIG.EXPORT_TARGET_TYPES.PAGE
            : CONFIG.EXPORT_TARGET_TYPES.DATABASE;
        Storage.set(CONFIG.STORAGE_KEYS.EXPORT_TARGET_TYPE, normalized);
        return normalized;
    },

    setExportDatabaseId: (databaseId) => {
        const normalized = TargetState.normalizeNotionId(databaseId);
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID, normalized);
        return normalized;
    },

    setExportPageId: (parentPageId) => {
        const normalized = TargetState.normalizeNotionId(parentPageId);
        Storage.set(CONFIG.STORAGE_KEYS.PARENT_PAGE_ID, normalized);
        return normalized;
    },

    saveExportState: ({ targetType, databaseId, parentPageId } = {}) => {
        if (typeof targetType !== "undefined") {
            TargetState.setExportTargetType(targetType);
        }
        if (typeof databaseId !== "undefined") {
            TargetState.setExportDatabaseId(databaseId);
        }
        if (typeof parentPageId !== "undefined") {
            TargetState.setExportPageId(parentPageId);
        }
        return TargetState.getExportState();
    },
};

const NotionOAuth = {
    _syncHandlers: [],
    _postAuthHandlers: [],
    _refreshInFlight: null,

    registerPostAuthHandler: (handler) => {
        if (typeof handler !== "function") return () => {};
        NotionOAuth._postAuthHandlers.push(handler);
        return () => {
            NotionOAuth._postAuthHandlers = NotionOAuth._postAuthHandlers.filter((h) => h !== handler);
        };
    },

    _notifyPostAuth: async (context) => {
        for (const handler of NotionOAuth._postAuthHandlers) {
            try {
                await handler(context);
            } catch (error) {
                // 发现失败绝不回滚授权成功(Routing 优先级 5:不静默丢弃,但也不阻断)
                console.warn("[LD-Notion] 授权后目标发现失败:", error?.message || error);
            }
        }
    },

    getAuthMode: () => {
        const mode = Storage.get(CONFIG.STORAGE_KEYS.NOTION_AUTH_MODE, CONFIG.DEFAULTS.notionAuthMode);
        return mode === "oauth" ? "oauth" : "manual";
    },

    setAuthMode: (mode) => {
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_AUTH_MODE, mode === "oauth" ? "oauth" : "manual");
        // v3.14.16: 显式模式切换后立即刷新各面板单选/状态行
        NotionOAuth.syncRegisteredControls();
    },

    getConfig: () => ({
        // 纵深防御(三模型共识验证轮):存量脏值(隐形字符)在读取层剥离,续签/授权不再携带
        clientId: String(Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_ID, "") || "").trim().replace(INVISIBLE_CHARS_RE, ""),
        clientSecret: String(Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET, "") || "").trim().replace(INVISIBLE_CHARS_RE, ""),
        redirectUri: String(
            Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REDIRECT_URI, CONFIG.DEFAULTS.notionOauthRedirectUri)
            || CONFIG.DEFAULTS.notionOauthRedirectUri
        ).trim(),
    }),

    saveConfig: async ({ clientId, clientSecret, redirectUri } = {}) => {
        if (typeof clientId !== "undefined") {
            const normalizedClientId = String(clientId || "").trim();
            if (normalizedClientId) {
                // 空值不覆盖(三模型共识):陈旧面板/误清空输入不得摧毁已存好值,语义与 clientSecret 分支对称
                Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_ID, normalizedClientId);
            }
        }
        if (typeof clientSecret !== "undefined") {
            const normalizedClientSecret = String(clientSecret || "").trim();
            if (normalizedClientSecret) {
                // OAuth 脱离保险箱(三模型共识修复):改走 GM 明文存储,保证回调页/刷新后可读
                Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET, normalizedClientSecret);
            }
        }
        if (typeof redirectUri !== "undefined") {
            const normalizedRedirectUri = String(redirectUri || "").trim();
            if (normalizedRedirectUri) {
                // 空值不覆盖(三模型共识验证轮,与 clientId/secret 分支对称):陈旧面板/误清空不得把自定义 URI 静默改回默认
                Storage.set(
                    CONFIG.STORAGE_KEYS.NOTION_OAUTH_REDIRECT_URI,
                    normalizedRedirectUri
                );
            }
        }
    },

    getMeta: () => Utils.safeJsonParse(Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_META, ""), {}),

    setMeta: (meta = {}) => {
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_META, JSON.stringify(meta || {}));
    },

    getPendingState: () => Utils.safeJsonParse(Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_STATE, ""), null),

    setPendingState: (stateInfo) => {
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_STATE, JSON.stringify(stateInfo || {}));
    },

    clearPendingState: () => {
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_STATE, "");
    },

    getRefreshToken: () => String(Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN, "") || "").trim(),

    setRefreshToken: async (refreshToken = "") => {
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN, String(refreshToken || "").trim());
    },

    getAccessToken: (liveValue = "") => {
        const manualValue = String(liveValue || "").trim().replace(INVISIBLE_CHARS_RE, "").replace(/[\r\n\t]/g, "");
        if (manualValue) return manualValue;
        return String(Storage.get(CONFIG.STORAGE_KEYS.NOTION_API_KEY, "") || "").trim().replace(INVISIBLE_CHARS_RE, "").replace(/[\r\n\t]/g, "");
    },

    // OAuth 可续签时：请求层禁止用调用方快照遮蔽 Storage 中刚续签的新 token。
    // 根因：getAccessToken(liveValue) 在 liveValue 非空时优先返回快照；AutoImporter /
    // 批量导出若把 buildSettings 时的 access token 当 apiKey 传入，首项 401 续签成功后
    // 后续项仍带旧 token → 再次 401 → refresh_token 轮换后 invalid_grant 整批中止
    // （v3.14.7 仅修了手动 exportBookmarks 每项重解析；自动导入/上传分片仍中招）。
    // 手动 Token 模式：仍尊重传入的 apiKey（含 UI live 覆盖）。
    resolveRequestToken: (apiKey = "") => {
        if (NotionOAuth.canAutoRefresh()) {
            return NotionOAuth.getAccessToken("");
        }
        return NotionOAuth.getAccessToken(apiKey);
    },

    setManualApiKey: async (apiKey = "") => {
        // v3.14.12 (三模型共识): 剥不可见字符+换行/制表符(零宽/全角/换行残留)防粘贴污染致 401
        const normalized = String(apiKey || "").trim().replace(INVISIBLE_CHARS_RE, "").replace(/[\r\n\t]/g, "");
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_API_KEY, normalized);
        // v3.14.16: 认证方式单选为唯一真相源——保存非空 API Key 不再静默翻 manual
        // (修复 v3.14.7 仍残留的「填 Key 偷走 OAuth」脚枪)。空值仍不改 mode。
        NotionOAuth.syncApiKeyInputs(normalized);
        NotionOAuth.syncRegisteredControls();
        // v3.14.12 复核(三模型): validateManualApiKey 接线——保存时软校验,
        // 格式可疑仅 console 警告不阻断(兼容旧 secret_ 与新版 ntn_)
        if (normalized) {
            const check = NotionOAuth.validateManualApiKey(normalized);
            if (!check.valid && check.code !== "EMPTY") {
                console.warn(`[LD-Notion] API Key 格式可疑(${check.code}): ${check.message}`);
            }
        }
    },

    // v3.14.12 (三模型共识): manual key 格式软校验——secret_/ntn_ 均合法,仅不匹配时警告不阻断
    validateManualApiKey: (apiKey = "") => {
        const raw = String(apiKey ?? "").trim().replace(INVISIBLE_CHARS_RE, "").replace(/[\r\n\t]/g, "");
        if (!raw) return { valid: false, code: "EMPTY", value: "", message: "请先填写 Notion API Key" };
        if (!/^(secret_|ntn_)/i.test(raw)) {
            return { valid: false, code: "FORMAT_SUSPECT", value: raw, message: "Notion API Key 应以 secret_ 或 ntn_ 开头；当前值疑似复制不完整或误贴其他凭证（如 OAuth Client Secret / AI Key / 其他凭证）" };
        }
        if (raw.length < 20) {
            return { valid: false, code: "TOO_SHORT", value: raw, message: "Notion API Key 长度异常（过短），疑似复制不完整，请从 Notion 集成页面用 Copy 按钮完整复制" };
        }
        return { valid: true, code: "OK", value: raw, message: "" };
    },

    isOAuthReady: () => {
        const config = NotionOAuth.getConfig();
        return !!(config.clientId && config.clientSecret && config.redirectUri);
    },

    isOAuthConnected: () => {
        return NotionOAuth.getAuthMode() === "oauth" && !!NotionOAuth.getRefreshToken() && !!NotionOAuth.getAccessToken();
    },

    canAutoRefresh: () => {
        return NotionOAuth.isOAuthConnected() && NotionOAuth.isOAuthReady();
    },

    getStatus: () => {
        const config = NotionOAuth.getConfig();
        const meta = NotionOAuth.getMeta();
        const accessToken = NotionOAuth.getAccessToken();
        const workspaceName = meta.workspaceName || meta.workspaceId || "";
        const hasStoredClientSecret = CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET);
        const hasStoredManualToken = CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_API_KEY);
        const hasStoredRefreshToken = CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN);

        if (NotionOAuth.isOAuthConnected()) {
            return {
                connected: true,
                color: "var(--ldb-ui-success)",
                text: workspaceName
                    ? `已通过 OAuth 授权: ${workspaceName}。可留空 API Key 输入框，必要时仍可手动覆盖。注：授权只解决身份认证，集成默认看不到任何库——目标库仍需在库页面 ••• → 连接 勾选本集成。`
                    : "已通过 OAuth 授权，Access Token 将自动续签；必要时仍可切回手动 Token。",
                apiKeyPlaceholder: "OAuth 已授权；留空即可，手动输入可覆盖",
            };
        }

        if (config.clientId && hasStoredClientSecret) {
            if (hasStoredManualToken && NotionOAuth.getAuthMode() === "manual") {
                return {
                    connected: false,
                    color: "var(--ldb-ui-warning)",
                    text: "当前使用手动 API Key，OAuth 配置已保存，可随时切换到一键授权。",
                    apiKeyPlaceholder: "手动 Token（可选）",
                };
            }

            return {
                connected: false,
                color: "var(--ldb-ui-muted)",
                text: "OAuth 配置已保存，点击“一键授权”完成连接；断开只会清除本地凭据。",
                apiKeyPlaceholder: "手动 Token（可选）",
            };
        }

        return {
            connected: false,
            color: "var(--ldb-ui-muted)",
            text: "未配置 OAuth，仍可继续手动填写 API Key",
            apiKeyPlaceholder: "手动 Token（可选）",
        };
    },

    // —— client_id/redirect_uri 本地校验(三模型共识:根因 = 非空但非法值直接进 URL) ——
    validateOAuthClientId: (clientId) => {
        const raw = String(clientId ?? "").trim();
        if (!raw) return { valid: false, code: "EMPTY", value: "", message: "请先填写 Notion OAuth Client ID" };
        const stripped = raw.replace(INVISIBLE_CHARS_RE, "");
        if (!stripped) return { valid: false, code: "INVISIBLE_ONLY", value: "", message: "Notion OAuth Client ID 仅包含不可见字符，请重新从集成页面复制 OAuth client ID" };
        if (/^secret_/i.test(stripped)) return { valid: false, code: "LOOKS_LIKE_SECRET", value: stripped, message: "这不是 Client ID：secret_ 开头的是 Client Secret，请粘贴到下方 Client Secret 输入框；Client ID 应为 UUID 格式" };
        if (/^ntn_/i.test(stripped)) return { valid: false, code: "LOOKS_LIKE_TOKEN", value: stripped, message: "这不是 Client ID：ntn_ 开头的是 Notion API Token；Client ID 应为 UUID 格式（形如 12345678-1234-4234-8234-123456789012）" };
        if (!CLIENT_ID_UUID_RE.test(stripped)) return { valid: false, code: "FORMAT", value: stripped, message: "Notion OAuth Client ID 格式不合法：应为 36 位 UUID（形如 12345678-1234-4234-8234-123456789012），请到 Notion 集成页面复制完整的 OAuth client ID（不是集成名称，也不是 Internal Integration Token）" };
        return { valid: true, code: "OK", value: stripped, message: "" };
    },

    validateOAuthRedirectUri: (redirectUri) => {
        const raw = String(redirectUri ?? "").trim();
        if (!raw) return { valid: false, code: "EMPTY", value: "", message: "请先填写 Redirect URI" };
        let url;
        try {
            url = new URL(raw);
        } catch {
            return { valid: false, code: "PARSE", value: "", message: "Redirect URI 格式不合法：必须是完整 URL（例如 https://smith-106.github.io/LD-Notion/oauth-callback）" };
        }
        const isLocalhost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
        if (url.protocol === "http:" && !isLocalhost) return { valid: false, code: "HTTP_NOT_LOCALHOST", value: raw, message: "Redirect URI 仅允许 https；http 仅限 http://localhost 本地调试，请勿使用公网 http 地址" };
        if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalhost)) return { valid: false, code: "PROTOCOL", value: raw, message: "Redirect URI 协议不合法：仅支持 https 或 http://localhost" };
        if (isLocalhost) return { valid: true, code: "LOCALHOST", value: url.toString(), message: "本地回调仅 Chrome 扩展形态可用：userscript 不运行于 localhost 页面，回调无法自动完成" };
        // 宽松白名单(v3.14.15): 共享回调与 Notion 域直通; 其他 https 自定义回调放行但提示
        // (Notion 侧仍会在授权页强校验登记列表, 本地白名单仅作提前提醒, 不误伤自定义合法回调)
        const sharedCallback = "smith-106.github.io/LD-Notion/oauth-callback";
        const isNotionDomain = url.hostname === "notion.so" || url.hostname.endsWith(".notion.so");
        const isSharedCallback =
            url.hostname === new URL("https://" + sharedCallback).hostname &&
            url.pathname.replace(/\/$/, "") === "/LD-Notion/oauth-callback";
        if (!isSharedCallback && !isNotionDomain) {
            return { valid: true, code: "CUSTOM", value: url.toString(), message: "自定义 Redirect URI 已放行：请确认已在 Notion 集成后台逐字符登记该地址（当前共享回调：https://" + sharedCallback + "）" };
        }
        return { valid: true, code: "OK", value: url.toString(), message: "" };
    },

    buildAuthorizeUrl: (config, state) => {
        const normalized = {
            clientId: String(config?.clientId || "").trim(),
            redirectUri: String(config?.redirectUri || "").trim(),
        };
        if (!normalized.clientId) throw new Error("请先填写 Notion OAuth Client ID");
        if (!normalized.redirectUri) throw new Error("请先填写 Redirect URI");
        // 严格校验(三模型共识):空值本地拦截后,能到 Notion 的错误只能是「非空但非法」,
        // 必须在打开授权页前拦截并给出可行动的中文提示,而不是让 Notion 报模糊错误。
        const clientIdCheck = NotionOAuth.validateOAuthClientId(normalized.clientId);
        if (!clientIdCheck.valid) throw new Error(clientIdCheck.message);
        const redirectCheck = NotionOAuth.validateOAuthRedirectUri(normalized.redirectUri);
        if (!redirectCheck.valid) throw new Error(redirectCheck.message);

        const url = new URL("https://api.notion.com/v1/oauth/authorize");
        url.searchParams.set("client_id", clientIdCheck.value);
        url.searchParams.set("redirect_uri", redirectCheck.value);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("owner", "user");
        if (state) url.searchParams.set("state", state);
        return url.toString();
    },

    matchesRedirectUri: (currentUrl, redirectUri) => {
        if (!currentUrl || !redirectUri) return false;
        try {
            const current = new URL(currentUrl);
            const expected = new URL(redirectUri);
            // Align with describeRedirectUriMismatch: trailing-slash insensitive
            // (https://host/cb vs https://host/cb/ must not fail CSRF-safe path check).
            const normalizePath = (path) => {
                let p = String(path || "/");
                if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
                return p.toLowerCase();
            };
            return current.origin === expected.origin
                && normalizePath(current.pathname) === normalizePath(expected.pathname);
        } catch {
            return false;
        }
    },

    pushNotice: (message, type = "info") => {
        const payload = { message: String(message || ""), type, timestamp: Date.now() };
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_NOTICE, JSON.stringify(payload));
        if (typeof GM_notification === "function" && payload.message) {
            GM_notification({
                title: "Notion OAuth",
                text: payload.message,
                timeout: 5000,
            });
        }
    },

    consumeNotice: () => {
        const raw = Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_NOTICE, "");
        if (!raw) return null;
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_NOTICE, "");
        return Utils.safeJsonParse(raw, null);
    },

    // 授权后目标发现结果消费(三模型共识):跨页结果落存储,TTL 10min 与 pending 对齐,读后即清
    consumePostAuthTarget: () => {
        const raw = Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_POST_AUTH_TARGET, "");
        if (!raw) return null;
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_OAUTH_POST_AUTH_TARGET, "");
        const payload = Utils.safeJsonParse(raw, null);
        if (!payload?.action) return null;
        if (payload.timestamp && Date.now() - payload.timestamp > 10 * 60 * 1000) {
            return null;
        }
        return payload;
    },

    syncApiKeyInputs: () => {
        const status = NotionOAuth.getStatus();
        // M6 (ARCH-08 归零): 限定在 [data-ldb-root] 面板容器内查询输入框，彻底消除文档级面板 ID 查询
        const qsa = typeof document !== "undefined" ? document.querySelectorAll : null;
        const roots = typeof qsa === "function" ? Array.from(qsa.call(document, "[data-ldb-root]")) : [];
        for (const root of roots) {
            if (!root || typeof root.querySelectorAll !== "function") continue;
            root.querySelectorAll("#ldb-api-key, #ldb-notion-api-key").forEach((input) => {
                if (!input) return;
                if (NotionOAuth.isOAuthConnected()) {
                    // P4 收敛(c06): 清空输入框前校验焦点，避免打断用户输入
                    if (document.activeElement !== input) {
                        input.value = "";
                    }
                    input.placeholder = status.apiKeyPlaceholder;
                } else {
                    CredentialVault.syncSensitiveInput(input, CONFIG.STORAGE_KEYS.NOTION_API_KEY, "secret_xxx...");
                }
            });
            const genericInput = typeof root.querySelector === "function" ? root.querySelector("#gclip-api-key-input") : null;
            if (genericInput) {
                if (document.activeElement !== genericInput) genericInput.value = "";
                genericInput.placeholder = NotionOAuth.isOAuthConnected()
                    ? "已通过 OAuth 授权（如需覆盖，可手动输入）"
                    : CredentialVault.getFieldPlaceholder(CONFIG.STORAGE_KEYS.NOTION_API_KEY, "secret_...");
            }
        }
    },

    registerSyncHandler: (handler, root = null) => {
        if (typeof handler !== "function") return () => {};
        if (root) handler._root = root;
        NotionOAuth._syncHandlers.push(handler);
        return () => {
            const idx = NotionOAuth._syncHandlers.indexOf(handler);
            if (idx >= 0) NotionOAuth._syncHandlers.splice(idx, 1);
        };
    },

    syncRegisteredControls: () => {
        // 自动剪枝已从 DOM 卸载的面板回调，防止 destroy/重建后永久泄漏闭包
        NotionOAuth._syncHandlers = NotionOAuth._syncHandlers.filter(
            (handler) => !(handler && handler._root && handler._root.isConnected === false)
        );
        NotionOAuth._syncHandlers.forEach((handler) => {
            try {
                handler();
            } catch (error) {
                console.warn("[LD-Notion] 同步 OAuth 控件状态失败", error);
            }
        });
    },

    // 跨页/跨 tab 刷新(三模型共识辅因修复):OAuth 配置三键 + 授权完成态注册 GM_addValueChangeListener,
    // 其他页面修改配置/完成回调后本页面板立即回填,避免陈旧面板把旧值写回 Storage,
    // 以及发起页一直停在「等待回调」而回调页其实已成功(userscript 弹窗/跳转场景)。
    _crossPageWatchersInstalled: false,
    // document-start 快照:Notion SPA 可能在 document-idle 前清掉 ?code&state
    _callbackSnapshot: null,

    captureCallbackSnapshot: (href) => {
        const parseCallbackHref = (candidate) => {
            if (typeof candidate !== "string" || !candidate) return null;
            try {
                const url = new URL(candidate);
                const code = url.searchParams.get("code");
                const error = url.searchParams.get("error");
                const state = url.searchParams.get("state");
                // 仅在疑似 OAuth 回调时落快照(有 code/error);避免普通页面误捕获
                if (!code && !error) return null;
                return {
                    href: candidate,
                    code,
                    error,
                    state,
                    capturedAt: Date.now(),
                };
            } catch {
                return null;
            }
        };

        const explicitHref = typeof href === "string" && href ? href : "";
        let snapshot = explicitHref
            ? parseCallbackHref(explicitHref)
            : parseCallbackHref(typeof window !== "undefined" ? String(window.location?.href || "") : "");

        // F-07: 仅扩展隔离世界或测试环境允许读取 __LD_NOTION_INITIAL_HREF__，阻止 Userscript Proxy 穿透 unsafeWindow
        const isUserscript = typeof GM_info !== "undefined" && GM_info && GM_info.scriptHandler !== "chrome-extension";
        if (!snapshot && !explicitHref && !isUserscript && typeof globalThis !== "undefined" && typeof globalThis.__LD_NOTION_INITIAL_HREF__ === "string") {
            const initialHref = globalThis.__LD_NOTION_INITIAL_HREF__;
            globalThis.__LD_NOTION_INITIAL_HREF__ = "";
            snapshot = parseCallbackHref(initialHref);
        }

        if (!snapshot) return null;
        NotionOAuth._callbackSnapshot = snapshot;
        return NotionOAuth._callbackSnapshot;
    },

    clearCallbackSnapshot: () => {
        NotionOAuth._callbackSnapshot = null;
    },

    installCrossPageWatchers: () => {
        if (NotionOAuth._crossPageWatchersInstalled) return;
        if (typeof GM_addValueChangeListener !== "function") return;
        const configKeys = [
            CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_ID,
            CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET,
            CONFIG.STORAGE_KEYS.NOTION_OAUTH_REDIRECT_URI,
        ];
        // 授权完成态:回调页写入后,发起页(linux.do 等)须即时刷新状态/占位符
        const authResultKeys = [
            CONFIG.STORAGE_KEYS.NOTION_API_KEY,
            CONFIG.STORAGE_KEYS.NOTION_AUTH_MODE,
            CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN,
            CONFIG.STORAGE_KEYS.NOTION_OAUTH_META,
            CONFIG.STORAGE_KEYS.NOTION_OAUTH_STATE,
        ];
        try {
            const syncUi = () => {
                try {
                    NotionOAuth.syncApiKeyInputs();
                    NotionOAuth.syncRegisteredControls();
                } catch (error) {
                    console.warn("[LD-Notion] OAuth 跨页同步失败", error?.message || error);
                }
            };
            for (const key of configKeys) {
                GM_addValueChangeListener(key, syncUi);
            }
            for (const key of authResultKeys) {
                GM_addValueChangeListener(key, syncUi);
            }
            GM_addValueChangeListener(CONFIG.STORAGE_KEYS.NOTION_OAUTH_NOTICE, (_name, _oldValue, newValue, remote) => {
                if (!remote || !newValue) return;
                try {
                    const notice = Utils.safeJsonParse(newValue, null);
                    if (!notice?.message) return;
                    // 发起页即时刷新 OAuth 状态文案(回调页也会 consumeNotice;GM_notification 已在 pushNotice)
                    NotionOAuth.syncApiKeyInputs();
                    NotionOAuth.syncRegisteredControls();
                } catch (error) {
                    console.warn("[LD-Notion] OAuth 跨页通知同步失败", error?.message || error);
                }
            });
        } catch (error) {
            // 注册失败静默降级(仅失去跨页刷新),与 storage/index.js 既有先例一致
            console.warn("[LD-Notion] OAuth 跨页监听注册失败", error?.message || error);
            return;
        }
        // P4 收敛(c06): 注册全部成功后才置位 —— 中途抛错不再永久跳过剩余监听器
        NotionOAuth._crossPageWatchersInstalled = true;
    },


    // v3.14.16: 同步认证方式单选 / 状态行 / 分区弱化（主面板 / Notion 站 / 通用剪藏共用）
    syncAuthModeUI: (root = document) => {
        if (!root || typeof root.querySelector !== "function") return;
        const mode = NotionOAuth.getAuthMode();
        const manualRadio = root.querySelector("[data-ldb-auth-mode=\"manual\"]");
        const oauthRadio = root.querySelector("[data-ldb-auth-mode=\"oauth\"]");
        if (manualRadio) manualRadio.checked = mode === "manual";
        if (oauthRadio) oauthRadio.checked = mode === "oauth";
        const statusEl = root.querySelector("[data-ldb-auth-mode-status]");
        if (statusEl) {
            if (mode === "oauth") {
                const connected = NotionOAuth.isOAuthConnected();
                statusEl.textContent = connected
                    ? "当前启用：OAuth（已连接）"
                    : "当前启用：OAuth（未授权）";
            } else {
                statusEl.textContent = "当前启用：API Key";
            }
        }
        const manualSection = root.querySelector("[data-ldb-auth-section=\"manual\"]");
        const oauthSection = root.querySelector("[data-ldb-auth-section=\"oauth\"]");
        if (manualSection) {
            manualSection.classList.toggle("ldb-auth-section-muted", mode !== "manual");
            manualSection.classList.toggle("ldb-auth-section-active", mode === "manual");
        }
        if (oauthSection) {
            oauthSection.classList.toggle("ldb-auth-section-muted", mode !== "oauth");
            oauthSection.classList.toggle("ldb-auth-section-active", mode === "oauth");
        }
    },

    attachControls: ({ root, selectors, notify } = {}) => {
        if (!root || !selectors) return;
        const get = (name) => root.querySelector(selectors[name]);
        const fields = {
            clientIdInput: get("clientIdInput"),
            clientSecretInput: get("clientSecretInput"),
            redirectUriInput: get("redirectUriInput"),
            authorizeBtn: get("authorizeBtn"),
            clearBtn: get("clearBtn"),
            statusEl: get("statusEl"),
        };

        if (!fields.clientIdInput || !fields.clientSecretInput || !fields.redirectUriInput || !fields.authorizeBtn || !fields.clearBtn || !fields.statusEl) {
            return;
        }

        const sync = () => {
            const config = NotionOAuth.getConfig();
            const status = NotionOAuth.getStatus();

            if (document.activeElement !== fields.clientIdInput) {
                fields.clientIdInput.value = config.clientId;
            }
            CredentialVault.syncSensitiveInput(fields.clientSecretInput, CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET, "Client Secret");
            if (document.activeElement !== fields.redirectUriInput) {
                fields.redirectUriInput.value = config.redirectUri || CONFIG.DEFAULTS.notionOauthRedirectUri;
            }

            // 授权进行中状态可见(三模型共识 R4):pending 存在且未过期 → 提示等待回调
            const pending = NotionOAuth.getPendingState();
            if (pending?.state && pending?.createdAt && !status.connected) {
                const remainingMs = pending.createdAt + 10 * 60 * 1000 - Date.now();
                if (remainingMs > 0) {
                    const remainingMin = Math.max(1, Math.ceil(remainingMs / 60000));
                    fields.statusEl.textContent = `⏳ 已打开授权页，等待 Notion 回调（剩余约 ${remainingMin} 分钟）`;
                    fields.statusEl.style.color = "var(--ldb-ui-warning)";
                } else {
                    NotionOAuth.clearPendingState();
                }
            } else {
                fields.statusEl.textContent = status.text;
                if (fields.statusEl.style) {
                    fields.statusEl.style.color = status.color;
                }
            }
            const authLabel = typeof fields.authorizeBtn.querySelector === "function"
                ? fields.authorizeBtn.querySelector("[data-ldb-auth-label]")
                : null;
            if (authLabel) {
                authLabel.textContent = status.connected ? "重新授权" : "一键授权";
            } else {
                fields.authorizeBtn.textContent = status.connected ? "重新授权" : "一键授权";
            }
            // v3.14.13: 清除按钮会清除本地全部 Notion 凭据(含手动保存的 API Key)——
            // 文案明示, 避免 manual 用户误以为仅断 OAuth。
            fields.clearBtn.textContent = status.connected ? "断开 OAuth 并清除凭据" : "清除本地凭据（含 API Key）";
            fields.clearBtn.disabled = !status.connected
                && !CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN)
                && !CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_API_KEY)
                // P4 收敛(c06): clearConnection 会清除 OAuth 配置三键 —— 按钮判定必须对称,
                // 否则仅存配置未授权时清除入口禁用, 错误配置只能覆盖不能清除
                && !CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_ID)
                && !CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET)
                && !CredentialVault.hasPersistedValue(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REDIRECT_URI);
            NotionOAuth.syncAuthModeUI(root);
        };

        const saveFormConfig = async () => {
            // 先校验再保存(三模型共识):非法 client_id/redirect_uri 在本地拦截,
            // 携带 code 供 change handler 区分「部分填写」静默与真实错误。
            const clientIdRaw = fields.clientIdInput.value.trim();
            const redirectUriRaw = fields.redirectUriInput.value.trim() || CONFIG.DEFAULTS.notionOauthRedirectUri;
            const clientIdCheck = NotionOAuth.validateOAuthClientId(clientIdRaw);
            if (!clientIdCheck.valid) {
                const err = new Error(clientIdCheck.message);
                err.code = clientIdCheck.code;
                throw err;
            }
            const redirectCheck = NotionOAuth.validateOAuthRedirectUri(redirectUriRaw);
            if (!redirectCheck.valid) {
                const err = new Error(redirectCheck.message);
                err.code = redirectCheck.code;
                throw err;
            }
            await NotionOAuth.saveConfig({
                clientId: clientIdCheck.value,
                clientSecret: fields.clientSecretInput.value.trim(),
                redirectUri: redirectCheck.value,
            });
        };

        let warnedDefaultRedirectUri = false;

        // v3.14.16 & S_CONFIRM (RES-02): 认证方式单选与 OAuth 控件拦截第三方宿主页面伪造事件（isTrusted === false）
        root.querySelectorAll("[data-ldb-auth-mode]").forEach((radio) => {
            if (radio.dataset.ldbAuthModeBound === "1") return;
            radio.dataset.ldbAuthModeBound = "1";
            radio.addEventListener("change", async (e) => {
                if (e && e.isTrusted === false) return;
                if (!radio.checked) return;
                const next = radio.getAttribute("data-ldb-auth-mode") === "oauth" ? "oauth" : "manual";
                NotionOAuth.setAuthMode(next);
                // 切到 API Key 时：若输入框已预填，立即落盘（单选为真相源后不会再靠保存偷 mode）
                if (next === "manual") {
                    const apiInput = root.querySelector("#ldb-api-key, #ldb-notion-api-key, #gclip-api-key-input");
                    const live = String(apiInput?.value || "").trim();
                    if (live) {
                        try { await NotionOAuth.setManualApiKey(live); } catch { /* 校验警告已在 setManualApiKey */ }
                    }
                }
                if (typeof notify === "function") {
                    notify(next === "oauth" ? "已切换为公开 OAuth" : "已切换为 API Key（Internal）", "success");
                }
            });
        });

        [fields.clientIdInput, fields.clientSecretInput, fields.redirectUriInput].forEach((input) => {
            input.addEventListener("change", async (e) => {
                if (e && e.isTrusted === false) return;
                try {
                    await saveFormConfig();
                    sync();
                } catch (error) {
                    // 部分填写(如先粘 Secret)时 EMPTY 静默,点击授权时统一报错
                    if (error && error.code === "EMPTY") return;
                    if (typeof notify === "function") {
                        notify(error.message || String(error), "error");
                    }
                }
            });
        });

        fields.authorizeBtn.addEventListener("click", async (e) => {
            if (e && e.isTrusted === false) return;
            try {
                await saveFormConfig();
                // 默认 Redirect URI 引导(三模型共识):未注册时 Notion 授权后无法回调
                if (!warnedDefaultRedirectUri && NotionOAuth.getConfig().redirectUri === CONFIG.DEFAULTS.notionOauthRedirectUri) {
                    warnedDefaultRedirectUri = true;
                    if (typeof notify === "function") {
                        notify("当前 Redirect URI 为默认共享回调 https://smith-106.github.io/LD-Notion/oauth-callback。请确认已在 Notion 集成后台（OAuth 域和 URI）逐字符注册该地址（勿用 https://www.notion.so/，新连接表单会拒绝）；未注册时 Notion 授权后会报错且无法回调。", "info");
                    }
                }
                // localhost 回调提示(三模型共识验证轮):userscript 不运行于 localhost 页,回调无法自动完成
                const redirectCheck = NotionOAuth.validateOAuthRedirectUri(NotionOAuth.getConfig().redirectUri);
                if (redirectCheck.valid && redirectCheck.code === "LOCALHOST" && typeof notify === "function") {
                    notify(redirectCheck.message, "info");
                }
                NotionOAuth.startAuthorization();
                if (typeof notify === "function") {
                    notify("已打开 Notion OAuth 授权页", "info");
                }
            } catch (error) {
                if (typeof notify === "function") {
                    notify(error.message || String(error), "error");
                }
            } finally {
                sync();
            }
        });

        fields.clearBtn.addEventListener("click", async (e) => {
            if (e && e.isTrusted === false) return;
            try {
                await NotionOAuth.clearConnection();
                if (typeof notify === "function") {
                    notify("已清除本地全部 Notion 凭据(含手动 API Key 与 OAuth 残留)，可重新填写；这不会撤销 Notion 后台授权。", "success");
                }
            } catch (error) {
                if (typeof notify === "function") {
                    notify(error.message || String(error), "error");
                }
            }
            sync();
        });

        const disposeOAuth = NotionOAuth.registerSyncHandler(sync, root);
        const disposeVault = CredentialVault.registerSyncHandler(sync, root);
        sync();
        return () => {
            disposeOAuth();
            disposeVault();
        };
    },

    clearConnection: async () => {
        // v3.14.13 (P1-4): 无条件清 NOTION_API_KEY——此前仅 oauth 模式清键, manual 模式下
        // OAuth 残留(applyTokenResponse 曾用 access_token 覆盖此键)永不清除, 用户断开授权后
        // 定时更新仍直发残留 token 401。断开=清除本地全部凭据的用户意图, 与 authMode 无关。
        Storage.set(CONFIG.STORAGE_KEYS.NOTION_API_KEY, "");
        await NotionOAuth.setRefreshToken("");
        NotionOAuth.setMeta({});
        NotionOAuth.clearPendingState();
        NotionOAuth.setAuthMode("manual");
        // 全盘审计修复(交叉回归#4): 清除 OAuth 配置三键——此前仅 saveConfig 一个写点且空值不覆盖,
        // clientId 永不可经 UI 清除, 与 invalid_client 无限重试叠加成"授权拦截+续签失败+无法清除"三锁死。
        // 清空配置后重新授权需重填 Client ID(断开=摆脱 OAuth 的用户意图一致)。
        Storage.remove(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_ID);
        Storage.remove(CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET);
        Storage.remove(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REDIRECT_URI);
        NotionOAuth.syncApiKeyInputs("");
        NotionOAuth.syncRegisteredControls();
    },

    startAuthorization: () => {
        const config = NotionOAuth.getConfig();
        if (!config.clientId) throw new Error("请先填写 Notion OAuth Client ID");
        if (!config.clientSecret) {
            throw new Error("请先填写 Notion OAuth Client Secret");
        }
        if (!config.redirectUri) throw new Error("请先填写 Redirect URI");

        const state = Utils.randomToken("notion_oauth");
        // 先构建 URL 再落 pending(三模型共识):校验失败时不残留幽灵 pending state
        const authUrl = NotionOAuth.buildAuthorizeUrl(config, state);
        NotionOAuth.setPendingState({
            state,
            redirectUri: config.redirectUri,
            createdAt: Date.now(),
        });

        // F-20: 诊断日志不输出活跃 CSRF state 令牌；F-03: 打开授权窗口后同步切断 opener（保留弹窗拦截检测）
        try {
            const parsed = new URL(authUrl);
            console.info("[LD-Notion] Notion OAuth 授权请求参数", {
                client_id: parsed.searchParams.get("client_id"),
                redirect_uri: parsed.searchParams.get("redirect_uri"),
            });
        } catch (_) { /* 日志失败不影响授权 */ }
        let opened = null;
        try {
            opened = window.open(authUrl, "_blank");
            if (opened) { try { opened.opener = null; } catch (_) {} }
        } catch (_) {
            opened = null;
        }
        if (!opened) {
            window.location.href = authUrl;
        }
        return authUrl;
    },

    exchangeToken: (payload) => {
        const config = NotionOAuth.getConfig();
        if (!config.clientId) throw new Error("缺少 Notion OAuth Client ID");
        if (!config.clientSecret) throw new Error("缺少 Notion OAuth Client Secret");

        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "POST",
                url: "https://api.notion.com/v1/oauth/token",
                headers: {
                    "Authorization": `Basic ${Utils.base64Encode(`${config.clientId}:${config.clientSecret}`)}`,
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "Notion-Version": CONFIG.API.NOTION_VERSION,
                },
                data: JSON.stringify(payload),
                onload: (response) => {
                    const result = Utils.safeJsonParse(response.responseText, {});
                    if (response.status >= 200 && response.status < 300 && result?.access_token) {
                        resolve(result);
                        return;
                    }
                    // 诊断化(三模型共识 R3):错误分类映射,禁止回显请求体(REDACT_IN_LOGS 纪律)
                    const exchangeError = new Error(describeExchangeError(result, response.status));
                    // 附加原始 OAuth error code(安全审计 hy3 MEDIUM: 降级判断此前只匹配
                    // 中文文案关键词, invalid_client 分支文案不含 "invalid_client" → 死代码)
                    exchangeError.code = String(result?.error || "").toLowerCase();
                    reject(exchangeError);
                },
                onerror: (error) => reject(new Error(`OAuth 网络请求失败: ${Utils.formatRequestError(error)}`)),
                onabort: () => reject(new Error("OAuth 请求已取消")),
                timeout: 30000,
                ontimeout: () => reject(new Error("OAuth 请求超时，请检查网络连接")),
            });
        });
    },

    applyTokenResponse: async (result = {}, options = {}) => {
        if (!result?.access_token) throw new Error("Notion OAuth 未返回 access_token");

        Storage.set(CONFIG.STORAGE_KEYS.NOTION_API_KEY, result.access_token);
        if (result.refresh_token) {
            await NotionOAuth.setRefreshToken(result.refresh_token);
        }
        NotionOAuth.setAuthMode("oauth");
        NotionOAuth.setMeta({
            workspaceId: result.workspace_id || "",
            workspaceName: result.workspace_name || "",
            workspaceIcon: result.workspace_icon || "",
            botId: result.bot_id || "",
            ownerType: result.owner?.type || "",
            duplicatedTemplateId: result.duplicated_template_id || "",
            authorizedAt: Date.now(),
        });
        NotionOAuth.syncApiKeyInputs(result.access_token);
        NotionOAuth.syncRegisteredControls();

        // 授权后目标发现钩子(三模型共识):source 门控 — 仅首次授权走完整发现,
        // 静默续签(source="refresh")不触发目标重选(不打扰用户)
        const source = options?.source || "unknown";
        await NotionOAuth._notifyPostAuth({
            accessToken: result.access_token,
            meta: NotionOAuth.getMeta(),
            source,
        });
    },

    // v3.14.6 (AUD-ARCH-11): 续签失败终态判定单源 —— invalid_grant/invalid_client 或凭证类关键词
    // 为终态(已使用/已过期/Client 配置无效), 其余(网络/超时/5xx)为可恢复瞬态;
    // api 层据此决定是否标记 isAuthTerminal 中止整批(可恢复批次不得误杀)
    isTerminalRefreshError: (error) => {
        const message = String(error?.message || "");
        const errorCode = String(error?.code || "").toLowerCase();
        return errorCode === "invalid_grant" || errorCode === "invalid_client"
            || message.includes("已使用或已过期") || message.includes("invalid_grant")
            || message.includes("invalid_client") || message.includes("Client 配置无效")
            || message.includes("Client ID 与 Client Secret 不匹配");
    },

    refreshAccessToken: async () => {
        // 并发串行化(三模型共识,借鉴 MCP 令牌工程):多标签 401 同时续签时单飞,
        // 避免 refresh_token 轮换竞争与重复交换
        if (NotionOAuth._refreshInFlight) {
            return NotionOAuth._refreshInFlight;
        }
        NotionOAuth._refreshInFlight = (async () => {
            // v3.14.6 (CC-09): 跨 tab 续签租约 —— refresh_token 轮换 + 双 tab 并发时
            // 后到者 invalid_grant 被判终态清凭据降级(先到者已成功); 持锁者交换,
            // 其余等待 GM 值变化拿到新 token
            const { SyncLock } = require("../sync-lock");
            const leaseKey = CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_LEASE;
            let lease = null;
            try {
                // P4 收敛(c06 2/3): acquireLease 必须在 try 内 —— 在 try 外抛错时 finally 不执行,
                // _refreshInFlight 永不复位, 后续续签全部复用同一个 rejected promise(永久失败)
                lease = await SyncLock.acquireLease(leaseKey, 30000);
                if (!lease) {
                    const rotated = await NotionOAuth._waitForTokenRotation(30000);
                    if (rotated) return rotated;
                    // 30s 未等到(他 tab 崩溃/超时) → 租约 TTL 已过期, 重试获取
                    lease = await SyncLock.acquireLease(leaseKey, 30000);
                    if (!lease) throw new Error("Notion OAuth 续签被其他标签页占用，请稍后重试");
                }
                const refreshToken = NotionOAuth.getRefreshToken();
                const config = NotionOAuth.getConfig();
                if (!refreshToken) {
                    throw new Error("当前没有可刷新的 Notion OAuth refresh_token");
                }
                if (!config.clientId || !config.clientSecret) {
                    throw new Error("缺少 Notion OAuth Client 配置，无法刷新令牌");
                }

                try {
                    const result = await NotionOAuth.exchangeToken({
                        grant_type: "refresh_token",
                        refresh_token: refreshToken,
                    });
                    await NotionOAuth.applyTokenResponse(result, { source: "refresh" });
                    return result.access_token;
                } catch (error) {
                    const isTerminal = NotionOAuth.isTerminalRefreshError(error);
                    if (isTerminal) {
                        // v3.14.6 (CC-09): 降级前重读存储 token —— 他 tab 可能已轮换成功,
                        // 用新值重试一次再判终态(防后到者误清凭据)
                        const stored = Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN, "");
                        if (stored && stored !== refreshToken) {
                            // P4 收敛(c06): 重试失败(新 token 同样无效/网络错误)必须继续走下方降级清理,
                            // 否则异常逃逸跳过清凭据 → 后续续签持续失败
                            let retryResult = null;
                            try {
                                retryResult = await NotionOAuth.exchangeToken({
                                    grant_type: "refresh_token",
                                    refresh_token: stored,
                                });
                            } catch (retryError) {
                                console.warn("[LD-Notion] 他 tab 轮换后的 refresh token 重试失败:", retryError);
                            }
                            if (retryResult) {
                                await NotionOAuth.applyTokenResponse(retryResult, { source: "refresh" });
                                return retryResult.access_token;
                            }
                        }
                        // invalid_grant/invalid_client 均视为终态(三模型共识 + 全盘审计交叉回归):
                        // invalid_grant=已使用/已过期; invalid_client=clientId 被污染/非法——
                        // 两者都清 token 降级 manual, 禁止无限重试(此前 invalid_client 永不降级,
                        // 与 clientId 无法清除叠加成死锁)。
                        // v3.14.7 (AUD-ARCH-11 残余修复): 同时清除残留的过期 access token——
                        // 否则降级后每次导出首项即报「API token is invalid」, 且用户无法从
                        // 输入框占位符看出需要重新授权。
                        await NotionOAuth.setRefreshToken("");
                        Storage.remove(CONFIG.STORAGE_KEYS.NOTION_API_KEY);
                        NotionOAuth.setAuthMode("manual");
                        const message = String(error?.message || "");
                        const errorCode = String(error?.code || "").toLowerCase();
                        const hint = errorCode === "invalid_client" || message.includes("invalid_client") || message.includes("Client ID 与 Client Secret 不匹配")
                            ? "Notion OAuth Client 配置无效，已切换手动模式。请重新一键授权或填写有效 Client ID。"
                            : "Notion OAuth 登录已过期，请重新点击一键授权。";
                        NotionOAuth.pushNotice(hint, "error");
                    }
                    throw error;
                }
            } finally {
                if (lease) SyncLock.releaseLease(leaseKey, lease);
                NotionOAuth._refreshInFlight = null;
            }
        })();
        return NotionOAuth._refreshInFlight;
    },

    // v3.14.6 (CC-09): 等待他 tab 轮换后的新 token(GM 存储值变化轮询)
    _waitForTokenRotation: (timeoutMs = 30000) => {
        return new Promise((resolve) => {
            const before = Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN, "");
            const start = Date.now();
            const poll = () => {
                const current = Storage.get(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN, "");
                if (current && current !== before) {
                    resolve(Storage.get(CONFIG.STORAGE_KEYS.NOTION_API_KEY, ""));
                    return;
                }
                if (Date.now() - start >= timeoutMs) {
                    resolve(null);
                    return;
                }
                setTimeout(poll, 500);
            };
            poll();
        });
    },

    handleRedirectCallback: async () => {
        if (NotionOAuth._callbackInFlight) return NotionOAuth._callbackInFlight;
        NotionOAuth._callbackInFlight = (async () => {
        const pending = NotionOAuth.getPendingState();
        if (!pending?.state || !pending?.redirectUri) {
            NotionOAuth.clearCallbackSnapshot();
            return false;
        }

        const liveHref = typeof window !== "undefined" ? String(window.location?.href || "") : "";
        if (pending.createdAt && Date.now() - pending.createdAt > 10 * 60 * 1000) {
            NotionOAuth.clearPendingState();
            NotionOAuth.clearCallbackSnapshot();
            // F-03: 过期分支仅在命中配置 redirectUri 时才清理参数，避免误删第三方网站 ?code&state
            if (NotionOAuth.matchesRedirectUri(liveHref, pending.redirectUri)) {
                Utils.cleanupUrlParams(["code", "state", "error"]);
            }
            return false;
        }

        const snapshot = NotionOAuth._callbackSnapshot;
        const snapshotFresh = !!(snapshot && (snapshot.code || snapshot.error) && snapshot.capturedAt && (Date.now() - snapshot.capturedAt <= 10 * 60 * 1000));
        let callbackHref = "";
        let code = null;
        let error = null;
        let state = null;
        if (snapshotFresh) {
            callbackHref = snapshot.href; code = snapshot.code; error = snapshot.error; state = snapshot.state;
        } else {
            try {
                callbackHref = liveHref;
                const currentUrl = new URL(callbackHref);
                code = currentUrl.searchParams.get("code");
                error = currentUrl.searchParams.get("error");
                state = currentUrl.searchParams.get("state");
            } catch {
                NotionOAuth.clearCallbackSnapshot();
                return false;
            }
        }
        if (!code && !error) {
            NotionOAuth.clearCallbackSnapshot();
            return false;
        }
        if (!NotionOAuth.matchesRedirectUri(callbackHref, pending.redirectUri)) {
            const diff = describeRedirectUriMismatch(callbackHref, pending.redirectUri);
            // F-03: 仅同源路径不一致时推送提示，禁止向无关第三方网站回显用户配置的 Redirect URI
            if (diff.expected?.origin && diff.actual?.origin && diff.expected.origin === diff.actual.origin) {
                NotionOAuth.pushNotice(
                    `回调地址与 Redirect URI 不一致: 期望 ${diff.expected.origin}${diff.expected.pathname || ""} / 实际 ${diff.actual.origin}${diff.actual.pathname || ""}。请检查 Notion 集成后台的 Redirect URI 配置。`,
                    "error"
                );
            }
            NotionOAuth.clearCallbackSnapshot();
            return false;
        }

        try {
            if (error) throw new Error(`授权被拒绝: ${error}`);
            if (!state || state !== pending.state) throw new Error("OAuth state 校验失败，请重新发起授权");
            // F-03: 在异步 exchangeToken 前原子消费 pending state 与快照，消除并发重放竞态窗口
            NotionOAuth.clearPendingState();
            NotionOAuth.clearCallbackSnapshot();
            const result = await NotionOAuth.exchangeToken({
                grant_type: "authorization_code",
                code,
                redirect_uri: pending.redirectUri,
            });
            await NotionOAuth.applyTokenResponse(result, { source: "oauth_callback" });
            const workspaceName = result.workspace_name || result.workspace_id || "";
            NotionOAuth.pushNotice(
                workspaceName ? `Notion OAuth 授权成功，已连接到 ${workspaceName}` : "Notion OAuth 授权成功",
                "success"
            );
        } catch (errorObj) {
            NotionOAuth.pushNotice(`Notion OAuth 授权失败: ${errorObj.message}`, "error");
        } finally {
            NotionOAuth.clearPendingState();
            NotionOAuth.clearCallbackSnapshot();
            Utils.cleanupUrlParams(["code", "state", "error"]);
        }
        return true;
        })();
        try { return await NotionOAuth._callbackInFlight; } finally { NotionOAuth._callbackInFlight = null; }
    },
};

module.exports = { CredentialVault, TargetState, NotionOAuth };

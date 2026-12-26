"use strict";

// ===========================================
// 配置常量
// ===========================================
const CONFIG = {
    // Keep in sync with package.json + userscript @version + build.js header.
    SCRIPT_VERSION: "3.20.1",

    // 多端同步配置开关（默认关闭；off 时 main.js 不初始化同步引擎、零网络/零定时器/零 DOM，F-SYNC-11）。
    MULTI_DEVICE_SYNC_ENABLED: false,

    // 存储键
    STORAGE_KEYS: {
        NOTION_API_KEY: "ldb_notion_api_key",
        NOTION_DATABASE_ID: "ldb_notion_database_id",
        NOTION_AUTH_MODE: "ldb_notion_auth_mode",
        NOTION_OAUTH_CLIENT_ID: "ldb_notion_oauth_client_id",
        NOTION_OAUTH_CLIENT_SECRET: "ldb_notion_oauth_client_secret",
        NOTION_OAUTH_REDIRECT_URI: "ldb_notion_oauth_redirect_uri",
        NOTION_OAUTH_REFRESH_TOKEN: "ldb_notion_oauth_refresh_token",
        NOTION_OAUTH_REFRESH_LEASE: "ldb_notion_oauth_refresh_lease",
        NOTION_OAUTH_STATE: "ldb_notion_oauth_state",
        NOTION_OAUTH_META: "ldb_notion_oauth_meta",
        NOTION_OAUTH_NOTICE: "ldb_notion_oauth_notice",
        // 授权后目标发现结果(跨页传递,TTL 10min 与 pending 对齐)
        NOTION_OAUTH_POST_AUTH_TARGET: "ldb_notion_oauth_post_auth_target",
        CREDENTIAL_VAULT: "ldb_credential_vault",
        FILTER_ONLY_FIRST: "ldb_filter_only_first",
        FILTER_ONLY_OP: "ldb_filter_only_op",
        FILTER_RANGE_START: "ldb_filter_range_start",
        FILTER_RANGE_END: "ldb_filter_range_end",
        FILTER_IMG: "ldb_filter_img",
        FILTER_USERS: "ldb_filter_users",
        FILTER_INCLUDE: "ldb_filter_include",
        FILTER_EXCLUDE: "ldb_filter_exclude",
        FILTER_MINLEN: "ldb_filter_minlen",
        IMG_MODE: "ldb_img_mode",
        PANEL_MINIMIZED: "ldb_panel_minimized",
        // 折叠区状态(F-UI-12:单键 JSON,容量有界)
        COLLAPSE_STATE: "ldb_collapse_state",
        EXPORTED_TOPICS: "ldb_exported_topics",
        // 权限控制
        PERMISSION_LEVEL: "ldb_permission_level",
        REQUIRE_CONFIRM: "ldb_require_confirm",
        ENABLE_AUDIT_LOG: "ldb_enable_audit_log",
        OPERATION_LOG: "ldb_operation_log",
        REQUEST_DELAY: "ldb_request_delay",
        // AI 分类
        AI_SERVICE: "ldb_ai_service",
        AI_API_KEY: "ldb_ai_api_key",
        AI_MODEL: "ldb_ai_model",
        AI_CATEGORIES: "ldb_ai_categories",
        AI_BASE_URL: "ldb_ai_base_url",
        // AI 对话历史
        CHAT_HISTORY: "ldb_chat_history",
        // AI Agent 调用链路追踪（ISS-012 MAINT-002，observability）
        AI_TRACE_LOG: "ldb_ai_trace_log",
        // 业务批量操作结构化 trace（ISS-20260728-018，observability 泛化）
        BATCH_TRACE_LOG: "ldb_batch_trace_log",
        // 导出目标配置
        EXPORT_TARGET_TYPE: "ldb_export_target_type",
        PARENT_PAGE_ID: "ldb_parent_page_id",
        // Notion 站点 UI
        NOTION_PANEL_POSITION: "ldb_notion_panel_position",
        NOTION_PANEL_MINIMIZED: "ldb_notion_panel_minimized",
        FLOAT_BTN_POSITION: "ldb_float_btn_position",
        // 模型缓存
        FETCHED_MODELS: "ldb_fetched_models",
        // 工作区页面缓存
        WORKSPACE_PAGES: "ldb_workspace_pages",
        // 自动导入
        AUTO_IMPORT_ENABLED: "ldb_auto_import_enabled",
        AUTO_IMPORT_INTERVAL: "ldb_auto_import_interval",
        EXPORT_CONCURRENCY: "ldb_export_concurrency",
        // AI 查询目标数据库
        AI_TARGET_DB: "ldb_ai_target_db",
        // 工作区获取页数上限
        WORKSPACE_MAX_PAGES: "ldb_workspace_max_pages",
        // Agent 个性化
        AGENT_PERSONA_NAME: "ldb_agent_persona_name",
        AGENT_PERSONA_TONE: "ldb_agent_persona_tone",
        AGENT_PERSONA_EXPERTISE: "ldb_agent_persona_expertise",
        AGENT_PERSONA_INSTRUCTIONS: "ldb_agent_persona_instructions",
        AGENT_MAX_ITERATIONS: "ldb_agent_max_iterations",
        // AI 输出模板
        AI_TEMPLATES: "ldb_ai_templates",
        // v3.17: GitHub 收藏源已移除 —— 以下 GITHUB_* 键仅为历史存储兼容保留(读到无害), 不再有写入方
        GITHUB_USERNAME: "ldb_github_username",
        GITHUB_TOKEN: "ldb_github_token",
        GITHUB_OAUTH_CLIENT_ID: "ldb_github_oauth_client_id",
        BOOKMARK_ORGANIZE_UNDO: "ldb_bookmark_organize_undo",
        GITHUB_EXPORTED_REPOS: "ldb_github_exported_repos",
        GITHUB_IMPORT_TYPES: "ldb_github_import_types",
        GITHUB_EXPORTED_GISTS: "ldb_github_exported_gists",
        GITHUB_AUTO_IMPORT_ENABLED: "ldb_github_auto_import_enabled",
        GITHUB_AUTO_IMPORT_INTERVAL: "ldb_github_auto_import_interval",
        BOOKMARK_AUTO_IMPORT_ENABLED: "ldb_bookmark_auto_import_enabled",
        BOOKMARK_AUTO_IMPORT_INTERVAL: "ldb_bookmark_auto_import_interval",
        BOOKMARK_SOURCE: "ldb_bookmark_source",
        LINUXDO_IMPORT_DEDUP_MODE: "ldb_linuxdo_import_dedup_mode",
        BOOKMARK_IMPORT_DEDUP_MODE: "ldb_bookmark_import_dedup_mode",
        // v3.14.16: 导出状态依据（本地账本 | Notion 工作区快照）
        EXPORT_STATUS_SOURCE: "ldb_export_status_source",
        AI_CATEGORY_AUTO_DEDUP: "ldb_ai_category_auto_dedup",
        // 更新检查
        UPDATE_AUTO_CHECK_ENABLED: "ldb_update_auto_check_enabled",
        UPDATE_CHECK_INTERVAL_HOURS: "ldb_update_check_interval_hours",
        UPDATE_LAST_CHECK_AT: "ldb_update_last_check_at",
        UPDATE_LAST_SEEN_VERSION: "ldb_update_last_seen_version",
        UPDATE_LAST_RESULT: "ldb_update_last_result",
        // 浏览器书签导入
        BOOKMARK_EXPORTED: "ldb_bookmark_exported",
        EXT_INSTALL_PROMPT_SHOWN: "ldb_ext_install_prompt_shown",
        MODE_CONFLICT_TIP_SHOWN: "ldb_mode_conflict_tip_shown",
        ONBOARDING_DISMISSED: "ldb_onboarding_dismissed",
        // 跨源设置
        CROSS_SOURCE_MODE: "ldb_cross_source_mode",
        AUTO_SYNC_STATE: "ldb_auto_sync_state",
        // v3.14.6 (CC-04): 跨 tab 自动同步租约锁键(owner+expiresAt JSON, TTL 兜底)
        AUTO_SYNC_LEASE: "ldb_auto_sync_lease",
        // 同步间隔 (每源独立可配)
        SYNC_INTERVAL_LINUXDO: "ldb_sync_interval_linuxdo",
        SYNC_INTERVAL_GITHUB: "ldb_sync_interval_github",
        SYNC_INTERVAL_BOOKMARKS: "ldb_sync_interval_bookmarks",
        // Obsidian 导出
        OBS_API_URL: "ldb_obs_api_url",
        OBS_API_KEY: "ldb_obs_api_key",
        OBS_DIR: "ldb_obs_dir",
        OBS_IMG_MODE: "ldb_obs_img_mode",
        OBS_IMG_DIR: "ldb_obs_img_dir",
        // 面板尺寸记忆
        PANEL_SIZE_NOTION: "ldb_panel_size_notion",
        PANEL_SIZE_MAIN: "ldb_panel_size_main",
        PANEL_SIZE_GENERIC: "ldb_panel_size_generic",
        // UI 主题与字号缩放
        THEME_PREFERENCE: "ldb_theme_preference",
        FONT_SCALE: "ldb_font_scale",
        // 面板 Tab 状态
        ACTIVE_TAB: "ldb_active_tab",
        // 多端同步(F-SYNC-12)
        SYNC_DEVICE_ID: "ldb_sync_device_id",
        SYNC_ENABLED: "ldb_sync_enabled",
        SYNC_MODE: "ldb_sync_mode",
        SYNC_DATABASE_ID: "ldb_sync_database_id",
        SYNC_PARENT_PAGE_ID: "ldb_sync_parent_page_id",
        SYNC_LAST_PUSH_AT: "ldb_sync_last_push_at",
        SYNC_LAST_PULL_AT: "ldb_sync_last_pull_at",
        SYNC_LAST_OUTCOME: "ldb_sync_last_outcome",
        SYNC_PASSPHRASE_SET: "ldb_sync_passphrase_set",
        // M1 存储韧性: Schema 版本注册表与导入前回滚快照
        STORAGE_SCHEMA_VERSION: "ldb_storage_schema_version",
        BACKUP_ROLLBACK_SNAPSHOT: "ldb_backup_rollback_snapshot",
    },
    // 默认值
    DEFAULTS: {
        notionAuthMode: "manual",
        exportStatusSource: "local", // local | notion
        notionOauthRedirectUri: "https://smith-106.github.io/LD-Notion/oauth-callback",
        onlyFirst: false,
        onlyOp: false,
        rangeStart: 1,
        rangeEnd: 999999,
        imgFilter: "all", // all / only_img / no_img
        filterUsers: "",
        filterInclude: "",
        filterExclude: "",
        filterMinLen: 0,
        imgMode: "external", // upload, external, skip
        permissionLevel: 1, // 默认标准权限
        requireConfirm: true, // 默认需要确认
        enableAuditLog: true, // 默认开启审计日志
        requestDelay: 500, // 请求间隔（毫秒），防止被封
        // AI 分类默认值
        aiService: "openai",
        aiModel: "",
        aiCategories: "技术, 生活, 问答, 分享, 资源, 其他",
        aiBaseUrl: "",
        // 导出目标默认值
        exportTargetType: "database", // database 或 page
        // 自动导入默认值
        autoImportEnabled: false,
        autoImportInterval: 5, // 分钟，0=仅页面加载时
        bookmarkAutoImportEnabled: false,
        bookmarkAutoImportInterval: 5,
        bookmarkSource: "linuxdo",
        linuxdoImportDedupMode: "strict",
        bookmarkImportDedupMode: "strict",
        aiCategoryAutoDedup: true,
        updateAutoCheckEnabled: true,
        updateCheckIntervalHours: 24,
        exportConcurrency: 1, // 并发导出数量
        workspaceMaxPages: 10, // 刷新工作区时的分页上限
        // Agent 个性化默认值
        agentPersonaName: "AI 助手",
        agentPersonaTone: "友好",
        agentPersonaExpertise: "Notion 工作区管理",
        agentPersonaInstructions: "",
        agentMaxIterations: 8,
        // AI 输出模板默认值
        aiTemplates: JSON.stringify([
            { name: "周报", prompt: "根据以下内容生成一份工作周报，包含：本周完成、下周计划、问题与风险。使用 Markdown 格式。", icon: "📋" },
            { name: "摘要提纲", prompt: "为以下内容生成一份详细的结构化提纲，使用层级编号。使用 Markdown 格式。", icon: "📝" },
            { name: "SWOT 分析", prompt: "对以下内容进行 SWOT 分析（优势、劣势、机会、威胁），使用 Markdown 表格格式。", icon: "📊" },
            { name: "行动计划", prompt: "根据以下内容提炼出具体的行动计划，包含：目标、步骤、负责人、截止时间。使用 Markdown 格式。", icon: "🎯" },
        ]),
        activeTab: "bookmarks",
        themePreference: "auto",
        fontScale: 1,
        // 跨源模式默认值
        crossSourceMode: "separate",  // separate(分库) 或 unified(统一库)
        // 同步间隔默认值 (分钟)
        syncIntervalLinuxdo: 30,
        syncIntervalBookmarks: 120,
        // Obsidian 导出默认值
        obsApiUrl: "https://127.0.0.1:27124",
        obsApiKey: "",
        obsDir: "Linux.do",
        obsImgMode: "file", // file / base64 / skip
        obsImgDir: "Linux.do/attachments",
        // 多端同步默认值(F-SYNC-11)
        syncEnabled: false,
        syncMode: "personal", // personal / shared
        syncPassphraseSet: false,
    },
    // 导出目标类型
    EXPORT_TARGET_TYPES: {
        DATABASE: "database",
        PAGE: "page",
    },
    // 权限级别
    PERMISSION_LEVELS: {
        READONLY: 0,   // 只读: 搜索、查看
        STANDARD: 1,   // 标准: + 创建/更新页面
        ADVANCED: 2,   // 高级: + 移动、复制、删除
        ADMIN: 3,      // 管理员: + 完整用户管理
    },
    // 权限级别名称
    PERMISSION_NAMES: {
        0: "只读",
        1: "标准",
        2: "高级",
        3: "管理员",
    },
    // API
    API: {
        NOTION_VERSION: "2022-06-28",
        MARKDOWN_NOTION_VERSION: "2026-03-11",
        COMMENT_NOTION_VERSION: "2026-03-11",
        BATCH_SIZE: 20, // 每次加载的收藏数量
        UNDO_TIMEOUT: 5000, // 撤销窗口时间 (ms)
        MAX_LOG_ENTRIES: 100, // 最大日志条目数
        // v3.14.7 (REV-09 UI-13): AI 模板容量上限——模板由用户手工添加且无删除上限时
        // 数组无界增长; 超限保留最旧模板(用户可见列表截断, 不影响既有模板引用)
        AI_TEMPLATES_MAX: 50, // 最大 AI 模板数
    },
};

// ===========================================
// 文件类型支持 (Notion File Upload API)
// 参考: https://developers.notion.com/docs/working-with-files-and-media
// ===========================================
const SUPPORTED_FILE_TYPES = Object.freeze(new Set([
    // Audio
    "aac", "adts", "aiff", "flac", "mid", "midi", "mp3", "mpga", "m4a", "m4b", "mp4", "oga", "ogg", "opus", "wav", "weba", "wma",
    // Document & Archive (排除可执行/脚本扩展名如 js/exe/dll/so/bat/ps1/sh)
    "pdf", "txt", "md", "csv", "json", "xml", "doc", "dot", "docx", "dotx", "xls", "xlt", "xla", "xlsx", "xltx",
    "ppt", "pot", "pps", "ppa", "pptx", "potx", "zip", "rar", "7z", "tar", "gz",
    // Image
    "avif", "bmp", "gif", "heic", "heif", "jpeg", "jpg", "png", "svg", "tif", "tiff", "webp", "ico",
    // Video
    "3gp", "amv", "asf", "wmv", "avi", "f4v", "flv", "gifv", "m4v", "mp4", "mkv", "mpg", "ogv", "webm", "mov", "qt", "mpeg",
]));

const EXT_TO_MIME = Object.freeze({
    // Audio
    aac: "audio/aac", adts: "audio/aac", aiff: "audio/aiff", flac: "audio/flac",
    mid: "audio/midi", midi: "audio/midi", mp3: "audio/mpeg", mpga: "audio/mpeg",
    m4a: "audio/mp4", m4b: "audio/mp4", oga: "audio/ogg", ogg: "audio/ogg",
    opus: "audio/opus", wav: "audio/wav", weba: "audio/webm", wma: "audio/x-ms-wma",
    // Document & Archive
    pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv",
    json: "application/json", xml: "application/xml",
    doc: "application/msword", dot: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    dotx: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
    xls: "application/vnd.ms-excel", xlt: "application/vnd.ms-excel", xla: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    xltx: "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
    ppt: "application/vnd.ms-powerpoint", pot: "application/vnd.ms-powerpoint",
    pps: "application/vnd.ms-powerpoint", ppa: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    potx: "application/vnd.openxmlformats-officedocument.presentationml.template",
    zip: "application/zip", rar: "application/vnd.rar", "7z": "application/x-7z-compressed",
    tar: "application/x-tar", gz: "application/gzip",
    // Image
    avif: "image/avif", bmp: "image/bmp", gif: "image/gif", heic: "image/heic", heif: "image/heif",
    jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", svg: "image/svg+xml",
    tif: "image/tiff", tiff: "image/tiff", webp: "image/webp", ico: "image/vnd.microsoft.icon",
    // Video
    "3gp": "video/3gpp", amv: "video/x-amv", asf: "video/x-ms-asf", wmv: "video/x-ms-asf",
    avi: "video/x-msvideo", f4v: "video/x-f4v", flv: "video/x-flv",
    m4v: "video/mp4", mp4: "video/mp4", mkv: "video/mp4", mpg: "video/mpeg",
    ogv: "video/ogg", webm: "video/webm", mov: "video/quicktime", qt: "video/quicktime", mpeg: "video/mpeg",
});

const FILE_TYPE_CATEGORY = Object.freeze({
    aac: "audio", adts: "audio", aiff: "audio", flac: "audio", mid: "audio", midi: "audio",
    mp3: "audio", mpga: "audio", m4a: "audio", m4b: "audio",
    oga: "audio", ogg: "audio", opus: "audio", wav: "audio", weba: "audio", wma: "audio",
    pdf: "file", txt: "file", md: "file", csv: "file", json: "file", xml: "file",
    doc: "file", dot: "file", docx: "file", dotx: "file",
    xls: "file", xlt: "file", xla: "file", xlsx: "file", xltx: "file",
    ppt: "file", pot: "file", pps: "file", ppa: "file", pptx: "file", potx: "file",
    zip: "file", rar: "file", "7z": "file", tar: "file", gz: "file",
    avif: "image", bmp: "image", gif: "image", heic: "image", heif: "image",
    jpeg: "image", jpg: "image", png: "image", svg: "image", tif: "image", tiff: "image", webp: "image", ico: "image",
    "3gp": "video", amv: "video", asf: "video", wmv: "video", avi: "video",
    f4v: "video", flv: "video", gifv: "video", m4v: "video",
    mp4: "video", mkv: "video", mpg: "video", ogv: "video", webm: "video", mov: "video", qt: "video", mpeg: "video",
});

const SUPPORTED_IMAGE_TYPES = new Set(["avif", "bmp", "gif", "heic", "heif", "jpeg", "jpg", "png", "svg", "tif", "tiff", "webp", "ico"]);
const MULTI_PART_THRESHOLD = 20 * 1024 * 1024; // 20 MiB

function isSupportedFileType(ext) {
    return SUPPORTED_FILE_TYPES.has((ext || "").toLowerCase());
}

function getMimeType(ext, fallback = "application/octet-stream") {
    // P4 收敛(c07): 字面量对象的原型链键(constructor/toString)会返回非字符串值
    const key = (ext || "").toLowerCase();
    return Object.prototype.hasOwnProperty.call(EXT_TO_MIME, key) ? EXT_TO_MIME[key] : fallback;
}

function getFileCategory(ext) {
    const key = (ext || "").toLowerCase();
    return Object.prototype.hasOwnProperty.call(FILE_TYPE_CATEGORY, key) ? FILE_TYPE_CATEGORY[key] : "file";
}

// 通用提示消息
const MSG = {
    NO_NOTION_KEY: "请先填写 Notion API Key",
    NO_AI_KEY: "请先填写 AI API Key",
    SETUP_NOTION_KEY: "请先设置 Notion API Key",
    // v3.14.18 (debug-odyssey): 刷新工作区返回 0 数据库时的可行动指引 ——
    // 与 404 notFoundHint(src/api/index.js) 同口径：集成未见任何数据库时
    // 「✅ 成功 + 0 数据库」让用户无从关联已存目标的 404(未共享给集成)
    WORKSPACE_NO_DATABASES_HINT: "。当前集成未见任何数据库：请在目标数据库所在页面点 ••• → 连接 → 勾选本集成（或重新 OAuth 授权并勾选该页面），完成后再次刷新",
};

module.exports = {
    CONFIG,
    SUPPORTED_FILE_TYPES,
    EXT_TO_MIME,
    FILE_TYPE_CATEGORY,
    SUPPORTED_IMAGE_TYPES,
    MULTI_PART_THRESHOLD,
    isSupportedFileType,
    getMimeType,
    getFileCategory,
    MSG,
};

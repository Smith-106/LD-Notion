"use strict";
const { CONFIG, MSG } = require("../config");
const { emit } = require("../coordination/event-bus");
const { Utils } = require("../utils");
const { Storage, SyncState } = require("../storage");
const { CredentialVault, NotionOAuth, TargetState } = require("../auth");
const { NotionAPI, SiteDetector, EMOJI_MAP, DOMToNotion } = require("../api");
const { OperationGuard, OperationLog } = require("../security");
const { GenericExtractor, WorkspaceService } = require("../extract");
const { UndoManager, ConfirmationDialog } = require("../security");
const { UrlValidator } = require("../security/UrlValidator");
const { AISchema } = require("./schema");
// ISS-012 MAINT-002: AI Agent 调用链路追踪持久化（observability）。
const { AgentTrace } = require("./AgentTrace");
// ISS-20260723-010 W4 (MAINT-005/006/009): BlockConverter + NameResolver 从本文件提取到独立模块。
// AIAssistant 上保留转发壳（_textToBlocks/_buildBlockUpdatePayload/_resolveDatabaseId/_resolvePageId）
// 保持 38 处调用点零改动；源码层分层已达成，esbuild 工厂内联是打包细节（review spec「分层重构验证」）。
const { BlockConverter } = require("./BlockConverter");
const { NameResolver } = require("./NameResolver");
// ISS-20260723-010 W6-1 (ARCH-002): AI_AGENT_TOOLS 从本文件提取到独立模块。
// 块内 103 处 AIAssistant./3 处 AIService. 改 lazy accessor (AI()/svc()) 解循环引用
// (coding-conventions-005, ISS-007 _bridgeAccessor 同模式)。AI_AGENT_TOOLS 仍由本文件 re-export
// 保持 9 导出契约零改动；AGENT_TOOLS 属性赋值 + 工具分发白名单引用不变。
const { AI_AGENT_TOOLS } = require("./AgentTools");
// ISS-20260723-010 W6-2 (ARCH-001/004): AIHandlers 从本文件提取到独立模块。
// 块内 79 处 AIAssistant./74 处 ChatState./17 处 AIService. 改 lazy accessor (AI()/state()/svc())
// 解跨文件引用 (coding-conventions-005)。Object.assign(AIAssistant, AIHandlers) mixin 机制保留
// (见下方)，32 方法仍经 mixin 进 AIAssistant，38 处调用点零改动。
const { AIHandlers } = require("./Handlers");
const { AIService } = require("./ai-service"); // M3: 提取自本文件(ai/ai-service.js),反向 require 再导出
// 单一事实源：接入 src/ai/utils 4 个纯函数工具模块，消除运行时与工具模块的影子分叉
const payloadBuilders = require("./utils/payload-builders");
const blockHelpers = require("./utils/block-helpers");
const formatHelpers = require("./utils/format-helpers");
const resultHelpers = require("./utils/result-helpers");

// ═══════════════════════════════════════════════════════
// 🤖 AI Service — LLM 客户端（OpenAI / Claude / Gemini）
// ═══════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════
// 💬 Chat State — 对话状态管理
// ═══════════════════════════════════════════════════════
const ChatState = {
    messages: [],
    isProcessing: false,
    context: {},
    MAX_HISTORY: 50,

    // 添加消息
    addMessage: (role, content, status = "complete") => {
        ChatState.messages.push({
            id: Date.now(),
            role,  // "user" | "assistant"
            content,
            status,  // "complete" | "processing" | "error"
            timestamp: new Date().toISOString()
        });
        // 限制历史记录数量
        if (ChatState.messages.length > ChatState.MAX_HISTORY) {
            ChatState.messages = ChatState.messages.slice(-ChatState.MAX_HISTORY);
        }
        ChatState.save();
        emit("chat:state-changed", { mode: "render" });
        return ChatState.messages[ChatState.messages.length - 1];
    },

    // 更新最后一条消息（增量 DOM 更新，避免全量重渲染）（PERF-006 + IMP-M10）
    updateLastMessage: (content, status) => {
        if (ChatState.messages.length === 0) return;
        const lastMsg = ChatState.messages[ChatState.messages.length - 1];
        const prevStatus = lastMsg.status;
        if (content !== undefined) lastMsg.content = content;
        if (status !== undefined) lastMsg.status = status;
        // IMP-M10: processing -> processing 进度心跳不重复全量序列化 50 条历史到 GM 存储
        if (!(prevStatus === "processing" && lastMsg.status === "processing")) {
            ChatState.save();
        }
        // 快速路径：经事件总线通知 UI 仅更新最后一个气泡的 DOM，断开 ai -> ui 循环依赖
        emit("chat:state-changed", { mode: "patch" });
    },

    // 保存到存储
    save: () => {
        Storage.set(CONFIG.STORAGE_KEYS.CHAT_HISTORY, JSON.stringify(ChatState.messages));
    },

    // 从存储加载
    load: () => {
        try {
            const data = Storage.get(CONFIG.STORAGE_KEYS.CHAT_HISTORY, "[]");
            const parsed = JSON.parse(data);
            // P3 共识(glm+qwen): 刷新/关闭页面时在途回复的 processing 占位已被持久化,
            // 原样恢复会永久显示「思考中」——归一为 error 提示重试; 同时拒绝非数组脏数据。
            ChatState.messages = (Array.isArray(parsed) ? parsed : [])
                .filter((msg) => msg && typeof msg === "object")
                .map((msg) => (msg.status === "processing"
                    ? { ...msg, status: "error", content: "⚠️ 回复中断（页面刷新/关闭），请重试。" }
                    : msg));
        } catch (error) {
            console.warn("[LD-Notion] 聊天历史加载失败:", error);
            ChatState.messages = [];
        }
    },

    // 清空对话
    clear: () => {
        ChatState.messages = [];
        ChatState.context = {};
        ChatState.save();
        emit("chat:state-changed", { mode: "render" });
    },
};

// ═══════════════════════════════════════════════════════
// 🎯 Intent Patterns & Rules — 意图分类规则
// ═══════════════════════════════════════════════════════
const { QUICK_INTENT_PATTERNS, QUICK_INTENT_RULES } = require("./quick-intent"); // M3 波次6: 提取至 ai/quick-intent.js

// AI 助手模块
// ===========================================
// ===========================================
// AI Agent 工具定义
// ===========================================
// ═══════════════════════════════════════════════════════
// 🔧 Agent Tools — AI Agent 工具定义
// ═══════════════════════════════════════════════════════
// AI_AGENT_TOOLS 已迁移至 src/ai/AgentTools.js（W6-1 ARCH-002）。
// 块内 AIAssistant./AIService. 引用经 lazy accessor 解循环；本文件顶部已 require 并 re-export。
// ===========================================
// AI Handlers — 意图执行处理器
// ===========================================
// ═══════════════════════════════════════════════════════
// 📨 AI Handlers — 消息处理与工具调度
// ═══════════════════════════════════════════════════════
// AIHandlers 已迁移至 src/ai/Handlers.js（W6-2 ARCH-001/004）。
// Object.assign(AIAssistant, AIHandlers) mixin 机制保留——本行下方 4758 行处仍执行，
// 32 方法经 mixin 进 AIAssistant，38 处调用点 + 模块级初始化零改动。
// ═══════════════════════════════════════════════════════
// 🧠 AI Assistant — 对话协调与流程控制
// ═══════════════════════════════════════════════════════
const AIAssistant = {
    // 意图类型
    INTENTS: {
        QUERY: "query",           // 查询/统计
        SEARCH: "search",         // 搜索（数据库内）
        WORKSPACE_SEARCH: "workspace_search",  // 工作区搜索（全局）
        CLASSIFY: "classify",     // 分类单个
        BATCH_CLASSIFY: "batch_classify",  // 批量分类
        UPDATE: "update",         // 更新属性
        MOVE: "move",             // 移动页面
        COPY: "copy",             // 复制页面
        CREATE_DATABASE: "create_database",  // 创建数据库
        WRITE_CONTENT: "write_content",      // AI 生成内容追加到页面
        EDIT_CONTENT: "edit_content",        // AI 改写页面内容
        TRANSLATE_CONTENT: "translate_content", // AI 翻译页面内容
        AI_AUTOFILL: "ai_autofill",          // 批量 AI 属性填充
        ASK: "ask",                          // 全局问答（RAG）
        AGENT_TASK: "agent_task",            // Agent 自主代理
        DEEP_RESEARCH: "deep_research",      // 深度研究
        TEMPLATE_OUTPUT: "template_output",  // AI 模板输出
        SUMMARIZE: "summarize",              // 总结/摘要
        BRAINSTORM: "brainstorm",            // 头脑风暴/创意生成
        PROOFREAD: "proofread",              // 校对/纠错/润色
        BATCH_TRANSLATE: "batch_translate",    // 批量翻译数据库
        EXTRACT_TO_DB: "extract_to_database",  // 内容提取为数据库
        GENERATE_PAGES: "generate_pages",      // 多页面结构化生成
        BATCH_ANALYZE: "batch_analyze",        // 批量页面分析
        BOOKMARK_IMPORT: "bookmark_import",    // 导入浏览器书签
        HELP: "help",             // 帮助
        COMPOUND: "compound",     // 组合指令
        UNKNOWN: "unknown"        // 未知
    },

    _formatUserSummary: formatHelpers._formatUserSummary,

    _collectWorkspaceUsers: async (apiKey, limit = 20) => {
        const users = [];
        const seenCursors = new Set();
        const MAX_USER_PAGES = 50;
        let cursor = null;
        let pageCount = 0;

        while (users.length < limit && pageCount < MAX_USER_PAGES) {
            const response = await NotionAPI.getUsers(cursor, apiKey);
            users.push(...(response.results || []));
            pageCount++;
            const nextCursor = response.has_more ? response.next_cursor : null;
            if (!nextCursor || seenCursors.has(nextCursor)) break;
            seenCursors.add(nextCursor);
            cursor = nextCursor;
        }

        return users.slice(0, limit);
    },

    _resolveUserIdentity: async (userId, query, apiKey, limit = 100) => {
        if (userId) {
            return await NotionAPI.getUser(userId.replace(/-/g, ""), apiKey);
        }

        const keyword = String(query || "").trim().toLowerCase();
        if (!keyword) return null;

        const users = await AIAssistant._collectWorkspaceUsers(apiKey, limit);
        let partial = null;

        for (const user of users) {
            const name = String(user.name || "").trim().toLowerCase();
            const email = String(user.person?.email || "").trim().toLowerCase();

            if (name === keyword || email === keyword) return user;
            if (!partial && (name.includes(keyword) || email.includes(keyword))) {
                partial = user;
            }
        }

        return partial;
    },

    _formatCommentSummary: formatHelpers._formatCommentBullet,

    _buildStructuredResultText: (payload = {}) => resultHelpers._buildStructuredResultText(payload),

    _isStructuredResult: (value) => resultHelpers._isStructuredResult(value),

    _inferStructuredResultStatus: (text) => resultHelpers._inferStructuredResultStatus(String(text || "")),

    _createStructuredResult: ({ status = "success", title = "", summary = "", fields = [], bullets = [], text = "", source = "intent", name = "" } = {}) => {
        const normalizedFields = Array.isArray(fields)
            ? fields.map(({ label, value }) => ({ label: String(label || ""), value }))
            : [];
        const normalizedBullets = Array.isArray(bullets)
            ? bullets.map((item) => String(item))
            : [];
        const normalizedSummary = String(summary || "").trim();
        const finalText = String(text || "").trim() || AIAssistant._buildStructuredResultText({
            title,
            summary: normalizedSummary,
            fields: normalizedFields,
            bullets: normalizedBullets,
        });

        return {
            type: "assistant_result",
            version: 1,
            source,
            name,
            status,
            title: String(title || ""),
            summary: normalizedSummary,
            fields: normalizedFields,
            bullets: normalizedBullets,
            text: finalText,
        };
    },

    _formatToolResult: ({ status = "success", ...payload } = {}) => {
        return AIAssistant._createStructuredResult({
            ...payload,
            status,
            source: "tool",
        });
    },

    _normalizeExecutionResult: (result, { source = "intent", name = "", status } = {}) => {
        if (AIAssistant._isStructuredResult(result)) {
            return AIAssistant._createStructuredResult({
                ...result,
                source: result.source || source,
                name: result.name || name,
                status: result.status || status || "success",
            });
        }

        const text = String(result ?? "").trim();
        return AIAssistant._createStructuredResult({
            status: status || AIAssistant._inferStructuredResultStatus(text),
            source,
            name,
            summary: text,
            text,
        });
    },

    _resultToText: (result) => AIAssistant._normalizeExecutionResult(result).text,

    _resultToAgentPayload: (result) => {
        // v3.14.6 (S-08): 回喂模型前脱敏 —— 错误信息/reason 可携带凭证片段, 不回显
        const payload = CredentialVault.redactText(JSON.stringify(AIAssistant._normalizeExecutionResult(result), null, 2));
        // P4 共识(qwen): 工具结果无大小上限, 大结果(如全库页面列表)会撑爆后续请求体
        const MAX_PAYLOAD_CHARS = 20000;
        return payload.length > MAX_PAYLOAD_CHARS
            ? `${payload.slice(0, MAX_PAYLOAD_CHARS)}\n…（工具结果过长已截断 ${payload.length - MAX_PAYLOAD_CHARS} 字符）`
            : payload;
    },

    _isErrorResult: (result) => AIAssistant._normalizeExecutionResult(result).status === "error",

    _buildPageIconPayload: (args = {}) => {
        const iconEmoji = AISchema.validateEmoji(args.icon_emoji || "");
        const iconUrlRaw = String(args.icon_url || "").trim();
        const clearIcon = !!args.clear_icon;

        if (clearIcon) return null;
        if (iconEmoji) return payloadBuilders._buildPageIconPayload("emoji", iconEmoji);
        // icon_url 来自 AI 输出（prompt injection 面），经共享 payloadBuilders + UrlValidator 校验
        if (iconUrlRaw) {
            const payload = payloadBuilders._buildPageIconPayload("external", iconUrlRaw);
            if (!payload) {
                console.warn("[LD-Notion] AI 返回的 icon_url 未通过安全校验，已跳过:", iconUrlRaw.slice(0, 80));
                return undefined;
            }
            return payload;
        }
        return undefined;
    },

    _buildPageCoverPayload: (args = {}) => {
        const coverUrlRaw = String(args.cover_url || "").trim();
        const clearCover = !!args.clear_cover;

        if (clearCover) return null;
        // cover_url 同 icon_url，经共享 payloadBuilders + UrlValidator 校验防 SSRF。校验失败跳过。
        if (coverUrlRaw) {
            const payload = payloadBuilders._buildPageCoverPayload(coverUrlRaw);
            if (!payload) {
                console.warn("[LD-Notion] AI 返回的 cover_url 未通过安全校验，已跳过:", coverUrlRaw.slice(0, 80));
                return undefined;
            }
            return payload;
        }
        return undefined;
    },

    _normalizeNotionProperties: (rawProperties = {}) => {
        const properties = {};
        for (const [rawKey, value] of Object.entries(rawProperties || {})) {
            // key 来自 AI 输出，经 schema 校验（白名单+截断+拒 Notion 保留名），ISS-20260723-009 M1
            const key = AISchema.validatePropertyName(rawKey);
            if (!key || value === undefined) continue;

            if (value && typeof value === "object" && !Array.isArray(value)) {
                // 对象值经白名单清洗：仅允许 title/rich_text/number/select 等，
                // 拒 relation/people/files/created_by/created_time 等系统/关联字段（M2）
                const cleaned = AISchema.sanitizeObjectValue(value);
                if (cleaned) {
                    // M3（ISS-009 消费点补全）：对象值内的标量再按 type 校验/截断，
                    // 与 _buildPropertyValuePayload 一致——url/email/phone_number 走 validatePropertyValue
                    // 截断 + 基本 http(s) 校验（url 类），防 AI 注入 javascript: 等协议污染 Notion url 属性。
                    for (const propType of Object.keys(cleaned)) {
                        const scalar = cleaned[propType];
                        if (propType === "url" || propType === "email" || propType === "phone_number") {
                            const validated = AISchema.validatePropertyValue(scalar, propType);
                            if (validated !== null && validated !== "") {
                                cleaned[propType] = validated;
                            } else {
                                delete cleaned[propType];
                            }
                        }
                    }
                    if (Object.keys(cleaned).length > 0) properties[key] = cleaned;
                }
                continue;
            }

            if (Array.isArray(value)) {
                const options = value.map(v => String(v || "").trim()).filter(Boolean)
                    .map((v) => v.slice(0, 100)).map(name => ({ name }));
                if (options.length > 0) {
                    properties[key] = { multi_select: options };
                }
                continue;
            }

            if (typeof value === "number") {
                // 拒 Infinity/NaN/超大数（M2: Number('Infinity')→Infinity 无 isFinite 闸门）
                if (!isFinite(value) || Math.abs(value) > 1e15) continue;
                properties[key] = { number: value };
                continue;
            }

            if (typeof value === "boolean") {
                properties[key] = { checkbox: value };
                continue;
            }

            properties[key] = {
                rich_text: [{ type: "text", text: { content: String(value).slice(0, 2000) } }]
            };
        }

        return properties;
    },

    _buildPropertyValuePayload: (value, type = "text") => {
        // 经 schema 校验+截断后统一委托 payloadBuilders（含 url SSRF 校验 / email / phone_number）
        const v = AISchema.validatePropertyValue(value, type);
        return payloadBuilders._buildPropertyValuePayload(type, v);
    },

    _buildPageMetaPayload: (args = {}) => {
        const payload = {};
        const icon = AIAssistant._buildPageIconPayload(args);
        const cover = AIAssistant._buildPageCoverPayload(args);
        if (icon !== undefined) payload.icon = icon;
        if (cover !== undefined) payload.cover = cover;
        if (typeof args.is_locked === "boolean") payload.is_locked = args.is_locked;
        return payload;
    },

    _buildPageUpdatePayloads: (params = {}) => {
        const propertyUpdates = {};
        if (params.updates && typeof params.updates === "object") {
            Object.assign(propertyUpdates, AIAssistant._normalizeNotionProperties(params.updates));
        }
        if (params.property) {
            if (params.value === undefined || params.value === null) {
                return { error: "更新属性时必须提供 value。" };
            }
            // P4 收敛(c03): 属性名走白名单校验 —— __proto__/constructor 作为普通对象下标会走原型链,
            // 既污染原型又静默丢更新(不是自有属性)
            const propName = AISchema.validatePropertyName(params.property);
            if (!propName) {
                return { error: `属性名不合法：${String(params.property).slice(0, 60)}` };
            }
            propertyUpdates[propName] = AIAssistant._buildPropertyValuePayload(params.value, params.type || "text");
        }

        const metaPayload = AIAssistant._buildPageMetaPayload(params);
        if (Object.keys(propertyUpdates).length === 0 && Object.keys(metaPayload).length === 0) {
            return { error: "请提供可更新内容。可更新属性，或传入 icon_emoji/icon_url/cover_url/is_locked 等元数据。" };
        }

        return { propertyUpdates, metaPayload };
    },

    _applyPageUpdatesToTargets: async (targets, params, settings) => {
        const built = AIAssistant._buildPageUpdatePayloads(params);
        if (built.error) {
            throw new Error(built.error);
        }

        const { propertyUpdates, metaPayload } = built;
        const delay = Storage.get(CONFIG.STORAGE_KEYS.REQUEST_DELAY, CONFIG.DEFAULTS.requestDelay);
        let success = 0;
        let failed = 0;

        for (let i = 0; i < targets.length; i++) {
            const target = targets[i];
            try {
                if (Object.keys(propertyUpdates).length > 0) {
                    await AIAssistant._executeGuardedPageWrite("updatePage", target,
                        () => NotionAPI.updatePage(target.id, propertyUpdates, settings.notionApiKey),
                        settings
                    );
                }
                if (Object.keys(metaPayload).length > 0) {
                    await AIAssistant._executeGuardedPageWrite("updatePage", target,
                        () => NotionAPI.updatePageMeta(target.id, metaPayload, settings.notionApiKey),
                        settings
                    );
                }
                success++;
            } catch (error) {
                console.warn("[LD-Notion] 页面元数据更新失败:", error);
                failed++;
            }

            if (i < targets.length - 1) {
                await Utils.sleep(delay);
            }
        }

        return { success, failed, propertyUpdates, metaPayload };
    },

    _extractBlockPlainText: blockHelpers._extractBlockPlainText,

    _formatBlockSummary: (block, depth = 0) => {
        const id = block.id?.replace(/-/g, "") || "";
        const type = block.type || "unknown";
        const text = AIAssistant._extractBlockPlainText(block).replace(/\s+/g, " ").trim();
        const indent = "  ".repeat(depth);
        return `${indent}- [${type}] ${text || "(无文本内容)"}${block.has_children ? " [+children]" : ""}${id ? ` (id: ${id})` : ""}`;
    },

    _buildBlockUpdatePayload: (block, content, options = {}) => {
        // W4 (MAINT-005): 实现已迁移至 src/ai/BlockConverter.js，此处为向后兼容转发壳。
        return BlockConverter.buildBlockUpdatePayload(block, content, options);
    },

    _collectBlockTree: async (rootBlockId, apiKey, maxNodes = 50, maxDepth = 2) => {
        const collected = [];
        const MAX_BLOCK_PAGES = 50;

        const walk = async (blockId, depth) => {
            if (collected.length >= maxNodes) return;

            const seenCursors = new Set();
            let cursor = null;
            let pageCount = 0;
            do {
                const response = await NotionAPI.fetchBlocks(blockId, cursor, apiKey);
                const blocks = response.results || [];
                for (const block of blocks) {
                    collected.push({
                        ...block,
                        _depth: depth,
                    });
                    if (collected.length >= maxNodes) return;
                    if (block.has_children && depth + 1 < maxDepth) {
                        await walk(block.id, depth + 1);
                        if (collected.length >= maxNodes) return;
                    }
                }
                pageCount++;
                const nextCursor = response.has_more ? response.next_cursor : null;
                if (!nextCursor || seenCursors.has(nextCursor)) {
                    cursor = null;
                } else {
                    seenCursors.add(nextCursor);
                    cursor = nextCursor;
                }
            } while (cursor && collected.length < maxNodes && pageCount < MAX_BLOCK_PAGES);
        };

        await walk(rootBlockId, 0);
        return collected;
    },

    _resolvePageTargets: async (params, settings) => {
        const {
            page_ids,
            page_id,
            page_name,
            page_title,
            database_name,
            database_id,
            limit = 20,
        } = params || {};

        const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));

        if (Array.isArray(page_ids) && page_ids.length > 0) {
            const targets = [];
            for (const rawId of page_ids.slice(0, safeLimit)) {
                const parsedId = Utils.extractNotionId(rawId) || String(rawId).replace(/-/g, "");
                if (!parsedId) continue;
                try {
                    const page = await NotionAPI.fetchPage(parsedId, settings.notionApiKey);
                    targets.push({
                        id: parsedId,
                        name: Utils.getPageTitle(page, parsedId),
                        raw: page,
                    });
                } catch (error) {
                    console.warn(`[LD-Notion] 页面获取失败: ${parsedId}`, error);
                    targets.push({
                        id: parsedId,
                        name: parsedId,
                        raw: null,
                    });
                }
            }
            return targets;
        }

        if (page_id || page_name) {
            const resolved = await AIAssistant._resolvePageId(page_name, page_id, settings.notionApiKey);
            if (resolved?.error) return resolved;
            if (!resolved) return null;
            return [{ id: resolved.id, name: resolved.name }];
        }

        let source = null;
        if (database_id || database_name) {
            source = await AIAssistant._resolveDatabaseId(database_name, database_id, settings.notionApiKey);
            if (source?.error) return source;
        } else if (settings.notionDatabaseId) {
            source = { id: settings.notionDatabaseId.replace(/-/g, ""), name: "已配置的数据库" };
        }

        if (!source) return null;

        const pages = await AIAssistant._fetchSourcePages(source.id, settings.notionApiKey, page_title);
        return pages.slice(0, safeLimit).map((page) => ({
            id: page.id?.replace(/-/g, "") || "",
            name: Utils.getPageTitle(page),
            raw: page,
        }));
    },

    _buildQuickIntentContext: (userMessage) => {
        const text = String(userMessage || "").trim();
        if (!text) return null;

        const quotedTexts = Utils.extractQuotedTexts(text);
        const blockMatch = text.match(QUICK_INTENT_PATTERNS.blockId);
        const commentMatch = text.match(QUICK_INTENT_PATTERNS.commentId);
        const notionUrlMatch = text.match(QUICK_INTENT_PATTERNS.notionUrl);
        const urlMatch = text.match(QUICK_INTENT_PATTERNS.url);
        const emojiMatch = text.match(QUICK_INTENT_PATTERNS.emoji);
        const commentReplyTail = text.match(QUICK_INTENT_PATTERNS.commentReplyTail);
        const quoted = Utils.extractQuotedText(text);
        const commentReplyContent = quoted || String(commentReplyTail?.[2] || "").trim();

        return {
            text,
            quoted,
            quotedTexts,
            firstQuoted: quotedTexts[0] || "",
            lastQuoted: quotedTexts[quotedTexts.length - 1] || "",
            hasMultipleQuotedTexts: quotedTexts.length >= 2,
            blockId: blockMatch ? blockMatch[1] : "",
            commentId: commentMatch ? commentMatch[1] : "",
            notionUrl: notionUrlMatch ? notionUrlMatch[0] : "",
            rawNotionId: Utils.extractNotionId(text),
            url: urlMatch ? urlMatch[0] : "",
            emoji: emojiMatch ? emojiMatch[0] : "",
            commentReplyContent,
            hasReplyVerb: QUICK_INTENT_PATTERNS.replyVerb.test(text),
            hasCommentReadVerb: QUICK_INTENT_PATTERNS.commentReadVerb.test(text),
            hasRestoreVerb: QUICK_INTENT_PATTERNS.restoreVerb.test(text),
            hasArchiveVerb: QUICK_INTENT_PATTERNS.archiveVerb.test(text),
            hasUnlockVerb: QUICK_INTENT_PATTERNS.unlockVerb.test(text),
            hasLockVerb: QUICK_INTENT_PATTERNS.lockVerb.test(text),
            hasIconKeyword: QUICK_INTENT_PATTERNS.iconKeyword.test(text),
            hasCoverKeyword: QUICK_INTENT_PATTERNS.coverKeyword.test(text),
            hasMarkdownKeyword: QUICK_INTENT_PATTERNS.markdownKeyword.test(text),
            hasDatabaseKeyword: QUICK_INTENT_PATTERNS.databaseKeyword.test(text),
            hasPageKeyword: QUICK_INTENT_PATTERNS.pageKeyword.test(text),
            hasSchemaKeyword: QUICK_INTENT_PATTERNS.schemaKeyword.test(text),
            hasDetailKeyword: QUICK_INTENT_PATTERNS.detailKeyword.test(text),
            hasBlockUpdateVerb: QUICK_INTENT_PATTERNS.blockUpdateVerb.test(text),
            hasAppendVerb: QUICK_INTENT_PATTERNS.appendVerb.test(text),
            hasBlockStructurePhrase: QUICK_INTENT_PATTERNS.blockStructurePhrase.test(text),
            hasObjectReadVerb: QUICK_INTENT_PATTERNS.objectReadVerb.test(text),
            hasRawIdReadVerb: QUICK_INTENT_PATTERNS.rawIdReadVerb.test(text),
            hasAfterBlockKeyword: QUICK_INTENT_PATTERNS.afterBlockKeyword.test(text),
            hasPageCommentReadIntent: QUICK_INTENT_PATTERNS.commentKeyword.test(text) && QUICK_INTENT_PATTERNS.commentReadKeyword.test(text),
            hasBlockStructureIntent: !!blockMatch || QUICK_INTENT_PATTERNS.blockStructurePhrase.test(text),
        };
    },

    _matchesQuickIntentRule: (rule, ctx) => {
        if ((rule.requires || []).some((key) => !ctx[key])) {
            return false;
        }
        if ((rule.rejects || []).some((key) => !!ctx[key])) {
            return false;
        }
        if (typeof rule.when === "function" && !rule.when(ctx)) {
            return false;
        }
        return true;
    },

    quickParseIntent: (userMessage) => {
        return AIAssistant.IntentMatcher.parse(userMessage);
    },

    // ===========================================
    // Agent 工具注册表
    // ===========================================
    AGENT_TOOLS: AI_AGENT_TOOLS,

    // 获取帮助信息
    getHelpMessage: () => {
        const personaName = Storage.get(CONFIG.STORAGE_KEYS.AGENT_PERSONA_NAME, CONFIG.DEFAULTS.agentPersonaName);
        return `🤖 **我是${personaName}**

直接用自然语言告诉我你想做什么。我现在稳定支持这些命令类别：

1. 工作区检索与对象查看
- "搜索关于 Docker 的内容"
- "查看这个 Notion 链接"
- "查看“知识库”数据库结构"
- "查看“项目计划”页面详情"
- "查看“项目计划”页面块结构"
- "读取“项目计划”页面 Markdown"

2. 评论与协作
- "查看“项目计划”页面评论"
- "查看 comment_xxx 这条评论"
- "回复 comment_xxx：收到，我来补充"
- "列出当前工作区可见用户"

3. 页面与块编辑
- "在“项目计划”页面末尾插入一段说明"
- "在 block_xxx 后插入“新增列表”"
- "把 block_xxx 改成“新的段落内容”"
- "把 equation 块 block_xxx 改成 E=mc^2"
- "把 bookmark / embed 块 block_xxx 改成新的 URL"
- "把“项目计划”页面换成 🚀 图标并加封面"

4. 页面整理与批量操作
- "归档“旧版方案”"
- "恢复“项目计划”"
- "创建一个叫“周报”的页面"
- "自动分类所有未分类的帖子"
- "归档标题包含旧版的所有页面"

5. 跨源导入与 AI 工作流
- "关于 Docker 的帖子都说了什么？"
- "深入研究一下关于 AI 的所有内容"
- "总结一下 xxx 页面的内容"
- "校对一下 xxx 页面的拼写和语法"
- "把整个数据库翻译成英文"
- "把这个页面的笔记提取为数据库"
- "为新员工创建入职指南（含子页面）"
- "导入浏览器书签"

说明：
- 直达快捷目前重点覆盖页面、块、评论和 Notion 对象；数据库直达短语目前以“结构 / 属性 / 字段 / 详情”为主。
- 我会自动选择合适的工具，并在复杂任务里分步执行。
- 只读 / 标准 / 高级 / 管理员四级权限仍然生效；移动、复制、整页 Markdown 替换、创建数据库等操作需要更高权限。`;
    },

    _SETTINGS_ADAPTERS: {},
    _defaultSettingsProvider: null,

    // 由 UI 层显式注册默认表单读取提供者，消除 ai → ui 反向依赖边
    registerDefaultSettingsProvider: (provider) => {
        AIAssistant._defaultSettingsProvider = typeof provider === "function" ? provider : null;
    },

    _getDefaultSettings: () => {
        if (typeof AIAssistant._defaultSettingsProvider === "function") {
            const provided = AIAssistant._defaultSettingsProvider();
            if (provided) return provided;
        }
        const exportState = TargetState.getExportState();
        return {
            notionApiKey: NotionOAuth.getAccessToken(""),
            notionDatabaseId: exportState.databaseId,
            aiApiKey: Storage.get(CONFIG.STORAGE_KEYS.AI_API_KEY, ""),
            aiService: Storage.get(CONFIG.STORAGE_KEYS.AI_SERVICE, CONFIG.DEFAULTS.aiService),
            aiModel: Storage.get(CONFIG.STORAGE_KEYS.AI_MODEL, ""),
            aiBaseUrl: Storage.get(CONFIG.STORAGE_KEYS.AI_BASE_URL, ""),
            categories: Utils.parseAICategories(
                Storage.get(CONFIG.STORAGE_KEYS.AI_CATEGORIES, CONFIG.DEFAULTS.aiCategories)
            ),
        };
    },

    registerSettingsAdapter: (name, adapter) => {
        if (!name || !adapter || typeof adapter.getSettings !== "function") {
            throw new Error("设置适配器必须提供名称和 getSettings 方法");
        }
        AIAssistant._SETTINGS_ADAPTERS[name] = {
            isActive: typeof adapter.isActive === "function" ? adapter.isActive : () => true,
            getSettings: adapter.getSettings,
        };
        return AIAssistant._SETTINGS_ADAPTERS[name];
    },

    unregisterSettingsAdapter: (name) => {
        delete AIAssistant._SETTINGS_ADAPTERS[name];
    },

    getActiveSettingsAdapter: () => {
        for (const [name, adapter] of Object.entries(AIAssistant._SETTINGS_ADAPTERS)) {
            try {
                if (adapter.isActive()) {
                    return { name, adapter };
                }
            } catch (error) {
                console.warn(`[LD-Notion] 设置适配器异常: ${name}`, error);
                // 适配器异常时回退到默认设置
            }
        }
        return null;
    },

    // 获取 AI 设置
    getSettings: () => {
        const activeAdapter = AIAssistant.getActiveSettingsAdapter();
        if (activeAdapter) {
            const adaptedSettings = activeAdapter.adapter.getSettings({
                getDefaultSettings: AIAssistant._getDefaultSettings
            });
            if (adaptedSettings) {
                return adaptedSettings;
            }
        }
        return AIAssistant._getDefaultSettings();
    },

    // 检查配置是否完整
    checkConfig: (settings, requireDatabase = true) => {
        if (!settings.notionApiKey) {
            return { valid: false, error: "请先配置 Notion API Key" };
        }
        if (requireDatabase && !settings.notionDatabaseId) {
            return { valid: false, error: "请先配置 Notion 数据库 ID（或使用「工作区搜索」功能）" };
        }
        if (!settings.aiApiKey) {
            return { valid: false, error: "请先配置 AI API Key" };
        }
        return { valid: true };
    },

    // 解析用户意图
    parseIntent: async (userMessage, settings) => {
        const systemPrompt = `你是一个 Notion 全功能助手。分析用户指令，返回 JSON 格式。

用户可能想执行以下操作之一：
1. query - 查询统计（如：有多少帖子、统计分类数量、显示最新帖子）
2. search - 在配置的数据库内搜索（如：搜索关于xxx的帖子、找作者是xxx的）
3. workspace_search - 在整个工作区搜索（如：全局搜索xxx、在工作区搜索、搜索所有页面、列出所有数据库）
4. classify - 分类单个（如：把这个帖子分类为技术）
5. batch_classify - 批量分类（如：自动分类所有未分类的帖子）
6. update - 更新页面属性或元数据（如：把xxx标记为重要、给xxx页面换封面、锁定xxx页面）
7. move - 移动页面到另一个数据库（如：把A数据库的帖子移到B数据库、把标题包含xxx的帖子移到B数据库）
8. copy - 复制页面到另一个数据库（如：把A数据库的帖子复制到B数据库、复制标题包含xxx的帖子到B数据库）
9. create_database - 创建新数据库（如：创建一个叫xxx的数据库、新建数据库、在xxx页面下创建数据库）
10. write_content - AI 生成新内容追加到指定页面（如：在xxx页面写一段关于Docker的介绍、给xxx页面添加内容）
11. edit_content - AI 改写页面现有内容（如：把xxx页面的内容改得更简洁、润色xxx页面）
12. translate_content - AI 翻译页面内容（如：把xxx页面翻译成英文、翻译xxx页面为日文）
13. ai_autofill - 批量 AI 属性填充（如：给所有帖子生成AI摘要、提取所有帖子的关键词、翻译所有帖子标题）
14. ask - 全局问答，AI 综合回答问题（如：关于Docker的帖子都说了什么、总结最近的帖子）
15. agent_task - Agent 自主规划并执行复杂任务（如：帮我整理所有帖子并生成摘要、自动分类后移到不同数据库）
16. deep_research - 深入研究特定主题，多关键词搜索后生成结构化研究报告（如：深入研究一下关于AI的所有内容、帮我调研xxx、综合分析xxx主题）
17. template_output - 使用AI输出模板生成内容（如：用周报模板总结xxx、用SWOT模板分析xxx、用摘要提纲模板整理xxx）
18. summarize - 总结/摘要页面内容（如：总结一下xxx页面、帮我概括xxx的内容、给xxx生成摘要）
19. brainstorm - 头脑风暴/创意生成（如：给我一些关于xxx的创意、围绕xxx做头脑风暴、帮我想10个xxx的方案）
20. proofread - 校对/纠正页面的拼写、语法和表达（如：校对一下xxx页面、帮我检查xxx的拼写和语法、纠正xxx页面的错误）
21. batch_translate - 批量翻译数据库中所有页面（如：把整个数据库翻译成日文、翻译xxx数据库的所有页面为英文）
22. extract_to_database - 从页面内容中提取结构化信息生成数据库（如：把这个页面的笔记转为数据库、从头脑风暴便利贴创建路线图数据库、把待办事项提取为任务数据库）
23. generate_pages - 生成多页面结构化内容（如：创建入职指南含子页面、生成竞品分析报告、创建包含多个部分的项目文档）
24. batch_analyze - 批量分析数据库中的页面并生成综合报告（如：分析团队项目生成周报、分析所有帖子找出趋势、综合分析数据库内容）
25. compound - 用户指令包含两个及以上需按顺序执行的不同操作（如：先分类再移动、分类后移到B数据库）
26. bookmark_import - 导入浏览器书签到 Notion（如：导入书签、同步浏览器收藏、把Chrome书签导入到Notion、整理我的书签）
27. fetch_notion_object - 按页面/数据库名称、URL 或 ID 读取对象详情（如：查看这个 Notion 链接、读取这个页面对象）
28. fetch_page_blocks - 查看页面或块的块结构（如：查看 xxx 页面的块结构、列出这个 block 的子块）
29. get_comment - 读取单条评论详情（如：查看 comment_xxx 这条评论）
30. create_comment - 创建评论或回复已有评论（如：在 xxx 页面评论“请补充示例”、回复 comment_xxx）
31. append_block_children - 向页面或块插入内容块（如：在 xxx 页面末尾插入一段说明、在 block_xxx 后插入列表）
32. update_block_content - 更新常见可编辑块内容（如：把 block_xxx 改成“新的内容”、把 equation 块改成公式、把 bookmark/embed 块改成新 URL）
33. update_page - 更新单个页面的属性或元数据（如：把 xxx 标记为重要、给 xxx 页面换封面）
34. batch_update_pages - 批量更新多个页面（如：把标题包含旧版的页面全部标记为归档）
35. archive_page - 归档页面（如：归档 xxx 页面、归档标题包含旧版的所有页面）
36. restore_page - 恢复已归档页面（如：恢复 xxx 页面）
37. help - 帮助（如：帮助、你能做什么）
38. unknown - 无法理解

注意区分 search 和 workspace_search：
- search: 用户想在配置的帖子数据库中搜索
- workspace_search: 用户明确提到"工作区"、"全局"、"所有页面"、"所有数据库"等，或者想搜索数据库以外的内容

注意区分 move 和 copy：
- move: 用户想把页面从一个数据库移动到另一个数据库（原数据库的页面会消失）
- copy: 用户想把页面复制到另一个数据库（原数据库的页面保留）
- 关键词提示：移动/移/搬/转移 → move；复制/拷贝/副本/备份到 → copy

注意区分 ask 和 search：
- ask: 用户想让 AI 综合分析并回答问题（如"关于Docker的帖子都说了什么"、"总结一下"）
- search: 用户想列出搜索结果（如"搜索Docker相关的帖子"）

注意区分 agent_task 和 compound：
- agent_task: 用户给出高层目标，让 AI 自己规划步骤（如"帮我整理所有帖子"）
- compound: 用户明确给出了顺序步骤（如"先分类再移动"）

注意区分 write_content 和 edit_content：
- write_content: 生成新内容追加到页面（如"写一段介绍"、"添加内容"）
- edit_content: 改写页面现有内容（如"改写"、"润色"、"让它更简洁"）

注意区分 deep_research 和 ask：
- deep_research: 用户想要深入、系统地研究某个主题（如"深入研究xxx"、"调研xxx"、"综合分析xxx"、"全面了解xxx"）
- ask: 用户想要简单问答（如"关于Docker的帖子说了什么"、"总结一下"）
- 关键词提示：研究/调研/深入/综合分析/全面了解/深度分析 → deep_research

注意区分 template_output 和 write_content：
- template_output: 用户明确提到模板或使用预设格式（如"用周报模板"、"用SWOT模板"、"按提纲模板"）
- write_content: 用户想要自由生成内容（如"写一段介绍"、"添加xxx内容"）

注意区分 summarize 和 ask：
- summarize: 用户想要对特定页面生成结构化摘要（如"总结一下xxx页面"、"概括xxx的内容"、"给xxx生成摘要"）
- ask: 用户想要综合多个页面回答问题（如"关于Docker的帖子都说了什么"）
- 关键词提示：总结/概括/摘要/归纳/提炼 + 指定页面 → summarize

注意区分 brainstorm 和 ask：
- brainstorm: 用户想要围绕某主题进行创意发散（如"给我一些关于xxx的创意"、"帮我想10个方案"）
- ask: 用户想要基于工作区内容回答问题
- 关键词提示：创意/头脑风暴/想法/灵感/方案建议/点子 → brainstorm

注意区分 proofread 和 edit_content：
- proofread: 用户想要校对纠错（如"校对一下xxx页面"、"检查拼写和语法"、"纠正错误"）
- edit_content: 用户想要改写内容（如"改得更简洁"、"润色一下"、"换个风格"）
- 关键词提示：校对/纠错/拼写/语法/错别字/纠正 → proofread；润色/改写/重写/风格调整 → edit_content

注意区分 batch_translate 和 translate_content：
- batch_translate: 用户想翻译整个数据库的所有页面（如"把整个数据库翻译成日文"、"翻译所有页面"）
- translate_content: 用户想翻译单个页面（如"把xxx页面翻译成英文"）
- 关键词提示：整个/所有/批量 + 数据库/页面 + 翻译 → batch_translate

注意区分 extract_to_database 和 create_database：
- extract_to_database: 用户想从现有页面内容中提取结构化信息生成数据库（如"把笔记转为数据库"、"提取待办事项为任务"）
- create_database: 用户想创建一个空数据库或通用数据库（如"创建一个项目数据库"）
- 关键词提示：转换/提取/整理成数据库 + 提到源页面 → extract_to_database

注意区分 generate_pages 和 write_content：
- generate_pages: 用户想生成多页面结构化内容（如"创建入职指南含子页面"、"生成包含多个部分的报告"）
- write_content: 用户想在单个页面写入内容
- 关键词提示：多页面/子页面/包含多个部分/多章节/完整指南 → generate_pages

注意区分 batch_analyze 和 deep_research：
- batch_analyze: 用户想批量分析数据库中的多个页面并生成综合报告（如"分析所有项目页面"、"分析团队任务生成周报"）
- deep_research: 用户想深入研究某个主题（搜索 + 分析）
- 关键词提示：分析数据库/分析所有页面/团队分析/批量分析 → batch_analyze

compound 判断依据：
- 用户指令中含"先...再..."、"...之后..."、"...然后..."、"...后..."等顺序词，且涉及两个不同操作
- 单个操作不算 compound（如"移动帖子"只是 move）
- 同一操作的补充说明不算 compound（如"搜索 Docker 并显示前5条"只是 search）

返回格式（只返回 JSON，不要其他内容）：

单操作格式：
{
  "intent": "query|search|workspace_search|classify|batch_classify|update|move|copy|create_database|write_content|edit_content|translate_content|ai_autofill|ask|agent_task|deep_research|template_output|summarize|brainstorm|proofread|batch_translate|extract_to_database|generate_pages|batch_analyze|bookmark_import|fetch_notion_object|fetch_page_blocks|get_comment|create_comment|append_block_children|update_block_content|update_page|batch_update_pages|archive_page|restore_page|help|unknown",
  "params": {
"keyword": "搜索关键词（如有）",
"property": "要更新的属性名（如有）",
"value": "新值（如有）",
"type": "属性类型（text/select/multi_select/number/date/checkbox/title）",
"limit": 5,
"filter_field": "筛选字段（如 作者、分类）",
"filter_value": "筛选值",
"object_type": "page 或 database（workspace_search 时使用，默认不限）",
"source_database_name": "源数据库名称（move/copy 时，如用户提到了源数据库名称）",
"source_database_id": "源数据库ID（move/copy 时，如用户直接提供了ID）",
"target_database_name": "目标数据库名称（move/copy 时必填）",
"target_database_id": "目标数据库ID（move/copy 时，如用户直接提供了ID）",
"page_title": "要移动/复制的页面标题关键词（如用户指定了特定页面）",
"database_name": "要创建的数据库名称（create_database 时必填）",
"parent_page_name": "父页面名称（create_database 时可选，如用户提到了父页面）",
"parent_page_id": "父页面ID（create_database 时可选，如用户直接提供了ID）",
"content_prompt": "写作/编辑要求（write_content/edit_content 时使用）",
"page_name": "目标页面名称（write_content/edit_content/translate_content/update 时使用）",
"page_id": "目标页面ID（write_content/edit_content/translate_content/update 时，如用户直接提供了ID）",
"page_ids": ["批量更新/批量操作时的页面 ID 列表"],
"target_language": "翻译目标语言（translate_content 时使用，如英文、日文）",
"autofill_type": "AI属性类型（ai_autofill 时使用：summary/keywords/translation/custom）",
"property_name": "自定义属性名（ai_autofill 且 autofill_type=custom 时使用）",
"question": "问答问题（ask 时使用）",
"task_description": "Agent 任务描述（agent_task 时使用）",
"research_topic": "研究主题（deep_research 时使用）",
"template_name": "模板名称（template_output 时使用，如：周报/摘要提纲/SWOT分析/行动计划）",
"custom_context": "用户补充说明（template_output 时可选）",
"summary_style": "摘要风格（summarize 时使用：brief/detailed/bullet，默认brief）",
"brainstorm_topic": "头脑风暴主题（brainstorm 时使用）",
"brainstorm_count": 10,
"extraction_prompt": "提取要求描述（extract_to_database 时使用，描述要提取什么信息）",
"structure_prompt": "结构描述（generate_pages 时使用，描述需要生成的页面结构）",
"analysis_prompt": "分析要求（batch_analyze 时使用，描述分析目标和维度）",

"reference": "页面/数据库名称、URL 或 ID（fetch_notion_object 时使用）",
"block_id": "块 ID（fetch_page_blocks/update_block_content/append_block_children/create_comment 时可选）",
"comment_id": "评论 ID（get_comment/create_comment 时可选）",
"insert_position": "插入位置（append_block_children: end/after_block）",
"after_block_id": "目标块 ID（append_block_children 且 insert_position=after_block 时必填）",
"icon_emoji": "页面图标 emoji（update/create_page 时可选）",
"icon_url": "页面图标外链 URL（update/create_page 时可选）",
"cover_url": "页面封面 URL（update/create_page 时可选）",
"clear_icon": false,
"clear_cover": false,
"is_locked": false,
"classify": false,
"batch": true
  },
  "explanation": "你对用户意图的理解（中文简短说明）"
}

compound 格式（仅当 intent 为 compound 时使用）：
{
  "intent": "compound",
  "steps": [
{ "intent": "第一步的意图", "params": { ... }, "explanation": "第一步说明" },
{ "intent": "第二步的意图", "params": { ... }, "explanation": "第二步说明" }
  ],
  "explanation": "整体意图说明"
}`;

        try {
            const response = await AIService.requestChat(
                `${systemPrompt}\n\n<user_input>\n${isolateContent(userMessage)}\n</user_input>`,
                settings,
                800
            );

            // ISS-013: 统一走 parseAIJson 接缝（arch-013），消除手工 jsonMatch+JSON.parse 三段式。
            // validateIntentSchema 校验 intent 为 string（防非对象/非字符串注入）；白名单强校验 +
            // compound steps 截断仍由消费点 _resolveIntentExecutor + slice 做。
            const intentResult = AISchema.parseAIJson("intent", response);
            if (intentResult.ok) {
                const parsed = intentResult.value;
                // intent 白名单校验（ISS-20260723-009 L1）：未知 intent 降级为 unknown，
                // 避免 _resolveIntentExecutor 抛模糊错误。compound steps 加上限防 AI 注入超长循环。
                if (!AIAssistant._resolveIntentExecutor(parsed.intent)) {
                    return { intent: "unknown", explanation: `未识别的意图: ${parsed.intent}` };
                }
                if (parsed.intent === "compound") {
                    const steps = Array.isArray(parsed.steps) ? parsed.steps : [];
                    if (steps.length > 20) {
                        console.warn(`[LD-Notion] compound steps 超上限（${steps.length}），截断为 20`);
                        parsed.steps = steps.slice(0, 20);
                    }
                }
                return parsed;
            }
            console.warn("[LD-Notion] 意图 JSON 解析失败:", intentResult.reason);
            return { intent: "unknown", explanation: "无法解析响应" };
        } catch (error) {
            console.error("[LD-Notion] 解析意图失败:", error);
            return { intent: "unknown", explanation: error.message };
        }
    },

    _INTENT_HANDLER_MAP: {
        compound: "handleCompound",
        query: "handleQuery",
        search: "handleSearch",
        workspace_search: "handleWorkspaceSearch",
        classify: "handleClassify",
        batch_classify: "handleBatchClassify",
        update: "handleUpdate",
        move: "handleMove",
        copy: "handleCopy",
        create_database: "handleCreateDatabase",
        write_content: "handleWriteContent",
        edit_content: "handleEditContent",
        translate_content: "handleTranslateContent",
        ai_autofill: "handleAIAutofill",
        deep_research: "handleDeepResearch",
        template_output: "handleTemplateOutput",
        summarize: "handleSummarize",
        brainstorm: "handleBrainstorm",
        proofread: "handleProofread",
        batch_translate: "handleBatchTranslate",
        extract_to_database: "handleExtractToDatabase",
        generate_pages: "handleGeneratePages",
        batch_analyze: "handleBatchAnalyze",
        bookmark_import: "handleBookmarkImport",
        ask: "handleAsk",
        agent_task: "handleAgentTask",
        help: "getHelpMessage",
    },

    _INTENTS_REQUIRING_AGENT_LOOP: {
        ask: true,
        agent_task: true,
        help: true,
    },

    // 写操作意图 → OperationGuard 操作名映射，确保 LLM 直达意图与 Agent Loop 同享安全边界
    _INTENT_WRITE_GUARD_OPS: Object.freeze({
        classify: "updatePage",
        batch_classify: "updatePage",
        update: "updatePage",
        move: "movePage",
        copy: "duplicatePage",
        create_database: "createDatabase",
        write_content: "appendBlocks",
        edit_content: "updatePage",
        translate_content: "appendBlocks",
        ai_autofill: "updatePage",
        batch_translate: "updatePage",
        extract_to_database: "createDatabase",
        generate_pages: "agentTask",
        bookmark_import: "createDatabasePage",
        template_output: "appendBlocks",
    }),

    _executeGuardedIntentAction: async (guardOperation, intentName, intentResult, runAction) => {
        const { SyncLock } = require("../sync-lock");
        if (SyncLock.isExporting) {
            return AIAssistant._normalizeExecutionResult(
                `错误: 当前有导出/自动同步正在进行，已拒绝 "${intentName}" 操作以避免并发写入冲突，请稍后重试`,
                { source: "intent", name: intentName, status: "error" }
            );
        }
        const { GuardedWrite } = require("../security/guarded-write");
        const requireConfirm = Boolean(intentResult && (intentResult._fromLLM || intentResult.requireConfirm));
        try {
            return await OperationGuard.execute(guardOperation, async () => {
                return await GuardedWrite.withActorContext(
                    { actor: "ai", source: "ai-intent", trigger: "ai_intent_execution" },
                    runAction
                );
            }, {
                source: "ai-intent",
                actor: "ai",
                itemName: intentName,
                toolName: intentName,
                trigger: "ai_intent_execution",
                requireConfirm,
            });
        } catch (guardError) {
            if (guardError && guardError.message === "操作已取消") {
                return AIAssistant._normalizeExecutionResult(
                    `错误: 用户取消了 "${intentName}" 操作的执行`,
                    { source: "intent", name: intentName, status: "cancelled" }
                );
            }
            return AIAssistant._normalizeExecutionResult(`错误: ${guardError.message}`, {
                source: "intent",
                name: intentName,
                status: "error",
            });
        }
    },

    _resolveIntentExecutor: (intent) => {
        // P4 收敛(c03): 普通对象下标走原型链 —— intent="constructor" 返回函数, 绕过降级并抛异常
        const handlerName = Object.prototype.hasOwnProperty.call(AIAssistant._INTENT_HANDLER_MAP, intent)
            ? AIAssistant._INTENT_HANDLER_MAP[intent]
            : null;
        if (handlerName) {
            const writeGuardOp = Object.prototype.hasOwnProperty.call(AIAssistant._INTENT_WRITE_GUARD_OPS, intent)
                ? AIAssistant._INTENT_WRITE_GUARD_OPS[intent]
                : null;
            return {
                source: "intent",
                name: intent,
                execute: async (intentResult, settings) => {
                    if (intent === "compound") {
                        return await AIAssistant.handleCompound(intentResult, settings);
                    }
                    if (handlerName === "getHelpMessage") {
                        return AIAssistant.getHelpMessage();
                    }

                    const handler = AIAssistant[handlerName];
                    if (typeof handler !== "function") {
                        throw new Error(`未实现的意图处理器: ${handlerName}`);
                    }
                    const needsWriteGuard = writeGuardOp && (
                        intent !== "template_output"
                        || Boolean(intentResult?.params?.page_name || intentResult?.params?.page_id)
                    );
                    if (needsWriteGuard) {
                        return await AIAssistant._executeGuardedIntentAction(
                            writeGuardOp,
                            intent,
                            intentResult,
                            () => handler(intentResult.params || {}, settings, intentResult.explanation)
                        );
                    }
                    return await handler(intentResult.params || {}, settings, intentResult.explanation);
                }
            };
        }

        // P4 收敛(c03 补): 工具名查找同样走原型链 —— intent="constructor" 会命中
        // Object.prototype.constructor(函数) 而返回 execute 不存在的伪工具
        const tool = Object.prototype.hasOwnProperty.call(AIAssistant.AGENT_TOOLS, intent)
            ? AIAssistant.AGENT_TOOLS[intent]
            : null;
        if (tool) {
            return {
                source: "tool",
                name: intent,
                execute: async (intentResult, settings) => {
                    if (tool.level >= 1) {
                        const permLevel = OperationGuard.getLevel();
                        if (tool.level > permLevel) {
                            const guardOperation = AIAssistant._resolveGuardOperation
                                ? AIAssistant._resolveGuardOperation(intent, tool)
                                : intent;
                            OperationGuard.auditDenied(guardOperation, {
                                actor: "ai",
                                source: "ai-intent",
                                toolName: intent,
                                itemName: intent,
                                trigger: "ai_intent_execution",
                            }, { phase: "execute", reason: `权限不足：需要"${CONFIG.PERMISSION_NAMES[tool.level]}"权限` });
                            return AIAssistant._normalizeExecutionResult(
                                `错误: 权限不足，"${intent}" 需要「${CONFIG.PERMISSION_NAMES[tool.level]}」权限，当前为「${CONFIG.PERMISSION_NAMES[permLevel]}」`,
                                { source: "tool", name: intent, status: "error" }
                            );
                        }
                        const guardOperation = AIAssistant._resolveGuardOperation
                            ? AIAssistant._resolveGuardOperation(intent, tool)
                            : intent;
                        return await AIAssistant._executeGuardedIntentAction(
                            guardOperation,
                            intent,
                            intentResult,
                            () => tool.execute(intentResult.params || {}, settings)
                        );
                    }
                    return await tool.execute(intentResult.params || {}, settings);
                },
            };
        }

        return null;
    },

    _canExecuteParsedIntentDirectly: (intent) => {
        if (!AIAssistant._resolveIntentExecutor(intent)) return false;
        return !AIAssistant._INTENTS_REQUIRING_AGENT_LOOP[intent];
    },

    // 处理用户消息
    handleMessage: async (userMessage) => {
        const settings = AIAssistant.getSettings();

        // 简单的帮助关键词检测（无需配置）
        const helpKeywords = ["帮助", "help", "你能做什么", "怎么用", "使用说明"];
        if (helpKeywords.some(k => userMessage.includes(k))) {
            return AIAssistant.getHelpMessage();
        }

        // 问候语检测（无需配置）
        const greetings = ["你好", "您好", "hello", "hi", "hey", "嗨", "早上好", "下午好", "晚上好"];
        if (greetings.some(g => userMessage.toLowerCase().trim() === g || userMessage.trim() === g)) {
            const pName = Storage.get(CONFIG.STORAGE_KEYS.AGENT_PERSONA_NAME, CONFIG.DEFAULTS.agentPersonaName);
            return `你好！👋 我是${pName}。\n\n输入「帮助」查看我能做什么，或者直接告诉我你想执行的操作。`;
        }

        // 检查基础配置（不检查数据库 ID，因为工作区搜索不需要）
        const basicConfigCheck = AIAssistant.checkConfig(settings, false);
        if (!basicConfigCheck.valid) {
            return basicConfigCheck.error;
        }

        // 对高确定性的块/评论/对象指令先走轻量规则解析，避免依赖 LLM 猜测
        const quickIntent = AIAssistant.quickParseIntent(userMessage);
        if (quickIntent) {
            return await AIAssistant.executeIntent(quickIntent, settings);
        }

        // 先尝试意图解析，已知意图直接执行，未知/复杂意图走 Agent Loop
        ChatState.updateLastMessage("🤖 正在理解你的需求...", "processing");
        const intentResult = await AIAssistant.parseIntent(userMessage, settings);

        if (AIAssistant.IntentDispatcher.canExecuteDirectly(intentResult.intent)) {
            return await AIAssistant.executeIntent(
                intentResult && typeof intentResult === "object" ? { ...intentResult, _fromLLM: true } : intentResult,
                settings
            );
        }

        // unknown/ask/agent_task/help → Agent Loop
        ChatState.updateLastMessage("🤖 正在思考...", "processing");
        return await AIAssistant.runAgentLoop(userMessage, settings);
    },

    // 执行意图
    executeIntent: async (intentResult, settings) => {
        return await AIAssistant.IntentDispatcher.execute(intentResult, settings);
    },

    // 处理查询

    // 处理搜索

    // 处理工作区搜索（搜索整个 Notion 工作区）

    // 处理单个分类

    // 处理批量分类

    // 处理更新属性

    // 解析数据库名称到 ID

    // 从源数据库获取页面

    // 处理移动页面

    // 处理复制页面

    // 处理组合指令

    // 处理创建数据库

    // ======= 通用工具方法 =======

    // 解析页面名称到 ID（对称于 _resolveDatabaseId）

    // Markdown 文本转 Notion 块

    // 提取页面内容文本

    // ======= 写作/内容生成 =======


    // ======= 编辑内容 =======


    // ======= 翻译内容 =======


    // ======= AI 数据库属性自动填充 =======



    // ======= 全局问答（RAG） =======


    // ======= 深度研究模式 =======


    // ======= 内容总结 =======


    // ======= 头脑风暴 =======


    // ======= 校对纠错 =======


    // ======= 批量翻译数据库 =======


    // ======= 内容提取为数据库 =======


    // ======= 多页面结构化生成 =======


    // ======= 批量页面分析 =======


    // ======= 浏览器书签导入 =======


    // ======= AI 输出模板 =======


    // ======= Agent 自主代理 =======

    // 生成 Agent 执行计划并等待用户确认。
    // W5 (MAINT-004/011): 从 handleAgentTask 提取。返回 { plan, planMsg } | 错误字符串。
};
// Mixin handlers for dynamic dispatch (AIAssistant[handlerName])
Object.assign(AIAssistant, AIHandlers);

Object.entries(AIAssistant.AGENT_TOOLS).forEach(([name, tool]) => {
    const execute = tool.execute;
    tool.execute = async (args, settings) => {
        try {
            const rawResult = await execute(args, settings);
            return AIAssistant._normalizeExecutionResult(rawResult, { source: "tool", name });
        } catch (error) {
            return AIAssistant._normalizeExecutionResult(`错误: ${error.message}`, {
                source: "tool",
                name,
                status: "error",
            });
        }
    };
});

AIAssistant.IntentMatcher = Object.freeze({
    patterns: QUICK_INTENT_PATTERNS,
    getRules: () => QUICK_INTENT_RULES.slice(),
    buildContext: (userMessage) => AIAssistant._buildQuickIntentContext(userMessage),
    matchesRule: (rule, ctx) => AIAssistant._matchesQuickIntentRule(rule, ctx),
    parse: (userMessage) => {
        const ctx = AIAssistant._buildQuickIntentContext(userMessage);
        if (!ctx) return null;

        const matchedRules = QUICK_INTENT_RULES
            .filter((rule) => AIAssistant._matchesQuickIntentRule(rule, ctx))
            .sort((a, b) => b.priority - a.priority);

        if (matchedRules.length === 0) return null;

        const [topRule] = matchedRules;
        const hasPriorityConflict = matchedRules.some((rule, index) => index > 0 && rule.priority === topRule.priority && rule.intent !== topRule.intent);
        if (hasPriorityConflict) return null;

        return topRule.buildResult(ctx);
    },
});

AIAssistant.IntentDispatcher = Object.freeze({
    resolveExecutor: (intent) => AIAssistant._resolveIntentExecutor(intent),
    canExecuteDirectly: (intent) => AIAssistant._canExecuteParsedIntentDirectly(intent),
    execute: async (intentResult, settings) => {
        const { intent } = intentResult;
        const executor = AIAssistant.IntentDispatcher.resolveExecutor(intent);

        if (!executor) {
            return AIAssistant._normalizeExecutionResult(
                `抱歉，我没有完全理解你的指令。\n\n${intentResult.explanation ? `我的理解：${intentResult.explanation}` : ""}\n\n试试说「帮助」查看我能做什么，或者换一种方式描述你的需求。`,
                { source: "intent", name: intent, status: "error" }
            );
        }

        try {
            const rawResult = await executor.execute(intentResult, settings);
            return AIAssistant._normalizeExecutionResult(rawResult, {
                source: executor.source,
                name: executor.name,
            });
        } catch (error) {
            return AIAssistant._normalizeExecutionResult(`错误: ${error.message}`, {
                source: executor.source,
                name: executor.name,
                status: "error",
            });
        }
    },
});

// ===========================================
// ═══════════════════════════════════════════════════════
// 🎨 Chat UI — 欢迎界面 / 对话 UI / 意图分类器
// ═══════════════════════════════════════════════════════
// M3 波次4 + REV-M23: AIWelcomeUI/ChatUI 已归位 src/ui/ai-chat-ui.js；
// 此处改为惰性 getter 透传，消除加载期 ai → ui 反向 require 循环边，同时保持对外解构契约兼容。

// M3 波次5: AIClassifier 提取至 src/ai/ai-classifier.js,反向 require 再导出。
const { AIClassifier } = require("./ai-classifier");

Object.assign(AIAssistant, require("../security/guarded-write").GuardedWrite);

// TASK-003: 独立导出 getAISettings，UI 模块直接解构导入，
// 不再经 AIAssistant.getSettings() 字面调用（为 TASK-007 拆分 settings 簇做准备）。
const getAISettings = () => AIAssistant.getSettings();

// v3.14.6 (S-01/S-06/XN-05): 共享输入隔离统一以 ai-service.js 为真源，防止 AIService.classify 游离引用
const isolateContent = AIService.isolateContent;
Object.assign(AIAssistant, { isolateContent });

const _aiExports = {
    AIService,
    ChatState,
    QUICK_INTENT_PATTERNS,
    QUICK_INTENT_RULES,
    AI_AGENT_TOOLS,
    AIHandlers,
    AIAssistant,
    AIClassifier,
    AgentTrace,
    getAISettings,
    get AIWelcomeUI() { return require("../ui/ai-chat-ui").AIWelcomeUI; },
    get ChatUI() { return require("../ui/ai-chat-ui").ChatUI; },
};
module.exports = _aiExports;
Object.assign(AIAssistant, require("./agent-executor").AgentExecutor);

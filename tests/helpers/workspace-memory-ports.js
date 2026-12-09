"use strict";

// tests/helpers/workspace-memory-ports.js — src/workspace 3-Port 内存适配器（纯测试辅助）。
// 因 build.js 配置 treeShaking: false，内存测试适配器严格驻留在 tests/helpers/，禁止进入 src/ 生产包。

const { CONFIG, MSG } = require("../../src/config");
const { AISchema } = require("../../src/ai");

function createInMemoryNotionPort(initial = {}) {
    const databases = new Map(Object.entries(initial.databases || {}));
    const createdPages = [];
    const calls = [];
    let seq = 0;

    let accessToken = initial.accessToken !== undefined ? initial.accessToken : "secret_test_token";
    let exportTarget = initial.exportTarget || {
        targetType: CONFIG.EXPORT_TARGET_TYPES.DATABASE,
        targetId: "db-1",
        databaseId: "db-1",
        parentPageId: "",
    };

    const port = {
        getAccessToken: (liveInputValue = "") => String(liveInputValue || accessToken || ""),
        getExportTarget: () => exportTarget,
        fetchDatabase: async (databaseId, apiKey) => {
            calls.push({ op: "fetchDatabase", databaseId, apiKey });
            if (typeof initial.onFetchDatabase === "function") {
                return initial.onFetchDatabase(databaseId, apiKey);
            }
            return databases.get(databaseId) || { id: databaseId, properties: { Name: { type: "title" } } };
        },
        updateDatabaseGuarded: async (databaseId, propsToAdd, apiKey, meta) => {
            calls.push({ op: "updateDatabaseGuarded", databaseId, propsToAdd, apiKey, meta });
            if (typeof initial.onUpdateDatabase === "function") {
                return initial.onUpdateDatabase(databaseId, propsToAdd, apiKey, meta);
            }
            const db = databases.get(databaseId) || { id: databaseId, properties: { Name: { type: "title" } } };
            const updated = {
                ...db,
                properties: {
                    ...(db.properties || {}),
                    ...Object.fromEntries(
                        Object.entries(propsToAdd || {}).map(([k, v]) => [k, { type: Object.keys(v || {})[0] || "rich_text", ...v }])
                    ),
                },
            };
            databases.set(databaseId, updated);
            return updated;
        },
        createChildPageGuarded: async (parentPageId, title, blocks, apiKey, meta) => {
            calls.push({ op: "createChildPageGuarded", parentPageId, title, blocks, apiKey, meta });
            if (typeof initial.onCreateChildPage === "function") {
                return initial.onCreateChildPage(parentPageId, title, blocks, apiKey, meta);
            }
            const page = { id: `page-${++seq}`, parentPageId, title, blocks, meta };
            createdPages.push(page);
            return page;
        },
        createDatabasePageGuarded: async (databaseId, properties, blocks, apiKey, meta) => {
            calls.push({ op: "createDatabasePageGuarded", databaseId, properties, blocks, apiKey, meta });
            if (typeof initial.onCreateDatabasePage === "function") {
                return initial.onCreateDatabasePage(databaseId, properties, blocks, apiKey, meta);
            }
            const page = { id: `db-page-${++seq}`, databaseId, properties, blocks, meta };
            createdPages.push(page);
            return page;
        },
        textToBlocks: (markdown) => [{ type: "paragraph", text: String(markdown || "") }],
        extractNotionId: (rawId) => String(rawId || "").replace(/-/g, ""),
        exportTargetTypes: CONFIG.EXPORT_TARGET_TYPES,
        noNotionKeyMessage: MSG.NO_NOTION_KEY,
        // 测试观测辅助
        _calls: calls,
        _createdPages: createdPages,
        _databases: databases,
        _setAccessToken: (token) => { accessToken = token; },
        _setExportTarget: (target) => { exportTarget = target; },
    };

    return port;
}

function createInMemoryAiPort(initial = {}) {
    const prompts = [];
    const settings = initial.settings || { aiService: "openai", aiApiKey: "sk-test", aiModel: "gpt-4o-mini" };

    return {
        getSettings: () => settings,
        isolateContent: (text) => String(text ?? "").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
        requestChat: async (prompt, activeSettings, maxTokens) => {
            prompts.push({ prompt, activeSettings, maxTokens });
            if (typeof initial.onRequestChat === "function") {
                return initial.onRequestChat(prompt, activeSettings, maxTokens);
            }
            return initial.response ?? "- 洞察要点 1\n- 洞察要点 2";
        },
        parseStructuredJson: (schemaName, raw) => {
            if (typeof initial.onParseStructuredJson === "function") {
                return initial.onParseStructuredJson(schemaName, raw);
            }
            return AISchema.parseAIJson(schemaName, raw);
        },
        _prompts: prompts,
    };
}

function createInMemoryLedgerPort(initial = {}) {
    const exportedTopics = new Set(initial.exportedTopics || []);
    const storageMap = new Map(Object.entries(initial.storage || {}));
    const batchEvents = [];
    let openBatches = 0;
    let cacheInvalidations = 0;

    return {
        isLinuxDoDedupStrict: () => (initial.strictMode !== undefined ? Boolean(initial.strictMode) : true),
        resolveLinuxDoTopicId: (bookmark) => {
            if (!bookmark || typeof bookmark !== "object") return "";
            if (bookmark.topic_id != null && String(bookmark.topic_id).trim()) return String(bookmark.topic_id).trim();
            if (bookmark.bookmarkable_id != null && String(bookmark.bookmarkable_id).trim()) return String(bookmark.bookmarkable_id).trim();
            return "";
        },
        beginDedupBatch: (source) => {
            openBatches++;
            batchEvents.push(`begin:${source}`);
            return true;
        },
        endDedupBatch: (source) => {
            openBatches = Math.max(0, openBatches - 1);
            batchEvents.push(`end:${source}`);
        },
        isTopicExported: (topicId) => {
            if (typeof initial.onIsTopicExported === "function") {
                return initial.onIsTopicExported(topicId);
            }
            return exportedTopics.has(String(topicId));
        },
        markTopicExported: (topicId) => {
            if (typeof initial.onMarkTopicExported === "function") {
                return initial.onMarkTopicExported(topicId);
            }
            exportedTopics.add(String(topicId));
        },
        invalidateExportedTopicsCache: () => {
            cacheInvalidations++;
        },
        getLinuxDoSyncState: () => initial.linuxdoSyncState || {},
        getBookmarkSyncState: () => initial.bookmarkSyncState || {},
        getStorageValue: (key, fallback) => (storageMap.has(key) ? storageMap.get(key) : fallback),
        storageKeys: CONFIG.STORAGE_KEYS,
        defaults: CONFIG.DEFAULTS,
        // 测试观测辅助
        _exportedTopics: exportedTopics,
        _batchEvents: batchEvents,
        _getOpenBatches: () => openBatches,
        _getCacheInvalidations: () => cacheInvalidations,
    };
}

function createInMemoryWorkspacePorts(initial = {}) {
    return {
        notion: createInMemoryNotionPort(initial.notion),
        ai: createInMemoryAiPort(initial.ai),
        ledger: createInMemoryLedgerPort(initial.ledger),
    };
}

module.exports = {
    createInMemoryNotionPort,
    createInMemoryAiPort,
    createInMemoryLedgerPort,
    createInMemoryWorkspacePorts,
};

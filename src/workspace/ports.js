"use strict";

// src/workspace/ports.js — 工作区领域层唯一的外部边界适配器装配模块。
// 所有方法均在调用期动态派发到目标模块属性（禁止加载期解构缓存），
// 确保生产运行与 vi.spyOn / legacy harness 覆写 100% 透明兼容。

const { CONFIG, MSG } = require("../config");
const { Utils } = require("../utils");
const { Storage, SyncState, DedupStore } = require("../storage");
const { NotionOAuth, TargetState } = require("../auth");
const { NotionAPI } = require("../api");
const { LinuxDoAPI } = require("../extract");
const { UrlValidator } = require("../security/UrlValidator");
const aiModule = require("../ai");
const { AIAssistant, AIService, AISchema } = aiModule;

function createProductionNotionPort() {
    return {
        getAccessToken: (liveInputValue = "") => NotionOAuth.getAccessToken(liveInputValue),
        getExportTarget: () => TargetState.getExportState(),
        fetchDatabase: (databaseId, apiKey) => NotionAPI.fetchDatabase(databaseId, apiKey),
        updateDatabaseGuarded: (databaseId, propsToAdd, apiKey, meta) => (
            AIAssistant._executeGuardedDatabaseWrite(
                "updateDatabase",
                databaseId,
                () => NotionAPI.updateDatabase(databaseId, propsToAdd, apiKey),
                apiKey,
                meta
            )
        ),
        createChildPageGuarded: (parentPageId, title, blocks, apiKey, meta) => (
            AIAssistant._executeGuardedPageWrite(
                "createDatabasePage",
                { id: parentPageId, name: title },
                () => NotionAPI.createChildPage(parentPageId, title, blocks, apiKey),
                apiKey,
                meta
            )
        ),
        createDatabasePageGuarded: (databaseId, properties, blocks, apiKey, meta) => (
            AIAssistant._executeGuardedDatabaseWrite(
                "createDatabasePage",
                databaseId,
                () => NotionAPI.createPageObject({ database_id: databaseId }, properties, blocks, apiKey),
                apiKey,
                meta
            )
        ),
        textToBlocks: (markdown) => AIAssistant._textToBlocks(markdown),
        extractNotionId: (rawId) => Utils.extractNotionId(rawId) || String(rawId || "").replace(/-/g, ""),
        validateExternalUrl: (url) => UrlValidator.validatePageExternalUrl(url),
        exportTargetTypes: CONFIG.EXPORT_TARGET_TYPES,
        noNotionKeyMessage: MSG.NO_NOTION_KEY,
    };
}

function createProductionAiPort() {
    return {
        getSettings: () => aiModule.getAISettings(),
        isolateContent: (text) => AIService.isolateContent(text),
        requestChat: (prompt, settings, maxTokens) => AIService.requestChat(prompt, settings, maxTokens),
        parseStructuredJson: (schemaName, raw) => AISchema.parseAIJson(schemaName, raw),
    };
}

function createProductionLedgerPort() {
    return {
        isLinuxDoDedupStrict: () => Utils.isLinuxDoDedupStrict(),
        resolveLinuxDoTopicId: (bookmark) => String(LinuxDoAPI.resolveTopicId(bookmark) || ""),
        beginDedupBatch: (source) => {
            DedupStore.beginBatch(source);
            return true;
        },
        endDedupBatch: (source) => {
            DedupStore.endBatch(source);
        },
        isTopicExported: (topicId) => Storage.isTopicExported(topicId),
        markTopicExported: (topicId) => Storage.markTopicExported(topicId),
        isSourceExported: (sourceType, key) => {
            if (sourceType === "linuxdo") return Storage.isTopicExported(key);
            if (sourceType === "bookmark") {
                try {
                    const map = JSON.parse(Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED, "{}")) || {};
                    if (map[Utils.normalizeDedupUrl(key)]) return true;
                } catch { /* ignore */ }
                return DedupStore.isDuplicate("bookmark", key);
            }
            return DedupStore.isDuplicate(sourceType, key);
        },
        markSourceExported: (sourceType, key) => {
            if (sourceType === "linuxdo") {
                Storage.markTopicExported(key);
                return;
            }
            if (sourceType === "bookmark") {
                const norm = Utils.normalizeDedupUrl(key);
                try {
                    const map = JSON.parse(Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED, "{}")) || {};
                    map[norm] = Date.now();
                    const keys = Object.keys(map);
                    if (keys.length > DedupStore.DEDUP_CAPACITY_LIMIT) {
                        keys.sort((a, b) => Number(map[a] || 0) - Number(map[b] || 0));
                        for (let i = 0; i < keys.length - DedupStore.DEDUP_CAPACITY_LIMIT; i++) {
                            delete map[keys[i]];
                        }
                    }
                    Storage.set(CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED, JSON.stringify(map));
                } catch { /* ignore */ }
                DedupStore.markSeen("bookmark", norm);
                return;
            }
            DedupStore.markSeen(sourceType, key);
        },
        invalidateExportedTopicsCache: () => {
            Storage._exportedTopicsCache = null;
        },
        getLinuxDoSyncState: () => SyncState.getLinuxDoState(),
        getBookmarkSyncState: () => SyncState.getBookmarkState(),
        getStorageValue: (key, fallback) => Storage.get(key, fallback),
        storageKeys: CONFIG.STORAGE_KEYS,
        defaults: CONFIG.DEFAULTS,
    };
}

function createDefaultWorkspacePorts(overrides = {}) {
    const notion = overrides.notion
        ? { ...createProductionNotionPort(), ...overrides.notion }
        : createProductionNotionPort();
    const ai = overrides.ai
        ? { ...createProductionAiPort(), ...overrides.ai }
        : createProductionAiPort();
    const ledger = overrides.ledger
        ? { ...createProductionLedgerPort(), ...overrides.ledger }
        : createProductionLedgerPort();
    return { notion, ai, ledger };
}

module.exports = {
    createProductionNotionPort,
    createProductionAiPort,
    createProductionLedgerPort,
    createDefaultWorkspacePorts,
};

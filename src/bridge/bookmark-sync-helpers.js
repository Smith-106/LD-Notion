"use strict";

// src/bridge/bookmark-sync-helpers.js — 书签自动同步语义字段映射、分页元数据与逐条 checkpoint 助手（M3a）。
// 与 BookmarkAutoImporter 同处 bridge 层，零新增跨层依赖，兼顾 ARCH-04 行数棘轮（≤847）。

const SEMANTIC_FIELD_ALIASES = Object.freeze({
    source: Object.freeze(["来源", "Source", "source", "Origin"]),
    sourceType: Object.freeze(["来源类型", "Source Type", "SourceType", "Type", "类型"]),
    bookmarkId: Object.freeze(["书签ID", "Bookmark ID", "BookmarkID", "bookmark_id", "External ID"]),
    url: Object.freeze(["链接", "URL", "Url", "Link", "url", "link"]),
    folderPath: Object.freeze(["书签路径", "Folder Path", "Folder", "Path", "目录"]),
    dateAdded: Object.freeze(["收藏时间", "Date Added", "Added At", "Saved At", "Created"]),
});

const DEFAULT_BOOKMARK_FIELDS = Object.freeze({
    source: { name: "来源", type: "rich_text" },
    sourceType: { name: "来源类型", type: "rich_text" },
    bookmarkId: { name: "书签ID", type: "rich_text" },
    url: { name: "链接", type: "url" },
    folderPath: { name: "书签路径", type: "rich_text" },
    dateAdded: { name: "收藏时间", type: "date" },
});

function resolveSemanticProperty(properties, role, allowedTypes) {
    if (!properties || typeof properties !== "object") {
        return DEFAULT_BOOKMARK_FIELDS[role];
    }
    const aliases = SEMANTIC_FIELD_ALIASES[role] || [];
    const entries = Object.entries(properties);
    for (const alias of aliases) {
        if (Object.prototype.hasOwnProperty.call(properties, alias)) {
            const prop = properties[alias];
            const type = prop?.type || DEFAULT_BOOKMARK_FIELDS[role].type;
            if (!allowedTypes || allowedTypes.includes(type)) {
                return { name: alias, type };
            }
        }
    }
    const lowerAliases = new Set(aliases.map((a) => a.toLowerCase()));
    for (const [key, prop] of entries) {
        if (lowerAliases.has(key.toLowerCase())) {
            const type = prop?.type || DEFAULT_BOOKMARK_FIELDS[role].type;
            if (!allowedTypes || allowedTypes.includes(type)) {
                return { name: key, type };
            }
        }
    }
    if (role === "url") {
        const firstUrl = entries.find(([, p]) => p?.type === "url");
        if (firstUrl) return { name: firstUrl[0], type: "url" };
    }
    return null;
}

function resolveBookmarkSchemaFields(schemaProperties = null) {
    if (!schemaProperties || typeof schemaProperties !== "object") {
        return { ...DEFAULT_BOOKMARK_FIELDS, isSchemaMapped: false };
    }
    const source = resolveSemanticProperty(schemaProperties, "source", ["rich_text", "select"]);
    const sourceType = resolveSemanticProperty(schemaProperties, "sourceType", ["rich_text", "select"]);
    const bookmarkId = resolveSemanticProperty(schemaProperties, "bookmarkId", ["rich_text"]);
    const url = resolveSemanticProperty(schemaProperties, "url", ["url"]) || DEFAULT_BOOKMARK_FIELDS.url;
    const folderPath = resolveSemanticProperty(schemaProperties, "folderPath", ["rich_text"]) || DEFAULT_BOOKMARK_FIELDS.folderPath;
    const dateAdded = resolveSemanticProperty(schemaProperties, "dateAdded", ["date"]) || DEFAULT_BOOKMARK_FIELDS.dateAdded;
    return {
        source,
        sourceType,
        bookmarkId,
        url,
        folderPath,
        dateAdded,
        isSchemaMapped: true,
    };
}

function buildTrackedPagesFilter(fieldMap) {
    const clauses = [];
    if (fieldMap?.source?.name) {
        const value = fieldMap.source.name === "来源" ? "浏览器书签" : "Browser Bookmark";
        const matchKey = fieldMap.source.type === "select" ? "select" : "rich_text";
        if (fieldMap.source.name === "来源") {
            clauses.push({ property: fieldMap.source.name, [matchKey]: { equals: "浏览器书签" } });
        } else {
            clauses.push({
                or: [
                    { property: fieldMap.source.name, [matchKey]: { equals: "浏览器书签" } },
                    { property: fieldMap.source.name, [matchKey]: { equals: value } },
                ],
            });
        }
    }
    if (fieldMap?.sourceType?.name) {
        const matchKey = fieldMap.sourceType.type === "select" ? "select" : "rich_text";
        if (fieldMap.sourceType.name === "来源类型") {
            clauses.push({ property: fieldMap.sourceType.name, [matchKey]: { equals: "书签" } });
        } else {
            clauses.push({
                or: [
                    { property: fieldMap.sourceType.name, [matchKey]: { equals: "书签" } },
                    { property: fieldMap.sourceType.name, [matchKey]: { equals: "Bookmark" } },
                ],
            });
        }
    }
    if (clauses.length === 0) return undefined;
    return clauses.length === 1 ? clauses[0] : { and: clauses };
}

function attachPaginationMeta(target, meta) {
    const normalized = {
        truncated: Boolean(meta?.truncated),
        totalFetched: Number(meta?.totalFetched || 0),
        nextCursor: meta?.nextCursor || null,
    };
    Object.defineProperties(target, {
        _truncated: { value: normalized.truncated, enumerable: false, configurable: true },
        _totalFetched: { value: normalized.totalFetched, enumerable: false, configurable: true },
        _nextCursor: { value: normalized.nextCursor, enumerable: false, configurable: true },
        _meta: { value: normalized, enumerable: false, configurable: true },
    });
    return target;
}

function resolvePageProp(page, preferredName, aliases) {
    const props = page?.properties;
    if (!props || typeof props !== "object") return null;
    if (preferredName && Object.prototype.hasOwnProperty.call(props, preferredName)) {
        return props[preferredName];
    }
    for (const alias of aliases) {
        if (Object.prototype.hasOwnProperty.call(props, alias)) {
            return props[alias];
        }
    }
    return null;
}

function persistBookmarkCheckpoint(SyncState, previousSnapshot, nextSnapshot, removedIds = new Set()) {
    const merged = { ...(previousSnapshot || {}) };
    for (const removedId of removedIds) {
        delete merged[removedId];
    }
    for (const [key, value] of Object.entries(nextSnapshot || {})) {
        merged[key] = value;
    }
    SyncState.updateBookmarkState({ snapshot: merged });
    return merged;
}

module.exports = {
    SEMANTIC_FIELD_ALIASES,
    DEFAULT_BOOKMARK_FIELDS,
    resolveBookmarkSchemaFields,
    buildTrackedPagesFilter,
    attachPaginationMeta,
    resolvePageProp,
    persistBookmarkCheckpoint,
};

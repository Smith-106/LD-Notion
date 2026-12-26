"use strict";

// src/workspace/reconciler.js — 工作区 4 源导出对账回填领域引擎（零 DOM，全部通过 ledgerPort 访问持久化）。
// 覆盖 4 类知识源（linuxdo / bookmark / zhihu / generic）并 100% 保持历史 Linux.do 调用签名向后兼容：
// 1) Linux.do 按 topic_id 构造无 slug 规范 URL https://linux.do/t/{topicId}
// 2) Discourse /t/{slug}/{id}/{post} 与尾部斜杠归一至 /t/{id}；知乎/书签/通用 URL 剥离追踪参数与片段
// 3) 仅 strict 去重模式回填导出账本（allow_duplicates 语义不可被破坏）
// 4) DedupStore batch 模式消除写侧 O(N²)
// 5) try/finally 保证零命中或异常时必调 endDedupBatch 防槽残留（R-REC-03）
// 6) endDedupBatch 后立即失效 exportedTopicsCache 防同 tab 陈旧对象

const TRACKING_QUERY_PARAMS = new Set([
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "fbclid", "gclid", "spm", "share_code", "utm_oi", "utm_id", "utm_division",
]);

function normalizeWorkspaceUrl(rawUrl) {
    const raw = String(rawUrl || "").trim();
    if (!raw) return "";
    try {
        const parsed = new URL(raw);
        let pathname = parsed.pathname.replace(/\/+$/, "") || "/";
        const host = parsed.host.toLowerCase();
        if (host === "linux.do" || host.endsWith(".linux.do")) {
            const match = pathname.match(/^\/t\/(\d+)(?:\/\d+)?$/i)
                || pathname.match(/^\/t\/[^/]+\/(\d+)(?:\/\d+)?$/i);
            if (match) pathname = `/t/${match[1]}`;
        } else if (host === "www.zhihu.com" || host === "zhihu.com" || host === "zhuanlan.zhihu.com") {
            const qMatch = pathname.match(/^\/question\/(\d+)\/answer\/(\d+)/i);
            if (qMatch) pathname = `/question/${qMatch[1]}/answer/${qMatch[2]}`;
            const pMatch = pathname.match(/^\/p\/(\d+)/i);
            if (pMatch) pathname = `/p/${pMatch[1]}`;
        }
        const cleanedParams = new URLSearchParams();
        for (const [k, v] of parsed.searchParams.entries()) {
            if (!TRACKING_QUERY_PARAMS.has(k.toLowerCase())) {
                cleanedParams.append(k, v);
            }
        }
        const qs = cleanedParams.toString();
        const search = qs ? `?${qs}` : "";
        return `${parsed.protocol.toLowerCase()}//${host}${pathname}${search}`;
    } catch {
        return raw.toLowerCase().replace(/#.*$/, "").replace(/\/+$/, "");
    }
}

function defaultResolveTopicId(bookmark) {
    if (!bookmark || typeof bookmark !== "object") return "";
    if (bookmark.topic_id != null && String(bookmark.topic_id).trim()) {
        return String(bookmark.topic_id).trim();
    }
    if (bookmark.bookmarkable_id != null && String(bookmark.bookmarkable_id).trim()) {
        return String(bookmark.bookmarkable_id).trim();
    }
    if (bookmark.id != null && String(bookmark.id).trim()) {
        return String(bookmark.id).trim();
    }
    return "";
}

function inferItemSource(item, fallbackSource = "linuxdo") {
    const declared = String(item?.source || item?.sourceType || "").trim().toLowerCase();
    if (declared === "linuxdo" || declared === "bookmark" || declared === "zhihu" || declared === "generic") {
        return declared;
    }
    return fallbackSource;
}

function resolveItemUrlAndKey(item, source, resolveTopicId, normalizeUrl) {
    if (source === "linuxdo") {
        const topicId = String(resolveTopicId(item) || "").trim();
        if (!topicId) return { url: "", key: "" };
        return { url: normalizeUrl(`https://linux.do/t/${topicId}`), key: topicId };
    }
    const rawUrl = String(item?.url || item?.sourceUrl || item?.bookmarkable_url || "").trim();
    const url = normalizeUrl(rawUrl);
    if (!url) return { url: "", key: "" };
    const key = source === "bookmark" ? url : `${source}:${url}`;
    return { url, key };
}

function buildBookmarkUrlIndex(bookmarks = [], options = {}) {
    const resolveTopicId = typeof options.resolveTopicId === "function"
        ? options.resolveTopicId
        : defaultResolveTopicId;
    const normalizeUrl = typeof options.normalizeUrl === "function"
        ? options.normalizeUrl
        : normalizeWorkspaceUrl;
    const defaultSource = options.source || "linuxdo";

    const urlToBookmark = new Map();
    if (!Array.isArray(bookmarks)) return urlToBookmark;

    bookmarks.forEach((bookmark) => {
        const source = inferItemSource(bookmark, defaultSource);
        const { url } = resolveItemUrlAndKey(bookmark, source, resolveTopicId, normalizeUrl);
        if (url && !urlToBookmark.has(url)) {
            urlToBookmark.set(url, bookmark);
        }
    });
    return urlToBookmark;
}

function reconcileWorkspaceExports(records = [], localBookmarks = [], options = {}, ledgerPort) {
    const itemsBySource = options && typeof options.itemsBySource === "object" && options.itemsBySource
        ? options.itemsBySource
        : null;
    const combinedItems = [];
    if (Array.isArray(localBookmarks)) {
        const defaultSource = options.source || "linuxdo";
        for (const item of localBookmarks) {
            combinedItems.push({ item, source: inferItemSource(item, defaultSource) });
        }
    }
    if (itemsBySource) {
        for (const src of ["linuxdo", "bookmark", "zhihu", "generic"]) {
            const list = itemsBySource[src];
            if (Array.isArray(list)) {
                for (const item of list) {
                    combinedItems.push({ item, source: src });
                }
            }
        }
    }

    const emptyBySource = { linuxdo: 0, bookmark: 0, zhihu: 0, generic: 0 };
    if (combinedItems.length === 0 || !Array.isArray(records) || records.length === 0) {
        return { matched: 0, strictMode: false, indexedCount: 0, matchedTopicIds: [], bySource: emptyBySource };
    }

    const resolveTopicId = typeof options.resolveTopicId === "function"
        ? options.resolveTopicId
        : (ledgerPort && typeof ledgerPort.resolveLinuxDoTopicId === "function"
            ? ledgerPort.resolveLinuxDoTopicId
            : defaultResolveTopicId);
    const normalizeUrl = typeof options.normalizeUrl === "function"
        ? options.normalizeUrl
        : normalizeWorkspaceUrl;

    const urlToEntry = new Map();
    const activeSources = new Set();
    for (const { item, source } of combinedItems) {
        const { url, key } = resolveItemUrlAndKey(item, source, resolveTopicId, normalizeUrl);
        if (!url || !key) continue;
        if (!urlToEntry.has(url)) {
            urlToEntry.set(url, { item, source, key });
            activeSources.add(source);
        }
    }

    if (urlToEntry.size === 0) {
        return { matched: 0, strictMode: false, indexedCount: 0, matchedTopicIds: [], bySource: emptyBySource };
    }

    const strictMode = typeof options.strictMode === "boolean"
        ? options.strictMode
        : Boolean(ledgerPort && typeof ledgerPort.isLinuxDoDedupStrict === "function" && ledgerPort.isLinuxDoDedupStrict());

    let matched = 0;
    const matchedTopicIds = [];
    const bySource = { linuxdo: 0, bookmark: 0, zhihu: 0, generic: 0 };
    const openedBatches = [];

    if (strictMode && ledgerPort && typeof ledgerPort.beginDedupBatch === "function") {
        for (const src of activeSources) {
            try {
                ledgerPort.beginDedupBatch(src);
                openedBatches.push(src);
            } catch {
                /* batch 不可用时降级直写 */
            }
        }
    }

    const isExported = (source, key) => {
        if (source === "linuxdo") return ledgerPort.isTopicExported(key);
        if (typeof ledgerPort.isSourceExported === "function") {
            return ledgerPort.isSourceExported(source, key);
        }
        return false;
    };

    const markExported = (source, key) => {
        if (source === "linuxdo") {
            ledgerPort.markTopicExported(key);
            return;
        }
        if (typeof ledgerPort.markSourceExported === "function") {
            ledgerPort.markSourceExported(source, key);
        }
    };

    try {
        records.forEach((record) => {
            const recordUrl = normalizeUrl(record?.sourceUrl || record?.url || "");
            if (!recordUrl) return;
            const entry = urlToEntry.get(recordUrl);
            if (!entry) return;

            if (strictMode) {
                if (isExported(entry.source, entry.key)) return;
                markExported(entry.source, entry.key);
                matched++;
                bySource[entry.source] = (bySource[entry.source] || 0) + 1;
                if (entry.source === "linuxdo") {
                    matchedTopicIds.push(entry.key);
                }
            }
        });
    } finally {
        for (const src of openedBatches) {
            try {
                ledgerPort.endDedupBatch(src);
            } catch {
                /* batch 异常时忽略 */
            }
        }
        if (openedBatches.includes("linuxdo") && typeof ledgerPort.invalidateExportedTopicsCache === "function") {
            ledgerPort.invalidateExportedTopicsCache();
        }
    }

    return {
        matched,
        strictMode,
        indexedCount: urlToEntry.size,
        matchedTopicIds,
        bySource,
    };
}

module.exports = {
    normalizeWorkspaceUrl,
    buildBookmarkUrlIndex,
    reconcileWorkspaceExports,
};

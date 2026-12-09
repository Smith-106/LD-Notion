"use strict";

// src/workspace/reconciler.js — 工作区导出对账回填领域引擎（零 DOM，全部通过 ledgerPort 访问持久化）。
// 封装 6 项生产不变量：
// 1) Linux.do 按 topic_id 构造无 slug 规范 URL https://linux.do/t/{topicId}
// 2) Discourse /t/{slug}/{id}/{post} 与尾部斜杠归一至 /t/{id}
// 3) 仅 strict 去重模式回填导出账本（allow_duplicates 语义不可被破坏）
// 4) DedupStore batch 模式消除写侧 O(N²)
// 5) try/finally 保证零命中或异常时必调 endDedupBatch 防槽残留（R-REC-03）
// 6) endDedupBatch 后立即失效 exportedTopicsCache 防同 tab 陈旧对象

function normalizeWorkspaceUrl(rawUrl) {
    const raw = String(rawUrl || "").trim();
    if (!raw) return "";
    try {
        const parsed = new URL(raw);
        let pathname = parsed.pathname.replace(/\/+$/, "") || "/";
        const host = parsed.host.toLowerCase();
        if (host === "linux.do" || host.endsWith(".linux.do")) {
            // F-29: 先匹配无 slug 形态 /t/{topicId}(/{floor})?，再匹配带 slug 形态 /t/{slug}/{topicId}(/{floor})?，
            // 避免 /t/12345/67 被贪婪 slug 组吃掉 12345 而误将楼层号 67 识别为话题 ID。
            const match = pathname.match(/^\/t\/(\d+)(?:\/\d+)?$/i)
                || pathname.match(/^\/t\/[^/]+\/(\d+)(?:\/\d+)?$/i);
            if (match) pathname = `/t/${match[1]}`;
        }
        return `${parsed.protocol.toLowerCase()}//${host}${pathname}${parsed.search}`;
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

function buildBookmarkUrlIndex(bookmarks = [], options = {}) {
    const resolveTopicId = typeof options.resolveTopicId === "function"
        ? options.resolveTopicId
        : defaultResolveTopicId;
    const normalizeUrl = typeof options.normalizeUrl === "function"
        ? options.normalizeUrl
        : normalizeWorkspaceUrl;

    const urlToBookmark = new Map();
    if (!Array.isArray(bookmarks)) return urlToBookmark;

    bookmarks.forEach((bookmark) => {
        const topicId = String(resolveTopicId(bookmark) || "").trim();
        const rawUrl = topicId ? `https://linux.do/t/${topicId}` : "";
        const url = normalizeUrl(rawUrl);
        if (url && !urlToBookmark.has(url)) {
            urlToBookmark.set(url, bookmark);
        }
    });
    return urlToBookmark;
}

function reconcileWorkspaceExports(records = [], localBookmarks = [], options = {}, ledgerPort) {
    if (!Array.isArray(localBookmarks) || localBookmarks.length === 0 || !Array.isArray(records) || records.length === 0) {
        return { matched: 0, strictMode: false, indexedCount: 0, matchedTopicIds: [] };
    }

    const resolveTopicId = typeof options.resolveTopicId === "function"
        ? options.resolveTopicId
        : (ledgerPort && typeof ledgerPort.resolveLinuxDoTopicId === "function"
            ? ledgerPort.resolveLinuxDoTopicId
            : defaultResolveTopicId);
    const normalizeUrl = typeof options.normalizeUrl === "function"
        ? options.normalizeUrl
        : normalizeWorkspaceUrl;

    const urlToBookmark = buildBookmarkUrlIndex(localBookmarks, { resolveTopicId, normalizeUrl });
    if (urlToBookmark.size === 0) {
        return { matched: 0, strictMode: false, indexedCount: 0, matchedTopicIds: [] };
    }

    const strictMode = typeof options.strictMode === "boolean"
        ? options.strictMode
        : Boolean(ledgerPort && typeof ledgerPort.isLinuxDoDedupStrict === "function" && ledgerPort.isLinuxDoDedupStrict());

    let matched = 0;
    const matchedTopicIds = [];
    let linuxdoBatchOpened = false;

    if (strictMode && ledgerPort && typeof ledgerPort.beginDedupBatch === "function") {
        try {
            ledgerPort.beginDedupBatch("linuxdo");
            linuxdoBatchOpened = true;
        } catch {
            /* batch 不可用时降级直写 */
        }
    }

    try {
        records.forEach((record) => {
            const recordUrl = normalizeUrl(record?.sourceUrl || "");
            if (!recordUrl) return;
            const bookmark = urlToBookmark.get(recordUrl);
            if (!bookmark) return;

            if (strictMode) {
                const topicId = String(resolveTopicId(bookmark) || "").trim();
                if (!topicId) return;
                if (ledgerPort.isTopicExported(topicId)) return;
                ledgerPort.markTopicExported(topicId);
                matched++;
                matchedTopicIds.push(topicId);
            }
        });
    } finally {
        if (linuxdoBatchOpened) {
            try {
                ledgerPort.endDedupBatch("linuxdo");
            } catch {
                /* batch 异常时忽略 */
            }
            if (typeof ledgerPort.invalidateExportedTopicsCache === "function") {
                ledgerPort.invalidateExportedTopicsCache();
            }
        }
    }

    return {
        matched,
        strictMode,
        indexedCount: urlToBookmark.size,
        matchedTopicIds,
    };
}

module.exports = {
    normalizeWorkspaceUrl,
    buildBookmarkUrlIndex,
    reconcileWorkspaceExports,
};

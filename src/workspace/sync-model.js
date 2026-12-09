"use strict";

// src/workspace/sync-model.js — 纯无头统一同步中心数据模型与格式化逻辑（零 DOM、零外部层导入）。

const FALLBACK_STORAGE_KEYS = Object.freeze({
    AUTO_IMPORT_ENABLED: "auto_import_enabled",
    AUTO_IMPORT_INTERVAL: "auto_import_interval",
    BOOKMARK_AUTO_IMPORT_ENABLED: "bookmark_auto_import_enabled",
    BOOKMARK_AUTO_IMPORT_INTERVAL: "bookmark_auto_import_interval",
});

const FALLBACK_DEFAULTS = Object.freeze({
    autoImportEnabled: false,
    autoImportInterval: 30,
    bookmarkAutoImportEnabled: false,
    bookmarkAutoImportInterval: 30,
});

function formatSyncDateTime(timestamp, emptyText = "未记录") {
    const numeric = Number(timestamp);
    if (!Number.isFinite(numeric) || numeric <= 0) return emptyText;
    return new Date(numeric).toLocaleString("zh-CN", { hour12: false });
}

function formatSyncWatermarkLabel(watermark, emptyText = "未建立") {
    if (!watermark?.time) return emptyText;
    const timeLabel = new Date(watermark.time).toLocaleString("zh-CN", { hour12: false });
    const boundaryCount = Array.isArray(watermark.ids) ? watermark.ids.length : 0;
    return boundaryCount > 0 ? `${timeLabel} · ${boundaryCount} 个边界 ID` : timeLabel;
}

function getSyncOutcomeMeta(outcome) {
    const normalized = String(outcome || "idle");
    if (normalized === "running") return { label: "同步中", tone: "running" };
    if (normalized === "success") return { label: "正常", tone: "success" };
    if (normalized === "partial") return { label: "部分成功", tone: "partial" };
    if (normalized === "error") return { label: "失败", tone: "error" };
    return { label: "待机", tone: "idle" };
}

function buildSyncStatsText(sourceKey, stats = {}) {
    if (!stats || typeof stats !== "object") return "暂无统计";
    if (sourceKey === "linuxdo") {
        if (!stats.scanned && !stats.pending && !stats.success && !stats.failed) return "暂无统计";
        return `扫描 ${stats.scanned || 0}，待处理 ${stats.pending || 0}，成功 ${stats.success || 0}${stats.failed ? `，失败 ${stats.failed}` : ""}`;
    }
    // v3.17: GitHub 收藏源已移除，保留兼容格式化以防旧快照残留字段。
    if (sourceKey === "github") {
        if (!stats.enabledTypes && !stats.exported && !stats.failed && !stats.syncErrors) return "暂无统计";
        return `启用 ${stats.enabledTypes || 0} 类，成功 ${stats.exported || 0}${stats.failed ? `，失败 ${stats.failed}` : ""}${stats.syncErrors ? `，异常 ${stats.syncErrors}` : ""}`;
    }
    if (sourceKey === "bookmarks") {
        if (!stats.created && !stats.updated && !stats.archived && !stats.failed && !stats.unchanged) return "暂无统计";
        return `新增 ${stats.created || 0}，更新 ${stats.updated || 0}，归档 ${stats.archived || 0}，无变更 ${stats.unchanged || 0}${stats.failed ? `，失败 ${stats.failed}` : ""}`;
    }
    return "暂无统计";
}

function buildUnifiedSyncModel(input = {}, ledgerPort = null) {
    const keys = ledgerPort?.storageKeys || FALLBACK_STORAGE_KEYS;
    const defaults = ledgerPort?.defaults || FALLBACK_DEFAULTS;
    const readVal = typeof input.getStorageValue === "function"
        ? input.getStorageValue
        : (ledgerPort ? ledgerPort.getStorageValue : (_, fallback) => fallback);

    const linuxdoState = input.linuxdoState || (ledgerPort ? ledgerPort.getLinuxDoSyncState() : {});
    const bookmarkState = input.bookmarkState || (ledgerPort ? ledgerPort.getBookmarkSyncState() : {});
    const hooks = input.hooks || {};
    const fmtWatermark = hooks.formatSyncWatermarkLabel || formatSyncWatermarkLabel;
    const fmtStats = hooks.buildSyncStatsText || buildSyncStatsText;
    const fmtOutcome = hooks.getSyncOutcomeMeta || getSyncOutcomeMeta;
    const fmtDateTime = hooks.formatSyncDateTime || formatSyncDateTime;

    const sourceRows = [
        {
            key: "linuxdo",
            label: "Linux.do",
            enabled: !!readVal(keys.AUTO_IMPORT_ENABLED, defaults.autoImportEnabled),
            intervalMinutes: parseInt(readVal(keys.AUTO_IMPORT_INTERVAL, defaults.autoImportInterval), 10) || 0,
            outcome: linuxdoState.lastOutcome,
            lastSuccessAt: linuxdoState.lastSuccessAt || 0,
            lastAttemptAt: linuxdoState.lastAttemptAt || 0,
            lastError: linuxdoState.lastError || "",
            watermarkLabel: fmtWatermark(linuxdoState.watermark),
            statsLabel: fmtStats("linuxdo", linuxdoState.lastStats),
            scheduleLabel: "定时轮询导入 Linux.do 新收藏",
            detailLabel: "增量基线来自最近收藏时间 + 边界 ID",
        },
        {
            key: "bookmarks",
            label: "浏览器书签",
            enabled: !!readVal(keys.BOOKMARK_AUTO_IMPORT_ENABLED, defaults.bookmarkAutoImportEnabled),
            intervalMinutes: parseInt(readVal(keys.BOOKMARK_AUTO_IMPORT_INTERVAL, defaults.bookmarkAutoImportInterval), 10) || 0,
            outcome: bookmarkState.lastOutcome,
            lastSuccessAt: bookmarkState.lastSuccessAt || 0,
            lastAttemptAt: bookmarkState.lastAttemptAt || 0,
            lastError: bookmarkState.lastError || "",
            watermarkLabel: fmtWatermark(bookmarkState.watermark),
            statsLabel: fmtStats("bookmarks", bookmarkState.lastStats),
            scheduleLabel: `跟踪 ${Object.keys(bookmarkState.snapshot || {}).length} 个已知书签映射`,
            detailLabel: "增量基线来自书签时间 + 当前快照映射",
        },
    ].map((row) => {
        const outcomeMeta = fmtOutcome(row.outcome);
        const intervalLabel = row.enabled
            ? (row.intervalMinutes > 0 ? `${row.intervalMinutes} 分钟轮询` : "仅页面打开时补跑")
            : "未启用";
        return {
            ...row,
            outcomeLabel: outcomeMeta.label,
            outcomeTone: outcomeMeta.tone,
            intervalLabel,
            lastSuccessLabel: fmtDateTime(row.lastSuccessAt, "未成功同步"),
            lastAttemptLabel: fmtDateTime(row.lastAttemptAt, "未尝试"),
        };
    });

    const latestSuccessRow = sourceRows
        .filter((row) => row.lastSuccessAt > 0)
        .sort((a, b) => b.lastSuccessAt - a.lastSuccessAt)[0] || null;

    return {
        sourceRows,
        enabledCount: sourceRows.filter((row) => row.enabled).length,
        runningCount: sourceRows.filter((row) => row.outcome === "running").length,
        issueCount: sourceRows.filter((row) => row.enabled && (row.outcome === "error" || row.outcome === "partial")).length,
        latestSuccessSource: latestSuccessRow ? latestSuccessRow.label : "尚未建立",
        latestSuccessLabel: latestSuccessRow ? latestSuccessRow.lastSuccessLabel : "暂无成功记录",
    };
}

module.exports = {
    formatSyncDateTime,
    formatSyncWatermarkLabel,
    getSyncOutcomeMeta,
    buildSyncStatsText,
    buildUnifiedSyncModel,
};

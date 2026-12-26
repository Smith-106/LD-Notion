"use strict";

const { emit } = require("../coordination/event-bus");

/**
 * CorruptQuarantine — 损坏 JSON 原始数据隔离备份（零静默覆盖）
 *
 * 当存储键读取发生 JSON.parse 异常或结构损坏（非纯对象）时：
 * 1. 先将原始损坏串转存至 `<storageKey>:corrupt:<ts>`，绝不静默清空丢失历史线索
 * 2. 通过 `<storageKey>:corrupt_index` 维持有界环形索引（默认上限 3 份，FIFO 淘汰最旧）
 * 3. 通过 event-bus 发出 `storage:corrupt-quarantined` 结构化告警事件
 */
const MAX_QUARANTINE_ENTRIES = 3;
let _monotonicSeq = 0;

function _safeDelete(key) {
    try {
        if (typeof GM_deleteValue === "function") {
            GM_deleteValue(key);
        } else {
            GM_setValue(key, undefined);
        }
    } catch {
        // 清理失败不阻断隔离主流程
    }
}

function _stringifyRaw(rawValue) {
    if (typeof rawValue === "string") return rawValue;
    try {
        return JSON.stringify(rawValue);
    } catch {
        return String(rawValue);
    }
}

const CorruptQuarantine = {
    MAX_ENTRIES: MAX_QUARANTINE_ENTRIES,

    indexKeyFor(storageKey) {
        return `${storageKey}:corrupt_index`;
    },

    list(storageKey) {
        try {
            const raw = GM_getValue(this.indexKeyFor(storageKey), "[]");
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.key === "string") : [];
        } catch {
            return [];
        }
    },

    read(quarantineKey) {
        try {
            return GM_getValue(quarantineKey, null);
        } catch {
            return null;
        }
    },

    clear(storageKey) {
        const entries = this.list(storageKey);
        for (const item of entries) {
            _safeDelete(item.key);
        }
        _safeDelete(this.indexKeyFor(storageKey));
        return entries.length;
    },

    quarantine(storageKey, rawValue, meta = {}) {
        const timestamp = Date.now();
        const serialized = _stringifyRaw(rawValue);
        const existing = this.list(storageKey);
        let quarantineKey = `${storageKey}:corrupt:${timestamp}`;
        if (existing.some((item) => item.key === quarantineKey)) {
            _monotonicSeq += 1;
            quarantineKey = `${storageKey}:corrupt:${timestamp}_${_monotonicSeq}`;
        }

        const record = {
            key: quarantineKey,
            storageKey,
            timestamp,
            reason: String(meta.reason || "corrupt_json"),
            kind: String(meta.kind || "unknown"),
            sourceType: meta.sourceType ? String(meta.sourceType) : "",
            rawLength: serialized.length,
        };

        try {
            GM_setValue(quarantineKey, serialized);
            const nextIndex = [...existing, record];
            while (nextIndex.length > MAX_QUARANTINE_ENTRIES) {
                const oldest = nextIndex.shift();
                if (oldest && oldest.key) {
                    _safeDelete(oldest.key);
                }
            }
            GM_setValue(this.indexKeyFor(storageKey), JSON.stringify(nextIndex));
            emit("storage:corrupt-quarantined", record);
            return record;
        } catch (error) {
            emit("storage:write-failed", {
                key: quarantineKey,
                kind: "corrupt_quarantine",
                error: String(error?.message || error),
            });
            return null;
        }
    },
};

module.exports = { CorruptQuarantine };

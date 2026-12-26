"use strict";

const { CONFIG } = require("../config");
const { sha256HexSync } = require("../utils/sha256");
const { emit } = require("../coordination/event-bus");
const { CorruptQuarantine } = require("./corrupt-quarantine");

// v3.14.3 / M3a 双策略铁律：
// - 导出事实账本（linuxdo / bookmark，不可再生）强制 10,000 容量上限淘汰、严禁 90 天时间 TTL；
// - 可再生 URL 去重账本（zhihu / generic）沿用 90 天时间 TTL，防无界增长。
const DEDUP_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const DEDUP_CAPACITY_LIMIT = 10000;

// URL 键源：跨设备同步时 payload 哈希化(h:sha256)。本地账本同时保留原文键与哈希键双条目。
const URL_KEYED_SOURCES = Object.freeze(["bookmark", "zhihu", "generic"]);
// 仅可再生去重源使用 90 天时间 TTL；书签导出事实归口容量上限淘汰（10,000 条零 TTL）。
const TIME_TTL_SOURCES = Object.freeze(["zhihu", "generic"]);
const HASH_PREFIX = "h:";

/**
 * DedupStore — 基于 GM_getValue/GM_setValue 的去重存储
 * 每个源维护独立的去重集合
 * 支持 batch 模式减少 IPC 调用次数
 * 支持 TTL 淘汰防止无界增长
 */
const DedupStore = {
    DEDUP_TTL_MS,
    DEDUP_CAPACITY_LIMIT,
    URL_KEYED_SOURCES,
    TIME_TTL_SOURCES,
    keyFor(sourceType) {
        return `${CONFIG.STORAGE_KEYS.EXPORTED_TOPICS}:${sourceType}`;
    },

    /**
     * 哈希化判定: urlKeyed 源且键非 h: 前缀 → 返回哈希变体键; 其余原样返回。
     * (h: 前缀键来自同步 pull 应用, 防二次哈希)
     */
    _hashKeyFor(sourceType, dedupKey) {
        if (!URL_KEYED_SOURCES.includes(sourceType)) return dedupKey;
        if (String(dedupKey).startsWith(HASH_PREFIX)) return dedupKey;
        return HASH_PREFIX + sha256HexSync(dedupKey);
    },

    _loadSet(sourceType) {
        const key = this.keyFor(sourceType);
        const raw = GM_getValue(key, "{}");
        try {
            const parsed = JSON.parse(raw);
            // 损坏存储兜底: 非纯对象(数组/null/原始值)时严格模式赋值会抛 TypeError
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return parsed;
            }
            CorruptQuarantine.quarantine(key, raw, { sourceType, kind: "dedup", reason: "non_plain_object" });
            console.warn(`[LD-Notion] 去重账本结构异常(${sourceType}), 已隔离原数据并降级为空集`);
            return {};
        } catch {
            // M1: 损坏 JSON 先转存隔离键再降级空集，避免下次写回静默销毁历史账本
            CorruptQuarantine.quarantine(key, raw, { sourceType, kind: "dedup", reason: "json_parse_error" });
            console.warn(`[LD-Notion] 去重账本解析失败(${sourceType}), 已隔离原数据并降级为空集`);
            return {};
        }
    },

    _saveSet(sourceType, set) {
        // 单点写回同样淘汰过期条目(batch 路径由 endBatch 兜底, 双处幂等)。
        // v3.14.3: URL 键源按时间 TTL 淘汰; id 键源(导出账本)按容量上限淘汰,
        // 防止 90 天时间窗误删导出事实导致 UI 误判“待导出”。
        if (TIME_TTL_SOURCES.includes(sourceType)) {
            this._evictExpired(set);
        } else {
            this._evictByCapacity(set);
        }
        const key = this.keyFor(sourceType);
        try {
            GM_setValue(key, JSON.stringify(set));
        } catch (error) {
            emit("storage:write-failed", { key, sourceType, kind: "dedup", error: String(error?.message || error) });
            console.warn(`[LD-Notion] 去重账本写入失败(${sourceType}):`, error);
            return false;
        }
        // 3/3 共识(dsf+glm+qwen): 非 batch 写回(markTopicExported / markClipperExported /
        // markItemSeen / unmarkSeen)此前不发事件 → SyncEngine 唯一 push 触发源缺失,
        // 手动导出的账本永不推送他端 → 跨设备重复导出。事件下沉到唯一持久化出口。
        emit("storage:state-committed", { sourceType, kind: "dedup" });
        return true;
    },

    // --- batch 模式: 减少 IPC 调用(全盘审计 find 7: 单槽 → 按 sourceType 分槽,
    // 多导入器并发时 A 的缓存被 B 覆盖丢失, 现每源独立缓存) ---
    _batchCaches: Object.create(null),    // sourceType → { set, dirty, dirtyKeys, deleted, wiped }

    /**
     * 开始批量模式 (SyncCoordinator 在 sync 循环前后调用)
     * @param {string} sourceType
     */
    beginBatch(sourceType) {
        // v3.14.6 (CC-06) & IMP-H06: 嵌套引用计数 —— 槽已存在则递增 depth 复用，避免内层 endBatch 过早拆掉外层批量缓存
        if (this._batchCaches[sourceType]) {
            this._batchCaches[sourceType].depth = (this._batchCaches[sourceType].depth || 1) + 1;
            return;
        }
        // dirtyKeys: 本 batch 内 markSeen 触及的键(仅这些参与 rebase 写回, 防陈旧快照复活他处已删键)
        // deleted: 本 batch 内 unmarkSeen 墓碑(键 → 删除时刻; endBatch 仅在盘上值不新于墓碑时删除,
        // 防 rebase 并集复活, 也防覆盖他 tab 在墓碑之后的重新标记)
        // wiped: clearSeen 整本清空(#18) 时置位, endBatch 勿与盘上旧集并集复活
        this._batchCaches[sourceType] = {
            set: this._loadSet(sourceType),
            dirty: false,
            dirtyKeys: new Set(),
            deleted: new Map(),
            wiped: false,
            depth: 1,
        };
    },

    /**
     * 在保持批量模式开启的同时将当前脏变更安全刷盘（兼顾崩溃安全性与批量吞吐）。
     * @param {string} [sourceType]
     */
    flushBatch(sourceType) {
        const targets = sourceType ? [sourceType] : Object.keys(this._batchCaches);
        for (const src of targets) {
            const cache = this._batchCaches[src];
            if (!cache || !cache.dirty) continue;
            let next;
            if (cache.wiped) {
                next = { ...cache.set };
            } else {
                next = this._loadSet(src);
                const dirtyKeys = cache.dirtyKeys || new Set();
                for (const k of dirtyKeys) {
                    if (!Object.prototype.hasOwnProperty.call(cache.set, k)) continue;
                    const ts = cache.set[k];
                    const prev = next[k];
                    if (prev === undefined || Number(ts) > Number(prev)) next[k] = ts;
                }
                if (cache.deleted) {
                    for (const [k, delTs] of cache.deleted) {
                        if (next[k] === undefined || Number(next[k]) <= Number(delTs)) delete next[k];
                    }
                }
            }
            if (TIME_TTL_SOURCES.includes(src)) {
                this._evictExpired(next);
            } else {
                this._evictByCapacity(next);
            }
            if (!this._saveSet(src, next)) continue;
            cache.set = next;
            cache.dirty = false;
            cache.wiped = false;
            if (cache.dirtyKeys) cache.dirtyKeys.clear();
            if (cache.deleted) cache.deleted.clear();
        }
    },

    /**
     * 结束批量模式，如有变更则一次写回。
     * 写回前自动淘汰超过 TTL 的过期条目（PERF-001）。
     * v3.14.6 (CC-06): 写回前 rebase —— 重读 fresh set 并集, 同键 max ts,
     * 防跨 batch 并发时后写者以陈旧内存快照覆盖先写者已落盘条目。
     * @param {string} [sourceType] 指定源; 省略时 flush 全部缓存
     */
    endBatch(sourceType) {
        if (sourceType) {
            const cache = this._batchCaches[sourceType];
            if (!cache) return;
            const nextDepth = (cache.depth || 1) - 1;
            if (nextDepth > 0) {
                cache.depth = nextDepth;
                return;
            }
            try {
                this.flushBatch(sourceType);
            } finally {
                delete this._batchCaches[sourceType];
                // P4 收敛(c10): 同 tab 落盘不触发 GM 值变更事件 —— Storage._exportedTopicsCache
                // 会继续指向已脱离的 batch 快照(缺其他 tab 在本批期间写入的键)。专用事件通知清缓存
                emit("storage:batch-committed", { sourceType });
            }
            return;
        }
        try {
            this.flushBatch();
        } finally {
            this._batchCaches = Object.create(null);
            emit("storage:batch-committed", { sourceType: "*" });
        }
    },

    _batchGet(sourceType) {
        return this._batchCaches[sourceType] || null;
    },

    /**
     * 淘汰超过 TTL 的过期条目（就地修改）
     * @param {Object} set - dedup 集合 {key: timestamp}
     * @returns {number} 淘汰的条目数
     */
    _evictExpired(set) {
        const cutoff = Date.now() - DEDUP_TTL_MS;
        let evicted = 0;
        for (const key of Object.keys(set)) {
            if (set[key] < cutoff) {
                delete set[key];
                evicted++;
            }
        }
        return evicted;
    },

    /**
     * 容量上限淘汰（v3.14.3，id 键源导出账本专用）：
     * 仅当集合超过 DEDUP_CAPACITY_LIMIT 时淘汰最旧条目，
     * 防止导出账本无界增长，同时不因 90 天时间窗误删导出事实。
     * @param {Object} set - dedup 集合 {key: timestamp}
     * @returns {number} 淘汰的条目数
     */
    _evictByCapacity(set) {
        const keys = Object.keys(set);
        const excess = keys.length - DEDUP_CAPACITY_LIMIT;
        if (excess <= 0) return 0;
        keys.sort((a, b) => Number(set[a] || 0) - Number(set[b] || 0));
        let evicted = 0;
        for (let i = 0; i < excess && i < keys.length; i++) {
            delete set[keys[i]];
            evicted++;
        }
        return evicted;
    },

    /**
     * 检查条目是否已存在
     * @param {string} sourceType - 源类型
     * @param {string} dedupKey - 去重键
     * @returns {boolean}
     */
    isDuplicate(sourceType, dedupKey) {
        // batch 模式下从缓存读取
        const batch = this._batchGet(sourceType);
        if (batch) {
            const set = batch.set;
            // P4 收敛(c10): URL 键源的过期条目读取侧即视为不存在 —— 仅靠写回淘汰会让
            // 过期条目在下一次写回之前一直阻断重新导入(账本 TTL 语义失效)
            if (this._isLiveEntry(sourceType, set, dedupKey)) return true;
            // urlKeyed 源: 同步 pull 应用的哈希键也命中(跨设备去重)
            const hashed = this._hashKeyFor(sourceType, dedupKey);
            return hashed !== dedupKey && this._isLiveEntry(sourceType, set, hashed);
        }
        const set = this._loadSet(sourceType);
        if (this._isLiveEntry(sourceType, set, dedupKey)) return true;
        const hashed = this._hashKeyFor(sourceType, dedupKey);
        return hashed !== dedupKey && this._isLiveEntry(sourceType, set, hashed);
    },

    /**
     * 读取侧存活判定: id 键源(导出账本)永不过期; URL 键源仅 ts 在 TTL 窗口内算命中。
     * @param {string} sourceType
     * @param {Object} set - {key: timestamp}
     * @param {string} key
     * @returns {boolean}
     */
    _isLiveEntry(sourceType, set, key) {
        if (!Object.prototype.hasOwnProperty.call(set, key)) return false;
        if (!TIME_TTL_SOURCES.includes(sourceType)) return true;
        const ts = Number(set[key]);
        // 无法解析为合法时间戳的旧值回退为存活(不因格式而误放行重新导入)
        if (!Number.isFinite(ts) || ts <= 0) return true;
        return ts >= Date.now() - DEDUP_TTL_MS;
    },

    /**
     * 标记条目为已见(urlKeyed 源双写哈希键, 与同步 payload 键空间一致)
     * v3.14.6 (DC-008): 可选 ts 参数(远端 TTL 起点失真修复), 显式取 max
     * @param {string} sourceType
     * @param {string} dedupKey
     * @param {number} [ts] - 条目时间戳, 默认 Date.now()
     */
    markSeen(sourceType, dedupKey, ts) {
        const now = ts === undefined ? Date.now() : Number(ts);
        const stamp = Number.isFinite(now) && now > 0 ? now : Date.now();
        const hashed = this._hashKeyFor(sourceType, dedupKey);
        // batch 模式下在内存缓存中标记
        const batch = this._batchGet(sourceType);
        if (batch) {
            if (!batch.set[dedupKey] || batch.set[dedupKey] < stamp) batch.set[dedupKey] = stamp;
            if (hashed !== dedupKey && (!batch.set[hashed] || batch.set[hashed] < stamp)) batch.set[hashed] = stamp;
            if (batch.dirtyKeys) {
                batch.dirtyKeys.add(dedupKey);
                if (hashed !== dedupKey) batch.dirtyKeys.add(hashed);
            }
            if (batch.deleted) {
                batch.deleted.delete(dedupKey);
                if (hashed !== dedupKey) batch.deleted.delete(hashed);
            }
            batch.dirty = true;
            return;
        }
        const set = this._loadSet(sourceType);
        if (!set[dedupKey] || set[dedupKey] < stamp) set[dedupKey] = stamp;
        if (hashed !== dedupKey && (!set[hashed] || set[hashed] < stamp)) set[hashed] = stamp;
        this._saveSet(sourceType, set);
    },

    /**
     * 清除单个去重键(batch/非 batch 双路径,与 markSeen 对称; urlKeyed 源双删哈希键)
     * @param {string} sourceType
     * @param {string} dedupKey
     */
    unmarkSeen(sourceType, dedupKey) {
        const hashed = this._hashKeyFor(sourceType, dedupKey);
        const batch = this._batchGet(sourceType);
        if (batch) {
            if (Object.prototype.hasOwnProperty.call(batch.set, dedupKey)) {
                delete batch.set[dedupKey];
            }
            if (hashed !== dedupKey) {
                delete batch.set[hashed];
            }
            // 即便键仅在盘上、不在本批快照, 也记墓碑 —— endBatch 必须从 fresh 删掉
            if (batch.deleted) {
                const delTs = Date.now();
                batch.deleted.set(dedupKey, delTs);
                if (hashed !== dedupKey) batch.deleted.set(hashed, delTs);
            }
            if (batch.dirtyKeys) {
                batch.dirtyKeys.delete(dedupKey);
                if (hashed !== dedupKey) batch.dirtyKeys.delete(hashed);
            }
            batch.dirty = true;
            return;
        }
        const set = this._loadSet(sourceType);
        let changed = false;
        if (Object.prototype.hasOwnProperty.call(set, dedupKey)) {
            delete set[dedupKey];
            changed = true;
        }
        if (hashed !== dedupKey && Object.prototype.hasOwnProperty.call(set, hashed)) {
            delete set[hashed];
            changed = true;
        }
        if (changed) this._saveSet(sourceType, set);
    },

    /**
     * 获取源的完整去重集合
     * @param {string} sourceType
     * @returns {Object}
     */
    getSeen(sourceType) {
        const batch = this._batchGet(sourceType);
        if (batch) {
            return batch.set;
        }
        return this._loadSet(sourceType);
    },

    /**
     * 清空源的已见集合
     * @param {string} sourceType
     */
    clearSeen(sourceType) {
        const batch = this._batchGet(sourceType);
        if (batch) {
            batch.set = {};
            batch.dirty = true;
            batch.wiped = true; // endBatch 勿与盘上旧集并集复活
            if (batch.dirtyKeys) batch.dirtyKeys.clear();
            if (batch.deleted) batch.deleted.clear();
            return;
        }
        GM_deleteValue(this.keyFor(sourceType));
        // 3/3 共识: 非 batch 清空同样必须通知同步引擎(否则他端 pull 回旧账本使删除复活)
        emit("storage:state-committed", { sourceType, kind: "dedup" });
    },
};

module.exports = { DedupStore };

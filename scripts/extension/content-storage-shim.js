"use strict";
// scripts/extension/content-storage-shim.js — MV3 Content Script 存储垫片、配额监控、监听器与租约仲裁通道生成器。

const { CONFIG } = require("../../src/config");

const _ALL_STORAGE_KEYS = Object.freeze(Array.from(new Set([
    ...Object.values(CONFIG.STORAGE_KEYS || {}),
    "ldb_sync_state_v2",
    "ldb_dedup_v2_linuxdo",
    "ldb_dedup_v2_bookmark",
    "ldb_dedup_v2_zhihu",
    "ldb_dedup_v2_generic",
    "ldb_auto_sync_lease:linuxdo",
    "ldb_auto_sync_lease:bookmark",
])).filter((k) => k !== CONFIG.STORAGE_KEYS.BACKUP_ROLLBACK_SNAPSHOT));

const _OAUTH_CALLBACK_STORAGE_KEYS = Object.freeze([
    CONFIG.STORAGE_KEYS.NOTION_API_KEY,
    CONFIG.STORAGE_KEYS.NOTION_AUTH_MODE,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_ID,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_REDIRECT_URI,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_LEASE,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_STATE,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_META,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_NOTICE,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_POST_AUTH_TARGET,
    CONFIG.STORAGE_KEYS.THEME_PREFERENCE,
    CONFIG.STORAGE_KEYS.FONT_SCALE,
    CONFIG.STORAGE_KEYS.STORAGE_SCHEMA_VERSION,
]);

const _LIGHTWEIGHT_SITE_STORAGE_KEYS = Object.freeze([
    ..._OAUTH_CALLBACK_STORAGE_KEYS,
    CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID,
    CONFIG.STORAGE_KEYS.EXPORT_TARGET_TYPE,
    CONFIG.STORAGE_KEYS.PARENT_PAGE_ID,
    CONFIG.STORAGE_KEYS.IMG_MODE,
    CONFIG.STORAGE_KEYS.PERMISSION_LEVEL,
    CONFIG.STORAGE_KEYS.REQUIRE_CONFIRM,
    CONFIG.STORAGE_KEYS.ENABLE_AUDIT_LOG,
    CONFIG.STORAGE_KEYS.REQUEST_DELAY,
    CONFIG.STORAGE_KEYS.AI_SERVICE,
    CONFIG.STORAGE_KEYS.AI_API_KEY,
    CONFIG.STORAGE_KEYS.AI_MODEL,
    CONFIG.STORAGE_KEYS.AI_CATEGORIES,
    CONFIG.STORAGE_KEYS.AI_BASE_URL,
    CONFIG.STORAGE_KEYS.OBS_API_URL,
    CONFIG.STORAGE_KEYS.OBS_API_KEY,
    CONFIG.STORAGE_KEYS.OBS_DIR,
    CONFIG.STORAGE_KEYS.OBS_IMG_MODE,
    CONFIG.STORAGE_KEYS.OBS_IMG_DIR,
    CONFIG.STORAGE_KEYS.PANEL_SIZE_GENERIC,
    CONFIG.STORAGE_KEYS.FLOAT_BTN_POSITION,
    CONFIG.STORAGE_KEYS.COLLAPSE_STATE,
    CONFIG.STORAGE_KEYS.EXPORT_STATUS_SOURCE,
    "ldb_sync_state_v2",
    "ldb_dedup_v2_zhihu",
    "ldb_dedup_v2_generic",
]);

function buildStorageAndLeaseShim() {
    return `// Storage 垫片 — 同步封装异步 chrome.storage.local
// 因为原脚本使用同步 GM_getValue/GM_setValue，
// 我们使用一个内存缓存 + 异步回写 + 失败重入 + pagehide 强刷的策略
const _gmStorage = Object.create(null);
const _pendingWrites = Object.create(null);
const _writeRetryCounts = Object.create(null);
const _MAX_WRITE_RETRIES = 3;
const _STORAGE_QUOTA_BYTES = 10 * 1024 * 1024;
const _STORAGE_QUOTA_WARN_RATIO = 0.8;
let _quotaWarned = false;
let _writeFlushScheduled = false;
let _retryFlushTimer = null;
const _localWriteEchoes = Object.create(null);
const _LOCAL_ECHO_TTL_MS = 2000;
const _LOCAL_ECHO_MAX_PER_KEY = 32;
const _SITE_KEYS_FULL = ${JSON.stringify(_ALL_STORAGE_KEYS)};
const _SITE_KEYS_OAUTH = ${JSON.stringify(_OAUTH_CALLBACK_STORAGE_KEYS)};
const _SITE_KEYS_LIGHTWEIGHT = ${JSON.stringify(_LIGHTWEIGHT_SITE_STORAGE_KEYS)};

function _recordLocalEcho(key, hasValue, value) {
    const now = Date.now();
    let queue = _localWriteEchoes[key];
    if (!queue) {
        queue = [];
        _localWriteEchoes[key] = queue;
    } else {
        while (queue.length && queue[0].expiresAt < now) {
            queue.shift();
        }
    }
    queue.push({
        hasValue,
        value,
        expiresAt: now + _LOCAL_ECHO_TTL_MS,
    });
    if (queue.length > _LOCAL_ECHO_MAX_PER_KEY) {
        queue.splice(0, queue.length - _LOCAL_ECHO_MAX_PER_KEY);
    }
}

function _consumeLocalEcho(key, change) {
    const queue = _localWriteEchoes[key];
    if (!queue || !queue.length) return false;
    const now = Date.now();
    while (queue.length && queue[0].expiresAt < now) {
        queue.shift();
    }
    if (!queue.length) {
        delete _localWriteEchoes[key];
        return false;
    }
    const hasNew = !!(change && typeof change.newValue !== "undefined");
    const newVal = hasNew ? change.newValue : undefined;
    for (let i = 0; i < queue.length; i++) {
        const entry = queue[i];
        let same = false;
        if (entry.hasValue === hasNew) {
            if (!hasNew || entry.value === newVal) {
                same = true;
            } else if (typeof entry.value === "object" && entry.value !== null && typeof newVal === "object" && newVal !== null) {
                try {
                    same = JSON.stringify(entry.value) === JSON.stringify(newVal);
                } catch (_) {
                    same = false;
                }
            }
        }
        if (same) {
            queue.splice(i, 1);
            if (!queue.length) delete _localWriteEchoes[key];
            return true;
        }
    }
    return false;
}

function _requeueFailedBatch(batch, reason) {
    let requeued = false;
    for (const k of Object.keys(batch)) {
        if (Object.prototype.hasOwnProperty.call(_pendingWrites, k)) continue;
        const attempts = (_writeRetryCounts[k] || 0) + 1;
        if (attempts <= _MAX_WRITE_RETRIES) {
            _writeRetryCounts[k] = attempts;
            _pendingWrites[k] = batch[k];
            requeued = true;
        } else {
            delete _writeRetryCounts[k];
            console.error("[LD-Notion] chrome.storage.local.set 超过最大重试次数，放弃键:", k, reason);
        }
    }
    if (requeued && !_retryFlushTimer && typeof setTimeout === "function") {
        _retryFlushTimer = setTimeout(() => {
            _retryFlushTimer = null;
            _flushPendingWrites();
        }, 250);
    }
}

function _checkStorageQuota() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local
        || typeof chrome.storage.local.getBytesInUse !== "function") {
        return;
    }
    try {
        chrome.storage.local.getBytesInUse(null, (bytes) => {
            if (chrome.runtime && chrome.runtime.lastError) return;
            if (!Number.isFinite(bytes)) return;
            const ratio = bytes / _STORAGE_QUOTA_BYTES;
            if (ratio >= _STORAGE_QUOTA_WARN_RATIO) {
                if (!_quotaWarned) {
                    _quotaWarned = true;
                    console.warn("[LD-Notion] chrome.storage.local 使用率达到 " + Math.round(ratio * 100) + "% (" + bytes + "/" + _STORAGE_QUOTA_BYTES + " bytes)，建议清理日志或导出备份");
                    if (typeof globalThis !== "undefined") {
                        globalThis.__LD_NOTION_STORAGE_QUOTA_WARNING__ = {
                            bytes,
                            quotaBytes: _STORAGE_QUOTA_BYTES,
                            ratio,
                            ts: Date.now(),
                        };
                    }
                }
            } else if (_quotaWarned && ratio < _STORAGE_QUOTA_WARN_RATIO - 0.05) {
                _quotaWarned = false;
            }
        });
    } catch (_) { /* 忽略配额探测异常 */ }
}

function _flushPendingWrites() {
    _writeFlushScheduled = false;
    const keys = Object.keys(_pendingWrites);
    if (keys.length === 0) return;
    const batch = {};
    for (const k of keys) {
        batch[k] = _pendingWrites[k];
        delete _pendingWrites[k];
        _recordLocalEcho(k, true, batch[k]);
    }
    let settled = false;
    const onSuccess = () => {
        if (settled) return;
        settled = true;
        for (const k of keys) delete _writeRetryCounts[k];
        _checkStorageQuota();
    };
    const onFailure = (reason) => {
        if (settled) return;
        settled = true;
        console.warn("[LD-Notion] chrome.storage.local.set 失败:", reason);
        _requeueFailedBatch(batch, reason);
    };
    try {
        const p = chrome.storage.local.set(batch, () => {
            if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                onFailure(chrome.runtime.lastError.message);
                return;
            }
            onSuccess();
        });
        if (p && typeof p.then === "function") {
            p.then(() => onSuccess(), (err) => onFailure((err && err.message) || err));
        }
    } catch (err) {
        onFailure((err && err.message) || err);
    }
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", () => {
        if (Object.keys(_pendingWrites).length > 0) _flushPendingWrites();
    });
}
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden" && Object.keys(_pendingWrites).length > 0) {
            _flushPendingWrites();
        }
    });
}

function _getSiteScopedStorageKeys() {
    try {
        const loc = (typeof window !== "undefined" && window.location) || (typeof location !== "undefined" ? location : null);
        const host = String((loc && loc.hostname) || "").toLowerCase();
        if (host === "smith-106.github.io") return _SITE_KEYS_OAUTH.slice();
        if (host === "linux.do" || host.endsWith(".linux.do")
            || host === "notion.so" || host.endsWith(".notion.so")) {
            return _SITE_KEYS_FULL.slice();
        }
        return _SITE_KEYS_LIGHTWEIGHT.slice();
    } catch (_) {
        return _SITE_KEYS_LIGHTWEIGHT.slice();
    }
}

let _gmInitDone = false;
const _gmPreInitChanges = [];

function _gmInitStorage() {
    const keysToLoad = _getSiteScopedStorageKeys();
    return new Promise((resolve) => {
        chrome.storage.local.get(keysToLoad, (data) => {
            if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                console.warn("[LD-Notion] chrome.storage.local.get 失败:", chrome.runtime.lastError.message);
            }
            Object.assign(_gmStorage, data || {});
            // F-31: 重放初始化期间到达的 onChanged，防止陈旧 get 快照覆盖期间更新
            while (_gmPreInitChanges.length > 0) {
                const queued = _gmPreInitChanges.shift();
                for (const key of Object.keys(queued)) {
                    const ch = queued[key];
                    if (ch && typeof ch.newValue !== "undefined") {
                        _gmStorage[key] = ch.newValue;
                    } else {
                        delete _gmStorage[key];
                    }
                }
            }
            _gmInitDone = true;
            resolve();
        });
    });
}

function GM_getValue(key, defaultValue) {
    if (Object.prototype.hasOwnProperty.call(_gmStorage, key)) return _gmStorage[key];
    return defaultValue;
}

function GM_setValue(key, value) {
    const hasKey = Object.prototype.hasOwnProperty.call(_gmStorage, key);
    // IMP-M11: 相同原始值写操作短路，避免无意义 chrome.storage.local.set 与回声队列膨胀
    if (hasKey && (value === null || typeof value !== "object") && Object.is(_gmStorage[key], value)) {
        return;
    }
    _gmStorage[key] = value;
    _pendingWrites[key] = value;
    if (!_writeFlushScheduled) {
        _writeFlushScheduled = true;
        if (typeof queueMicrotask === "function") {
            queueMicrotask(_flushPendingWrites);
        } else {
            setTimeout(_flushPendingWrites, 0);
        }
    }
}

function GM_deleteValue(key) {
    delete _gmStorage[key];
    delete _pendingWrites[key];
    _recordLocalEcho(key, false, undefined);
    try {
        const p = chrome.storage.local.remove(key, () => {
            if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                console.warn("[LD-Notion] chrome.storage.local.remove 失败:", chrome.runtime.lastError.message);
            }
        });
        if (p && typeof p.catch === "function") {
            p.catch((err) => console.warn("[LD-Notion] chrome.storage.local.remove 失败:", (err && err.message) || err));
        }
    } catch (err) {
        console.warn("[LD-Notion] chrome.storage.local.remove 异常:", (err && err.message) || err);
    }
}

// 跨页配置变更监听垫片(三模型共识):chrome.storage.onChanged 映射为 GM_addValueChangeListener / GM_removeValueChangeListener
var _gmValueChangeListeners = Object.create(null);
var _gmListenerNextId = 1;
var _gmListenerById = Object.create(null);
function GM_addValueChangeListener(key, callback) {
    if (typeof callback !== "function") return 0;
    const id = _gmListenerNextId++;
    if (!_gmValueChangeListeners[key]) _gmValueChangeListeners[key] = [];
    const entry = { id, key, callback };
    _gmValueChangeListeners[key].push(entry);
    _gmListenerById[id] = entry;
    return id;
}
function GM_removeValueChangeListener(listenerId) {
    const entry = _gmListenerById[listenerId];
    if (!entry) return false;
    delete _gmListenerById[listenerId];
    const list = _gmValueChangeListeners[entry.key];
    if (list) {
        const idx = list.indexOf(entry);
        if (idx !== -1) list.splice(idx, 1);
        if (list.length === 0) delete _gmValueChangeListeners[entry.key];
    }
    return true;
}
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        if (!_gmInitDone) {
            _gmPreInitChanges.push(changes);
        }
        for (const key of Object.keys(changes)) {
            const change = changes[key];
            // v3.14.6 (AUD-ARCH-04): 内存快照随 onChanged 回写 —— 跨 tab 修改本页可见
            if (change && typeof change.newValue !== "undefined") {
                _gmStorage[key] = change.newValue;
            } else {
                delete _gmStorage[key];
            }
            const isLocalEcho = _consumeLocalEcho(key, change);
            const remote = !isLocalEcho;
            const cbs = _gmValueChangeListeners[key];
            if (!cbs || !cbs.length) continue;
            for (const entry of cbs.slice()) {
                try {
                    // v3.14.6 (AUD-ARCH-04) & REV-M02: 参数序对齐 TM —— (key, oldValue, newValue, remote)
                    // 本页写入回声 remote=false，其他 tab/popup 写入 remote=true
                    entry.callback(key, change && change.oldValue, change && typeof change.newValue !== "undefined" ? change.newValue : undefined, remote);
                } catch (_) { /* 回调失败不影响存储 */ }
            }
        }
    });
}

// M2: 暴露 MV3 SW 原子租约仲裁通道，供 SyncLock 实现真实跨 Tab 互斥
if (typeof globalThis !== "undefined" && typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
    globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__ = {
        request(op, key, owner, ttlMs) {
            return new Promise((resolve, reject) => {
                try {
                    chrome.runtime.sendMessage(
                        { type: "LD_NOTION_LEASE_OP", payload: { op, key, owner, ttlMs } },
                        (resp) => {
                            if (chrome.runtime && chrome.runtime.lastError) {
                                reject(new Error(chrome.runtime.lastError.message));
                                return;
                            }
                            if (!resp || !resp.success) {
                                reject(new Error((resp && resp.error) || "lease-op-failed"));
                                return;
                            }
                            resolve(resp.data || {});
                        }
                    );
                } catch (err) {
                    reject(err);
                }
            });
        },
    };
}`;
}

module.exports = {
    buildStorageAndLeaseShim,
};

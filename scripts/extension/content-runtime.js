"use strict";
// scripts/extension/content-runtime.js — MV3 Content Script 运行时与 GM_* API 垫片生成器。

const { GENERATED_SECTION_MARKERS } = require("./userscript-patcher");

function buildGmShim(scriptVersion = "") {
    return `${GENERATED_SECTION_MARKERS.gmShimStart}
/**
 * GM_* API 垫片 — 将 Tampermonkey API 映射到 Chrome Extension API
 * 由 build-extension.js 自动生成
 */

// GM_info 垫片(全盘审计修复 + REV-M26): UpdateChecker.getCurrentVersion 依赖 GM_info.script.version,
// Utils.isUserscriptMode 依赖顶层 GM_info.scriptHandler === "chrome-extension"
const GM_info = {
    scriptHandler: "chrome-extension",
    script: {
        version: ${JSON.stringify(scriptVersion || "0.0.0")},
    },
    platform: { name: "chrome" },
};

// Storage 垫片 — 同步封装异步 chrome.storage.local
// 因为原脚本使用同步 GM_getValue/GM_setValue，
// 我们使用一个内存缓存 + 异步回写的策略
const _gmStorage = Object.create(null);
const _pendingWrites = Object.create(null);
let _writeFlushScheduled = false;
const _localWriteEchoes = Object.create(null);
const _LOCAL_ECHO_TTL_MS = 2000;
const _LOCAL_ECHO_MAX_PER_KEY = 32;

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

function _flushPendingWrites() {
    _writeFlushScheduled = false;
    const batch = { ..._pendingWrites };
    for (const k of Object.keys(_pendingWrites)) delete _pendingWrites[k];
    const keys = Object.keys(batch);
    if (keys.length > 0) {
        for (const k of keys) {
            _recordLocalEcho(k, true, batch[k]);
        }
        try {
            const p = chrome.storage.local.set(batch, () => {
                if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                    console.warn("[LD-Notion] chrome.storage.local.set 失败:", chrome.runtime.lastError.message);
                }
            });
            if (p && typeof p.catch === "function") {
                p.catch((err) => console.warn("[LD-Notion] chrome.storage.local.set 失败:", (err && err.message) || err));
            }
        } catch (err) {
            console.warn("[LD-Notion] chrome.storage.local.set 异常:", (err && err.message) || err);
        }
    }
}

let _gmInitDone = false;
const _gmPreInitChanges = [];

function _gmInitStorage() {
    return new Promise((resolve) => {
        chrome.storage.local.get(null, (data) => {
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

// 跨页配置变更监听垫片(三模型共识):chrome.storage.onChanged 映射为 GM_addValueChangeListener
var _gmValueChangeListeners = Object.create(null);
function GM_addValueChangeListener(key, callback) {
    if (typeof callback !== "function") return 0;
    if (!_gmValueChangeListeners[key]) _gmValueChangeListeners[key] = [];
    _gmValueChangeListeners[key].push(callback);
    return _gmValueChangeListeners[key].length;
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
            for (const cb of cbs) {
                try {
                    // v3.14.6 (AUD-ARCH-04) & REV-M02: 参数序对齐 TM —— (key, oldValue, newValue, remote)
                    // 本页写入回声 remote=false，其他 tab/popup 写入 remote=true
                    cb(key, change && change.oldValue, change && typeof change.newValue !== "undefined" ? change.newValue : undefined, remote);
                } catch (_) { /* 回调失败不影响存储 */ }
            }
        }
    });
}

function _gmBytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x2000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
        binary += String.fromCharCode.apply(null, chunk);
    }
    return btoa(binary);
}

function _gmBase64ToUint8(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

// HTTP 请求垫片 — 通过 background service worker 代理（完整支持二进制请求体与 blob/arraybuffer/json responseType）
function GM_xmlhttpRequest(details) {
    const { method, url, headers, data, responseType, onload, onerror, timeout, ontimeout, anonymous } = details || {};

    const dispatch = (serializedData, bodyEncoding) => {
        try {
            chrome.runtime.sendMessage(
                {
                    type: "GM_xmlhttpRequest",
                    payload: {
                        method,
                        url,
                        headers,
                        data: serializedData,
                        bodyEncoding: bodyEncoding || "",
                        responseType: responseType || "",
                        timeout,
                        anonymous: anonymous === true
                    }
                },
                (response) => {
                    if (chrome.runtime.lastError) {
                        if (onerror) onerror({ error: chrome.runtime.lastError.message });
                        return;
                    }
                    if (response && response.success) {
                        let responseVal = response.responseText;
                        let responseText = response.responseText;
                        if (response.responseBase64 !== undefined && response.responseBase64 !== null) {
                            const bytes = _gmBase64ToUint8(response.responseBase64);
                            responseText = "";
                            if (responseType === "arraybuffer") {
                                responseVal = bytes.buffer;
                            } else if (responseType === "blob" && typeof Blob !== "undefined") {
                                responseVal = new Blob([bytes], { type: response.contentType || "application/octet-stream" });
                            } else {
                                responseVal = bytes.buffer;
                            }
                        } else if (responseType === "json") {
                            try {
                                responseVal = JSON.parse(response.responseText);
                            } catch (_) {
                                responseVal = null;
                            }
                        }
                        if (onload) onload({
                            status: response.status,
                            statusText: response.statusText || "",
                            responseText,
                            responseHeaders: response.responseHeaders || "",
                            response: responseVal,
                            finalUrl: response.finalUrl || url
                        });
                    } else if (response && response.timedOut && ontimeout) {
                        // background 用 AbortController 实现超时，透传回 ontimeout（REL-002）
                        ontimeout();
                    } else {
                        if (onerror) onerror({
                            error: (response && response.error) || "Unknown error"
                        });
                    }
                }
            );
        } catch (err) {
            if (onerror) onerror({ error: (err && err.message) || String(err) });
        }
    };

    if (data instanceof ArrayBuffer) {
        dispatch(_gmBytesToBase64(new Uint8Array(data)), "base64");
        return;
    }
    if (ArrayBuffer.isView(data)) {
        dispatch(_gmBytesToBase64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), "base64");
        return;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
        data.arrayBuffer()
            .then((buf) => dispatch(_gmBytesToBase64(new Uint8Array(buf)), "base64"))
            .catch((err) => {
                if (onerror) onerror({ error: (err && err.message) || String(err) });
            });
        return;
    }
    dispatch(data, "");
}

// 通知垫片
// v3.14.6 (AUD-ARCH-12): MV3 content script 无 chrome.notifications 权限 → 原守卫静默 no-op;
// 改经 background onMessage 分支转发(chrome.notifications.create 在 background 执行)
function GM_notification(detailsOrTitle, textOrUndefined) {
    let title, text;
    if (typeof detailsOrTitle === "object") {
        title = detailsOrTitle.title || "LD-Notion";
        text = detailsOrTitle.text || "";
    } else {
        title = detailsOrTitle || "LD-Notion";
        text = textOrUndefined || "";
    }

    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
        try {
            chrome.runtime.sendMessage({ type: "LD_NOTION_NOTIFY", payload: { title, text } });
        } catch (_) { /* 扩展上下文不可用时静默 */ }
    }
}

// 标记桥接扩展可用（仅在受信任站点注入标记与桥接监听，防止任意第三方网页探测/越权调用）
function _isTrustedBookmarkBridgeOrigin() {
    try {
        const loc = (typeof window !== "undefined" && window.location) || (typeof location !== "undefined" ? location : null);
        if (!loc || loc.protocol !== "https:") return false;
        const host = String(loc.hostname || "").toLowerCase();
        return host === "linux.do" || host.endsWith(".linux.do")
            || host === "notion.so" || host.endsWith(".notion.so");
    } catch { return false; }
}

function _extBookmarkRpc(action, payload, options) {
    return new Promise((resolve, reject) => {
        if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
            reject(new Error("扩展运行环境不可用"));
            return;
        }
        const timeoutMs = (options && Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0)
            ? Number(options.timeoutMs)
            : 30000;
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error("书签扩展请求超时"));
        }, timeoutMs);
        const finish = (fn, arg) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(arg);
        };
        try {
            chrome.runtime.sendMessage(
                { type: "LD_NOTION_BOOKMARKS", payload: Object.assign({ action }, payload || {}) },
                (response) => {
                    if (chrome.runtime.lastError) {
                        finish(reject, new Error(chrome.runtime.lastError.message));
                        return;
                    }
                    if (!response || !response.success) {
                        finish(reject, new Error((response && response.error) || "书签请求失败"));
                        return;
                    }
                    finish(resolve, response.data);
                }
            );
        } catch (err) {
            finish(reject, err instanceof Error ? err : new Error(String(err)));
        }
    });
}

function _injectBookmarkBridgeMarker() {
    if (!_isTrustedBookmarkBridgeOrigin() || typeof document === "undefined") return;
    if (typeof document.querySelector === "function" && document.querySelector('meta[name="ld-notion-ext"]')) return;
    const mount = document.head || document.documentElement;
    if (!mount || typeof mount.appendChild !== "function") return;
    const marker = document.createElement("meta");
    marker.name = "ld-notion-ext";
    marker.content = "ready";
    mount.appendChild(marker);
}

if (_isTrustedBookmarkBridgeOrigin() && typeof document !== "undefined") {
    if (document.head || document.documentElement) {
        _injectBookmarkBridgeMarker();
    } else if (typeof document.addEventListener === "function") {
        document.addEventListener("DOMContentLoaded", _injectBookmarkBridgeMarker, { once: true });
    }
}

function dispatchBookmarkBridgeResponse(detail) {
    window.dispatchEvent(new CustomEvent("ld-notion-bookmarks-data", { detail }));
}

function rejectBookmarkBridgeRequest(requestId, error) {
    if (!requestId) return;
    dispatchBookmarkBridgeResponse({
        requestId,
        success: false,
        error: error || "书签请求失败"
    });
}

// 兼容 userscript 的 CustomEvent 书签桥接协议
// MV3 下 chrome.bookmarks 仅在 background 可用，此处经 _extBookmarkRpc 代理，
// 并由 _isTrustedBookmarkBridgeOrigin + background sender 校验构成双层来源白名单防线。
${GENERATED_SECTION_MARKERS.bookmarkEventBridgeStart}
window.addEventListener("ld-notion-request-bookmarks", async (event) => {
    if (!_isTrustedBookmarkBridgeOrigin()) return;
    const { requestId, folderId } = event.detail || {};
    if (!requestId) return;
    try {
        const data = folderId
            ? await _extBookmarkRpc("getChildren", { folderId })
            : await _extBookmarkRpc("getTree");
        dispatchBookmarkBridgeResponse({ requestId, success: true, data });
    } catch (error) {
        rejectBookmarkBridgeRequest(requestId, error?.message || String(error));
    }
});

window.addEventListener("ld-notion-search-bookmarks", async (event) => {
    if (!_isTrustedBookmarkBridgeOrigin()) return;
    const { requestId, query } = event.detail || {};
    if (!requestId) return;
    try {
        const data = await _extBookmarkRpc("search", { query: query || "" });
        dispatchBookmarkBridgeResponse({ requestId, success: true, data });
    } catch (error) {
        rejectBookmarkBridgeRequest(requestId, error?.message || String(error));
    }
});

// 20260914: 书签写回整理 —— 白名单仅 ensureFolder/move，实际在 background service worker 执行。
window.addEventListener("ld-notion-organize-bookmarks", async (event) => {
    if (!_isTrustedBookmarkBridgeOrigin()) return;
    const { requestId, operations } = event.detail || {};
    if (!requestId || !Array.isArray(operations)) return;
    try {
        const data = await _extBookmarkRpc("organize", { operations });
        dispatchBookmarkBridgeResponse({ requestId, success: true, data });
    } catch (error) {
        rejectBookmarkBridgeRequest(requestId, error?.message || String(error));
    }
});
${GENERATED_SECTION_MARKERS.bookmarkEventBridgeEnd}

// Popup 消息监听 — 接收来自 popup.js 的快捷操作指令（F-15: 纯隔离世界内存回调，不再经共享 window.dispatchEvent）
${GENERATED_SECTION_MARKERS.popupMessageBridgeStart}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const ownId = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id;
    if (ownId && (!sender || sender.id !== ownId)) return false;
    const dispatchTrusted = (detail) => {
        const handler = typeof globalThis !== "undefined" ? globalThis.__LD_NOTION_HANDLE_POPUP_ACTION__ : null;
        if (typeof handler === "function") {
            globalThis.__LD_NOTION_POPUP_TRUSTED__ = true;
            try {
                handler(detail);
            } finally {
                globalThis.__LD_NOTION_POPUP_TRUSTED__ = false;
            }
            return;
        }
        if (typeof globalThis !== "undefined") {
            if (!Array.isArray(globalThis.__LD_NOTION_PENDING_POPUP_ACTIONS__)) {
                globalThis.__LD_NOTION_PENDING_POPUP_ACTIONS__ = [];
            }
            globalThis.__LD_NOTION_PENDING_POPUP_ACTIONS__.push(detail);
        }
    };
    if (message && message.type === "LD_NOTION_IMPORT_BOOKMARKS") {
        dispatchTrusted({ action: "import-bookmarks" });
        sendResponse({ ok: true });
    } else if (message && message.type === "LD_NOTION_SET_BOOKMARK_SOURCE") {
        dispatchTrusted({ action: "set-bookmark-source", source: message.source || "linuxdo" });
        sendResponse({ ok: true });
    }
});
${GENERATED_SECTION_MARKERS.popupMessageBridgeEnd}
${GENERATED_SECTION_MARKERS.gmShimEnd}
`;
}

function buildContentScript({ gmShim, patchedBody } = {}) {
    return `// LD-Notion Chrome Extension — Content Script
// 由 build-extension.js 从油猴脚本自动生成
// 版本同步自: LinuxDo-Bookmarks-to-Notion.user.js

${gmShim}

// 在 document_start 阶段异步初始化 Storage 之前先同步快照当前 URL，
// 防止 Notion SPA 在 await _gmInitStorage() 完成前用 history.replaceState 清掉 ?code&state
try {
    const _ldNotionInitialHref = typeof location !== "undefined" ? String(location.href || "") : "";
    if (_ldNotionInitialHref && typeof globalThis !== "undefined") {
        globalThis.__LD_NOTION_INITIAL_HREF__ = _ldNotionInitialHref;
    }
} catch (_) { /* 忽略快照异常 */ }

// 等待 Storage 初始化完成后再执行主逻辑
(async function () {
    await _gmInitStorage();

    // === 原始脚本逻辑（IIFE 内部，已补丁 BookmarkBridge） ===
    "use strict";
${patchedBody}
})();
`;
}

module.exports = {
    buildGmShim,
    buildContentScript,
};

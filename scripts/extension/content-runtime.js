"use strict";
// scripts/extension/content-runtime.js — MV3 Content Script 运行时与 GM_* API 垫片生成器。

const { GENERATED_SECTION_MARKERS } = require("./userscript-patcher");
const { buildStorageAndLeaseShim } = require("./content-storage-shim");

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

${buildStorageAndLeaseShim()}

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

// M2: MV3 SW 保活心跳连接管理（仅在有在途长请求时维持连接，空闲即释放）
let _gmKeepalivePort = null;
let _gmKeepaliveTimer = null;
let _gmInflightRequests = 0;
let _gmRequestSeq = 0;

function _acquireKeepalive() {
    _gmInflightRequests += 1;
    if (_gmKeepalivePort || typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.connect !== "function") {
        return;
    }
    try {
        const port = chrome.runtime.connect({ name: "ld-notion-keepalive" });
        _gmKeepalivePort = port;
        if (port && port.onDisconnect && typeof port.onDisconnect.addListener === "function") {
            port.onDisconnect.addListener(() => {
                if (_gmKeepalivePort === port) {
                    _gmKeepalivePort = null;
                    if (_gmKeepaliveTimer) {
                        clearInterval(_gmKeepaliveTimer);
                        _gmKeepaliveTimer = null;
                    }
                }
            });
        }
        if (typeof setInterval === "function") {
            _gmKeepaliveTimer = setInterval(() => {
                if (!_gmKeepalivePort) return;
                try { _gmKeepalivePort.postMessage({ type: "ping" }); } catch (_) {}
            }, 20000);
        }
    } catch (_) {
        _gmKeepalivePort = null;
    }
}

function _releaseKeepalive() {
    _gmInflightRequests = Math.max(0, _gmInflightRequests - 1);
    if (_gmInflightRequests === 0) {
        if (_gmKeepaliveTimer) {
            clearInterval(_gmKeepaliveTimer);
            _gmKeepaliveTimer = null;
        }
        if (_gmKeepalivePort) {
            try { _gmKeepalivePort.disconnect(); } catch (_) {}
            _gmKeepalivePort = null;
        }
    }
}

// HTTP 请求垫片 — 通过 background service worker 代理（支持二进制、保活心跳与真实 abort() 取消句柄）
function GM_xmlhttpRequest(details) {
    const { method, url, headers, data, responseType, onload, onerror, onabort, timeout, ontimeout, anonymous } = details || {};
    const requestId = "gmxhr_" + (++_gmRequestSeq) + "_" + Date.now();
    let settled = false;
    let aborted = false;
    let keepaliveHeld = false;

    const releaseOnce = () => {
        if (!keepaliveHeld) return;
        keepaliveHeld = false;
        _releaseKeepalive();
    };

    const dispatch = (serializedData, bodyEncoding) => {
        if (aborted || settled) return;
        keepaliveHeld = true;
        _acquireKeepalive();
        try {
            chrome.runtime.sendMessage(
                {
                    type: "GM_xmlhttpRequest",
                    payload: {
                        requestId,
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
                    releaseOnce();
                    if (settled) return;
                    settled = true;
                    if (chrome.runtime.lastError) {
                        if (onerror) onerror({ error: chrome.runtime.lastError.message });
                        return;
                    }
                    if (response && response.aborted) {
                        if (typeof onabort === "function") onabort({ error: "aborted" });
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
            releaseOnce();
            if (!settled) {
                settled = true;
                if (onerror) onerror({ error: (err && err.message) || String(err) });
            }
        }
    };

    const handle = {
        abort() {
            if (settled || aborted) return;
            aborted = true;
            settled = true;
            releaseOnce();
            try {
                if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
                    chrome.runtime.sendMessage(
                        { type: "GM_xmlhttpRequest_abort", payload: { requestId } },
                        () => { void (chrome.runtime && chrome.runtime.lastError); }
                    );
                }
            } catch (_) { /* 扩展上下文不可用时静默 */ }
            if (typeof onabort === "function") {
                onabort({ error: "aborted" });
            }
        }
    };

    if (data instanceof ArrayBuffer) {
        dispatch(_gmBytesToBase64(new Uint8Array(data)), "base64");
        return handle;
    }
    if (ArrayBuffer.isView(data)) {
        dispatch(_gmBytesToBase64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), "base64");
        return handle;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
        data.arrayBuffer()
            .then((buf) => dispatch(_gmBytesToBase64(new Uint8Array(buf)), "base64"))
            .catch((err) => {
                if (!settled) {
                    settled = true;
                    if (onerror) onerror({ error: (err && err.message) || String(err) });
                }
            });
        return handle;
    }
    dispatch(data, "");
    return handle;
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

// M2: 每会话密码学随机 Nonce，防止页面脚本无授权伪造书签桥接 CustomEvent
// 无安全随机源时 fail-closed 返回空串（所有桥接监听将拒绝请求，绝不降级到 Math.random）
function _generateBookmarkBridgeNonce() {
    const cryptoApi = (typeof crypto !== "undefined" && crypto && typeof crypto.getRandomValues === "function")
        ? crypto
        : (typeof window !== "undefined" && window.crypto && typeof window.crypto.getRandomValues === "function" ? window.crypto : null);
    if (!cryptoApi) {
        return "";
    }
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
}
const _bookmarkBridgeNonce = _isTrustedBookmarkBridgeOrigin() ? _generateBookmarkBridgeNonce() : "";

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
    if (_bookmarkBridgeNonce) {
        if (typeof marker.setAttribute === "function") {
            marker.setAttribute("data-nonce", _bookmarkBridgeNonce);
        }
        if (marker.dataset && typeof marker.dataset === "object") {
            marker.dataset.nonce = _bookmarkBridgeNonce;
        }
        marker["data-nonce"] = _bookmarkBridgeNonce;
    }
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
    const { requestId, folderId, nonce } = event.detail || {};
    if (!requestId || !_bookmarkBridgeNonce || nonce !== _bookmarkBridgeNonce) return;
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
    const { requestId, query, nonce } = event.detail || {};
    if (!requestId || !_bookmarkBridgeNonce || nonce !== _bookmarkBridgeNonce) return;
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
    const { requestId, operations, nonce } = event.detail || {};
    if (!requestId || !Array.isArray(operations) || !_bookmarkBridgeNonce || nonce !== _bookmarkBridgeNonce) return;
    try {
        const data = await _extBookmarkRpc("organize", { operations });
        dispatchBookmarkBridgeResponse({ requestId, success: true, data });
    } catch (error) {
        rejectBookmarkBridgeRequest(requestId, error?.message || String(error));
    }
});
${GENERATED_SECTION_MARKERS.bookmarkEventBridgeEnd}

// Popup 消息监听 — 接收来自 popup.js 的快捷操作指令（F-15: 纯隔离世界内存回调；M4: 去重消费持久化意图）
${GENERATED_SECTION_MARKERS.popupMessageBridgeStart}
let _lastHandledPopupActionId = "";
function _dispatchTrustedPopupAction(detail, actionId) {
    if (actionId && actionId === _lastHandledPopupActionId) return;
    if (actionId) _lastHandledPopupActionId = actionId;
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
}
function _consumePersistedPopupAction() {
    try {
        const host = typeof location !== "undefined" ? String(location.hostname || "").toLowerCase() : "";
        const proto = typeof location !== "undefined" ? String(location.protocol || "") : "";
        if (proto !== "https:" || (host !== "linux.do" && !host.endsWith(".linux.do"))) return;
        const raw = _gmStorage["ldb_pending_popup_action"];
        if (!raw || typeof raw !== "object" || typeof raw.action !== "string") return;
        delete _gmStorage["ldb_pending_popup_action"];
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local && typeof chrome.storage.local.remove === "function") {
            chrome.storage.local.remove("ldb_pending_popup_action");
        }
        const ts = Number(raw.ts || 0);
        if (!ts || Date.now() - ts > 60000) return;
        const detail = raw.source ? { action: raw.action, source: raw.source } : { action: raw.action };
        _dispatchTrustedPopupAction(detail, raw.actionId || String(ts));
    } catch (_) { /* 忽略意图恢复异常 */ }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const ownId = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id;
    if (ownId && (!sender || sender.id !== ownId)) return false;
    const actionId = message && message.actionId ? String(message.actionId) : "";
    if (message && message.type === "LD_NOTION_IMPORT_BOOKMARKS") {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local && typeof chrome.storage.local.remove === "function") {
            chrome.storage.local.remove("ldb_pending_popup_action");
        }
        _dispatchTrustedPopupAction({ action: "import-bookmarks" }, actionId);
        sendResponse({ ok: true });
    } else if (message && message.type === "LD_NOTION_SET_BOOKMARK_SOURCE") {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local && typeof chrome.storage.local.remove === "function") {
            chrome.storage.local.remove("ldb_pending_popup_action");
        }
        _dispatchTrustedPopupAction({ action: "set-bookmark-source", source: message.source || "linuxdo" }, actionId);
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
    _consumePersistedPopupAction();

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

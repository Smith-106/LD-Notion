"use strict";
// scripts/extension/extension-surfaces.js — MV3 Background Service Worker、Popup UI 与 PNG 图标生成器。

function buildBackgroundScript() {
    return `// LD-Notion Chrome Extension — Background Service Worker
// 代理 HTTP 请求以绕过 CORS 限制

// 允许的域名白名单 (对应 manifest host_permissions)
const ALLOWED_HOSTS = [
    "api.notion.com", "linux.do", "*.linux.do",
    "api.github.com",
    "api.openai.com", "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "*.amazonaws.com", "s3.amazonaws.com",
    "zhihu.com", "*.zhihu.com",
    "127.0.0.1", "localhost"
];

function isLocalUrl(url) {
    try {
        const host = new URL(url).hostname.toLowerCase().replace(/^\\[|\\]$/g, "").replace(/\\.+$/, "");
        if (!host) return true;
        if (host === "localhost" || host === "::1" || host === "0.0.0.0" || host.endsWith(".localhost")) return true;
        if (/^127\\./.test(host) || /^10\\./.test(host) || /^192\\.168\\./.test(host) || /^169\\.254\\./.test(host)) return true;
        const m172 = /^172\\.(\\d+)\\./.exec(host);
        if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
        if (host.includes(":")) {
            if (host === "::" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host) || host.startsWith("::ffff:")) {
                return true;
            }
        }
        return false;
    } catch { return false; }
}

const NO_REDIRECT_HOSTS = new Set([
    "api.notion.com",
    "api.openai.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "api.github.com",
    "s3.amazonaws.com",
    "127.0.0.1",
    "localhost"
]);

const ALLOWED_HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const MAX_TEXT_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_BINARY_RESPONSE_BYTES = 25 * 1024 * 1024;
const MAX_TIMEOUT_MS = 120000;

function isNoRedirectHost(url) {
    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase().replace(/^\\[|\\]$/g, "").replace(/\\.+$/, "");
        if (NO_REDIRECT_HOSTS.has(host)) return true;
        if (host === "amazonaws.com" || host.endsWith(".amazonaws.com")) return true;
        if (/[?&](key|api[_-]?key|token|access_token|x-amz-signature|x-amz-security-token)=/i.test(parsed.search || "")) {
            return true;
        }
        return false;
    } catch { return true; }
}

function isSameExtensionSender(sender) {
    const ownId = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id;
    if (!ownId) return true;
    return Boolean(sender && sender.id === ownId);
}

function isUrlAllowed(url) {
    try {
        const raw = String(url || "");
        if (/[\\x00-\\x1f\\x7f]/.test(raw)) return false;
        const parsed = new URL(raw);
        if (parsed.username || parsed.password) return false;
        const rawHost = parsed.hostname.toLowerCase();
        if (!rawHost || rawHost.endsWith(".")) return false;
        const host = rawHost;
        const isLocal = host === "127.0.0.1" || host === "localhost";
        if (isLocal) {
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
            if (parsed.pathname !== "/vault/" && !parsed.pathname.startsWith("/vault/")) return false;
        } else {
            if (parsed.protocol !== "https:") return false;
            if (parsed.port && parsed.port !== "443") return false;
        }
        return ALLOWED_HOSTS.some(pattern => {
            if (pattern.startsWith("*.")) {
                return host === pattern.slice(2) || host.endsWith(pattern.slice(1));
            }
            return host === pattern;
        });
    } catch { return false; }
}

async function _readResponseWithLimit(response, maxBytes, ctrl) {
    const clRaw = response.headers && typeof response.headers.get === "function" ? response.headers.get("content-length") : null;
    if (clRaw) {
        const cl = Number(clRaw);
        if (Number.isFinite(cl) && cl > maxBytes) {
            try { ctrl.abort(); } catch (_) {}
            throw new Error("Response size exceeds limit");
        }
    }
    if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                try { await reader.cancel(); } catch (_) {}
                try { ctrl.abort(); } catch (_) {}
                throw new Error("Response size exceeds limit");
            }
            chunks.push(value);
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return merged;
    }
    if (typeof response.arrayBuffer === "function") {
        const buf = await response.arrayBuffer();
        if (buf.byteLength > maxBytes) {
            throw new Error("Response size exceeds limit");
        }
        return new Uint8Array(buf);
    }
    const text = await response.text();
    if (text.length * 2 > maxBytes) {
        throw new Error("Response size exceeds limit");
    }
    return text;
}

function _bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x2000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
        binary += String.fromCharCode.apply(null, chunk);
    }
    return btoa(binary);
}

function _base64ToUint8(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function isTrustedBookmarkSender(sender) {
    if (!isSameExtensionSender(sender)) return false;
    const rawUrl = sender && (sender.url || (sender.tab && sender.tab.url));
    if (!rawUrl || typeof rawUrl !== "string") return false;
    const ownId = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id;
    if (rawUrl.startsWith("chrome-extension://")) {
        return ownId ? rawUrl.startsWith("chrome-extension://" + ownId + "/") : true;
    }
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "https:") return false;
        const host = parsed.hostname.toLowerCase();
        return host === "linux.do" || host.endsWith(".linux.do")
            || host === "notion.so" || host.endsWith(".notion.so");
    } catch { return false; }
}

function isTrustedNotifySender(sender) {
    if (!isSameExtensionSender(sender)) return false;
    const rawUrl = sender && (sender.url || (sender.tab && sender.tab.url));
    const ownId = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id;
    if (!rawUrl) return !ownId;
    if (rawUrl.startsWith("chrome-extension://")) {
        return ownId ? rawUrl.startsWith("chrome-extension://" + ownId + "/") : true;
    }
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "https:") return false;
        const host = parsed.hostname.toLowerCase();
        return host === "linux.do" || host.endsWith(".linux.do")
            || host === "notion.so" || host.endsWith(".notion.so")
            || host === "zhihu.com" || host.endsWith(".zhihu.com")
            || host === "smith-106.github.io";
    } catch { return false; }
}

const MAX_BOOKMARK_ORGANIZE_OPS = 500;
const PROTECTED_BOOKMARK_ROOT_IDS = new Set(["0", "1", "2"]);

async function handleBookmarkRpc(payload) {
    if (typeof chrome === "undefined" || !chrome.bookmarks) {
        throw new Error("chrome.bookmarks API 不可用");
    }
    const { action, folderId, query, operations } = payload || {};
    if (action === "getTree") {
        return await chrome.bookmarks.getTree();
    }
    if (action === "getChildren") {
        return await chrome.bookmarks.getChildren(folderId);
    }
    if (action === "search") {
        return await chrome.bookmarks.search(query || "");
    }
    if (action === "organize") {
        if (!Array.isArray(operations)) throw new Error("invalid-operations");
        if (operations.length > MAX_BOOKMARK_ORGANIZE_OPS) throw new Error("too-many-operations");
        const results = [];
        const folderCache = new Map();
        const refMap = Object.create(null);
        const ensureFolder = async (parentId, title) => {
            const key = parentId + "::" + title;
            if (folderCache.has(key)) return folderCache.get(key);
            const siblings = await chrome.bookmarks.getChildren(parentId);
            const hit = siblings.find((n) => !n.url && n.title === title);
            const node = hit || (await chrome.bookmarks.create({ parentId, title }));
            folderCache.set(key, node.id);
            return node.id;
        };
        for (const op of operations) {
            try {
                if (op && op.action === "ensureFolder") {
                    const parentId = op.parentIdRef ? refMap[op.parentIdRef] : op.parentId;
                    if (!parentId || typeof parentId !== "string") throw new Error("folder-parent-missing");
                    const title = typeof op.title === "string" ? op.title.trim() : "";
                    if (!title || title.length > 200) throw new Error("invalid-folder-title");
                    const id = await ensureFolder(parentId, title);
                    if (op.ref && typeof op.ref === "string") refMap[op.ref] = id;
                    results.push({ ok: true, action: op.action, id, ref: op.ref || "" });
                } else if (op && op.action === "move") {
                    const parentId = op.parentIdRef ? refMap[op.parentIdRef] : op.parentId;
                    if (!parentId || typeof parentId !== "string") throw new Error("move-target-missing");
                    const itemId = typeof op.id === "string" ? op.id.trim() : "";
                    if (!itemId || PROTECTED_BOOKMARK_ROOT_IDS.has(itemId)) throw new Error("invalid-move-id");
                    await chrome.bookmarks.move(itemId, { parentId });
                    results.push({ ok: true, action: op.action, id: itemId });
                } else {
                    results.push({ ok: false, action: (op && op.action) || "", id: (op && op.id) || "", error: "unsupported-action" });
                }
            } catch (opError) {
                results.push({ ok: false, action: (op && op.action) || "", id: (op && op.id) || "", error: (opError && opError.message) || String(opError) });
            }
        }
        return results;
    }
    throw new Error("Unsupported bookmark action: " + String(action || ""));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;
    // v3.14.6 (AUD-ARCH-12): content script 通知转发 —— background 持有 notifications 权限
    if (message.type === "LD_NOTION_NOTIFY") {
        if (!isTrustedNotifySender(sender)) return false;
        const { title, text } = (message.payload || {});
        if (chrome.notifications && chrome.notifications.create) {
            try {
                chrome.notifications.create({
                    type: "basic",
                    iconUrl: "icon128.png",
                    title: String(title || "LD-Notion").slice(0, 120),
                    message: String(text || "").slice(0, 500)
                });
            } catch (_) { /* 通知失败不影响主流程 */ }
        }
        return false; // 无需 sendResponse
    }
    // Chrome MV3 书签能力仅在 background service worker 可用；校验发送方来源白名单后代理执行
    if (message.type === "LD_NOTION_BOOKMARKS") {
        if (!isTrustedBookmarkSender(sender)) {
            sendResponse({ success: false, error: "Untrusted bookmark bridge origin" });
            return true;
        }
        handleBookmarkRpc(message.payload)
            .then((data) => sendResponse({ success: true, data }))
            .catch((error) => sendResponse({ success: false, error: (error && error.message) || String(error) }));
        return true;
    }
    if (message.type !== "GM_xmlhttpRequest") return false;
    if (!isSameExtensionSender(sender)) {
        sendResponse({ success: false, error: "Untrusted extension sender" });
        return true;
    }

    const { method, url, headers, data, bodyEncoding, responseType, timeout, anonymous } = message.payload || {};

    // URL 白名单校验（畸形 URL 不抛未捕获异常，防止 sendResponse 悬挂）
    if (!isUrlAllowed(url)) {
        let hostLabel = String(url || "");
        try { hostLabel = new URL(url).hostname || hostLabel; } catch (_) {}
        sendResponse({ success: false, error: "Domain not allowed: " + hostLabel });
        return true;
    }

    const baseHeaders = Object.assign({}, headers || {});
    const reqMethod = String(method || "GET").trim().toUpperCase();
    if (!ALLOWED_HTTP_METHODS.has(reqMethod)) {
        sendResponse({ success: false, error: "HTTP method not allowed: " + reqMethod });
        return true;
    }
    let reqBody;
    if (data !== undefined && data !== null && reqMethod !== "GET" && reqMethod !== "HEAD") {
        reqBody = bodyEncoding === "base64" && typeof data === "string"
            ? _base64ToUint8(data)
            : data;
    }

    // 超时透传（REL-002 + IMP-M08 + F-16）：钳制上限防无限悬挂
    const DEFAULT_TIMEOUT_MS = 60000;
    const effectiveTimeout = (Number.isFinite(Number(timeout)) && Number(timeout) > 0)
        ? Math.min(Number(timeout), MAX_TIMEOUT_MS)
        : DEFAULT_TIMEOUT_MS;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), effectiveTimeout);

    const initialIsLocal = isLocalUrl(url);
    const hasSensitiveHeaders = Object.keys(baseHeaders).some((k) =>
        /(authorization|cookie|api[-_]?key|auth|token|secret)/i.test(String(k || ""))
    );
    const isReadOnlyMethod = reqMethod === "GET" || reqMethod === "HEAD";
    const forceNoRedirect = initialIsLocal || isNoRedirectHost(url) || hasSensitiveHeaders || !isReadOnlyMethod;
    const fetchOptions = {
        method: reqMethod,
        headers: baseHeaders,
        redirect: forceNoRedirect ? "error" : "follow",
    };
    if (anonymous === true) {
        fetchOptions.credentials = "omit";
    }
    if (reqBody !== undefined && !isReadOnlyMethod) {
        fetchOptions.body = reqBody;
    }
    if (timer) {
        fetchOptions.signal = ctrl.signal;
    }

    const isBinary = responseType === "blob" || responseType === "arraybuffer";
    const maxBytes = isBinary ? MAX_BINARY_RESPONSE_BYTES : MAX_TEXT_RESPONSE_BYTES;

    fetch(url, fetchOptions)
        .then(async (response) => {
            if (!response || response.type === "opaqueredirect" || response.status === 0) {
                throw new Error("Redirect blocked (opaqueredirect)");
            }
            const finalUrl = response.url || url;
            if (finalUrl && (!isUrlAllowed(finalUrl) || (!initialIsLocal && isLocalUrl(finalUrl)))) {
                throw new Error("Redirect domain not allowed");
            }
            // 提取 response headers
            const respHeaders = [];
            if (response.headers && typeof response.headers.forEach === "function") {
                response.headers.forEach((value, key) => {
                    respHeaders.push(key + ": " + value);
                });
            }
            const contentType = (response.headers && response.headers.get && response.headers.get("content-type")) || "";
            const bodyData = await _readResponseWithLimit(response, maxBytes, ctrl);
            if (isBinary) {
                const bytes = bodyData instanceof Uint8Array
                    ? bodyData
                    : new TextEncoder().encode(String(bodyData || ""));
                sendResponse({
                    success: true,
                    status: response.status,
                    statusText: response.statusText,
                    responseBase64: _bytesToBase64(bytes),
                    contentType,
                    responseText: "",
                    responseHeaders: respHeaders.join("\\r\\n"),
                    finalUrl
                });
                return;
            }
            const text = typeof bodyData === "string"
                ? bodyData
                : (typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8").decode(bodyData) : String(bodyData));
            sendResponse({
                success: true,
                status: response.status,
                statusText: response.statusText,
                responseText: text,
                contentType,
                responseHeaders: respHeaders.join("\\r\\n"),
                finalUrl
            });
        })
        .catch((error) => {
            if (error && error.name === "AbortError" && timer) {
                sendResponse({ success: false, timedOut: true, error: "timeout" });
            } else {
                sendResponse({
                    success: false,
                    error: (error && error.message) || String(error)
                });
            }
        })
        .finally(() => {
            if (timer) clearTimeout(timer);
        });

    // 返回 true 表示异步 sendResponse
    return true;
});
`;
}

function buildPopupHtml() {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<style>
:root {
    --bg: #fff; --text: #1a1a2e; --muted: #64748b;
    --accent: #6366f1; --accent-hover: #4f46e5;
    --border: #e2e8f0; --card-bg: #f8fafc;
}
@media (prefers-color-scheme: dark) {
    :root {
        --bg: #1e1e2e; --text: #cdd6f4; --muted: #a6adc8;
        --accent: #89b4fa; --accent-hover: #74c7ec;
        --border: #45475a; --card-bg: #313244;
    }
}
* { margin: 0; padding: 0; box-sizing: border-box; }
body { width: 320px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: var(--bg); color: var(--text); }
.header { padding: 16px; text-align: center; border-bottom: 1px solid var(--border); }
.header h1 { font-size: 16px; font-weight: 600; }
.header p { font-size: 12px; color: var(--muted); margin-top: 4px; }
.actions { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.action-btn { display: flex; align-items: center; gap: 10px; padding: 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--card-bg); cursor: pointer; transition: all .15s; text-decoration: none; color: var(--text); }
.action-btn:hover { border-color: var(--accent); background: var(--bg); }
.action-btn .icon { font-size: 20px; width: 32px; text-align: center; }
.action-btn .label { font-size: 13px; font-weight: 500; }
.action-btn .desc { font-size: 11px; color: var(--muted); }
.status { padding: 12px; border-top: 1px solid var(--border); }
.status-row { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--muted); padding: 4px 0; }
.status-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 6px; }
.status-dot.ok { background: #22c55e; }
.status-dot.err { background: #ef4444; }
</style>
</head>
<body>
<div class="header">
    <h1>LD-Notion</h1>
    <p>Notion AI \u52a9\u624b & \u591a\u6e90\u6536\u85cf\u7ba1\u7406</p>
</div>
<div class="actions">
    <a class="action-btn" id="goto-linuxdo" href="https://linux.do" target="_blank" rel="noopener noreferrer">
        <span class="icon">\ud83d\udcda</span>
        <div><div class="label">Linux.do \u6536\u85cf</div><div class="desc">\u6253\u5f00\u6536\u85cf\u9875\u9762\uff0c\u5bfc\u51fa\u5e16\u5b50\u5230 Notion</div></div>
    </a>
    <a class="action-btn" id="goto-notion" href="https://www.notion.so" target="_blank" rel="noopener noreferrer">
        <span class="icon">\ud83e\udde0</span>
        <div><div class="label">Notion AI \u52a9\u624b</div><div class="desc">\u5728 Notion \u4e2d\u4f7f\u7528 AI \u5bf9\u8bdd\u52a9\u624b</div></div>
    </a>
    <button class="action-btn" id="import-bookmarks">
        <span class="icon">\ud83d\udd16</span>
        <div><div class="label">\u5bfc\u5165\u6d4f\u89c8\u5668\u4e66\u7b7e</div><div class="desc">\u5c06\u4e66\u7b7e\u76f4\u63a5\u5bfc\u5165 Notion \u6570\u636e\u5e93</div></div>
    </button>
    <button class="action-btn" id="open-bookmark-panel">
        <span class="icon">\ud83e\udde9</span>
        <div><div class="label">收藏来源页面</div><div class="desc">打开扩展页设置 Linux.do 收藏分区</div></div>
    </button>
</div>
<div class="status" id="status-section">
    <div class="status-row">
        <span><span class="status-dot" id="notion-dot"></span>Notion API</span>
        <span id="notion-status">\u68c0\u6d4b\u4e2d...</span>
    </div>
    <div class="status-row">
        <span><span class="status-dot" id="bookmark-dot"></span>\u4e66\u7b7e API</span>
        <span id="bookmark-status">\u68c0\u6d4b\u4e2d...</span>
    </div>
</div>
<script src="popup.js"></script>
</body>
</html>`;
}

function buildPopupScript() {
    return `// LD-Notion Popup
document.addEventListener("DOMContentLoaded", async () => {
    // 检查 Notion API 配置
    const data = await chrome.storage.local.get(["ldb_notion_api_key"]);
    const notionDot = document.getElementById("notion-dot");
    const notionStatus = document.getElementById("notion-status");
    if (data.ldb_notion_api_key) {
        notionDot.classList.add("ok");
        notionStatus.textContent = "\u5df2\u914d\u7f6e";
    } else {
        notionDot.classList.add("err");
        notionStatus.textContent = "\u672a\u914d\u7f6e";
    }

    // 检查书签 API
    const bookmarkDot = document.getElementById("bookmark-dot");
    const bookmarkStatus = document.getElementById("bookmark-status");
    try {
        await chrome.bookmarks.getTree();
        bookmarkDot.classList.add("ok");
        bookmarkStatus.textContent = "\u53ef\u7528";
    } catch (e) {
        bookmarkDot.classList.add("err");
        bookmarkStatus.textContent = "\u4e0d\u53ef\u7528";
    }

    // IMP-L01: 使用严格 URL 解析校验 linux.do 域名，避免 evil.com?q=linux.do 或 http://linux.do.evil.com 绕过
    function isLinuxDoUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== "string") return false;
        try {
            const parsed = new URL(rawUrl);
            const host = parsed.hostname.toLowerCase();
            return parsed.protocol === "https:" && (host === "linux.do" || host.endsWith(".linux.do"));
        } catch (_) {
            return false;
        }
    }

    function sendTabMessageAndClose(tabId, message) {
        let closed = false;
        const finish = () => {
            if (closed) return;
            closed = true;
            if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                // DISC-03 (PAT-STR-03): 消费 MV3 目标标签页未注入时的 lastError，防止未捕获错误噪声
            }
            window.close();
        };
        try {
            const maybePromise = chrome.tabs.sendMessage(tabId, message, finish);
            if (maybePromise && typeof maybePromise.catch === "function") {
                maybePromise.catch(finish);
            }
        } catch (_) {
            finish();
        }
    }

    // 导入书签按钮 — 打开 Linux.do 收藏页面并通知 content script
    document.getElementById("import-bookmarks").addEventListener("click", () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs[0];
            if (tab && isLinuxDoUrl(tab.url)) {
                // 当前在 linux.do，等待消息回执后再关闭弹窗
                sendTabMessageAndClose(tab.id, { type: "LD_NOTION_IMPORT_BOOKMARKS" });
            } else {
                // 打开 linux.do
                chrome.tabs.create({ url: "https://linux.do" });
                window.close();
            }
        });
    });

    // v3.17: GitHub 收藏源已移除,收藏导入按钮与来源切换消息仅保留 Linux.do/书签路径。

    // 收藏来源面板按钮
    document.getElementById("open-bookmark-panel").addEventListener("click", () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs[0];
            const openAndSetSource = (tabId) => {
                sendTabMessageAndClose(tabId, {
                    type: "LD_NOTION_SET_BOOKMARK_SOURCE",
                    source: "linuxdo"
                });
            };

            if (tab && isLinuxDoUrl(tab.url)) {
                openAndSetSource(tab.id);
            } else {
                chrome.tabs.create({ url: "https://linux.do" }, (newTab) => {
                    if (!newTab || !newTab.id) {
                        window.close();
                        return;
                    }
                    setTimeout(() => {
                        openAndSetSource(newTab.id);
                    }, 900);
                });
            }
        });
    });
});
`;
}

function generateIcon(size) {
    const zlib = require("zlib");
    const pixels = Buffer.alloc(size * size * 4);
    const r = size * 0.2;
    const thick = Math.max(2, Math.floor(size * 0.06));

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const i = (y * size + x) * 4;
            const cx = x / size;
            const cy = y / size;
            let inRect = true;
            const corners = [[r, r], [size - r - 1, r], [r, size - r - 1], [size - r - 1, size - r - 1]];
            if (x < r && y < r) inRect = Math.hypot(x - corners[0][0], y - corners[0][1]) <= r;
            else if (x >= size - r && y < r) inRect = Math.hypot(x - corners[1][0], y - corners[1][1]) <= r;
            else if (x < r && y >= size - r) inRect = Math.hypot(x - corners[2][0], y - corners[2][1]) <= r;
            else if (x >= size - r && y >= size - r) inRect = Math.hypot(x - corners[3][0], y - corners[3][1]) <= r;

            if (inRect) {
                const t = (cx + cy) / 2;
                pixels[i] = Math.round(99 * (1 - t) + 139 * t);
                pixels[i + 1] = Math.round(102 * (1 - t) + 92 * t);
                pixels[i + 2] = Math.round(241 * (1 - t) + 246 * t);
                pixels[i + 3] = 255;
            }
        }
    }

    const ls = Math.floor(size * 0.4);
    const sx = Math.floor(size * 0.15);
    const sy = Math.floor(size * 0.3);

    function setW(px, py) {
        for (let dx = 0; dx < thick; dx++) {
            for (let dy = 0; dy < thick; dy++) {
                const fx = px + dx;
                const fy = py + dy;
                if (fx < size && fy < size) {
                    const j = (fy * size + fx) * 4;
                    if (pixels[j + 3] > 0) {
                        pixels[j] = 255;
                        pixels[j + 1] = 255;
                        pixels[j + 2] = 255;
                    }
                }
            }
        }
    }

    for (let dy = 0; dy < ls; dy++) setW(sx, sy + dy);
    for (let dx = 0; dx < ls * 0.6; dx++) setW(sx + dx, sy + ls - thick);
    const ns = sx + Math.floor(ls * 0.7);
    for (let dy = 0; dy < ls; dy++) {
        setW(ns, sy + dy);
        setW(ns + Math.floor(ls * 0.6), sy + dy);
        setW(ns + Math.floor(dy * ls * 0.6 / ls), sy + dy);
    }

    const raw = Buffer.alloc(size * (size * 4 + 1));
    for (let y = 0; y < size; y++) {
        raw[y * (size * 4 + 1)] = 0;
        pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
    }
    const compressed = zlib.deflateSync(raw);

    function crc32(buffer) {
        let crc = 0xFFFFFFFF;
        const table = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            let value = n;
            for (let k = 0; k < 8; k++) {
                value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1);
            }
            table[n] = value;
        }
        for (let i = 0; i < buffer.length; i++) {
            crc = table[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8);
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function chunk(type, data) {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(td));
        return Buffer.concat([len, td, crc]);
    }

    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", compressed), chunk("IEND", Buffer.alloc(0))]);
}

module.exports = {
    buildBackgroundScript,
    buildPopupHtml,
    buildPopupScript,
    generateIcon,
};

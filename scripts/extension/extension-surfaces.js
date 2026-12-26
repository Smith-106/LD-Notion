"use strict";
// scripts/extension/extension-surfaces.js — MV3 Background Service Worker、Popup UI 与 PNG 图标生成器。

const { buildBackgroundM2Runtime } = require("./background-lease-shim");
const { generateIcon } = require("./icon-generator");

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
    "*.zhimg.com",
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

${buildBackgroundM2Runtime()}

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
    // M2: 跨 Tab 原子租约仲裁通道
    if (message.type === "LD_NOTION_LEASE_OP") {
        if (!isSameExtensionSender(sender)) {
            sendResponse({ success: false, error: "Untrusted lease sender" });
            return true;
        }
        handleLeaseOp(message.payload)
            .then((data) => sendResponse({ success: true, data }))
            .catch((error) => sendResponse({ success: false, error: (error && error.message) || String(error) }));
        return true;
    }
    // M2: 运行期按需申请自定义 HTTPS AI 代理可选主机权限
    if (message.type === "LD_NOTION_REQUEST_HOST_PERMISSION") {
        if (!isSameExtensionSender(sender)) {
            sendResponse({ success: false, error: "Untrusted extension sender" });
            return true;
        }
        const host = validateOptionalHttpsHost(message.payload && message.payload.url);
        if (!host) {
            sendResponse({ success: false, error: "Invalid optional HTTPS host" });
            return true;
        }
        if (!chrome.permissions || typeof chrome.permissions.request !== "function") {
            sendResponse({ success: false, error: "chrome.permissions API unavailable" });
            return true;
        }
        const origin = "https://" + host + "/*";
        chrome.permissions.request({ origins: [origin] })
            .then((granted) => sendResponse({ success: true, granted: Boolean(granted), origin }))
            .catch((error) => sendResponse({ success: false, error: (error && error.message) || String(error) }));
        return true;
    }
    // M2: 通用网页通过 activeTab + chrome.scripting 按需注入 content.js
    if (message.type === "LD_NOTION_INJECT_GENERIC_TAB") {
        if (!isSameExtensionSender(sender)) {
            sendResponse({ success: false, error: "Untrusted extension sender" });
            return true;
        }
        const tabId = message.payload && message.payload.tabId;
        if (!Number.isInteger(tabId) || tabId < 0 || !chrome.scripting || typeof chrome.scripting.executeScript !== "function") {
            sendResponse({ success: false, error: "scripting API unavailable or invalid tabId" });
            return true;
        }
        chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] })
            .then(() => sendResponse({ success: true }))
            .catch((error) => sendResponse({ success: false, error: (error && error.message) || String(error) }));
        return true;
    }
    // M2: 主动取消在途 GM_xmlhttpRequest
    if (message.type === "GM_xmlhttpRequest_abort") {
        if (!isSameExtensionSender(sender)) {
            sendResponse({ success: false, error: "Untrusted extension sender" });
            return true;
        }
        const reqId = message.payload && message.payload.requestId;
        const entry = typeof reqId === "string" ? _activeFetchRequests.get(reqId) : null;
        if (entry) {
            entry.abortedByUser = true;
            _activeFetchRequests.delete(reqId);
            try { entry.ctrl.abort(); } catch (_) {}
            sendResponse({ success: true, aborted: true });
        } else {
            sendResponse({ success: true, aborted: false });
        }
        return true;
    }
    if (message.type !== "GM_xmlhttpRequest") return false;
    if (!isSameExtensionSender(sender)) {
        sendResponse({ success: false, error: "Untrusted extension sender" });
        return true;
    }

    const { requestId, method, url, headers, data, bodyEncoding, responseType, timeout, anonymous } = message.payload || {};

    const executeFetch = (optionalHost) => {
        const baseHeaders = Object.assign({}, headers || {});
        const reqMethod = String(method || "GET").trim().toUpperCase();
        if (!ALLOWED_HTTP_METHODS.has(reqMethod)) {
            sendResponse({ success: false, error: "HTTP method not allowed: " + reqMethod });
            return;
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
        const reqEntry = { ctrl, abortedByUser: false };
        if (typeof requestId === "string" && requestId) {
            _activeFetchRequests.set(requestId, reqEntry);
        }
        const timer = setTimeout(() => ctrl.abort(), effectiveTimeout);

        const initialIsLocal = isLocalUrl(url);
        const hasSensitiveHeaders = Object.keys(baseHeaders).some((k) =>
            /(authorization|cookie|api[-_]?key|auth|token|secret)/i.test(String(k || ""))
        );
        const isReadOnlyMethod = reqMethod === "GET" || reqMethod === "HEAD";
        const forceNoRedirect = Boolean(optionalHost) || initialIsLocal || isNoRedirectHost(url) || hasSensitiveHeaders || !isReadOnlyMethod;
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
                const finalAllowed = isUrlAllowed(finalUrl)
                    || (Boolean(optionalHost) && validateOptionalHttpsHost(finalUrl) === optionalHost);
                if (finalUrl && (!finalAllowed || (!initialIsLocal && isLocalUrl(finalUrl)))) {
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
                if (reqEntry.abortedByUser) {
                    sendResponse({ success: false, aborted: true, error: "aborted" });
                } else if (error && error.name === "AbortError" && timer) {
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
                if (requestId && _activeFetchRequests.get(requestId) === reqEntry) {
                    _activeFetchRequests.delete(requestId);
                }
            });
    };

    // URL 白名单校验（先同步快路径，未命中且运行环境支持 optional_host_permissions 时校验已授权自定义 HTTPS 代理）
    if (isUrlAllowed(url)) {
        executeFetch(null);
        return true;
    }
    const candidateOptionalHost = validateOptionalHttpsHost(url);
    if (candidateOptionalHost && typeof chrome !== "undefined" && chrome.permissions && typeof chrome.permissions.contains === "function") {
        isUrlAllowedWithOptionalPermissions(url).then((perm) => {
            if (!perm.allowed) {
                sendResponse({ success: false, error: "Domain not allowed: " + candidateOptionalHost });
                return;
            }
            executeFetch(perm.optionalHost);
        });
        return true;
    }

    let hostLabel = String(url || "");
    try { hostLabel = new URL(url).hostname || hostLabel; } catch (_) {}
    sendResponse({ success: false, error: "Domain not allowed: " + hostLabel });
    return true;
});
`;
}

function buildPopupHtml() {
    const svg = (p, s = 15, cls = "") => `<svg${cls ? ` class="${cls}"` : ""} width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
    const chev = svg('<path d="m9 18 6-6-6-6"/>', 14, "chev");
    const brandIcon = svg('<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M8 7h8"/><path d="M8 11h5"/>', 17);
    const fontIcon = svg('<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/>', 15);
    const items = [
        `<a class="action-btn" id="goto-linuxdo" href="https://linux.do" target="_blank" rel="noopener noreferrer"><span class="icon" aria-hidden="true">${svg('<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>')}</span><div class="meta"><div class="label">Linux.do \u6536\u85cf</div><div class="desc">\u6253\u5f00\u6536\u85cf\u9875\u9762\uff0c\u5bfc\u51fa\u5e16\u5b50\u5230 Notion</div></div>${chev}</a>`,
        `<a class="action-btn" id="goto-notion" href="https://www.notion.so" target="_blank" rel="noopener noreferrer"><span class="icon" aria-hidden="true">${svg('<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>')}</span><div class="meta"><div class="label">Notion AI \u52a9\u624b</div><div class="desc">\u5728 Notion \u4e2d\u4f7f\u7528 AI \u5bf9\u8bdd\u52a9\u624b</div></div>${chev}</a>`,
        `<button class="action-btn" id="import-bookmarks" type="button"><span class="icon" aria-hidden="true">${svg('<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>')}</span><div class="meta"><div class="label">\u5bfc\u5165\u6d4f\u89c8\u5668\u4e66\u7b7e</div><div class="desc">\u5c06\u4e66\u7b7e\u76f4\u63a5\u5bfc\u5165 Notion \u6570\u636e\u5e93</div></div>${chev}</button>`,
        `<button class="action-btn" id="open-bookmark-panel" type="button"><span class="icon" aria-hidden="true">${svg('<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>')}</span><div class="meta"><div class="label">\u6536\u85cf\u6765\u6e90\u9875\u9762</div><div class="desc">\u6253\u5f00\u6269\u5c55\u9875\u8bbe\u7f6e Linux.do \u6536\u85cf\u5206\u533a</div></div>${chev}</button>`,
    ].join("\n    ");
    const darkVars = `color-scheme:dark;--ldb-ui-surface:#14151a;--ldb-ui-surface-2:#1a1c23;--ldb-ui-surface-3:#0e0f13;--ldb-ui-text:#f3f4f6;--ldb-ui-muted:#9ca3af;--ldb-ui-accent:#818cf8;--ldb-ui-accent-2:#a5b4fc;--ldb-ui-accent-soft:rgba(129,140,248,0.14);--ldb-ui-border:rgba(255,255,255,0.10);--ldb-ui-success:#4ade80;--ldb-ui-danger:#f87171;--ldb-ui-focus-ring:rgba(129,140,248,0.40);`;
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<style>
:root { color-scheme:light; --ldb-ui-font-scale:1; --ldb-ui-surface:#ffffff; --ldb-ui-surface-2:#f9fafb; --ldb-ui-surface-3:#f3f4f6; --ldb-ui-text:#111827; --ldb-ui-muted:#525866; --ldb-ui-accent:#4f46e5; --ldb-ui-accent-2:#4338ca; --ldb-ui-accent-soft:rgba(79,70,229,0.10); --ldb-ui-border:rgba(17,24,39,0.10); --ldb-ui-success:#15803d; --ldb-ui-danger:#dc2626; --ldb-ui-focus-ring:rgba(79,70,229,0.34); }
:root[data-ldb-theme="dark"] { ${darkVars} }
@media (prefers-color-scheme: dark) { :root:not([data-ldb-theme="light"]) { ${darkVars} } }
* { margin: 0; padding: 0; box-sizing: border-box; }
body { width: clamp(340px, calc(372px * var(--ldb-ui-font-scale, 1)), 480px); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; background: var(--ldb-ui-surface); color: var(--ldb-ui-text); -webkit-font-smoothing: antialiased; }
.header { padding: 14px 16px; border-bottom: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2); display: flex; align-items: center; gap: 11px; }
.brand-mark { width: 34px; height: 34px; border-radius: 8px; background: var(--ldb-ui-accent-soft); color: var(--ldb-ui-accent); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.header-text { min-width: 0; flex: 1; }
.header-title { display: flex; align-items: center; gap: 7px; }
.header h1 { font-size: calc(16.5px * var(--ldb-ui-font-scale, 1)); font-weight: 650; letter-spacing: -0.01em; }
.badge { font-size: calc(12px * var(--ldb-ui-font-scale, 1)); font-weight: 600; padding: 2px 7px; border-radius: 999px; background: var(--ldb-ui-accent-soft); color: var(--ldb-ui-accent); }
.header p { font-size: calc(13.5px * var(--ldb-ui-font-scale, 1)); color: var(--ldb-ui-muted); margin-top: 2px; }
.font-btn { width: 30px; height: 30px; flex-shrink: 0; border-radius: 7px; border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface); color: var(--ldb-ui-muted); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; transition: border-color .15s ease, color .15s ease, background .15s ease; }
.font-btn:hover { border-color: var(--ldb-ui-accent); color: var(--ldb-ui-accent); background: var(--ldb-ui-accent-soft); }
.font-btn:focus-visible { outline: 2px solid transparent; outline-offset: 2px; box-shadow: 0 0 0 3px var(--ldb-ui-focus-ring); }
.actions { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.action-btn { display: flex; align-items: center; gap: 12px; padding: 11px 13px; border-radius: 9px; border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2); cursor: pointer; transition: border-color .15s ease, background .15s ease, transform .1s ease; text-decoration: none; color: var(--ldb-ui-text); text-align: left; font-family: inherit; }
.action-btn:hover { border-color: var(--ldb-ui-accent); background: var(--ldb-ui-surface); }
.action-btn:active { transform: scale(0.99); }
.action-btn:focus-visible { outline: 2px solid transparent; outline-offset: 2px; box-shadow: 0 0 0 3px var(--ldb-ui-focus-ring); }
@media (forced-colors: active) { .action-btn:focus-visible, .font-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; } }
.action-btn .icon { width: 36px; height: 36px; border-radius: 8px; flex-shrink: 0; background: var(--ldb-ui-surface); border: 1px solid var(--ldb-ui-border); color: var(--ldb-ui-accent); display: flex; align-items: center; justify-content: center; }
.action-btn .meta { flex: 1; min-width: 0; }
.action-btn .label { font-size: calc(15px * var(--ldb-ui-font-scale, 1)); font-weight: 600; line-height: 1.38; }
.action-btn .desc { font-size: calc(13px * var(--ldb-ui-font-scale, 1)); color: var(--ldb-ui-muted); margin-top: 2px; line-height: 1.4; }
.action-btn .chev { color: var(--ldb-ui-muted); flex-shrink: 0; transition: transform .15s ease, color .15s ease; }
.action-btn:hover .chev { color: var(--ldb-ui-accent); transform: translateX(2px); }
.status { padding: 11px 15px 13px; border-top: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2); }
.status-row { display: flex; justify-content: space-between; align-items: center; font-size: calc(14px * var(--ldb-ui-font-scale, 1)); color: var(--ldb-ui-muted); padding: 5px 0; }
.status-label { display: inline-flex; align-items: center; gap: 7px; }
.status-val { font-weight: 500; color: var(--ldb-ui-muted); font-variant-numeric: tabular-nums; }
.status-val.ok { color: var(--ldb-ui-text); font-weight: 550; }
.status-val.err { color: var(--ldb-ui-danger); font-weight: 550; }
.status-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; background: var(--ldb-ui-muted); }
.status-dot.ok { background: var(--ldb-ui-success); }
.status-dot.err { background: var(--ldb-ui-danger); }
@media (prefers-reduced-motion: reduce) { .action-btn, .action-btn .chev { transition: none !important; } }
</style>
</head>
<body>
<div class="header">
    <div class="brand-mark" aria-hidden="true">${brandIcon}</div>
    <div class="header-text">
        <div class="header-title"><h1>LD-Notion</h1><span class="badge">Hub</span></div>
        <p>Notion AI \u52a9\u624b & \u591a\u6e90\u6536\u85cf\u7ba1\u7406</p>
    </div>
    <button class="font-btn" id="popup-font-toggle" type="button" title="\u8c03\u6574\u5b57\u4f53\u5927\u5c0f" aria-label="\u8c03\u6574\u5b57\u4f53\u5927\u5c0f">${fontIcon}</button>
</div>
<div class="actions">
    ${items}
</div>
<div class="status" id="status-section" aria-live="polite">
    <div class="status-row"><span class="status-label"><span class="status-dot" id="notion-dot"></span>Notion API</span><span class="status-val" id="notion-status">\u68c0\u6d4b\u4e2d\u2026</span></div>
    <div class="status-row"><span class="status-label"><span class="status-dot" id="bookmark-dot"></span>\u4e66\u7b7e API</span><span class="status-val" id="bookmark-status">\u68c0\u6d4b\u4e2d\u2026</span></div>
</div>
<script src="popup.js"></script>
</body>
</html>`;
}

function buildPopupScript() {
    return `// LD-Notion Popup (M4: 统一主题令牌 + OAuth 状态识别 + 持久化意图与 tab-ready 握手)
const initPopup = async () => {
    const data = await chrome.storage.local.get([
        "ldb_notion_api_key",
        "ldb_notion_auth_mode",
        "ldb_notion_oauth_access_token",
        "ldb_notion_oauth_refresh_token",
        "ldb_notion_oauth_meta",
        "ldb_notion_oauth_workspace_name",
        "ldb_theme_preference",
        "ldb_font_scale",
    ]);

    // 同步用户主题与字号缩放偏好（auto 交由 prefers-color-scheme 回退）
    const pref = data && data.ldb_theme_preference;
    if (document.documentElement && typeof document.documentElement.setAttribute === "function") {
        if (pref === "dark" || pref === "light") document.documentElement.setAttribute("data-ldb-theme", pref);
        else if (typeof document.documentElement.removeAttribute === "function") document.documentElement.removeAttribute("data-ldb-theme");
    }
    const PRESETS = [0.9, 1, 1.15, 1.3];
    const clampScale = (v) => { const n = Number.parseFloat(String(v ?? "")); return Number.isFinite(n) ? Math.round(Math.min(1.4, Math.max(0.85, n)) * 100) / 100 : 1; };
    let fontScale = clampScale(data && data.ldb_font_scale);
    const applyFont = (s) => {
        fontScale = clampScale(s);
        if (document.documentElement && document.documentElement.style) document.documentElement.style.setProperty("--ldb-ui-font-scale", String(fontScale));
        const btn = document.getElementById("popup-font-toggle");
        if (btn) { btn.title = "\\u5b57\\u4f53\\u5927\\u5c0f\\uff1a" + Math.round(fontScale * 100) + "%\\uff0c\\u70b9\\u51fb\\u5207\\u6362"; if (typeof btn.setAttribute === "function") btn.setAttribute("aria-label", btn.title); }
    };
    applyFont(fontScale);
    const fontBtn = document.getElementById("popup-font-toggle");
    if (fontBtn && typeof fontBtn.addEventListener === "function") fontBtn.addEventListener("click", () => {
        const next = PRESETS.find((p) => p > fontScale + 0.01) || PRESETS[0];
        applyFont(next);
        try { chrome.storage.local.set({ ldb_font_scale: String(next) }); } catch (_) {}
    });

    // 检查 Notion API 配置（兼容真实 NotionOAuth 键空间与手动 API Key 双模式）
    const notionDot = document.getElementById("notion-dot");
    const notionStatus = document.getElementById("notion-status");
    const authMode = data && data.ldb_notion_auth_mode;
    const hasAccessToken = Boolean(data && (data.ldb_notion_api_key || data.ldb_notion_oauth_access_token));
    const hasRefreshToken = Boolean(data && data.ldb_notion_oauth_refresh_token);
    const hasManualKey = Boolean(data && data.ldb_notion_api_key);
    const isOAuthActive = (authMode === "oauth" && hasAccessToken && hasRefreshToken)
        || (authMode !== "manual" && Boolean(data && data.ldb_notion_oauth_access_token && hasRefreshToken));
    let oauthWorkspaceName = String((data && data.ldb_notion_oauth_workspace_name) || "").trim();
    if (!oauthWorkspaceName && data && data.ldb_notion_oauth_meta) {
        try {
            const parsedMeta = typeof data.ldb_notion_oauth_meta === "string"
                ? JSON.parse(data.ldb_notion_oauth_meta)
                : data.ldb_notion_oauth_meta;
            oauthWorkspaceName = String((parsedMeta && (parsedMeta.workspaceName || parsedMeta.workspaceId)) || "").trim();
        } catch (_) { /* 忽略损坏元数据 */ }
    }
    if (isOAuthActive) {
        notionDot.classList.add("ok");
        notionStatus.classList.add("ok");
        notionStatus.textContent = oauthWorkspaceName ? ("OAuth 已授权 (" + oauthWorkspaceName.slice(0, 16) + ")") : "OAuth 已授权";
    } else if (hasManualKey) {
        notionDot.classList.add("ok");
        notionStatus.classList.add("ok");
        notionStatus.textContent = "\u5df2\u914d\u7f6e";
    } else {
        notionDot.classList.add("err");
        notionStatus.classList.add("err");
        notionStatus.textContent = "\u672a\u914d\u7f6e";
    }

    // 检查书签 API
    const bookmarkDot = document.getElementById("bookmark-dot");
    const bookmarkStatus = document.getElementById("bookmark-status");
    try {
        await chrome.bookmarks.getTree();
        bookmarkDot.classList.add("ok");
        bookmarkStatus.classList.add("ok");
        bookmarkStatus.textContent = "\u53ef\u7528";
    } catch (e) {
        bookmarkDot.classList.add("err");
        bookmarkStatus.classList.add("err");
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

    function persistPendingAction(detail) {
        try {
            if (chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === "function") {
                chrome.storage.local.set({ ldb_pending_popup_action: detail });
            }
        } catch (_) { /* 忽略持久化异常 */ }
    }

    function openLinuxDoWithAction(message, detail) {
        const actionId = String(Date.now()) + "-" + String(detail.action || "");
        const stampedDetail = { ...detail, actionId, ts: Date.now() };
        const stampedMessage = { ...message, actionId };
        // 先持久化待执行意图，即便弹窗被系统回收也能在目标页启动时可靠消费
        persistPendingAction(stampedDetail);
        chrome.tabs.create({ url: "https://linux.do" }, (newTab) => {
            const hasOnUpdated = Boolean(
                newTab && newTab.id && chrome.tabs && chrome.tabs.onUpdated
                && typeof chrome.tabs.onUpdated.addListener === "function"
            );
            if (!hasOnUpdated) {
                window.close();
                return;
            }
            let settled = false;
            const cleanup = () => {
                if (chrome.tabs.onUpdated && typeof chrome.tabs.onUpdated.removeListener === "function") {
                    chrome.tabs.onUpdated.removeListener(onTabUpdated);
                }
            };
            const fallbackTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                window.close();
            }, 12000);
            const onTabUpdated = (tabId, changeInfo) => {
                if (settled || tabId !== newTab.id || !changeInfo || changeInfo.status !== "complete") return;
                settled = true;
                clearTimeout(fallbackTimer);
                cleanup();
                sendTabMessageAndClose(newTab.id, stampedMessage);
            };
            chrome.tabs.onUpdated.addListener(onTabUpdated);
        });
    }

    // 导入书签按钮 — 当前页为 linux.do 直发消息，否则打开 linux.do 并通过持久化意图 + tab-ready 握手传递
    document.getElementById("import-bookmarks").addEventListener("click", () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs[0];
            const msg = { type: "LD_NOTION_IMPORT_BOOKMARKS" };
            if (tab && isLinuxDoUrl(tab.url)) {
                sendTabMessageAndClose(tab.id, msg);
            } else {
                openLinuxDoWithAction(msg, { action: "import-bookmarks" });
            }
        });
    });

    // v3.17: GitHub 收藏源已移除,收藏导入按钮与来源切换消息仅保留 Linux.do/书签路径。

    // 收藏来源面板按钮 — 同样走持久化意图 + tab-ready 握手（替代固定延迟等待）
    document.getElementById("open-bookmark-panel").addEventListener("click", () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs[0];
            const msg = { type: "LD_NOTION_SET_BOOKMARK_SOURCE", source: "linuxdo" };
            if (tab && isLinuxDoUrl(tab.url)) {
                sendTabMessageAndClose(tab.id, msg);
            } else {
                openLinuxDoWithAction(msg, { action: "set-bookmark-source", source: "linuxdo" });
            }
        });
    });
};
if (document.readyState === "interactive" || document.readyState === "complete") {
    void initPopup();
} else {
    document.addEventListener("DOMContentLoaded", initPopup);
}
`;
}

module.exports = {
    buildBackgroundScript,
    buildPopupHtml,
    buildPopupScript,
    generateIcon,
};

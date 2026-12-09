"use strict";
/**
 * LD-Notion 构建脚本
 * 从油猴脚本生成 Chrome 扩展版本
 *
 * 用法: node scripts/build-extension.js
 */

const fs = require("fs");
const path = require("path");

const BUILD_ANCHORS = Object.freeze({
    userscriptBodyStart: "// [LD-NOTION-BUILD:USER_SCRIPT_BODY_START]",
    userscriptBodyEnd: "// [LD-NOTION-BUILD:USER_SCRIPT_BODY_END]",
    bookmarkBridgeStart: "// [LD-NOTION-BUILD:BOOKMARK_BRIDGE_START]",
    bookmarkBridgeEnd: "// [LD-NOTION-BUILD:BOOKMARK_BRIDGE_END]",
});

const GENERATED_SECTION_MARKERS = Object.freeze({
    gmShimStart: "// [LD-NOTION-BUILD:GM_SHIM_START]",
    gmShimEnd: "// [LD-NOTION-BUILD:GM_SHIM_END]",
    bookmarkEventBridgeStart: "// [LD-NOTION-BUILD:BOOKMARK_EVENT_BRIDGE_START]",
    bookmarkEventBridgeEnd: "// [LD-NOTION-BUILD:BOOKMARK_EVENT_BRIDGE_END]",
    popupMessageBridgeStart: "// [LD-NOTION-BUILD:POPUP_MESSAGE_BRIDGE_START]",
    popupMessageBridgeEnd: "// [LD-NOTION-BUILD:POPUP_MESSAGE_BRIDGE_END]",
});

const DEFAULT_MANIFEST_PROFILE = "bounded_hosts";

const MANIFEST_SHARED_DEFAULTS = Object.freeze({
    name: "LD-Notion — Notion AI 助手 & 多源收藏管理",
    description: "将 Linux.do、浏览器书签与 Notion 深度连接：AI 对话式助手、批量导出收藏、跨源智能搜索与推荐",
    permissions: Object.freeze([
        "storage",
        "bookmarks",
        "notifications",
        "activeTab"
    ]),
    contentScriptMatches: Object.freeze([
        "https://linux.do/*",
        "https://*.linux.do/*",
        "https://www.notion.so/*",
        "https://notion.so/*",
        "https://*.notion.so/*",
        "https://smith-106.github.io/LD-Notion/*",
        "https://www.zhihu.com/*",
        "https://zhuanlan.zhihu.com/*",
        "http://*/*",
        "https://*/*"
    ]),
    contentScriptExcludeMatches: Object.freeze([
        "https://www.google.com/*",
        "https://www.google.com.hk/*",
        "https://www.baidu.com/*",
        "https://www.bing.com/*",
        "https://duckduckgo.com/*",
        "https://mail.google.com/*",
        "https://outlook.live.com/*",
        "*://localhost/*",
        "*://127.0.0.1/*"
    ]),
    action: Object.freeze({
        default_popup: "popup.html",
        default_title: "LD-Notion"
    }),
    backgroundServiceWorker: "background.js",
    icons: Object.freeze({
        48: "icon48.png",
        128: "icon128.png"
    }),
});

const BASE_HOST_PERMISSIONS = Object.freeze([
    "https://api.notion.com/*",
    "https://linux.do/*",
    "https://*.linux.do/*",
    "https://*.amazonaws.com/*",
    "https://s3.amazonaws.com/*",
    "https://api.openai.com/*",
    "https://api.anthropic.com/*",
    "https://generativelanguage.googleapis.com/*",
    "https://api.github.com/*",
    "https://zhihu.com/*",
    "https://*.zhihu.com/*",
    // v3.17: GitHub 收藏源已移除,github.com host 权限删除(Device Flow 下线);
    // api.github.com 保留, 仅供 UpdateChecker 自身更新检查。
    // Obsidian Local REST API(全盘审计修复): background 白名单允许 localhost/127.0.0.1
    // 但 manifest 缺 host_permissions → MV3 SW fetch 无授权, Obsidian 导出失败
    "http://127.0.0.1/*",
    "https://127.0.0.1/*",
    "http://localhost/*",
    "https://localhost/*",
]);

const MANIFEST_PROFILE_PRESETS = Object.freeze({
    default: Object.freeze({
        hostPermissions: BASE_HOST_PERMISSIONS,
    }),
    bounded_hosts: Object.freeze({
        hostPermissions: BASE_HOST_PERMISSIONS,
    }),
});

function resolveBuildPaths({ src, outDir } = {}) {
    // v3.14.6 (AUD-ARCH-07): 双形态同源 —— 扩展消费根 userscript 主体, sync/ 剪枝状态
    // 随 main.js 编译期字面量开关(默认 false)整体带入扩展, 无需二次取值; 显式取值点:
    // 启用多端同步时改 src/main.js 开关 → 重建 userscript → 本脚本自动继承。
    const resolvedSrc = src || process.env.LD_NOTION_BUILD_SRC || path.resolve(__dirname, "..", "LinuxDo-Bookmarks-to-Notion.user.js");
    const resolvedOutDir = outDir || process.env.LD_NOTION_BUILD_OUT_DIR || path.resolve(__dirname, "..", "chrome-extension-full");
    return {
        src: path.resolve(resolvedSrc),
        outDir: path.resolve(resolvedOutDir),
    };
}

function extractUserscriptVersion(source) {
    return source.match(/@version\s+(\S+)/)?.[1] || "0.0.0";
}

function extractUserscriptIifeBody(source) {
    if (typeof source !== "string" || !source.trim()) {
        throw new Error("用户脚本源码为空");
    }

    const anchoredRegion = findAnchoredRegion(
        source,
        BUILD_ANCHORS.userscriptBodyStart,
        BUILD_ANCHORS.userscriptBodyEnd,
        "userscript 主体"
    );
    if (anchoredRegion) {
        return source.slice(
            anchoredRegion.start + BUILD_ANCHORS.userscriptBodyStart.length,
            anchoredRegion.end - BUILD_ANCHORS.userscriptBodyEnd.length
        );
    }

    const iifeStartMatch = /\(function\s*\(\)\s*\{/.exec(source);
    const iifeEndMatch = /\}\)\(\);\s*$/.exec(source);
    if (!iifeStartMatch || !iifeEndMatch || iifeEndMatch.index <= iifeStartMatch.index) {
        throw new Error("无法定位 userscript IIFE 边界");
    }

    return source.slice(iifeStartMatch.index + iifeStartMatch[0].length, iifeEndMatch.index);
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function indentBlock(content, indent) {
    return content
        .trim()
        .split("\n")
        .map((line) => `${indent}${line}`)
        .join("\n");
}

function replaceArrowMethodBlock(objectSource, methodName, replacement) {
    // 匹配方法定义，兼容有逗号和无逗号（末尾方法）的情况
    const pattern = new RegExp(
        `(^|\\n)(\\s*)${escapeRegExp(methodName)}:\\s*\\([^)]*\\)\\s*=>\\s*\\{[\\s\\S]*?\\n\\2\\},?`,
        "m"
    );

    if (!pattern.test(objectSource)) {
        throw new Error(`未找到 BookmarkBridge.${methodName} 的原始实现`);
    }

    return objectSource.replace(pattern, (match, prefix, indent) => {
        // 如果原始方法没有逗号（末尾方法），且替换内容有逗号，去掉替换的逗号
        const trimmedMatch = match.trimEnd();
        const hasComma = trimmedMatch.endsWith(",");
        let finalReplacement = indentBlock(replacement, indent);
        if (!hasComma && finalReplacement.trimEnd().endsWith(",")) {
            finalReplacement = finalReplacement.replace(/,(\s*)$/, "$1");
        }
        return `${prefix}${finalReplacement}`;
    });
}

function findMatchingBrace(source, openIndex) {
    let depth = 0;
    let quote = "";
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = openIndex; i < source.length; i++) {
        const char = source[i];
        const next = source[i + 1];

        if (inLineComment) {
            if (char === "\n") inLineComment = false;
            continue;
        }

        if (inBlockComment) {
            if (char === "*" && next === "/") {
                inBlockComment = false;
                i++;
            }
            continue;
        }

        if (quote) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (char === "\\") {
                escaped = true;
                continue;
            }
            if (char === quote) {
                quote = "";
            }
            continue;
        }

        if (char === "/" && next === "/") {
            inLineComment = true;
            i++;
            continue;
        }

        if (char === "/" && next === "*") {
            inBlockComment = true;
            i++;
            continue;
        }

        if (char === "'" || char === '"' || char === "`") {
            quote = char;
            continue;
        }

        if (char === "{") {
            depth++;
            continue;
        }

        if (char === "}") {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }

    throw new Error("未找到匹配的对象结束大括号");
}

function findAnchoredRegion(source, startMarker, endMarker, label) {
    const start = source.indexOf(startMarker);
    if (start === -1) {
        return null;
    }

    const end = source.indexOf(endMarker, start + startMarker.length);
    if (end === -1) {
        throw new Error(`未找到 ${label} 结束锚点`);
    }

    return {
        start,
        end: end + endMarker.length,
    };
}

function locateBookmarkBridgeObject(iifeBody) {
    // 兼容原始格式 (const BookmarkBridge = {) 和 esbuild 打包格式 (var BookmarkBridge3 = {)
    const declarationPattern = /\b(?:const|var|let)\s+BookmarkBridge\d*\s*=\s*\{/;
    const anchoredRegion = findAnchoredRegion(
        iifeBody,
        BUILD_ANCHORS.bookmarkBridgeStart,
        BUILD_ANCHORS.bookmarkBridgeEnd,
        "BookmarkBridge 构建区域"
    );

    if (anchoredRegion) {
        const anchoredBody = iifeBody.slice(anchoredRegion.start, anchoredRegion.end);
        const match = anchoredBody.match(declarationPattern);
        if (!match) {
            throw new Error("BookmarkBridge 构建锚点内未找到对象定义");
        }

        const relativeObjectStart = match.index;
        const objectStart = anchoredRegion.start + relativeObjectStart;
        const braceStart = iifeBody.indexOf("{", objectStart);
        const braceEnd = findMatchingBrace(iifeBody, braceStart);
        const semicolonIndex = iifeBody.indexOf(";", braceEnd);
        if (semicolonIndex === -1 || semicolonIndex >= anchoredRegion.end) {
            throw new Error("BookmarkBridge 构建锚点内未找到对象结束分号");
        }

        return { objectStart, semicolonIndex };
    }

    const match = iifeBody.match(declarationPattern);
    if (!match) {
        throw new Error("未找到 BookmarkBridge 对象");
    }

    const objectStart = match.index;
    const braceStart = iifeBody.indexOf("{", objectStart);
    const braceEnd = findMatchingBrace(iifeBody, braceStart);
    const semicolonIndex = iifeBody.indexOf(";", braceEnd);
    if (semicolonIndex === -1) {
        throw new Error("未找到 BookmarkBridge 对象结束分号");
    }

    return { objectStart, semicolonIndex };
}

function patchBookmarkBridgeForExtension(iifeBody) {
    const { objectStart, semicolonIndex } = locateBookmarkBridgeObject(iifeBody);

    const originalObject = iifeBody.slice(objectStart, semicolonIndex + 1);
    let patchedObject = originalObject;

    const methodReplacements = {
        isExtensionAvailable: `
isExtensionAvailable: () => {
    return !!(typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function");
},`,
        _request: `
_request: () => {
    throw new Error("扩展版不使用 _request");
},`,
        getBookmarkTree: `
getBookmarkTree: () => {
    return _extBookmarkRpc("getTree");
},`,
        getBookmarks: `
getBookmarks: (folderId) => {
    return _extBookmarkRpc("getChildren", { folderId });
},`,
        searchBookmarks: `
searchBookmarks: (query) => {
    return _extBookmarkRpc("search", { query: query || "" });
},`,
        organizeBookmarks: `
organizeBookmarks: (operations, options) => {
    return _extBookmarkRpc("organize", { operations }, options);
},`,
        init: `
init: () => {},`,
    };

    const patchedMethods = [];
    Object.entries(methodReplacements).forEach(([methodName, replacement]) => {
        patchedObject = replaceArrowMethodBlock(patchedObject, methodName, replacement);
        patchedMethods.push(methodName);
    });

    return {
        code: `${iifeBody.slice(0, objectStart)}${patchedObject}${iifeBody.slice(semicolonIndex + 1)}`,
        patchedMethods,
    };
}

function assertContains(source, snippet, label) {
    if (!source.includes(snippet)) {
        throw new Error(`扩展构建前置检查失败：缺少 ${label}`);
    }
}

function assertDoesNotContain(source, snippet, label) {
    if (source.includes(snippet)) {
        throw new Error(`扩展构建前置检查失败：不应包含 ${label}`);
    }
}

function resolveManifestProfile(profileName) {
    const resolvedName = profileName || process.env.LD_NOTION_MANIFEST_PROFILE || DEFAULT_MANIFEST_PROFILE;
    const profile = MANIFEST_PROFILE_PRESETS[resolvedName];
    if (!profile) {
        throw new Error(`未知 manifest profile: ${resolvedName}`);
    }
    return {
        name: resolvedName,
        config: profile,
    };
}

function validatePatchedBuildAssumptions({ source, patchedBody, contentScript, backgroundScript, popupHtml, popupScript, manifest } = {}) {
    if (typeof source === "string") {
        assertContains(source, BUILD_ANCHORS.userscriptBodyStart, "userscript 主体开始锚点");
        assertContains(source, BUILD_ANCHORS.userscriptBodyEnd, "userscript 主体结束锚点");
        assertContains(source, BUILD_ANCHORS.bookmarkBridgeStart, "BookmarkBridge 构建开始锚点");
        assertContains(source, BUILD_ANCHORS.bookmarkBridgeEnd, "BookmarkBridge 构建结束锚点");
        // 兼容原始格式 (const BookmarkBridge = {) 和 esbuild 打包格式 (var BookmarkBridge3 = {)
        const bookmarkBridgeMatch = source.match(/\b(?:const|var|let)\s+BookmarkBridge\d*\s*=\s*\{/);
        if (!bookmarkBridgeMatch) {
            throw new Error("BookmarkBridge 对象定义未找到");
        }
    }

    if (typeof patchedBody === "string") {
        assertContains(patchedBody, BUILD_ANCHORS.bookmarkBridgeStart, "补丁后的 BookmarkBridge 开始锚点");
        assertContains(patchedBody, BUILD_ANCHORS.bookmarkBridgeEnd, "补丁后的 BookmarkBridge 结束锚点");
        assertContains(patchedBody, "isExtensionAvailable: () => {", "BookmarkBridge 可用性补丁");
        assertContains(patchedBody, "return _extBookmarkRpc(\"getTree\");", "BookmarkBridge getTree 补丁");
        assertContains(patchedBody, "return _extBookmarkRpc(\"search\", { query: query || \"\" });", "BookmarkBridge search 补丁");
        assertContains(patchedBody, "return _extBookmarkRpc(\"organize\", { operations }, options);", "BookmarkBridge organizeBookmarks 补丁");
        assertDoesNotContain(patchedBody, "chrome.bookmarks.", "content script 补丁不应直接调用 chrome.bookmarks");
    }

    if (typeof contentScript === "string") {
        assertContains(contentScript, GENERATED_SECTION_MARKERS.gmShimStart, "content script GM shim 开始锚点");
        assertContains(contentScript, GENERATED_SECTION_MARKERS.gmShimEnd, "content script GM shim 结束锚点");
        assertContains(contentScript, GENERATED_SECTION_MARKERS.bookmarkEventBridgeStart, "content script 书签桥接开始锚点");
        assertContains(contentScript, GENERATED_SECTION_MARKERS.bookmarkEventBridgeEnd, "content script 书签桥接结束锚点");
        assertContains(contentScript, GENERATED_SECTION_MARKERS.popupMessageBridgeStart, "content script popup 桥接开始锚点");
        assertContains(contentScript, GENERATED_SECTION_MARKERS.popupMessageBridgeEnd, "content script popup 桥接结束锚点");
        assertContains(contentScript, "await _gmInitStorage();", "GM storage 初始化");
        assertContains(contentScript, "chrome.runtime.onMessage.addListener", "content script popup 桥接监听");
        assertContains(contentScript, "window.addEventListener(\"ld-notion-request-bookmarks\"", "content script 书签请求桥接");
        assertContains(contentScript, "window.addEventListener(\"ld-notion-search-bookmarks\"", "content script 书签搜索桥接");
        // v3.14.6 (AUD-ARCH-03): DOM 门已移除 —— 桥接不再依赖面板存在(自动同步在面板未渲染/已关闭时也工作)
        assertDoesNotContain(contentScript, "hasActiveLdNotionRoot", "content script 不再有 DOM 活动根门");
        assertDoesNotContain(contentScript, "未检测到活动中的 LD-Notion 面板", "content script 不再有面板拒绝文案");
    }

    if (typeof backgroundScript === "string") {
        assertContains(backgroundScript, "LD_NOTION_BOOKMARKS", "background 书签 RPC 分发");
        assertContains(backgroundScript, "message.type !== \"GM_xmlhttpRequest\"", "background GM_xmlhttpRequest 分发");
        assertContains(backgroundScript, "return true;", "background 异步 sendResponse 约定");
    }

    if (typeof popupHtml === "string") {
        assertContains(popupHtml, "<script src=\"popup.js\"></script>", "popup HTML 脚本入口");
        assertContains(popupHtml, "id=\"import-bookmarks\"", "popup 书签导入按钮");
        assertContains(popupHtml, "id=\"open-bookmark-panel\"", "popup 收藏来源按钮");
    }

    if (typeof popupScript === "string") {
        assertContains(popupScript, "document.addEventListener(\"DOMContentLoaded\"", "popup DOMContentLoaded 入口");
        assertContains(popupScript, "LD_NOTION_IMPORT_BOOKMARKS", "popup 书签导入消息");
        assertContains(popupScript, "LD_NOTION_SET_BOOKMARK_SOURCE", "popup 收藏来源消息");
    }

    if (manifest && typeof manifest === "object") {
        const contentScripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
        const hasContentScript = contentScripts.some((entry) => Array.isArray(entry.js) && entry.js.includes("content.js"));
        if (!hasContentScript) {
            throw new Error("扩展构建后置检查失败：manifest 未声明 content.js");
        }
        if (manifest.background?.service_worker !== "background.js") {
            throw new Error("扩展构建后置检查失败：manifest 未声明 background.js");
        }
        if (manifest.action?.default_popup !== "popup.html") {
            throw new Error("扩展构建后置检查失败：manifest 未声明 popup.html");
        }
    }
}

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
        const host = new URL(url).hostname.toLowerCase();
        return host === "127.0.0.1" || host === "localhost";
    } catch { return false; }
}

const NO_REDIRECT_HOSTS = new Set([
    "api.notion.com",
    "api.openai.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "api.github.com",
    "127.0.0.1",
    "localhost"
]);

function isNoRedirectHost(url) {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return NO_REDIRECT_HOSTS.has(host);
    } catch { return true; }
}

function isUrlAllowed(url) {
    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        const isLocal = host === "127.0.0.1" || host === "localhost";
        if (isLocal) {
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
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
    const rawUrl = sender && (sender.url || (sender.tab && sender.tab.url));
    if (!rawUrl || typeof rawUrl !== "string") return false;
    if (rawUrl.startsWith("chrome-extension://")) return true;
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "https:") return false;
        const host = parsed.hostname.toLowerCase();
        return host === "linux.do" || host.endsWith(".linux.do")
            || host === "notion.so" || host.endsWith(".notion.so");
    } catch { return false; }
}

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
                    if (!parentId) throw new Error("folder-parent-missing");
                    const id = await ensureFolder(parentId, op.title);
                    if (op.ref) refMap[op.ref] = id;
                    results.push({ ok: true, action: op.action, id, ref: op.ref || "" });
                } else if (op && op.action === "move") {
                    const parentId = op.parentIdRef ? refMap[op.parentIdRef] : op.parentId;
                    if (!parentId) throw new Error("move-target-missing");
                    await chrome.bookmarks.move(op.id, { parentId });
                    results.push({ ok: true, action: op.action, id: op.id });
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
    // v3.14.6 (AUD-ARCH-12): content script 通知转发 —— background 持有 notifications 权限
    if (message && message.type === "LD_NOTION_NOTIFY") {
        const { title, text } = (message.payload || {});
        if (chrome.notifications && chrome.notifications.create) {
            try {
                chrome.notifications.create({
                    type: "basic",
                    iconUrl: "icon128.png",
                    title: title || "LD-Notion",
                    message: text || ""
                });
            } catch (_) { /* 通知失败不影响主流程 */ }
        }
        return false; // 无需 sendResponse
    }
    // Chrome MV3 书签能力仅在 background service worker 可用；校验发送方来源白名单后代理执行
    if (message && message.type === "LD_NOTION_BOOKMARKS") {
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

    const { method, url, headers, data, bodyEncoding, responseType, timeout } = message.payload || {};

    // URL 白名单校验（畸形 URL 不抛未捕获异常，防止 sendResponse 悬挂）
    if (!isUrlAllowed(url)) {
        let hostLabel = String(url || "");
        try { hostLabel = new URL(url).hostname || hostLabel; } catch (_) {}
        sendResponse({ success: false, error: "Domain not allowed: " + hostLabel });
        return true;
    }

    const baseHeaders = Object.assign({}, headers || {});
    let reqMethod = method || "GET";
    let reqBody;
    if (data !== undefined && data !== null && reqMethod !== "GET" && reqMethod !== "HEAD") {
        reqBody = bodyEncoding === "base64" && typeof data === "string"
            ? _base64ToUint8(data)
            : data;
    }

    // 超时透传（REL-002 + IMP-M08）：userscript 侧 GM_xmlhttpRequest 的 timeout/ontimeout 经 AbortController 实现；
    // 未传 timeout 时回退 60s 兜底，防止 MV3 Service Worker 请求无限悬挂。
    const DEFAULT_TIMEOUT_MS = 60000;
    const effectiveTimeout = (Number.isFinite(Number(timeout)) && Number(timeout) > 0) ? Number(timeout) : DEFAULT_TIMEOUT_MS;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), effectiveTimeout);

    const initialIsLocal = isLocalUrl(url);
    const hasSensitiveHeaders = Object.keys(baseHeaders).some((k) =>
        /(authorization|cookie|api[-_]?key|auth|token|secret)/i.test(String(k || ""))
    );
    const isReadOnlyMethod = reqMethod === "GET" || reqMethod === "HEAD";
    const forceNoRedirect = initialIsLocal || isNoRedirectHost(url) || hasSensitiveHeaders || !isReadOnlyMethod;
    // S_CONFIRM (RES-01) & IMP-H03: Chrome MV3 Service Worker 下 WHATWG Fetch 对 redirect:"manual"
    // 恒返回 opaqueredirect(status=0/空头/空体)。改为：
    // - API/AI/本地主机、携带任意敏感鉴权头（Authorization/Cookie/x-api-key/x-goog-api-key 等）或写操作请求统一使用 redirect:"error"
    // - 无凭据只读普通站点 GET/HEAD 使用 redirect:"follow" 兼容合法 CDN/站点跳转，并在读 body 前强校验 response.type 与 finalUrl
    const fetchOptions = {
        method: reqMethod,
        headers: baseHeaders,
        redirect: forceNoRedirect ? "error" : "follow",
    };
    if (reqBody !== undefined && !isReadOnlyMethod) {
        fetchOptions.body = reqBody;
    }
    if (timer) {
        fetchOptions.signal = ctrl.signal;
    }

    fetch(url, fetchOptions)
        .then(async (response) => {
            if (!response || response.type === "opaqueredirect" || response.status === 0) {
                throw new Error("Redirect response blocked (opaqueredirect)");
            }
            const finalUrl = response.url || url;
            if (finalUrl && (!isUrlAllowed(finalUrl) || (!initialIsLocal && isLocalUrl(finalUrl)))) {
                throw new Error("Redirect domain not allowed: " + String(finalUrl).replace(/[?#].*$/, ""));
            }
            // 提取 response headers
            const respHeaders = [];
            if (response.headers && typeof response.headers.forEach === "function") {
                response.headers.forEach((value, key) => {
                    respHeaders.push(key + ": " + value);
                });
            }
            const contentType = (response.headers && response.headers.get && response.headers.get("content-type")) || "";
            if (responseType === "blob" || responseType === "arraybuffer") {
                const buf = await response.arrayBuffer();
                sendResponse({
                    success: true,
                    status: response.status,
                    statusText: response.statusText,
                    responseBase64: _bytesToBase64(new Uint8Array(buf)),
                    contentType,
                    responseText: "",
                    responseHeaders: respHeaders.join("\\r\\n"),
                    finalUrl
                });
                return;
            }
            const text = await response.text();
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
    <a class="action-btn" id="goto-linuxdo" href="https://linux.do" target="_blank">
        <span class="icon">\ud83d\udcda</span>
        <div><div class="label">Linux.do \u6536\u85cf</div><div class="desc">\u6253\u5f00\u6536\u85cf\u9875\u9762\uff0c\u5bfc\u51fa\u5e16\u5b50\u5230 Notion</div></div>
    </a>
    <a class="action-btn" id="goto-notion" href="https://www.notion.so" target="_blank">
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

function buildManifest({ version, profile } = {}) {
    const { config } = resolveManifestProfile(profile);
    return {
        manifest_version: 3,
        name: MANIFEST_SHARED_DEFAULTS.name,
        version: version || "0.0.0",
        description: MANIFEST_SHARED_DEFAULTS.description,
        permissions: [...MANIFEST_SHARED_DEFAULTS.permissions],
        host_permissions: [...config.hostPermissions],
        action: { ...MANIFEST_SHARED_DEFAULTS.action },
        background: {
            service_worker: MANIFEST_SHARED_DEFAULTS.backgroundServiceWorker
        },
        content_scripts: [
            {
                matches: [...MANIFEST_SHARED_DEFAULTS.contentScriptMatches],
                exclude_matches: [...MANIFEST_SHARED_DEFAULTS.contentScriptExcludeMatches],
                js: ["content.js"],
                run_at: "document_start"
            }
        ],
        icons: { ...MANIFEST_SHARED_DEFAULTS.icons }
    };
}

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

function _gmInitStorage() {
    return new Promise((resolve) => {
        chrome.storage.local.get(null, (data) => {
            Object.assign(_gmStorage, data || {});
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
    const { method, url, headers, data, responseType, onload, onerror, timeout, ontimeout } = details || {};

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
                        timeout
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

// Popup 消息监听 — 接收来自 popup.js 的快捷操作指令
${GENERATED_SECTION_MARKERS.popupMessageBridgeStart}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const dispatchTrusted = (event) => {
        globalThis.__LD_NOTION_POPUP_TRUSTED__ = true;
        try {
            window.dispatchEvent(event);
        } finally {
            globalThis.__LD_NOTION_POPUP_TRUSTED__ = false;
        }
    };
    if (message.type === "LD_NOTION_IMPORT_BOOKMARKS") {
        // 触发书签导入（模拟点击 AI 对话中的书签导入）
        const event = new CustomEvent("ld-notion-popup-action", { detail: { action: "import-bookmarks" } });
        dispatchTrusted(event);
        sendResponse({ ok: true });
    } else if (message.type === "LD_NOTION_SET_BOOKMARK_SOURCE") {
        const event = new CustomEvent("ld-notion-popup-action", {
            detail: { action: "set-bookmark-source", source: message.source || "linuxdo" }
        });
        dispatchTrusted(event);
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

function buildExtension({ src, outDir, source, manifestProfile } = {}) {
    const paths = resolveBuildPaths({ src, outDir });
    const resolvedSource = typeof source === "string" ? source : fs.readFileSync(paths.src, "utf8");
    const iifeBody = extractUserscriptIifeBody(resolvedSource);
    const { code: patchedBody, patchedMethods } = patchBookmarkBridgeForExtension(iifeBody);
    validatePatchedBuildAssumptions({ source: resolvedSource, patchedBody });

    if (!fs.existsSync(paths.outDir)) {
        fs.mkdirSync(paths.outDir, { recursive: true });
    }

    const gmShim = buildGmShim(extractUserscriptVersion(resolvedSource));
    const contentScript = buildContentScript({ gmShim, patchedBody });

    const backgroundJs = buildBackgroundScript();
    const popupHtml = buildPopupHtml();
    const popupJs = buildPopupScript();
    const { name: manifestProfileName } = resolveManifestProfile(manifestProfile);
    const manifest = buildManifest({ version: extractUserscriptVersion(resolvedSource), profile: manifestProfileName });

    validatePatchedBuildAssumptions({ contentScript, backgroundScript: backgroundJs, popupHtml, popupScript: popupJs, manifest });

    fs.writeFileSync(path.join(paths.outDir, "content.js"), contentScript, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "background.js"), backgroundJs, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "popup.html"), popupHtml, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "popup.js"), popupJs, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

    console.log(`🔧 BookmarkBridge 扩展补丁已应用: ${patchedMethods.join(", ")}`);
    console.log("ℹ️  书签 API 已通过 BookmarkBridge 补丁 + manifest permissions 直接获取");

    ["icon48.png", "icon128.png"].forEach((iconName) => {
        const size = parseInt(iconName.match(/\d+/)[0], 10);
        const png = generateIcon(size);
        fs.writeFileSync(path.join(paths.outDir, iconName), png);
        console.log(`🎨 生成图标: ${iconName} (${png.length} bytes)`);
    });

    const contentSize = Buffer.byteLength(contentScript, "utf8");
    console.log("\n✅ Chrome 扩展构建完成");
    console.log(`   📁 输出目录: ${paths.outDir}`);
    console.log(`   📄 content.js: ${(contentSize / 1024).toFixed(1)} KB`);
    console.log("   📄 background.js: Service Worker (CORS 代理)");
    console.log("   📄 manifest.json: Manifest V3");
    console.log("\n   安装方式:");
    console.log("   1. 打开 chrome://extensions/");
    console.log("   2. 开启「开发者模式」");
    console.log("   3. 点击「加载已解压的扩展程序」");
    console.log(`   4. 选择 ${paths.outDir}`);

    return {
        outDir: paths.outDir,
        manifestProfile: manifestProfileName,
        patchedMethods,
        contentPath: path.join(paths.outDir, "content.js"),
        manifestPath: path.join(paths.outDir, "manifest.json"),
    };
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
    BUILD_ANCHORS,
    DEFAULT_MANIFEST_PROFILE,
    GENERATED_SECTION_MARKERS,
    MANIFEST_PROFILE_PRESETS,
    assertContains,
    buildBackgroundScript,
    buildContentScript,
    buildExtension,
    buildGmShim,
    buildManifest,
    buildPopupHtml,
    buildPopupScript,
    extractUserscriptIifeBody,
    extractUserscriptVersion,
    findAnchoredRegion,
    patchBookmarkBridgeForExtension,
    resolveBuildPaths,
    resolveManifestProfile,
    validatePatchedBuildAssumptions,
};

if (require.main === module) {
    // 支持 --src 参数指定源文件路径
    const srcArg = process.argv.find((a, i) => i > 0 && process.argv[i - 1] === "--src");
    try {
        buildExtension({ src: srcArg || undefined });
    } catch (error) {
        console.error(`❌ ${error.message}`);
        process.exit(1);
    }
}

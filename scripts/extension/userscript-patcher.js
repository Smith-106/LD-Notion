"use strict";
// scripts/extension/userscript-patcher.js — 油猴脚本 IIFE 提取、BookmarkBridge 补丁与构建断言校验。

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

function skipStringOrComment(source, index) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
        let i = index + 2;
        while (i < source.length && source[i] !== "\n") i++;
        return i;
    }
    if (char === "/" && next === "*") {
        const end = source.indexOf("*/", index + 2);
        return end === -1 ? source.length - 1 : end + 1;
    }
    if (char === "'" || char === '"' || char === "`") {
        let i = index + 1;
        while (i < source.length) {
            if (source[i] === "\\") {
                i += 2;
                continue;
            }
            if (source[i] === char) return i;
            i++;
        }
        return source.length - 1;
    }
    return -1;
}

function skipWhitespaceAndComments(source, index) {
    let i = index;
    while (i < source.length) {
        if (/\s/.test(source[i])) {
            i++;
            continue;
        }
        if (source[i] === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
            i = skipStringOrComment(source, i) + 1;
            continue;
        }
        break;
    }
    return i;
}

function findMatchingDelimiter(source, openIndex, openChar, closeChar, errorMessage) {
    let depth = 0;
    for (let i = openIndex; i < source.length; i++) {
        const skipped = skipStringOrComment(source, i);
        if (skipped > i) {
            i = skipped;
            continue;
        }
        if (source[i] === openChar) {
            depth++;
        } else if (source[i] === closeChar) {
            depth--;
            if (depth === 0) return i;
        }
    }
    throw new Error(errorMessage);
}

function findMatchingBrace(source, openIndex) {
    return findMatchingDelimiter(source, openIndex, "{", "}", "未找到匹配的对象结束大括号");
}

function trimTrailingWhitespace(source, startIndex, endIndex) {
    let end = endIndex;
    while (end > startIndex && /\s/.test(source[end - 1])) end--;
    return end;
}

function findArrowExpressionEnd(source, startIndex) {
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    for (let i = startIndex; i < source.length; i++) {
        const skipped = skipStringOrComment(source, i);
        if (skipped > i) {
            i = skipped;
            continue;
        }
        const ch = source[i];
        if (ch === "{") braceDepth++;
        else if (ch === "}") {
            if (braceDepth === 0) {
                return trimTrailingWhitespace(source, startIndex, i);
            }
            braceDepth--;
        } else if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth--;
        else if (ch === "[") bracketDepth++;
        else if (ch === "]") bracketDepth--;
        else if (ch === "," && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
            return trimTrailingWhitespace(source, startIndex, i);
        }
    }
    return trimTrailingWhitespace(source, startIndex, source.length);
}

function isIdentChar(ch) {
    return Boolean(ch) && /[A-Za-z0-9_$]/.test(ch);
}

function locateArrowMethodRange(objectSource, methodName) {
    const hasOuterObject = /(?:^|[=:])\s*\{/.test(objectSource);
    const targetBraceDepth = hasOuterObject ? 1 : 0;
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;

    for (let i = 0; i < objectSource.length; i++) {
        const skipped = skipStringOrComment(objectSource, i);
        if (skipped > i) {
            i = skipped;
            continue;
        }
        const ch = objectSource[i];
        if (ch === "{") { braceDepth++; continue; }
        if (ch === "}") { braceDepth--; continue; }
        if (ch === "(") { parenDepth++; continue; }
        if (ch === ")") { parenDepth--; continue; }
        if (ch === "[") { bracketDepth++; continue; }
        if (ch === "]") { bracketDepth--; continue; }

        if (braceDepth !== targetBraceDepth || parenDepth !== 0 || bracketDepth !== 0) continue;
        if (!objectSource.startsWith(methodName, i)) continue;
        const prevChar = i > 0 ? objectSource[i - 1] : "";
        const afterNameIdx = i + methodName.length;
        if (isIdentChar(prevChar) || prevChar === ".") continue;

        let cursor = skipWhitespaceAndComments(objectSource, afterNameIdx);
        if (objectSource[cursor] !== ":") continue;
        cursor = skipWhitespaceAndComments(objectSource, cursor + 1);

        // 支持 async 箭头函数与单参数无括号压缩形态（如 folderId=>...）
        if (objectSource.startsWith("async", cursor) && !isIdentChar(objectSource[cursor + 5])) {
            cursor = skipWhitespaceAndComments(objectSource, cursor + 5);
        }
        if (objectSource[cursor] === "(") {
            cursor = findMatchingDelimiter(objectSource, cursor, "(", ")", `未找到 ${methodName} 参数列表结束括号`) + 1;
        } else {
            const singleParamMatch = /^[A-Za-z_$][\w$]*/.exec(objectSource.slice(cursor));
            if (!singleParamMatch) continue;
            cursor += singleParamMatch[0].length;
        }

        cursor = skipWhitespaceAndComments(objectSource, cursor);
        if (objectSource.slice(cursor, cursor + 2) !== "=>") continue;
        const bodyStart = skipWhitespaceAndComments(objectSource, cursor + 2);
        const bodyEnd = objectSource[bodyStart] === "{"
            ? findMatchingBrace(objectSource, bodyStart) + 1
            : findArrowExpressionEnd(objectSource, bodyStart);

        const afterBody = skipWhitespaceAndComments(objectSource, bodyEnd);
        const hasComma = objectSource[afterBody] === ",";
        const replaceEnd = hasComma ? afterBody + 1 : bodyEnd;

        // 保留多行缩进格式；单行压缩形态（如 ,getTree:()=>...）则从属性名处原地替换
        const lastNewline = objectSource.lastIndexOf("\n", i - 1);
        const linePrefix = objectSource.slice(lastNewline + 1, i);
        const isStandaloneLine = /^[ \t]*$/.test(linePrefix);
        const replaceStart = isStandaloneLine ? lastNewline + 1 : i;
        const indent = isStandaloneLine ? linePrefix : "";

        return { replaceStart, replaceEnd, indent, hasComma };
    }
    return null;
}

function replaceArrowMethodBlock(objectSource, methodName, replacement) {
    const range = locateArrowMethodRange(objectSource, methodName);
    if (!range) {
        throw new Error(`未找到 BookmarkBridge.${methodName} 的原始实现`);
    }

    let finalReplacement = indentBlock(replacement, range.indent);
    if (!range.hasComma && finalReplacement.trimEnd().endsWith(",")) {
        finalReplacement = finalReplacement.replace(/,(\s*)$/, "$1");
    }
    return `${objectSource.slice(0, range.replaceStart)}${finalReplacement}${objectSource.slice(range.replaceEnd)}`;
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
        const afterBrace = skipWhitespaceAndComments(iifeBody, braceEnd + 1);
        const semicolonIndex = (afterBrace < anchoredRegion.end && iifeBody[afterBrace] === ";")
            ? afterBrace
            : braceEnd;

        return { objectStart, semicolonIndex };
    }

    const match = iifeBody.match(declarationPattern);
    if (!match) {
        throw new Error("未找到 BookmarkBridge 对象");
    }

    const objectStart = match.index;
    const braceStart = iifeBody.indexOf("{", objectStart);
    const braceEnd = findMatchingBrace(iifeBody, braceStart);
    const afterBrace = skipWhitespaceAndComments(iifeBody, braceEnd + 1);
    const semicolonIndex = iifeBody[afterBrace] === ";" ? afterBrace : braceEnd;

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

module.exports = {
    BUILD_ANCHORS,
    GENERATED_SECTION_MARKERS,
    assertContains,
    assertDoesNotContain,
    escapeRegExp,
    extractUserscriptIifeBody,
    extractUserscriptVersion,
    findAnchoredRegion,
    findMatchingBrace,
    indentBlock,
    locateBookmarkBridgeObject,
    patchBookmarkBridgeForExtension,
    replaceArrowMethodBlock,
    validatePatchedBuildAssumptions,
};

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const ACTIVE_ROOT_SELECTOR = "[data-ldb-root], .ldb-panel, .ldb-notion-panel, .gclip-panel";
const contentScriptPath = path.resolve(__dirname, "..", "chrome-extension-full", "content.js");
const backgroundScriptPath = path.resolve(__dirname, "..", "chrome-extension-full", "background.js");
// chrome-extension-full/ 是当前桥接扩展形态（legacy chrome-extension/ 已废弃，见 39beda4 清理提交）。
// content.js 是完整 userscript 的 esbuild 产物（含 UI 初始化，需完整 DOM 环境），
// 故仅提取 [LD-NOTION-BUILD:BOOKMARK_EVENT_BRIDGE] 标记段执行桥接协议验证。
// CI 中 verify:delivery 先执行 build:extension 生成该目录，此处始终可验证；
// 若目录缺失（如未构建直接跑本脚本），优雅跳过并提示先构建。
if (!fs.existsSync(contentScriptPath)) {
    const __ldStrictMsg = `⚠️  跳过桥接扩展验证：${contentScriptPath} 不存在（请先运行 npm run build:extension）`;
    if (process.env.LD_VERIFY_STRICT === "1") {
        console.error(__ldStrictMsg + " [LD_VERIFY_STRICT]");
        process.exit(1);
    }
    console.warn(__ldStrictMsg);
    process.exit(0);
}
const contentScriptSource = fs.readFileSync(contentScriptPath, "utf8");
const backgroundScriptSource = fs.readFileSync(backgroundScriptPath, "utf8");
// 提取桥接协议段（[LD-NOTION-BUILD:BOOKMARK_EVENT_BRIDGE_START] ~ _END），避免执行完整 userscript 的 UI 初始化
const bridgeStartMarker = "// 标记桥接扩展可用";
const bridgeEndMarker = "[LD-NOTION-BUILD:BOOKMARK_EVENT_BRIDGE_END]";
const bridgeStart = contentScriptSource.indexOf(bridgeStartMarker);
const bridgeEnd = contentScriptSource.indexOf(bridgeEndMarker);
if (bridgeStart === -1 || bridgeEnd === -1 || bridgeEnd <= bridgeStart) {
    const __ldStrictMsg = `⚠️  跳过桥接扩展验证：content.js 中未找到桥接协议标记段（${bridgeStartMarker}）`;
    if (process.env.LD_VERIFY_STRICT === "1") {
        console.error(__ldStrictMsg + " [LD_VERIFY_STRICT]");
        process.exit(1);
    }
    console.warn(__ldStrictMsg);
    process.exit(0);
}
const bridgeSource = contentScriptSource.slice(bridgeStart, bridgeEnd);

class CustomEventStub {
    constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
    }
}

function createEventTarget() {
    const listeners = new Map();

    return {
        addEventListener(type, handler) {
            const current = listeners.get(type) || [];
            current.push(handler);
            listeners.set(type, current);
        },
        removeEventListener(type, handler) {
            const current = listeners.get(type) || [];
            listeners.set(type, current.filter((entry) => entry !== handler));
        },
        dispatchEvent(event) {
            const current = [...(listeners.get(event.type) || [])];
            current.forEach((handler) => handler.call(this, event));
            return true;
        },
    };
}

function createDocumentStub({ hasActiveRoot }) {
    const injectedNodes = [];
    const appendChild = (node) => {
        injectedNodes.push(node);
        return node;
    };

    return {
        injectedNodes,
        head: { appendChild },
        documentElement: { appendChild },
        createElement(tagName) {
            const attrs = Object.create(null);
            return {
                tagName: String(tagName || "").toUpperCase(),
                name: "",
                content: "",
                dataset: {},
                setAttribute(k, v) { attrs[k] = String(v); },
                getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
            };
        },
        querySelector(selector) {
            if (selector === ACTIVE_ROOT_SELECTOR) {
                return hasActiveRoot ? { nodeType: 1 } : null;
            }
            if (selector === 'meta[name="ld-notion-ext"]') {
                return injectedNodes.find((node) => node.name === "ld-notion-ext") || null;
            }
            return null;
        },
    };
}

function createChromeBridgePair(senderUrl = "https://linux.do/u/test/activity/bookmarks") {
    const callCounts = {
        getTree: 0,
        getChildren: 0,
        search: 0,
        create: 0,
        move: 0,
        sendMessage: 0,
    };
    const fixture = {
        tree: [{ id: "root", title: "Bookmarks Bar" }],
        folderChildren: [{ id: "child-1", title: "LD-Notion Repo" }],
        searchResults: [{ id: "search-1", title: "LD-Notion Search Hit" }],
    };

    // MV3 background 持有 chrome.bookmarks 与 runtime.onMessage 监听
    let bgMessageListener = null;
    const bgChrome = {
        runtime: {
            onMessage: {
                addListener(fn) {
                    bgMessageListener = fn;
                },
            },
        },
        bookmarks: {
            async getTree() {
                callCounts.getTree += 1;
                return fixture.tree;
            },
            async getChildren(folderId) {
                callCounts.getChildren += 1;
                return fixture.folderChildren.map((entry) => ({ ...entry, parentId: folderId }));
            },
            async search(query) {
                callCounts.search += 1;
                return fixture.searchResults.map((entry) => ({ ...entry, query }));
            },
            async create(payload) {
                callCounts.create += 1;
                return { id: `created-${callCounts.create}`, ...payload };
            },
            async move(id, dest) {
                callCounts.move += 1;
                return { id, ...dest };
            },
        },
    };
    const bgBootstrap = new Function("chrome", "URL", "fetch", "AbortController", "setTimeout", "clearTimeout", backgroundScriptSource);
    bgBootstrap(bgChrome, URL, () => Promise.reject(new Error("no-fetch")), AbortController, setTimeout, clearTimeout);
    assert.ok(typeof bgMessageListener === "function", "background.js 应注册 runtime.onMessage 监听器");

    // MV3 content script 不再拥有 chrome.bookmarks，仅通过 runtime.sendMessage 代理
    const contentChrome = {
        callCounts,
        fixture,
        runtime: {
            sendMessage(message, callback) {
                callCounts.sendMessage += 1;
                bgMessageListener(message, { url: senderUrl }, (resp) => {
                    if (typeof callback === "function") callback(resp);
                });
            },
            onMessage: {
                addListener() {},
            },
            lastError: null,
        },
        storage: {
            local: {
                get(_keys, callback) {
                    callback({});
                },
                set(_items, callback) {
                    if (callback) callback();
                },
            },
        },
    };

    return { contentChrome, bgMessageListener, callCounts, fixture };
}

function createHarness({ hasActiveRoot, url = "https://linux.do/u/test/activity/bookmarks" }) {
    const parsedUrl = new URL(url);
    const locationStub = {
        href: parsedUrl.href,
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        origin: parsedUrl.origin,
    };
    const window = Object.assign(createEventTarget(), { location: locationStub });
    const document = createDocumentStub({ hasActiveRoot });
    const { contentChrome, bgMessageListener } = createChromeBridgePair(url);
    const bootstrap = new Function("window", "document", "chrome", "CustomEvent", "location", bridgeSource);

    bootstrap(window, document, contentChrome, CustomEventStub, locationStub);

    return { window, document, chrome: contentChrome, bgMessageListener };
}

function waitForBridgeResponse(window, requestId, timeoutMs = 100) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            window.removeEventListener("ld-notion-bookmarks-data", handleResponse);
            reject(new Error(`等待桥接响应超时: ${requestId}`));
        }, timeoutMs);

        const handleResponse = (event) => {
            if (event?.detail?.requestId !== requestId) return;
            clearTimeout(timer);
            window.removeEventListener("ld-notion-bookmarks-data", handleResponse);
            resolve(event.detail);
        };

        window.addEventListener("ld-notion-bookmarks-data", handleResponse);
    });
}

async function dispatchBridgeRequest(harness, type, detail, { omitNonce = false } = {}) {
    const marker = harness.document.querySelector('meta[name="ld-notion-ext"]');
    const sessionNonce = marker && typeof marker.getAttribute === "function" ? marker.getAttribute("data-nonce") : "";
    const payload = (!omitNonce && sessionNonce && !Object.prototype.hasOwnProperty.call(detail, "nonce"))
        ? { ...detail, nonce: sessionNonce }
        : detail;
    const responsePromise = waitForBridgeResponse(harness.window, payload.requestId);
    harness.window.dispatchEvent(new CustomEventStub(type, { detail: payload }));
    return responsePromise;
}

async function verifyNoRootStillServes() {
    // v3.14.6 (AUD-ARCH-03): DOM 活动根门已移除 —— 面板未渲染/已关闭时桥接请求仍须成功
    const harness = createHarness({ hasActiveRoot: false });
    const marker = harness.document.querySelector('meta[name="ld-notion-ext"]');

    assert.ok(marker, "content script 应注入 ld-notion-ext ready 标记");
    assert.strictEqual(marker.content, "ready");

    const treeResponse = await dispatchBridgeRequest(harness, "ld-notion-request-bookmarks", {
        requestId: "no-root-tree",
    });
    assert.strictEqual(treeResponse.requestId, "no-root-tree");
    assert.strictEqual(treeResponse.success, true);
    assert.deepStrictEqual(treeResponse.data, harness.chrome.fixture.tree);
    assert.strictEqual(harness.chrome.callCounts.getTree, 1);

    const searchResponse = await dispatchBridgeRequest(harness, "ld-notion-search-bookmarks", {
        requestId: "no-root-search",
        query: "ld-notion",
    });
    assert.strictEqual(searchResponse.success, true);
    assert.strictEqual(harness.chrome.callCounts.search, 1);
}

async function verifyActiveRootBookmarkFlow() {
    const harness = createHarness({ hasActiveRoot: true });

    const folderResponse = await dispatchBridgeRequest(harness, "ld-notion-request-bookmarks", {
        requestId: "folder-request",
        folderId: "folder-123",
    });

    assert.strictEqual(folderResponse.requestId, "folder-request");
    assert.strictEqual(folderResponse.success, true);
    assert.deepStrictEqual(folderResponse.data, [
        { id: "child-1", title: "LD-Notion Repo", parentId: "folder-123" },
    ]);
    assert.strictEqual(harness.chrome.callCounts.getTree, 0);
    assert.strictEqual(harness.chrome.callCounts.getChildren, 1);

    const treeResponse = await dispatchBridgeRequest(harness, "ld-notion-request-bookmarks", {
        requestId: "tree-request",
    });

    assert.strictEqual(treeResponse.success, true);
    assert.deepStrictEqual(treeResponse.data, harness.chrome.fixture.tree);
    assert.strictEqual(harness.chrome.callCounts.getTree, 1);

    const searchResponse = await dispatchBridgeRequest(harness, "ld-notion-search-bookmarks", {
        requestId: "search-request",
        query: "notion",
    });

    assert.strictEqual(searchResponse.requestId, "search-request");
    assert.strictEqual(searchResponse.success, true);
    assert.deepStrictEqual(searchResponse.data, [
        { id: "search-1", title: "LD-Notion Search Hit", query: "notion" },
    ]);
    assert.strictEqual(harness.chrome.callCounts.search, 1);
}

async function verifyMissingRequestIdIsIgnored() {
    const harness = createHarness({ hasActiveRoot: true });
    let responseCount = 0;

    harness.window.addEventListener("ld-notion-bookmarks-data", () => {
        responseCount += 1;
    });

    harness.window.dispatchEvent(new CustomEventStub("ld-notion-request-bookmarks", {
        detail: { folderId: "folder-ignored" },
    }));
    harness.window.dispatchEvent(new CustomEventStub("ld-notion-search-bookmarks", {
        detail: { query: "ignored" },
    }));

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.strictEqual(responseCount, 0, "缺失 requestId 的桥接请求应被忽略");
}

async function verifyOrganizeWhitelistAndUntrustedOrigin() {
    const trusted = createHarness({ hasActiveRoot: true, url: "https://linux.do/u/test/activity/bookmarks" });
    const orgResp = await dispatchBridgeRequest(trusted, "ld-notion-organize-bookmarks", {
        requestId: "org-1",
        operations: [
            { action: "ensureFolder", parentId: "1", title: "AI", ref: "f1" },
            { action: "ensureFolder", parentIdRef: "f1", title: "重复书签", ref: "f2" },
            { action: "move", id: "bm-1", parentIdRef: "f2" },
            { action: "remove", id: "bm-2" },
        ],
    });
    assert.strictEqual(orgResp.success, true);
    assert.strictEqual(orgResp.data.length, 4);
    assert.strictEqual(orgResp.data[0].ok, true);
    assert.strictEqual(orgResp.data[1].ok, true);
    assert.strictEqual(orgResp.data[2].ok, true);
    assert.strictEqual(orgResp.data[3].ok, false);
    assert.strictEqual(orgResp.data[3].error, "unsupported-action");

    // 第三方不可信站点：不得注入 ready 标记，background 亦拒绝书签 RPC
    const untrusted = createHarness({ hasActiveRoot: false, url: "https://evil.example.com/page" });
    assert.strictEqual(untrusted.document.querySelector('meta[name="ld-notion-ext"]'), null, "不可信站点不应注入 ld-notion-ext 标记");
    const bgRejected = await new Promise((resolve) => {
        untrusted.bgMessageListener(
            { type: "LD_NOTION_BOOKMARKS", payload: { action: "getTree" } },
            { url: "https://evil.example.com/page" },
            resolve
        );
    });
    assert.strictEqual(bgRejected.success, false, "background 应拒绝不可信来源的书签 RPC");
}

async function verifyNonceGuardRejectsForgedEvents() {
    const harness = createHarness({ hasActiveRoot: true });
    const marker = harness.document.querySelector('meta[name="ld-notion-ext"]');
    const sessionNonce = marker?.getAttribute("data-nonce");
    assert.ok(typeof sessionNonce === "string" && /^[0-9a-f]{32}$/.test(sessionNonce), "ready 标记应包含 32 位十六进制随机 data-nonce");

    let responseCount = 0;
    harness.window.addEventListener("ld-notion-bookmarks-data", () => {
        responseCount += 1;
    });

    // 缺失 nonce 与错误 nonce 均必须被静默拒绝，不触发后台书签 RPC
    harness.window.dispatchEvent(new CustomEventStub("ld-notion-request-bookmarks", {
        detail: { requestId: "forged-no-nonce" },
    }));
    harness.window.dispatchEvent(new CustomEventStub("ld-notion-search-bookmarks", {
        detail: { requestId: "forged-bad-nonce", query: "test", nonce: "00000000000000000000000000000000" },
    }));
    harness.window.dispatchEvent(new CustomEventStub("ld-notion-organize-bookmarks", {
        detail: { requestId: "forged-org-nonce", operations: [], nonce: "bad" },
    }));

    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.strictEqual(responseCount, 0, "缺失或错误 nonce 的伪造书签事件不得获得响应");
    assert.strictEqual(harness.chrome.callCounts.sendMessage, 0, "缺失或错误 nonce 不得穿透到 background");
}

async function main() {
    await verifyNoRootStillServes();
    await verifyActiveRootBookmarkFlow();
    await verifyMissingRequestIdIsIgnored();
    await verifyNonceGuardRejectsForgedEvents();
    await verifyOrganizeWhitelistAndUntrustedOrigin();
    console.log("✅ Bridge extension runtime smoke passed");
}

main().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exit(1);
});

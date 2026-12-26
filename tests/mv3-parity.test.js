"use strict";

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import vm from "vm";

const {
    buildBackgroundScript,
    buildGmShim,
    buildManifest,
    buildContentScript,
} = require("../scripts/build-extension");
const patcher = require("../scripts/extension/userscript-patcher");
const { SyncLock } = require("../src/sync-lock");
const { Utils } = require("../src/utils");
const { CONFIG } = require("../src/config");
const { BookmarkBridge } = require("../src/bridge/BookmarkBridge");

function createBgRuntime({ fetchImpl, permissionsContains, permissionsRequest, executeScript, storageBacking = {} } = {}) {
    let onMessage = null;
    let onConnect = null;
    const chrome = {
        runtime: {
            id: "ext-m2-test",
            lastError: null,
            onMessage: { addListener: (fn) => { onMessage = fn; } },
            onConnect: { addListener: (fn) => { onConnect = fn; } },
        },
        storage: {
            local: {
                get: (keys, cb) => {
                    if (Array.isArray(keys)) {
                        const out = {};
                        for (const k of keys) {
                            if (Object.prototype.hasOwnProperty.call(storageBacking, k)) out[k] = storageBacking[k];
                        }
                        cb(out);
                    } else {
                        cb({ ...storageBacking });
                    }
                },
                set: (batch, cb) => {
                    Object.assign(storageBacking, batch);
                    if (cb) cb();
                },
            },
        },
        permissions: permissionsContains || permissionsRequest ? {
            contains: permissionsContains || (async () => false),
            request: permissionsRequest || (async () => false),
        } : undefined,
        scripting: executeScript ? { executeScript } : undefined,
        bookmarks: {
            getTree: async () => [],
        },
    };
    const sandbox = {
        chrome,
        console,
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        Promise,
        Set,
        Map,
        Object,
        Array,
        Error,
        Number,
        Math,
        JSON,
        Uint8Array,
        TextDecoder,
        TextEncoder,
        btoa: (s) => Buffer.from(s, "binary").toString("base64"),
        atob: (s) => Buffer.from(s, "base64").toString("binary"),
        fetch: fetchImpl || (async () => ({
            status: 200,
            statusText: "OK",
            type: "basic",
            url: "",
            headers: new Map([["content-type", "application/json"]]),
            text: async () => '{"ok":true}',
        })),
    };
    vm.createContext(sandbox);
    vm.runInContext(buildBackgroundScript(), sandbox);
    return {
        sandbox,
        chrome,
        storageBacking,
        sendMessage: (msg, sender = { id: "ext-m2-test", url: "https://linux.do/t/1" }) =>
            new Promise((resolve) => {
                const handled = onMessage(msg, sender, resolve);
                if (handled === false) resolve({ __unhandled: true });
            }),
        connect: (port) => onConnect && onConnect(port),
    };
}

function createContentShim({
    url = "https://linux.do/t/1",
    storageBacking = {},
    setImpl,
    getBytesInUseImpl,
    sendMessageImpl,
    connectImpl,
} = {}) {
    const parsed = new URL(url);
    const loc = {
        href: parsed.href,
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        origin: parsed.origin,
        pathname: parsed.pathname,
    };
    const windowListeners = new Map();
    const docListeners = new Map();
    const appendedMeta = [];
    let onChangedListener = null;
    const getCalls = [];

    const addListenerTo = (map, type, fn) => {
        const arr = map.get(type) || [];
        arr.push(fn);
        map.set(type, arr);
    };
    const dispatchTo = (map, type, event) => {
        for (const fn of (map.get(type) || []).slice()) fn(event);
    };

    const chrome = {
        runtime: {
            id: "ext-m2-test",
            lastError: null,
            onMessage: { addListener: () => {} },
            sendMessage: sendMessageImpl || ((_m, cb) => cb && cb({ success: true, status: 200, responseText: "{}" })),
            connect: connectImpl,
        },
        storage: {
            local: {
                get: (keys, cb) => {
                    getCalls.push(keys);
                    if (Array.isArray(keys)) {
                        const out = {};
                        for (const k of keys) {
                            if (Object.prototype.hasOwnProperty.call(storageBacking, k)) out[k] = storageBacking[k];
                        }
                        cb(out);
                    } else {
                        cb({ ...storageBacking });
                    }
                },
                set: setImpl || ((batch, cb) => {
                    Object.assign(storageBacking, batch);
                    if (cb) cb();
                }),
                remove: (key, cb) => {
                    delete storageBacking[key];
                    if (cb) cb();
                },
                getBytesInUse: getBytesInUseImpl,
            },
            onChanged: {
                addListener: (fn) => { onChangedListener = fn; },
            },
        },
    };

    const document = {
        visibilityState: "visible",
        head: { appendChild: (n) => { appendedMeta.push(n); return n; } },
        documentElement: { appendChild: (n) => { appendedMeta.push(n); return n; } },
        addEventListener: (t, fn) => addListenerTo(docListeners, t, fn),
        createElement: () => {
            const attrs = Object.create(null);
            return {
                name: "",
                content: "",
                dataset: {},
                setAttribute: (k, v) => { attrs[k] = String(v); },
                getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
            };
        },
        querySelector: (sel) => {
            if (sel === 'meta[name="ld-notion-ext"]' || sel === 'meta[name="ld-notion-ext"][content="ready"]') {
                return appendedMeta.find((m) => m.name === "ld-notion-ext") || null;
            }
            return null;
        },
    };

    const windowObj = {
        location: loc,
        crypto: globalThis.crypto,
        addEventListener: (t, fn) => addListenerTo(windowListeners, t, fn),
        dispatchEvent: (ev) => dispatchTo(windowListeners, ev.type, ev),
    };

    const sandbox = {
        chrome,
        window: windowObj,
        document,
        location: loc,
        crypto: globalThis.crypto,
        console,
        Date,
        Object,
        Array,
        Promise,
        Set,
        Map,
        Math,
        Number,
        JSON,
        Error,
        Uint8Array,
        Blob,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        queueMicrotask,
        btoa: (s) => Buffer.from(s, "binary").toString("base64"),
        atob: (s) => Buffer.from(s, "base64").toString("binary"),
        CustomEvent: class CustomEvent {
            constructor(type, init = {}) {
                this.type = type;
                this.detail = init.detail;
            }
        },
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(buildGmShim("3.18.0"), sandbox);

    return {
        sandbox,
        chrome,
        document,
        window: windowObj,
        getCalls,
        appendedMeta,
        fireOnChanged: (changes, area = "local") => onChangedListener && onChangedListener(changes, area),
        firePagehide: () => dispatchTo(windowListeners, "pagehide", {}),
        fireVisibilityHidden: () => {
            document.visibilityState = "hidden";
            dispatchTo(docListeners, "visibilitychange", {});
        },
    };
}

describe("M2: Chrome MV3 Codegen Parity & Dual-Form Resilience", () => {
    afterEach(() => {
        delete globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__;
        vi.restoreAllMocks();
    });

    describe("1. Manifest 注入收窄、可选权限与 *.zhimg.com", () => {
        it("manifest 收窄 content_scripts.matches 并声明 scripting + optional_host_permissions + *.zhimg.com", () => {
            const manifest = buildManifest({ version: "3.18.0" });
            expect(manifest.permissions).toContain("scripting");
            expect(manifest.permissions).toContain("activeTab");
            expect(manifest.optional_host_permissions).toEqual(["https://*/*"]);
            expect(manifest.host_permissions).toContain("https://*.zhimg.com/*");
            expect(manifest.content_scripts[0].matches).not.toContain("http://*/*");
            expect(manifest.content_scripts[0].matches).not.toContain("https://*/*");
            expect(manifest.content_scripts[0].matches).toContain("https://linux.do/*");
            expect(manifest.content_scripts[0].matches).toContain("https://www.zhihu.com/*");
        });

        it("background 允许 *.zhimg.com 与已授权自定义 HTTPS AI 代理（并强禁重定向）", async () => {
            const fetchCalls = [];
            const bg = createBgRuntime({
                fetchImpl: async (url, opts) => {
                    fetchCalls.push({ url, opts });
                    return {
                        status: 200,
                        statusText: "OK",
                        type: "basic",
                        url,
                        headers: new Map([["content-type", "application/json"]]),
                        text: async () => '{"ok":true}',
                    };
                },
                permissionsContains: async ({ origins }) => origins.includes("https://proxy.custom-ai.example/*"),
                permissionsRequest: async ({ origins }) => origins.includes("https://new-proxy.example/*"),
                executeScript: async () => [{ result: true }],
            });

            // *.zhimg.com 同步白名单直放
            const zhimgResp = await bg.sendMessage({
                type: "GM_xmlhttpRequest",
                payload: { method: "GET", url: "https://pic1.zhimg.com/v2-abc.png" },
            });
            expect(zhimgResp.success).toBe(true);

            // 已授权自定义 HTTPS AI 代理放行且强禁 redirect
            const proxyResp = await bg.sendMessage({
                type: "GM_xmlhttpRequest",
                payload: { method: "POST", url: "https://proxy.custom-ai.example/v1/chat/completions", data: "{}" },
            });
            expect(proxyResp.success).toBe(true);
            expect(fetchCalls[1].opts.redirect).toBe("error");

            // 未授权自定义域名仍被拒绝；内网与 HTTP 永不放行
            const deniedResp = await bg.sendMessage({
                type: "GM_xmlhttpRequest",
                payload: { method: "GET", url: "https://unapproved.example.org/api" },
            });
            expect(deniedResp.success).toBe(false);
            expect(deniedResp.error).toContain("Domain not allowed");

            const localDenied = await bg.sendMessage({
                type: "GM_xmlhttpRequest",
                payload: { method: "GET", url: "https://169.254.169.254/latest/meta-data" },
            });
            expect(localDenied.success).toBe(false);

            // 按需申请可选主机权限 + activeTab 按需注入通用网页
            const permReq = await bg.sendMessage({
                type: "LD_NOTION_REQUEST_HOST_PERMISSION",
                payload: { url: "https://new-proxy.example/v1" },
            });
            expect(permReq).toEqual({ success: true, granted: true, origin: "https://new-proxy.example/*" });

            const badPermReq = await bg.sendMessage({
                type: "LD_NOTION_REQUEST_HOST_PERMISSION",
                payload: { url: "http://new-proxy.example/v1" },
            });
            expect(badPermReq.success).toBe(false);

            const injectOk = await bg.sendMessage({
                type: "LD_NOTION_INJECT_GENERIC_TAB",
                payload: { tabId: 42 },
            });
            expect(injectOk.success).toBe(true);
        });
    });

    describe("2. 按站点分批初始化、写入失败重入、pagehide 强刷、80% 配额预警与 Listener 移除", () => {
        it("_gmInitStorage 绝不调用 get(null)，按站点精确加载最小键集", async () => {
            const oauthShim = createContentShim({ url: "https://smith-106.github.io/LD-Notion/oauth-callback" });
            await oauthShim.sandbox._gmInitStorage();
            expect(Array.isArray(oauthShim.getCalls[0])).toBe(true);
            expect(oauthShim.getCalls[0]).toContain(CONFIG.STORAGE_KEYS.NOTION_OAUTH_STATE);
            expect(oauthShim.getCalls[0]).not.toContain(CONFIG.STORAGE_KEYS.EXPORTED_TOPICS);
            expect(oauthShim.getCalls[0]).not.toContain(CONFIG.STORAGE_KEYS.CHAT_HISTORY);

            const zhihuShim = createContentShim({ url: "https://www.zhihu.com/question/123" });
            await zhihuShim.sandbox._gmInitStorage();
            expect(Array.isArray(zhihuShim.getCalls[0])).toBe(true);
            expect(zhihuShim.getCalls[0]).toContain("ldb_dedup_v2_zhihu");
            expect(zhihuShim.getCalls[0]).not.toContain(CONFIG.STORAGE_KEYS.EXPORTED_TOPICS);
            expect(zhihuShim.getCalls[0]).not.toContain(CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED);

            const linuxdoShim = createContentShim({ url: "https://linux.do/u/test/activity/bookmarks" });
            await linuxdoShim.sandbox._gmInitStorage();
            expect(Array.isArray(linuxdoShim.getCalls[0])).toBe(true);
            expect(linuxdoShim.getCalls[0]).toContain(CONFIG.STORAGE_KEYS.EXPORTED_TOPICS);
            expect(linuxdoShim.getCalls[0]).not.toContain(CONFIG.STORAGE_KEYS.BACKUP_ROLLBACK_SNAPSHOT);
        });

        it("写入失败重入队列并在重试后成功；pagehide 立即冲刷；配额 >=80% 发出预警", async () => {
            let attempt = 0;
            const persisted = {};
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
            const shim = createContentShim({
                storageBacking: persisted,
                setImpl: (batch, cb) => {
                    attempt += 1;
                    if (attempt === 1) {
                        shim.chrome.runtime.lastError = { message: "QUOTA_TEMP_FAIL" };
                        cb();
                        shim.chrome.runtime.lastError = null;
                        return;
                    }
                    Object.assign(persisted, batch);
                    cb();
                },
                getBytesInUseImpl: (_keys, cb) => cb(8.5 * 1024 * 1024),
            });

            await shim.sandbox._gmInitStorage();
            shim.sandbox.GM_setValue("ldb_retry_key", "v1");
            await new Promise((r) => setTimeout(r, 350));
            expect(attempt).toBeGreaterThanOrEqual(2);
            expect(persisted.ldb_retry_key).toBe("v1");
            expect(shim.sandbox.__LD_NOTION_STORAGE_QUOTA_WARNING__?.ratio).toBeGreaterThanOrEqual(0.8);
            expect(warnSpy).toHaveBeenCalled();

            // pagehide 同步立即冲刷未落盘批次
            shim.sandbox.GM_setValue("ldb_pagehide_key", "flushed");
            expect(persisted.ldb_pagehide_key).toBeUndefined();
            shim.firePagehide();
            expect(persisted.ldb_pagehide_key).toBe("flushed");

            // visibilitychange hidden 同样立即冲刷
            shim.sandbox.GM_setValue("ldb_hidden_key", "flushed2");
            shim.fireVisibilityHidden();
            expect(persisted.ldb_hidden_key).toBe("flushed2");
        });

        it("GM_removeValueChangeListener 精确解绑监听且不影响同键其他监听", async () => {
            const shim = createContentShim();
            await shim.sandbox._gmInitStorage();
            const hitsA = [];
            const hitsB = [];
            const idA = shim.sandbox.GM_addValueChangeListener("ldb_k", (_k, _o, n) => hitsA.push(n));
            const idB = shim.sandbox.GM_addValueChangeListener("ldb_k", (_k, _o, n) => hitsB.push(n));
            expect(idA).toBeGreaterThan(0);
            expect(idB).toBeGreaterThan(idA);

            shim.fireOnChanged({ ldb_k: { oldValue: null, newValue: "1" } });
            expect(hitsA).toEqual(["1"]);
            expect(hitsB).toEqual(["1"]);

            expect(shim.sandbox.GM_removeValueChangeListener(idA)).toBe(true);
            expect(shim.sandbox.GM_removeValueChangeListener(idA)).toBe(false);
            shim.fireOnChanged({ ldb_k: { oldValue: "1", newValue: "2" } });
            expect(hitsA).toEqual(["1"]);
            expect(hitsB).toEqual(["1", "2"]);
        });
    });

    describe("3. MV3 SW 保活心跳、requestId 级 abort() 与 CustomEvent Nonce", () => {
        it("GM_xmlhttpRequest 建立保活连接、返回 abort() 句柄并在 background 真实中止 fetch", async () => {
            let capturedSignal = null;
            const bg = createBgRuntime({
                fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
                    capturedSignal = opts.signal;
                    opts.signal.addEventListener("abort", () => {
                        const err = new Error("Aborted");
                        err.name = "AbortError";
                        reject(err);
                    });
                }),
            });

            let portConnected = 0;
            let portDisconnected = 0;
            const portListeners = { msg: [], disc: [] };
            const shim = createContentShim({
                connectImpl: ({ name }) => {
                    expect(name).toBe("ld-notion-keepalive");
                    portConnected += 1;
                    const port = {
                        name,
                        sender: { id: "ext-m2-test" },
                        postMessage: () => {},
                        disconnect: () => {
                            portDisconnected += 1;
                            portListeners.disc.forEach((f) => f());
                        },
                        onMessage: { addListener: (f) => portListeners.msg.push(f) },
                        onDisconnect: { addListener: (f) => portListeners.disc.push(f) },
                    };
                    bg.connect(port);
                    return port;
                },
                sendMessageImpl: (msg, cb) => {
                    bg.sendMessage(msg).then((resp) => cb && cb(resp));
                },
            });

            let abortedCalled = false;
            const handle = shim.sandbox.GM_xmlhttpRequest({
                method: "POST",
                url: "https://api.openai.com/v1/chat/completions",
                data: "{}",
                onabort: () => { abortedCalled = true; },
            });

            expect(handle && typeof handle.abort === "function").toBe(true);
            expect(portConnected).toBe(1);

            await new Promise((r) => setTimeout(r, 10));
            expect(capturedSignal?.aborted).toBe(false);

            handle.abort();
            await new Promise((r) => setTimeout(r, 15));
            expect(abortedCalled).toBe(true);
            expect(capturedSignal?.aborted).toBe(true);
            expect(portDisconnected).toBe(1);
        });

        it("BookmarkBridge 读取 meta[data-nonce] 并随 CustomEvent 发送，缺/错 nonce 均被桥接拒收", () => {
            const origDoc = globalThis.document;
            const origWin = globalThis.window;
            const origCE = globalThis.CustomEvent;
            try {
                const dispatched = [];
                const marker = {
                    name: "ld-notion-ext",
                    content: "ready",
                    getAttribute: (k) => (k === "data-nonce" ? "abcdef0123456789abcdef0123456789" : null),
                };
                globalThis.document = {
                    querySelector: (sel) => (sel.includes('meta[name="ld-notion-ext"]') ? marker : null),
                };
                globalThis.CustomEvent = class {
                    constructor(type, init) { this.type = type; this.detail = init.detail; }
                };
                globalThis.window = {
                    dispatchEvent: (ev) => { dispatched.push(ev); return true; },
                };

                const pending = BookmarkBridge._request("ld-notion-request-bookmarks", {}, { timeoutMs: 50 });
                expect(dispatched).toHaveLength(1);
                expect(dispatched[0].detail.nonce).toBe("abcdef0123456789abcdef0123456789");
                // 清理定时器避免挂起
                const reqId = dispatched[0].detail.requestId;
                clearTimeout(BookmarkBridge._pendingRequests[reqId].timeout);
                BookmarkBridge._pendingRequests[reqId].resolve([]);
                delete BookmarkBridge._pendingRequests[reqId];
                return expect(pending).resolves.toEqual([]);
            } finally {
                globalThis.document = origDoc;
                globalThis.window = origWin;
                globalThis.CustomEvent = origCE;
            }
        });
    });

    describe("4. MV3 跨 Tab 原子租约与 SyncLock 全路径变异覆盖", () => {
        const savedGet = global.GM_getValue;
        const savedSet = global.GM_setValue;

        beforeEach(() => {
            SyncLock._localLeases = new Map();
            SyncLock.isExporting = false;
            delete globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__;
        });

        afterEach(() => {
            global.GM_getValue = savedGet;
            global.GM_setValue = savedSet;
            SyncLock._localLeases = new Map();
            SyncLock.isExporting = false;
            delete globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__;
        });

        it("两个并发 Tab 通过共享 MV3 SW 仲裁器竞争同一租约：仅一个成功，续约/抢占/释放强一致", async () => {
            const sharedStorage = {};
            const bg = createBgRuntime({ storageBacking: sharedStorage });

            const tabArbitrator = {
                request: async (op, key, owner, ttlMs) => {
                    const resp = await bg.sendMessage({
                        type: "LD_NOTION_LEASE_OP",
                        payload: { op, key, owner, ttlMs },
                    });
                    if (!resp.success) throw new Error(resp.error);
                    return resp.data;
                },
            };
            globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__ = tabArbitrator;

            const [leaseA, leaseB] = await Promise.all([
                SyncLock.acquireLease("ldb_auto_sync_lease:linuxdo", 60000),
                SyncLock.acquireLease("ldb_auto_sync_lease:linuxdo", 60000),
            ]);
            const winners = [leaseA, leaseB].filter(Boolean);
            expect(winners).toHaveLength(1);
            const winner = winners[0];
            expect(winner._mv3Arbitrated).toBe(true);
            expect(winner._mv3Lost).toBe(false);

            // 同步与异步续约成功
            expect(SyncLock.renewLease("ldb_auto_sync_lease:linuxdo", winner, 90000)).toBe(winner);
            const asyncRenewed = await SyncLock.renewLeaseAsync("ldb_auto_sync_lease:linuxdo", winner, 120000);
            expect(asyncRenewed).toBe(winner);

            // 模拟后台存储被另一 Tab 抢占 → 同步/异步续约均检出失锁
            sharedStorage["ldb_auto_sync_lease:linuxdo"] = JSON.stringify({
                owner: "other-tab",
                expiresAt: Date.now() + 60000,
            });
            expect(await SyncLock.renewLeaseAsync("ldb_auto_sync_lease:linuxdo", winner, 60000)).toBe(false);
            expect(winner._mv3Lost).toBe(true);
            expect(SyncLock.renewLease("ldb_auto_sync_lease:linuxdo", winner, 60000)).toBe(false);

            // 非持有者释放不破坏当前持有者
            SyncLock.releaseLease("ldb_auto_sync_lease:linuxdo", winner);
            await new Promise((r) => setTimeout(r, 15));
            expect(JSON.parse(sharedStorage["ldb_auto_sync_lease:linuxdo"]).owner).toBe("other-tab");

            // 真实持有者释放后，新 Tab 可立即获得租约
            SyncLock.releaseLease("ldb_auto_sync_lease:linuxdo", { owner: "other-tab", _mv3Arbitrated: true });
            await new Promise((r) => setTimeout(r, 15));
            const leaseC = await SyncLock.acquireLease("ldb_auto_sync_lease:linuxdo", 60000);
            expect(leaseC).not.toBeNull();
            expect(leaseC.owner).not.toBe("other-tab");
        });

        it("SyncLock MV3 仲裁器异常/缺失、异步续约失败与回落分支", async () => {
            // 仲裁器抛错 → acquireLease fail-closed 返回 null
            globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__ = {
                request: async () => { throw new Error("sw-dead"); },
            };
            expect(await SyncLock.acquireLease("ldb_test", 1000)).toBeNull();

            // 仲裁器返回 acquired: false → 返回 null
            globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__ = {
                request: async () => ({ acquired: false, lease: null }),
            };
            expect(await SyncLock.acquireLease("ldb_test", 1000)).toBeNull();

            // renewLeaseAsync 异常与空租约与缺仲裁器
            expect(await SyncLock.renewLeaseAsync("ldb_test", null)).toBe(false);
            const mv3Lease = { owner: "o1", expiresAt: Date.now() + 1000, _mv3Arbitrated: true, _mv3Lost: false };
            globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__ = {
                request: async () => { throw new Error("renew-boom"); },
            };
            expect(await SyncLock.renewLeaseAsync("ldb_test", mv3Lease)).toBe(false);
            expect(mv3Lease._mv3Lost).toBe(true);

            // 同步 renewLease 捕获异步拒绝并置 _mv3Lost=true
            const mv3Lease2 = { owner: "o2", expiresAt: Date.now() + 1000, _mv3Arbitrated: true, _mv3Lost: false };
            expect(SyncLock.renewLease("ldb_test", mv3Lease2, 5000)).toBe(mv3Lease2);
            await new Promise((r) => setTimeout(r, 10));
            expect(mv3Lease2._mv3Lost).toBe(true);

            // 同步 renewLease 收到 { renewed: false } 置 _mv3Lost=true
            const mv3Lease3 = { owner: "o3", expiresAt: Date.now() + 1000, _mv3Arbitrated: true, _mv3Lost: false };
            globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__ = {
                request: async () => ({ renewed: false }),
            };
            SyncLock.renewLease("ldb_test", mv3Lease3, 5000);
            await new Promise((r) => setTimeout(r, 10));
            expect(mv3Lease3._mv3Lost).toBe(true);

            // 仲裁器消失 → renewLease / renewLeaseAsync 返回 false，releaseLease 不抛错
            delete globalThis.__LD_NOTION_MV3_LEASE_ARBITRATOR__;
            const mv3Lease4 = { owner: "o4", expiresAt: Date.now() + 1000, _mv3Arbitrated: true, _mv3Lost: false };
            expect(SyncLock.renewLease("ldb_test", mv3Lease4, 5000)).toBe(false);
            expect(await SyncLock.renewLeaseAsync("ldb_test", mv3Lease4, 5000)).toBe(false);
            expect(() => SyncLock.releaseLease("ldb_test", mv3Lease4)).not.toThrow();
        });

        it("SyncLock GM Userscript 路径：正常获取、他方占锁、一轮/二轮竞争失败、TTL 过期刷新、续约前后校验与释放", async () => {
            vi.spyOn(Utils, "sleep").mockResolvedValue(undefined);
            const store = {};
            global.GM_getValue = (k, def) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : def);
            global.GM_setValue = (k, v) => { store[k] = v; };

            // 1. 已被未过期他方持有 → 立即返回 null
            store["ldb_k"] = JSON.stringify({ owner: "holder", expiresAt: Date.now() + 60000 });
            expect(await SyncLock.acquireLease("ldb_k", 10000)).toBeNull();

            // 2. 已过期旧锁可被正常获取，renewLease / renewLeaseAsync 正常续约，releaseLease 精确清空
            store["ldb_k"] = JSON.stringify({ owner: "stale", expiresAt: Date.now() - 1000 });
            const lease = await SyncLock.acquireLease("ldb_k", 10000);
            expect(lease).not.toBeNull();
            expect(JSON.parse(store["ldb_k"]).owner).toBe(lease.owner);

            const renewed = SyncLock.renewLease("ldb_k", lease, 20000);
            expect(renewed).toBe(lease);
            expect(await SyncLock.renewLeaseAsync("ldb_k", lease, 30000)).toBe(lease);

            // releaseLease(null) 不动存储；非持有者不动存储；持有者清空为 "{}"
            SyncLock.releaseLease("ldb_k", null);
            expect(JSON.parse(store["ldb_k"]).owner).toBe(lease.owner);
            SyncLock.releaseLease("ldb_k", { owner: "wrong" });
            expect(JSON.parse(store["ldb_k"]).owner).toBe(lease.owner);
            SyncLock.releaseLease("ldb_k", lease);
            expect(store["ldb_k"]).toBe("{}");

            // 3. 一轮复读被覆盖 → 返回 null
            let readCount = 0;
            global.GM_getValue = (k, def) => {
                readCount += 1;
                if (readCount === 2) return JSON.stringify({ owner: "racer-1", expiresAt: Date.now() + 10000 });
                return store[k] ?? def;
            };
            expect(await SyncLock.acquireLease("ldb_k", 10000)).toBeNull();

            // 4. 二轮确认被覆盖 → 返回 null
            readCount = 0;
            store["ldb_k"] = "{}";
            global.GM_getValue = (k, def) => {
                readCount += 1;
                if (readCount === 3) return JSON.stringify({ owner: "racer-2", expiresAt: Date.now() + 10000 });
                return store[k] ?? def;
            };
            expect(await SyncLock.acquireLease("ldb_k", 10000)).toBeNull();

            // 5. 获取期间 TTL 过期 → 刷新有效期并复读确认（成功与被抢占两支）
            store["ldb_k"] = "{}";
            global.GM_getValue = (k, def) => store[k] ?? def;
            const refreshedOk = await SyncLock.acquireLease("ldb_k", 0);
            expect(refreshedOk).not.toBeNull();

            readCount = 0;
            store["ldb_k"] = "{}";
            global.GM_getValue = (k, def) => {
                readCount += 1;
                if (readCount === 4) return JSON.stringify({ owner: "racer-refresh", expiresAt: Date.now() + 10000 });
                return store[k] ?? def;
            };
            expect(await SyncLock.acquireLease("ldb_k", 0)).toBeNull();

            // 6. renewLease 写前发现已被抢占 → 返回 false 且不覆盖存储
            store["ldb_k"] = JSON.stringify({ owner: "thief", expiresAt: Date.now() + 60000 });
            global.GM_getValue = (k, def) => store[k] ?? def;
            expect(SyncLock.renewLease("ldb_k", { owner: "victim", expiresAt: Date.now() + 1000 }, 60000)).toBe(false);
            expect(JSON.parse(store["ldb_k"]).owner).toBe("thief");

            // 7. renewLease 写后复读发现被覆盖 → 返回 false
            let renewRead = 0;
            store["ldb_k"] = JSON.stringify({ owner: "me", expiresAt: Date.now() + 60000 });
            global.GM_getValue = () => {
                renewRead += 1;
                if (renewRead === 1) return JSON.stringify({ owner: "me", expiresAt: Date.now() + 60000 });
                return JSON.stringify({ owner: "overwriter", expiresAt: Date.now() + 60000 });
            };
            expect(SyncLock.renewLease("ldb_k", { owner: "me", expiresAt: Date.now() + 1000 }, 60000)).toBe(false);

            // 8. 无 GM_setValue 时 renewLease 直接返回 lease，releaseLease 走本地槽位释放，null 返回 null
            expect(SyncLock.renewLease("ldb_k", null)).toBeNull();
            delete global.GM_setValue;
            const localLease = { owner: "l1", expiresAt: Date.now() + 1000 };
            expect(SyncLock.renewLease("ldb_k", localLease)).toBe(localLease);
            SyncLock._localLeases.set("ldb_k", localLease);
            SyncLock.isExporting = true;
            SyncLock.releaseLease("ldb_k", localLease);
            expect(SyncLock._localLeases.has("ldb_k")).toBe(false);
            expect(SyncLock.isExporting).toBe(false);
        });
    });

    describe("5. userscript-patcher 词法边界补丁与 --minify 全覆盖", () => {
        it("兼容 --minify 单行、无括号单参箭头、简洁表达式箭头、async 箭头及字符串/注释内嵌套括号", () => {
            const minifiedBridge = [
                patcher.BUILD_ANCHORS.bookmarkBridgeStart,
                `var BookmarkBridge2={_requestId:0,_pendingRequests:{},isExtensionAvailable:()=>!!document.querySelector('meta[name="ld-notion-ext"][content="ready"]'),_request:(eventName,detail={},options={})=>new Promise((resolve,reject)=>{const s="},)( /* not comment */ \\"escaped\\"";/* block } */return resolve([1,2,{a:3}])}),getBookmarkTree:()=>BookmarkBridge2._request("ld-notion-request-bookmarks"),getBookmarks:folderId=>BookmarkBridge2._request("ld-notion-request-bookmarks",{folderId}),searchBookmarks:async query=>BookmarkBridge2._request("ld-notion-search-bookmarks",{query}),organizeBookmarks:(operations,options={})=>BookmarkBridge2._request("ld-notion-organize-bookmarks",{operations},options),init:()=>{window.addEventListener("ld-notion-bookmarks-data",()=>{})}}`,
                patcher.BUILD_ANCHORS.bookmarkBridgeEnd,
            ].join("\n");

            const { code, patchedMethods } = patcher.patchBookmarkBridgeForExtension(minifiedBridge);
            expect(patchedMethods).toEqual([
                "isExtensionAvailable",
                "_request",
                "getBookmarkTree",
                "getBookmarks",
                "searchBookmarks",
                "organizeBookmarks",
                "init",
            ]);
            expect(code).toContain('typeof chrome !== "undefined"');
            expect(code).toContain('typeof chrome.runtime.sendMessage === "function"');
            expect(code).toContain('return _extBookmarkRpc("getTree");');
            expect(() => patcher.validatePatchedBuildAssumptions({ patchedBody: code })).not.toThrow();
            expect(code).toContain('return _extBookmarkRpc("getChildren", { folderId });');
            expect(code).toContain('return _extBookmarkRpc("search", { query: query || "" });');
            expect(code).toContain('return _extBookmarkRpc("organize", { operations }, options);');
            expect(code).toContain("init: () => {}");
            expect(code).not.toContain("init: () => {},}");
            // 验证补丁后结果语法 100% 合法
            expect(() => new Function(code)).not.toThrow();
        });

        it("精准覆盖 userscript-patcher 辅助函数边界与错误分支（杀灭变异）", () => {
            expect(patcher.extractUserscriptVersion("// @version 3.18.0\n")).toBe("3.18.0");
            expect(patcher.extractUserscriptVersion("// no version")).toBe("0.0.0");
            expect(patcher.escapeRegExp("a.b+c?")).toBe("a\\.b\\+c\\?");
            expect(patcher.indentBlock("a\nb", "  ")).toBe("  a\n  b");

            // extractUserscriptIifeBody: 锚点模式、回落模式、异常模式
            expect(() => patcher.extractUserscriptIifeBody("")).toThrow(/源码为空/);
            expect(() => patcher.extractUserscriptIifeBody("plain text")).toThrow(/IIFE 边界/);
            const fallbackBody = patcher.extractUserscriptIifeBody("(function () { const x = 1; })();");
            expect(fallbackBody.trim()).toBe("const x = 1;");
            const anchoredSrc = `${patcher.BUILD_ANCHORS.userscriptBodyStart}\nconst y = 2;\n${patcher.BUILD_ANCHORS.userscriptBodyEnd}`;
            expect(patcher.extractUserscriptIifeBody(anchoredSrc).trim()).toBe("const y = 2;");

            // findAnchoredRegion 缺结束锚点抛错
            expect(() => patcher.findAnchoredRegion(
                patcher.BUILD_ANCHORS.userscriptBodyStart + "\nno end",
                patcher.BUILD_ANCHORS.userscriptBodyStart,
                patcher.BUILD_ANCHORS.userscriptBodyEnd,
                "测试"
            )).toThrow(/结束锚点/);

            // findMatchingBrace 跳过行注释、块注释、单/双/模板字符串与转义字符，缺失闭合时抛错
            const braceSample = `{ // }\n /* } */ const a = "}\\"}"; const b = \`}\`; const c = '}'; return { k: 1 }; }`;
            expect(patcher.findMatchingBrace(braceSample, 0)).toBe(braceSample.length - 1);
            expect(() => patcher.findMatchingBrace("{ const a = 1;", 0)).toThrow(/大括号/);

            // replaceArrowMethodBlock: 忽略点访问/同名子串/嵌套属性/括号内三元表达式，支持行首无外层对象片段，找不到抛错
            const nestedObj = `const obj = {\n  fake_foo: () => 1,\n  dotTernary: () => cond ? x.foo : () => 77,\n  ternary: () => (cond ? foo : () => 88),\n  outer: () => ({ foo: () => 2 }),\n  foo: () => {\n    return 3;\n  },\n  bar: () => 4\n};`;
            const replacedFoo = patcher.replaceArrowMethodBlock(nestedObj, "foo", "foo: () => 99,");
            expect(replacedFoo).toContain("fake_foo: () => 1,");
            expect(replacedFoo).toContain("dotTernary: () => cond ? x.foo : () => 77,");
            expect(replacedFoo).toContain("ternary: () => (cond ? foo : () => 88),");
            expect(replacedFoo).toContain("outer: () => ({ foo: () => 2 }),");
            expect(replacedFoo).toContain("  foo: () => 99,");
            const replacedBar = patcher.replaceArrowMethodBlock(nestedObj, "bar", "bar: () => 100,");
            expect(replacedBar).toContain("  bar: () => 100\n};");
            // 覆盖 skipWhitespaceAndComments 的行注释与块注释分支
            const commentedObj = "const obj = {\n  foo /* c1 */ : // c2\n  () /* c3 */ => /* c4 */ { return 1; },\n};";
            expect(patcher.replaceArrowMethodBlock(commentedObj, "foo", "foo: () => 7,")).toContain("  foo: () => 7,");
            expect(patcher.replaceArrowMethodBlock("foo: () => 1,", "foo", "foo: () => 2,")).toBe("foo: () => 2,");
            expect(() => patcher.replaceArrowMethodBlock("const obj = { a: 1 };", "missing", "missing: () => {},")).toThrow(/未找到 BookmarkBridge\.missing/);

            // locateBookmarkBridgeObject: 锚点内缺定义 / 无锚点正常定位 / 无锚点缺失
            expect(() => patcher.locateBookmarkBridgeObject(
                `${patcher.BUILD_ANCHORS.bookmarkBridgeStart}\nconst other = {};\n${patcher.BUILD_ANCHORS.bookmarkBridgeEnd}`
            )).toThrow(/锚点内未找到对象定义/);
            const unanchored = patcher.locateBookmarkBridgeObject("var BookmarkBridge = { a: 1 };");
            expect(unanchored.objectStart).toBe(0);
            expect(unanchored.semicolonIndex).toBe("var BookmarkBridge = { a: 1 };".length - 1);
            expect(() => patcher.locateBookmarkBridgeObject("var Other = {};")).toThrow(/未找到 BookmarkBridge 对象/);

            // validatePatchedBuildAssumptions 正向全量与错误分支
            const fullBg = buildBackgroundScript();
            const fullContent = buildContentScript({ gmShim: buildGmShim("3.18.0"), patchedBody: "// body" });
            expect(() => patcher.validatePatchedBuildAssumptions({
                contentScript: fullContent,
                backgroundScript: fullBg,
                manifest: buildManifest({ version: "3.18.0" }),
            })).not.toThrow();
            expect(() => patcher.validatePatchedBuildAssumptions({ manifest: null })).not.toThrow();
            expect(() => patcher.assertDoesNotContain("abc", "b", "禁止片段")).toThrow(/不应包含 禁止片段/);
            expect(() => patcher.validatePatchedBuildAssumptions({
                backgroundScript: 'LD_NOTION_BOOKMARKS message.type !== "GM_xmlhttpRequest" return false;',
            })).toThrow(/异步 sendResponse/);
            expect(() => patcher.validatePatchedBuildAssumptions({
                manifest: { content_scripts: [{ js: ["other.js"] }], background: { service_worker: "background.js" }, action: { default_popup: "popup.html" } },
            })).toThrow(/content\.js/);
            expect(() => patcher.validatePatchedBuildAssumptions({
                manifest: { content_scripts: [], background: { service_worker: "background.js" }, action: { default_popup: "popup.html" } },
            })).toThrow(/content\.js/);
            expect(() => patcher.validatePatchedBuildAssumptions({
                manifest: { content_scripts: [{ js: ["content.js"] }], background: {}, action: { default_popup: "popup.html" } },
            })).toThrow(/background\.js/);
            expect(() => patcher.validatePatchedBuildAssumptions({
                manifest: { content_scripts: [{ js: ["content.js"] }], background: { service_worker: "background.js" }, action: {} },
            })).toThrow(/popup\.html/);
            expect(buildContentScript({ gmShim: "// shim", patchedBody: "// body" })).toContain("__LD_NOTION_INITIAL_HREF__");
        });
    });
});

"use strict";

import { describe, it, expect, vi } from "vitest";
import vm from "vm";

const {
    buildBackgroundScript,
    buildGmShim,
    buildManifest,
    extractUserscriptVersion,
} = require("../scripts/build-extension");

describe("IMP-M21: build-extension dead-code cleanup & VM behavior coverage", () => {
    it("removes dead _gmStorageReady and replaces stale 3.2.0 fallback with 0.0.0", () => {
        expect(extractUserscriptVersion("// no version header")).toBe("0.0.0");
        expect(extractUserscriptVersion("// @version 3.17.0")).toBe("3.17.0");
        expect(buildManifest().version).toBe("0.0.0");
        expect(buildManifest({ version: "3.17.0" }).version).toBe("3.17.0");
        expect(buildGmShim("3.17.0")).not.toContain("_gmStorageReady");
    });

    it("buildGmShim handles GM storage CRUD and distinguishes local-echo vs remote onChanged", async () => {
        const storageData = { seed: "initial" };
        let onChangedListener = null;
        const setCalls = [];
        const removeCalls = [];

        const sandbox = {
            console,
            Date,
            Object,
            Array,
            Promise,
            Set,
            Map,
            Math,
            JSON,
            Error,
            Uint8Array,
            btoa: (s) => Buffer.from(s, "binary").toString("base64"),
            atob: (s) => Buffer.from(s, "base64").toString("binary"),
            setTimeout,
            clearTimeout,
            queueMicrotask,
            window: {
                addEventListener: () => {},
                dispatchEvent: () => {},
            },
            CustomEvent: class CustomEvent {
                constructor(type, init) {
                    this.type = type;
                    this.detail = init?.detail;
                }
            },
            chrome: {
                runtime: {
                    lastError: null,
                    sendMessage: () => {},
                    onMessage: { addListener: () => {} },
                },
                storage: {
                    local: {
                        get: (_keys, cb) => cb({ ...storageData }),
                        set: (batch, cb) => {
                            setCalls.push(batch);
                            Object.assign(storageData, batch);
                            if (cb) cb();
                        },
                        remove: (key, cb) => {
                            removeCalls.push(key);
                            delete storageData[key];
                            if (cb) cb();
                        },
                    },
                    onChanged: {
                        addListener: (fn) => { onChangedListener = fn; },
                    },
                },
            },
        };
        vm.createContext(sandbox);
        vm.runInContext(buildGmShim("3.17.0"), sandbox);

        await sandbox._gmInitStorage();
        expect(sandbox.GM_getValue("seed")).toBe("initial");
        expect(sandbox.GM_getValue("missing", "fallback")).toBe("fallback");

        const events = [];
        sandbox.GM_addValueChangeListener("theme", (key, oldVal, newVal, remote) => {
            events.push({ key, oldVal, newVal, remote });
        });

        // 本地写入 → microtask flush 记录本地回声 → onChanged 到达时 remote 必须为 false
        sandbox.GM_setValue("theme", "dark");
        expect(sandbox.GM_getValue("theme")).toBe("dark");
        await new Promise((r) => setTimeout(r, 10));
        expect(setCalls).toEqual([{ theme: "dark" }]);

        onChangedListener({ theme: { oldValue: undefined, newValue: "dark" } }, "local");
        expect(events).toHaveLength(1);
        expect(events[0]).toEqual({ key: "theme", oldVal: undefined, newVal: "dark", remote: false });

        // 远端 tab 写入 → 无本地回声 → remote 为 true 且同步回写内存快照
        onChangedListener({ theme: { oldValue: "dark", newValue: "light" } }, "local");
        expect(events).toHaveLength(2);
        expect(events[1]).toEqual({ key: "theme", oldVal: "dark", newVal: "light", remote: true });
        expect(sandbox.GM_getValue("theme")).toBe("light");

        // 删除后回退默认值并记录 remove
        sandbox.GM_deleteValue("theme");
        expect(sandbox.GM_getValue("theme", "default")).toBe("default");
        expect(removeCalls).toEqual(["theme"]);
    });

    it("background.js maps AbortError to timedOut:true and GM_xmlhttpRequest triggers ontimeout", async () => {
        let bgOnMessage = null;
        const bgSandbox = {
            console,
            URL,
            AbortController,
            setTimeout,
            clearTimeout,
            Promise,
            Object,
            Array,
            Error,
            Uint8Array,
            btoa: (s) => Buffer.from(s, "binary").toString("base64"),
            atob: (s) => Buffer.from(s, "base64").toString("binary"),
            fetch: async () => {
                const err = new Error("The operation was aborted.");
                err.name = "AbortError";
                throw err;
            },
            chrome: {
                runtime: {
                    onMessage: { addListener: (fn) => { bgOnMessage = fn; } },
                },
                bookmarks: {},
            },
        };
        vm.createContext(bgSandbox);
        vm.runInContext(buildBackgroundScript(), bgSandbox);
        expect(typeof bgOnMessage).toBe("function");

        const gmSandbox = {
            console,
            Date,
            Object,
            Array,
            Promise,
            JSON,
            Error,
            Uint8Array,
            btoa: (s) => Buffer.from(s, "binary").toString("base64"),
            atob: (s) => Buffer.from(s, "base64").toString("binary"),
            setTimeout,
            clearTimeout,
            queueMicrotask,
            window: { addEventListener: () => {}, dispatchEvent: () => {} },
            CustomEvent: class CustomEvent { constructor(t, i) { this.type = t; this.detail = i?.detail; } },
            chrome: {
                runtime: {
                    lastError: null,
                    onMessage: { addListener: () => {} },
                    sendMessage: (msg, cb) => {
                        bgOnMessage(msg, {}, (resp) => cb(resp));
                    },
                },
                storage: {
                    local: { get: (_k, cb) => cb({}), set: () => {}, remove: () => {} },
                    onChanged: { addListener: () => {} },
                },
            },
        };
        vm.createContext(gmSandbox);
        vm.runInContext(buildGmShim("3.17.0"), gmSandbox);

        const timedOut = await new Promise((resolve, reject) => {
            gmSandbox.GM_xmlhttpRequest({
                method: "GET",
                url: "https://api.notion.com/v1/users/me",
                timeout: 500,
                ontimeout: () => resolve(true),
                onerror: (err) => reject(new Error(`unexpected onerror: ${JSON.stringify(err)}`)),
                onload: () => reject(new Error("unexpected onload")),
            });
        });
        expect(timedOut).toBe(true);
    });

    it("popupMessageBridge invokes isolated-world memory callback without emitting shared window CustomEvent", () => {
        let onMessageListener = null;
        const dispatched = [];
        const handled = [];
        const sandbox = {
            console,
            Date,
            Object,
            Array,
            Promise,
            JSON,
            Error,
            Uint8Array,
            btoa: (s) => Buffer.from(s, "binary").toString("base64"),
            atob: (s) => Buffer.from(s, "base64").toString("binary"),
            setTimeout,
            clearTimeout,
            queueMicrotask,
            window: {
                addEventListener: () => {},
                dispatchEvent: (ev) => { dispatched.push({ type: ev.type, detail: ev.detail }); },
            },
            CustomEvent: class CustomEvent {
                constructor(type, init) {
                    this.type = type;
                    this.detail = init?.detail;
                }
            },
            chrome: {
                runtime: {
                    id: "ext-self-id",
                    lastError: null,
                    sendMessage: () => {},
                    onMessage: { addListener: (fn) => { onMessageListener = fn; } },
                },
                storage: {
                    local: { get: (_k, cb) => cb({}), set: () => {}, remove: () => {} },
                    onChanged: { addListener: () => {} },
                },
            },
        };
        sandbox.globalThis = sandbox;
        sandbox.__LD_NOTION_HANDLE_POPUP_ACTION__ = (detail) => {
            handled.push({ detail, trusted: sandbox.__LD_NOTION_POPUP_TRUSTED__ });
        };
        vm.createContext(sandbox);
        vm.runInContext(buildGmShim("3.17.0"), sandbox);
        expect(typeof onMessageListener).toBe("function");

        // 非同源扩展 sender 必须被拒绝
        const sendRespBad = vi.fn();
        expect(onMessageListener({ type: "LD_NOTION_IMPORT_BOOKMARKS" }, { id: "other-ext" }, sendRespBad)).toBe(false);
        expect(sendRespBad).not.toHaveBeenCalled();

        const sendResp1 = vi.fn();
        onMessageListener({ type: "LD_NOTION_IMPORT_BOOKMARKS" }, { id: "ext-self-id" }, sendResp1);
        expect(sendResp1).toHaveBeenCalledWith({ ok: true });

        const sendResp2 = vi.fn();
        onMessageListener({ type: "LD_NOTION_SET_BOOKMARK_SOURCE", source: "linuxdo" }, { id: "ext-self-id" }, sendResp2);
        expect(sendResp2).toHaveBeenCalledWith({ ok: true });

        expect(dispatched).toEqual([]);
        expect(handled).toEqual([
            { detail: { action: "import-bookmarks" }, trusted: true },
            { detail: { action: "set-bookmark-source", source: "linuxdo" }, trusted: true },
        ]);
        expect(sandbox.__LD_NOTION_POPUP_TRUSTED__).toBe(false);
    });
});

describe("IMP-M22: dead v3.17 GitHub stubs, unused quick-intent pattern, duplicate divider & unused CSS cleanup", () => {
    it("removes zero-caller stubs and dead assets while keeping historical gh: compatibility intact", () => {
        const fs = require("fs");
        const { BookmarkList } = require("../src/ui/bookmark-list");
        const { QUICK_INTENT_PATTERNS } = require("../src/ai/quick-intent");

        expect(BookmarkList.isGitHubMode).toBeUndefined();
        expect(BookmarkList.isActiveGitHubSource).toBeUndefined();
        expect(BookmarkList.getBookmarkVisualTypeLabel({ source: "github", sourceType: "stars" })).toBe("Stars");
        expect(QUICK_INTENT_PATTERNS.blockKeyword).toBeUndefined();

        const aiSrc = fs.readFileSync("src/ai/index.js", "utf8");
        expect(aiSrc).not.toContain("hasBlockKeyword");

        const tplSrc = fs.readFileSync("src/ui/panel-template.js", "utf8");
        expect(tplSrc).not.toMatch(/ldb-divider"><\/div>\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<div class="ldb-divider"><\/div>/);

        const dsSrc = fs.readFileSync("src/ui/design-system.js", "utf8");
        for (const cls of [".ldb-text-success", ".ldb-text-danger", ".ldb-text-info", ".ldb-text-muted"]) {
            expect(dsSrc).not.toContain(cls);
        }
    });
});

describe("IMP-M23: src/extract/index.js removes spurious auth/security edges and unused imports", () => {
    it("exports ZhihuAPI/GenericExtractor/WorkspaceService/LinuxDoAPI without requiring auth or security", () => {
        const fs = require("fs");
        const extract = require("../src/extract");
        expect(extract.ZhihuAPI).toBeDefined();
        expect(extract.GenericExtractor).toBeDefined();
        expect(extract.WorkspaceService).toBeDefined();
        expect(extract.LinuxDoAPI).toBeDefined();

        const src = fs.readFileSync("src/extract/index.js", "utf8");
        expect(src).not.toContain('require("../auth")');
        expect(src).not.toContain('require("../security")');
        expect(src).not.toMatch(/\b(MSG|HTMLToMarkdown|InstallHelper|CredentialVault|NotionOAuth|TargetState|OperationGuard)\b/);
    });
});

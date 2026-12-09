"use strict";

import { describe, it, expect, vi } from "vitest";
import vm from "vm";
import fs from "fs";

const { buildGmShim, buildPopupScript } = require("../scripts/build-extension");

describe("IMP-L01: strict linux.do URL validation, null-prototype GM storage & trusted popup bridge", () => {
    it("popup.js rejects spoofed linux.do substrings and accepts only https linux.do / *.linux.do", async () => {
        const popupCode = buildPopupScript();
        expect(popupCode).not.toContain('.includes("linux.do")');

        const runClick = async (btnId, activeUrl) => {
            const listeners = {};
            const sentMessages = [];
            const createdTabs = [];
            const makeEl = (id) => ({
                id,
                textContent: "",
                classList: { add: () => {} },
                addEventListener: (ev, fn) => { listeners[`${id}:${ev}`] = fn; },
            });
            const sandbox = {
                URL,
                console,
                setTimeout: (fn) => { fn(); return 0; },
                window: { close: vi.fn() },
                document: {
                    addEventListener: (ev, fn) => { listeners[`doc:${ev}`] = fn; },
                    getElementById: (id) => makeEl(id),
                },
                chrome: {
                    storage: { local: { get: async () => ({}) } },
                    bookmarks: { getTree: async () => [] },
                    tabs: {
                        query: (_q, cb) => cb([{ id: 7, url: activeUrl }]),
                        sendMessage: (tabId, msg, cb) => { sentMessages.push({ tabId, msg }); if (cb) cb(); },
                        create: (opts, cb) => { createdTabs.push(opts); if (cb) cb({ id: 99 }); },
                    },
                },
            };
            vm.createContext(sandbox);
            vm.runInContext(popupCode, sandbox);
            await listeners["doc:DOMContentLoaded"]();
            listeners[`${btnId}:click`]();
            return { sentMessages, createdTabs };
        };

        // 合法 https://linux.do 与子域直接向当前 tab 发消息
        const ok1 = await runClick("import-bookmarks", "https://linux.do/u/me/activity/bookmarks");
        expect(ok1.sentMessages).toEqual([{ tabId: 7, msg: { type: "LD_NOTION_IMPORT_BOOKMARKS" } }]);
        expect(ok1.createdTabs).toEqual([]);

        const ok2 = await runClick("open-bookmark-panel", "https://meta.linux.do/t/1");
        expect(ok2.sentMessages).toEqual([{ tabId: 7, msg: { type: "LD_NOTION_SET_BOOKMARK_SOURCE", source: "linuxdo" } }]);

        // 伪造查询串 / 伪造前缀域名 / 非 HTTPS 全部拒绝，回退打开 https://linux.do
        for (const evilUrl of [
            "https://evil.com/?next=https://linux.do",
            "https://evil-linux.do/page",
            "https://linux.do.evil.com/page",
            "http://linux.do/insecure",
            "javascript:linux.do",
        ]) {
            const res = await runClick("import-bookmarks", evilUrl);
            expect(res.sentMessages).toEqual([]);
            expect(res.createdTabs).toEqual([{ url: "https://linux.do" }]);
        }
    });

    it("buildGmShim uses null-prototype storage and guards prototype keys", async () => {
        const shim = buildGmShim("3.17.0");
        expect(shim).toContain("const _gmStorage = Object.create(null);");
        expect(shim).toContain("const _pendingWrites = Object.create(null);");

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
            window: { addEventListener: () => {}, dispatchEvent: () => {} },
            CustomEvent: class CustomEvent { constructor(t, i) { this.type = t; this.detail = i?.detail; } },
            chrome: {
                runtime: { lastError: null, sendMessage: () => {}, onMessage: { addListener: () => {} } },
                storage: {
                    local: { get: (_k, cb) => cb({}), set: () => {}, remove: () => {} },
                    onChanged: { addListener: () => {} },
                },
            },
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(shim, sandbox);

        // 原型属性名不得命中继承值
        expect(sandbox.GM_getValue("toString", "DEF")).toBe("DEF");
        expect(sandbox.GM_getValue("constructor", "DEF")).toBe("DEF");
        expect(sandbox.GM_getValue("__proto__", "DEF")).toBe("DEF");

        sandbox.GM_setValue("normalKey", "v1");
        expect(sandbox.GM_getValue("normalKey", "DEF")).toBe("v1");
    });

    it("src/main.js enforces trusted isolated-world dispatch and strict https linux.do origin on ld-notion-popup-action", () => {
        const mainSrc = fs.readFileSync("src/main.js", "utf8");
        expect(mainSrc).toContain("globalThis.__LD_NOTION_POPUP_TRUSTED__ !== true");
        expect(mainSrc).toContain('host === "linux.do" || host.endsWith(".linux.do")');
    });
});

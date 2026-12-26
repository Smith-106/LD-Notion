"use strict";

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const {
    analyzeArchitecture,
    getLayer,
    GLOBAL_HARD_LOC_LIMIT,
    DEFAULT_FILE_LOC_LIMIT,
    LEGACY_LOC_RATCHET,
    BUCKET_B_DOM_RATCHET,
    GLOBAL_PANEL_ID_QUERY_RATCHET,
    ARCH07_AUTHORIZED_WRITE_FILES,
} = require("../scripts/arch-guard");
const { UpdateChecker } = require("../src/import/UpdateChecker");
const { CONFIG } = require("../src/config");
const { Storage } = require("../src/storage");
const { NotionAPI } = require("../src/api");
const { NotionOAuth, CredentialVault } = require("../src/auth");
const { GenericUI } = require("../src/ui/generic-ui");
const { PanelResize } = require("../src/ui/panel-resize");
const { on, off } = require("../src/coordination/event-bus");

describe("M6: E2E-Guarded YAGNI Cleanup, Repo-Wide ARCH-07 & Mutation Lock", () => {
    describe("1. UpdateChecker: CONFIG.SCRIPT_VERSION fallback, SemVer 2.0.0 prerelease & polling lifecycle", () => {
        const origGmInfo = globalThis.GM_info;
        const origGmXhr = globalThis.GM_xmlhttpRequest;

        beforeEach(() => {
            UpdateChecker.stopPolling();
            UpdateChecker.isChecking = false;
            Storage.remove(CONFIG.STORAGE_KEYS.UPDATE_LAST_CHECK_AT);
            Storage.remove(CONFIG.STORAGE_KEYS.UPDATE_LAST_RESULT);
            Storage.remove(CONFIG.STORAGE_KEYS.UPDATE_LAST_SEEN_VERSION);
            Storage.remove(CONFIG.STORAGE_KEYS.UPDATE_AUTO_CHECK_ENABLED);
            Storage.remove(CONFIG.STORAGE_KEYS.UPDATE_CHECK_INTERVAL_HOURS);
        });

        afterEach(() => {
            UpdateChecker.stopPolling();
            UpdateChecker.isChecking = false;
            globalThis.GM_info = origGmInfo;
            globalThis.GM_xmlhttpRequest = origGmXhr;
            vi.restoreAllMocks();
        });

        it("getCurrentVersion uses GM_info.script.version when present and falls back to CONFIG.SCRIPT_VERSION (never stale 3.14.10)", () => {
            globalThis.GM_info = { script: { version: "9.9.9" } };
            expect(UpdateChecker.getCurrentVersion()).toBe("9.9.9");

            // Defined GM_info without script.version must still fall back to CONFIG.SCRIPT_VERSION
            globalThis.GM_info = { script: {} };
            expect(UpdateChecker.getCurrentVersion()).toBe(CONFIG.SCRIPT_VERSION);

            globalThis.GM_info = undefined;
            expect(UpdateChecker.getCurrentVersion()).toBe(CONFIG.SCRIPT_VERSION);
            expect(UpdateChecker.getCurrentVersion()).not.toBe("3.14.10");
        });

        it("compareVersions obeys SemVer 2.0.0 core + prerelease precedence rules", () => {
            // Core numeric comparisons & leading v / build metadata
            expect(UpdateChecker.compareVersions("3.18.0", "3.17.9")).toBe(1);
            expect(UpdateChecker.compareVersions("3.17.9", "3.18.0")).toBe(-1);
            expect(UpdateChecker.compareVersions("v3.18.0", "3.18.0")).toBe(0);
            expect(UpdateChecker.compareVersions("3.18", "3.18.0")).toBe(0);
            expect(UpdateChecker.compareVersions("3.18.0+build.1", "3.18.0+build.2")).toBe(0);
            expect(UpdateChecker.compareVersions("", "0.0.0")).toBe(0);

            // Release > Prerelease
            expect(UpdateChecker.compareVersions("3.18.0-beta.1", "3.18.0")).toBe(-1);
            expect(UpdateChecker.compareVersions("3.18.0", "3.18.0-beta.1")).toBe(1);
            expect(UpdateChecker.compareVersions("3.18.0-rc.1", "3.18.0")).toBe(-1);

            // Prerelease numeric, mixed, lexicographic & field-length ordering
            expect(UpdateChecker.compareVersions("3.18.0-alpha.2", "3.18.0-alpha.10")).toBe(-1);
            expect(UpdateChecker.compareVersions("3.18.0-alpha.10", "3.18.0-alpha.2")).toBe(1);
            expect(UpdateChecker.compareVersions("3.18.0-1", "3.18.0-alpha")).toBe(-1);
            expect(UpdateChecker.compareVersions("3.18.0-alpha", "3.18.0-1")).toBe(1);
            expect(UpdateChecker.compareVersions("3.18.0-alpha.1", "3.18.0-beta.1")).toBe(-1);
            expect(UpdateChecker.compareVersions("3.18.0-rc.1", "3.18.0-beta.1")).toBe(1);
            expect(UpdateChecker.compareVersions("3.18.0-alpha", "3.18.0-alpha.1")).toBe(-1);
            expect(UpdateChecker.compareVersions("3.18.0-alpha.1", "3.18.0-alpha")).toBe(1);
            expect(UpdateChecker.compareVersions("3.18.0-beta.1", "3.18.0-beta.1")).toBe(0);
        });

        it("shouldCheckNow handles zero/negative interval, future clock skew, missing lastCheckAt, and elapsed boundaries", () => {
            expect(UpdateChecker.shouldCheckNow(0)).toBe(true);
            expect(UpdateChecker.shouldCheckNow(-5)).toBe(true);
            expect(UpdateChecker.shouldCheckNow(24)).toBe(true);

            // Even with future lastCheckAt (clock skew), intervalHours === 0 must short-circuit true
            Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_CHECK_AT, Date.now() + 60 * 1000);
            expect(UpdateChecker.shouldCheckNow(0)).toBe(true);

            Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_CHECK_AT, Date.now());
            expect(UpdateChecker.shouldCheckNow(24)).toBe(false);

            Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_CHECK_AT, Date.now() - 25 * 60 * 60 * 1000);
            expect(UpdateChecker.shouldCheckNow(24)).toBe(true);
        });

        it("fetchLatestVersion validates HTTP status, SemVer syntax, JSON errors, timeout, error, and abort", async () => {
            globalThis.GM_xmlhttpRequest = (opts) => {
                opts.onload({ status: 200, responseText: JSON.stringify({ tag_name: "v3.19.0-beta.1" }) });
            };
            await expect(UpdateChecker.fetchLatestVersion()).resolves.toBe("3.19.0-beta.1");

            globalThis.GM_xmlhttpRequest = (opts) => opts.onload({ status: 500, responseText: "{}" });
            await expect(UpdateChecker.fetchLatestVersion()).rejects.toThrow("HTTP 500");

            globalThis.GM_xmlhttpRequest = (opts) => opts.onload({ status: 200, responseText: JSON.stringify({}) });
            await expect(UpdateChecker.fetchLatestVersion()).rejects.toThrow("未获取到版本号");

            globalThis.GM_xmlhttpRequest = (opts) => opts.onload({ status: 200, responseText: JSON.stringify({ tag_name: "v3.19.0 evil" }) });
            await expect(UpdateChecker.fetchLatestVersion()).rejects.toThrow("版本号格式无效");

            globalThis.GM_xmlhttpRequest = (opts) => opts.onload({ status: 200, responseText: "{invalid" });
            await expect(UpdateChecker.fetchLatestVersion()).rejects.toThrow("解析更新信息失败");

            globalThis.GM_xmlhttpRequest = (opts) => opts.ontimeout();
            await expect(UpdateChecker.fetchLatestVersion()).rejects.toThrow("更新检查超时");

            globalThis.GM_xmlhttpRequest = (opts) => opts.onerror();
            await expect(UpdateChecker.fetchLatestVersion()).rejects.toThrow("网络错误");

            globalThis.GM_xmlhttpRequest = (opts) => opts.onabort();
            await expect(UpdateChecker.fetchLatestVersion()).rejects.toThrow("已中止");
        });

        it("renderLastStatus & check handle update-available, up-to-date, error, corrupt JSON, and re-entrancy", async () => {
            const statuses = [];
            const notices = [];
            const onStatus = ({ text }) => statuses.push(text);
            const onNotify = (n) => notices.push(n);
            on("update-checker:status", onStatus);
            on("notify", onNotify);
            try {
                UpdateChecker.renderLastStatus();
                expect(statuses.at(-1)).toBe("尚未检查更新");

                Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_RESULT, "{bad json");
                UpdateChecker.renderLastStatus();
                expect(statuses.at(-1)).toBe("更新状态读取失败");

                Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_RESULT, JSON.stringify({ status: "custom", checkedAt: 1700000000000 }));
                UpdateChecker.renderLastStatus();
                expect(statuses.at(-1)).toContain("上次检查：");

                globalThis.GM_info = { script: { version: "3.18.0-beta.1" } };
                globalThis.GM_xmlhttpRequest = (opts) => opts.onload({ status: 200, responseText: JSON.stringify({ tag_name: "v3.18.0" }) });
                await UpdateChecker.check({ manual: true });
                expect(statuses.at(-1)).toContain("发现新版本");
                expect(Storage.get(CONFIG.STORAGE_KEYS.UPDATE_LAST_SEEN_VERSION, "")).toBe("3.18.0");
                expect(notices.some((n) => n.message.includes("发现新版本 v3.18.0"))).toBe(true);

                globalThis.GM_info = { script: { version: "3.18.0" } };
                globalThis.GM_xmlhttpRequest = (opts) => opts.onload({ status: 200, responseText: JSON.stringify({ tag_name: "v3.18.0-beta.1" }) });
                await UpdateChecker.check({ manual: true });
                expect(statuses.at(-1)).toContain("已是最新");
                expect(notices.some((n) => n.type === "success" && n.message.includes("当前已是最新版本"))).toBe(true);

                globalThis.GM_xmlhttpRequest = (opts) => opts.onerror();
                await UpdateChecker.check({ manual: true });
                expect(statuses.at(-1)).toContain("上次检查失败");
                expect(notices.some((n) => n.type === "error")).toBe(true);

                // Re-entrancy guard
                UpdateChecker.isChecking = true;
                const countBefore = notices.length;
                await UpdateChecker.check({ manual: true });
                expect(notices.length).toBe(countBefore);
                UpdateChecker.isChecking = false;
            } finally {
                off("update-checker:status", onStatus);
                off("notify", onNotify);
            }
        });

        it("startPolling / stopPolling / init clamp interval and respect epoch & enabled flags", () => {
            const setIntSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(999);
            const clearIntSpy = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});
            const prevEpoch = UpdateChecker._epoch;

            UpdateChecker.startPolling(10000);
            expect(setIntSpy).toHaveBeenCalledWith(expect.any(Function), 2147483647);
            expect(UpdateChecker.timerId).toBe(999);

            UpdateChecker.stopPolling();
            expect(clearIntSpy).toHaveBeenCalledWith(999);
            expect(UpdateChecker.timerId).toBeNull();
            expect(UpdateChecker._epoch).toBeGreaterThan(prevEpoch);

            Storage.set(CONFIG.STORAGE_KEYS.UPDATE_AUTO_CHECK_ENABLED, false);
            UpdateChecker.init();
            expect(UpdateChecker.timerId).toBeNull();
        });
    });

    describe("2. Notion-Version Deprecation / Sunset Header Probing", () => {
        beforeEach(() => {
            NotionAPI._warnedDeprecations.clear();
            NotionAPI._deprecationNotices.length = 0;
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("detects Deprecation & Sunset headers for both Notion-Version values and deduplicates per session", async () => {
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
            const events = [];
            const handler = (ev) => events.push(ev);
            on("notion-api:version-deprecation", handler);

            const origAdapter = NotionAPI._transportAdapter;
            NotionAPI._transportAdapter = {
                request: async ({ notionVersion }) => ({
                    status: 200,
                    responseText: JSON.stringify({ ok: true }),
                    responseHeaders: notionVersion === CONFIG.API.NOTION_VERSION
                        ? "content-type: application/json\r\nDeprecation: true\r\nSunset: Wed, 01 Jul 2026 00:00:00 GMT\r\n"
                        : "content-type: application/json\r\nDeprecation: @1782864000\r\n",
                }),
            };

            try {
                await NotionAPI.request("GET", "/users/me", null, "ntn_probe_tok");
                await NotionAPI.request("GET", "/users/me", null, "ntn_probe_tok");
                await NotionAPI.request("GET", "/pages/p1/markdown", null, "ntn_probe_tok", 1, {
                    notionVersion: CONFIG.API.MARKDOWN_NOTION_VERSION,
                });

                expect(NotionAPI._deprecationNotices).toHaveLength(2);
                expect(NotionAPI._deprecationNotices[0].notionVersion).toBe(CONFIG.API.NOTION_VERSION);
                expect(NotionAPI._deprecationNotices[0].sunset).toContain("2026");
                expect(NotionAPI._deprecationNotices[1].notionVersion).toBe(CONFIG.API.MARKDOWN_NOTION_VERSION);
                expect(events).toHaveLength(2);
                expect(warnSpy).toHaveBeenCalledTimes(2);

                // Deprecation: false without Sunset should be ignored
                expect(NotionAPI._probeVersionDeprecation("Deprecation: false\r\n", "2026-03-11")).toBeNull();
                expect(NotionAPI._probeVersionDeprecation("", "2026-03-11")).toBeNull();
            } finally {
                NotionAPI._transportAdapter = origAdapter;
                off("notion-api:version-deprecation", handler);
            }
        });
    });

    describe("3. GenericUI.destroy() full lifecycle cleanup", () => {
        it("removes panel, floatBtn, timers, Esc listener, OAuth dispose, and PanelResize entry", () => {
            const removedListeners = [];
            const origDoc = globalThis.document;
            const cancelSpy = vi.fn();
            const oauthDisposeSpy = vi.fn();
            const panelRemoveSpy = vi.fn();
            const floatRemoveSpy = vi.fn();
            const unregisterSpy = vi.spyOn(PanelResize, "unregister");

            const fakeStatusEl = { _statusTimer: setTimeout(() => {}, 60000) };
            const escFn = () => {};
            globalThis.document = {
                removeEventListener: (type, fn) => removedListeners.push({ type, fn }),
            };

            GenericUI._cancelPendingClose = cancelSpy;
            GenericUI._escHandler = escFn;
            GenericUI._floatResetTimer = setTimeout(() => {}, 60000);
            GenericUI._oauthControlsDispose = oauthDisposeSpy;
            GenericUI.panel = {
                querySelector: (sel) => (sel === "#gclip-status" ? fakeStatusEl : null),
                remove: panelRemoveSpy,
            };
            GenericUI.floatBtn = { remove: floatRemoveSpy };
            GenericUI._targetsLoaded = true;
            GenericUI.isExporting = true;

            try {
                GenericUI.destroy();
                expect(cancelSpy).toHaveBeenCalledTimes(1);
                expect(removedListeners).toEqual([{ type: "keydown", fn: escFn }]);
                expect(GenericUI._escHandler).toBeNull();
                expect(GenericUI._floatResetTimer).toBeNull();
                expect(fakeStatusEl._statusTimer).toBeNull();
                expect(oauthDisposeSpy).toHaveBeenCalledTimes(1);
                expect(unregisterSpy).toHaveBeenCalledWith(CONFIG.STORAGE_KEYS.PANEL_SIZE_GENERIC);
                expect(panelRemoveSpy).toHaveBeenCalledTimes(1);
                expect(floatRemoveSpy).toHaveBeenCalledTimes(1);
                expect(GenericUI.panel).toBeNull();
                expect(GenericUI.floatBtn).toBeNull();
                expect(GenericUI._targetsLoaded).toBe(false);
                expect(GenericUI.isExporting).toBe(false);
            } finally {
                globalThis.document = origDoc;
                unregisterSpy.mockRestore();
            }
        });
    });

    describe("4. ARCH-08 zeroed ratchet: syncApiKeyInputs scopes exclusively to [data-ldb-root]", () => {
        it("updates inputs inside [data-ldb-root] and ignores spoofed Light DOM elements outside", () => {
            const origDoc = globalThis.document;
            const mainInput = { value: "old", placeholder: "" };
            const genericInput = { value: "old2", placeholder: "" };
            const fakeRoot = {
                querySelectorAll: (sel) => (sel.includes("#ldb-api-key") ? [mainInput] : []),
                querySelector: (sel) => (sel === "#gclip-api-key-input" ? genericInput : null),
            };
            const queriedSelectors = [];
            globalThis.document = {
                activeElement: null,
                querySelectorAll: (sel) => {
                    queriedSelectors.push(sel);
                    return sel === "[data-ldb-root]" ? [fakeRoot] : [];
                },
            };

            try {
                NotionOAuth.syncApiKeyInputs();
                expect(queriedSelectors).toEqual(["[data-ldb-root]"]);
                expect(mainInput.value).toBe("");
                expect(genericInput.value).toBe("");
            } finally {
                globalThis.document = origDoc;
            }
        });
    });

    describe("5. arch-guard deep branch & mutation coverage + AGENTS.md RSS cleanup", () => {
        it("verifies getLayer, filesMap Map/Object, overlayFiles null deletion, ARCH-04 hard limit, ARCH-01 special rules, and ARCH-10", () => {
            expect(getLayer("src/main.js")).toBe("main");
            expect(getLayer("src/sync-lock.js")).toBe("sync-lock");
            expect(getLayer("src/ui/x.js")).toBe("ui");
            expect(getLayer("scripts/arch-guard.js")).toBe("scripts");
            expect(GLOBAL_HARD_LOC_LIMIT).toBe(1500);
            expect(DEFAULT_FILE_LOC_LIMIT).toBe(800);
            expect(ARCH07_AUTHORIZED_WRITE_FILES.has("src/api/index.js")).toBe(true);
            expect(ARCH07_AUTHORIZED_WRITE_FILES.has("src/ui/main-ui.js")).toBe(false);
            expect(Object.keys(GLOBAL_PANEL_ID_QUERY_RATCHET)).toEqual([]);
            expect(BUCKET_B_DOM_RATCHET["src/security/index.js"]).toBe(11);
            expect(BUCKET_B_DOM_RATCHET["src/auth/index.js"]).toBe(7);
            expect(LEGACY_LOC_RATCHET["src/ui/generic-ui.js"]).toBe(1227);

            // Virtual Map input covering ARCH-01 special branches (main/sync/api->security/workspace caller), ARCH-04 >1500, ARCH-10
            const filesMap = new Map([
                ["src/main.js", "module.exports = {};\n"],
                ["src/sync/index.js", "module.exports = {};\n"],
                ["src/security/index.js", "module.exports = {};\n"],
                ["src/workspace/index.js", "module.exports = {};\n"],
                ["src/api/bad.js", "const s = require('../security'); const m = require('../main'); const sy = require('../sync'); module.exports = { s, m, sy };\n"],
                ["src/extract/bad_ws.js", "const ws = require('../workspace'); module.exports = { ws };\n"],
                ["src/storage/huge.js", `${"// x\n".repeat(1502)}`],
                ["src/ai/bad_md.js", "function f(a, raw) { let x = a.sanitizeAIMarkdown(raw); x = raw; return a._textToBlocks(x); }\nmodule.exports = { f };\n"],
                ["src/ai/ok_md.js", "function f(a, raw) { const x = a.sanitizeAIMarkdown(raw); return a._textToBlocks(x); }\nmodule.exports = { f };\n"],
                ["src/storage/deleted.js", "const bad = document.querySelector('#ldb-x');\n"],
            ]);
            const report = analyzeArchitecture({
                filesMap,
                overlayFiles: { "src/storage/deleted.js": null },
            });
            expect(report.ok).toBe(false);
            expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/api/bad.js" && v.message.includes("src/main.js"))).toBe(true);
            expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/api/bad.js" && v.message.includes("sync"))).toBe(true);
            expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/api/bad.js" && v.message.includes("src/security/index.js"))).toBe(true);
            expect(report.violations.some((v) => v.rule === "ARCH-03" && v.file === "src/extract/bad_ws.js")).toBe(true);
            expect(report.violations.some((v) => v.rule === "ARCH-04" && v.file === "src/storage/huge.js" && v.message.includes("1500"))).toBe(true);
            expect(report.violations.some((v) => v.rule === "ARCH-10" && v.file === "src/ai/bad_md.js")).toBe(true);
            expect(report.violations.some((v) => v.file === "src/ai/ok_md.js")).toBe(false);
            expect(report.violations.some((v) => v.file === "src/storage/deleted.js")).toBe(false);

            // Object filesMap + Bucket B overflow + ARCH-05 pure DOM & panel selector
            // Plus precise negative/positive boundaries for ARCH-07 template write, ARCH-08 non-dot punct, ARCH-09 benign "url", ARCH-10 t===1 forwarder
            const objReport = analyzeArchitecture({
                filesMap: {
                    "src/storage/dom.js": "const a = document.body; const b = '#ldb-x'; module.exports = { a, b };\n",
                    "src/security/index.js": `${"document.createElement('div');\n".repeat(12)}`,
                    "src/ui/bad_template_post.js": "function f(id) { return NotionAPI.request('POST', `/blocks/${id}/children`, {}); }\nmodule.exports = { f };\n",
                    "src/ui/non_dot_doc.js": "function f(querySelector) { const ref = document; querySelector('#ldb-x'); return ref; }\nmodule.exports = { f };\n",
                    "src/ui/benign_url_regex.js": "function f(s) { const ok = /^https?:\\/\\//i.test(s); const label = 'url'; return ok && label; }\nmodule.exports = { f };\n",
                    "src/ai/handlers/content.js": "BlockConverter.textToBlocks(text);\n",
                },
            });
            expect(objReport.violations.filter((v) => v.rule === "ARCH-05" && v.file === "src/storage/dom.js").length).toBe(2);
            expect(objReport.violations.some((v) => v.rule === "ARCH-05" && v.file === "src/security/index.js")).toBe(true);
            expect(objReport.violations.some((v) => v.rule === "ARCH-07" && v.file === "src/ui/bad_template_post.js")).toBe(true);
            expect(objReport.violations.some((v) => v.rule === "ARCH-08" && v.file === "src/ui/non_dot_doc.js")).toBe(false);
            expect(objReport.violations.some((v) => v.rule === "ARCH-09" && v.file === "src/ui/benign_url_regex.js")).toBe(false);
            expect(objReport.violations.some((v) => v.rule === "ARCH-10" && v.file === "src/ai/handlers/content.js")).toBe(false);
        });

        it("AGENTS.md no longer lists retired RSS as an active source", () => {
            const agentsMd = fs.readFileSync(path.resolve(__dirname, "../AGENTS.md"), "utf8");
            expect(agentsMd).not.toContain("Linux.do、浏览器书签、RSS、知乎");
            expect(agentsMd).not.toContain("LinuxDo/Bookmark/RSS/Zhihu/Generic");
            expect(agentsMd).not.toContain("(bookmark/rss/zhihu/generic)");
        });

        it("CredentialVault remains plaintext with intact REDACT_IN_LOGS", () => {
            expect(CredentialVault.SENSITIVE_KEYS.size).toBe(0);
            expect(CredentialVault.REDACT_IN_LOGS.size).toBe(10);
        });
    });
});

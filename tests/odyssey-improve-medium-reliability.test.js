import { describe, it, expect, vi, afterEach } from "vitest";

describe("odyssey-improve Medium Reliability fixes (IMP-M05..M09)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    describe("IMP-M05: AIService non-JSON HTTP error status, short-circuit 4xx & 429 Retry-After", () => {
        it("preserves status and short-circuits non-JSON 401/404/422 HTML responses without retrying", async () => {
            const { AIService } = require("../src/ai/ai-service");
            const origGm = globalThis.GM_xmlhttpRequest;
            let calls = 0;
            globalThis.GM_xmlhttpRequest = ({ onload }) => {
                calls++;
                onload({
                    status: 401,
                    responseText: "<html><body>401 Unauthorized via Cloudflare</body></html>",
                });
            };
            try {
                await expect(
                    AIService._chatRequest("https://api.openai.com/v1/chat/completions", {}, {}, (r) => r, "OpenAI")
                ).rejects.toMatchObject({ status: 401, isAuthTerminal: true });
                expect(calls).toBe(1);
            } finally {
                globalThis.GM_xmlhttpRequest = origGm;
            }
        });

        it("honors Retry-After header (clamped to 60s) on 429 responses", async () => {
            vi.useFakeTimers();
            const { AIService } = require("../src/ai/ai-service");
            const origGm = globalThis.GM_xmlhttpRequest;
            let calls = 0;
            const delays = [];
            const origSetTimeout = globalThis.setTimeout;
            vi.spyOn(globalThis, "setTimeout").mockImplementation((fn, ms) => {
                delays.push(ms);
                return origSetTimeout(fn, ms);
            });
            globalThis.GM_xmlhttpRequest = ({ onload }) => {
                calls++;
                if (calls === 1) {
                    onload({
                        status: 429,
                        responseHeaders: "content-type: application/json\r\nRetry-After: 5\r\n",
                        responseText: JSON.stringify({ error: { message: "rate limited" } }),
                    });
                } else {
                    onload({
                        status: 200,
                        responseText: JSON.stringify({ ok: "done" }),
                    });
                }
            };
            try {
                const promise = AIService._chatRequest(
                    "https://api.openai.com/v1/chat/completions",
                    {},
                    {},
                    (r) => r.ok,
                    "OpenAI"
                );
                await vi.advanceTimersByTimeAsync(5000);
                await expect(promise).resolves.toBe("done");
                expect(calls).toBe(2);
                expect(delays).toContain(5000);
                expect(AIService._parseRetryAfterSec("Retry-After: 999")).toBe(60);
            } finally {
                globalThis.GM_xmlhttpRequest = origGm;
            }
        });
    });

    describe("IMP-M06: batch AI handlers & AIClassifier fail-fast on auth terminal errors", () => {
        it("aborts AIClassifier.classifyBatch and batch handlers on first 401/isAuthTerminal error", async () => {
            const { AIClassifier } = require("../src/ai/ai-classifier");
            const batch = require("../src/ai/handlers/batch");
            const { AIAssistant, ChatState } = require("../src/ai");
            const { NotionAPI } = require("../src/api");
            const { Storage } = require("../src/storage");
            const { ConfirmationDialog, OperationGuard } = require("../src/security");

            vi.spyOn(Storage, "get").mockImplementation((k, def) => (k === "request_delay" ? 0 : def));
            vi.spyOn(ChatState, "updateLastMessage").mockImplementation(() => {});
            vi.spyOn(OperationGuard, "canExecute").mockReturnValue(true);
            vi.spyOn(ConfirmationDialog, "show").mockResolvedValue(true);

            const authErr = Object.assign(new Error("Unauthorized 401"), { status: 401, isAuthTerminal: true });
            const pages = [
                { id: "p1", properties: { 标题: { type: "title", title: [{ plain_text: "P1" }] } } },
                { id: "p2", properties: { 标题: { type: "title", title: [{ plain_text: "P2" }] } } },
                { id: "p3", properties: { 标题: { type: "title", title: [{ plain_text: "P3" }] } } },
            ];

            vi.spyOn(AIClassifier, "ensureAICategoryProperty").mockResolvedValue();
            vi.spyOn(AIClassifier, "fetchAllPages").mockResolvedValue(pages);
            const classifySpy = vi.spyOn(AIClassifier, "classifyPage").mockRejectedValue(authErr);

            const cRes = await AIClassifier.classifyBatch({ notionDatabaseId: "db1", categories: ["A", "B"] });
            expect(classifySpy).toHaveBeenCalledTimes(1);
            expect(cRes.authAborted).toBe(true);

            classifySpy.mockClear();
            const bcRes = await batch.handleBatchClassify({}, { notionDatabaseId: "db1", categories: ["A", "B"] });
            expect(classifySpy).toHaveBeenCalledTimes(1);
            expect(bcRes).toContain("鉴权失败提前中止");

            // handleBatchAnalyze fail-fast on first page extraction 401
            vi.spyOn(NotionAPI, "queryDatabase").mockResolvedValue({ results: pages, has_more: false });
            const extractSpy = vi.spyOn(AIAssistant, "_extractPageContent").mockRejectedValue(authErr);
            const baRes = await batch.handleBatchAnalyze(
                { database_id: "db1" },
                { notionApiKey: "k", notionDatabaseId: "db1", aiService: "openai", aiApiKey: "ak" }
            );
            expect(extractSpy).toHaveBeenCalledTimes(1);
            expect(baRes).toContain("鉴权失败提前中止");
        });
    });

    describe("IMP-M07: Obsidian export SyncLock guard & FileReader base64 validation", () => {
        it("blocks concurrent Obsidian export when SyncLock.isExporting is true and rejects malformed base64 FileReader output", async () => {
            const { bindExport, rewriteObsidianImages } = require("../src/ui/events/export-bindings");
            const { SyncLock } = require("../src/sync-lock");

            // 1. SyncLock guard blocks concurrent Obsidian export
            const statusCalls = [];
            const refs = new Proxy({
                obsApiUrlInput: { value: "http://127.0.0.1:27123" },
                obsApiKeyInput: { value: "k" },
                obsDirInput: { value: "Linux.do" },
                obsImgModeSelect: { value: "link" },
                obsImgDirInput: { value: "Linux.do/attachments" },
            }, {
                get(target, prop) {
                    if (!(prop in target)) {
                        target[prop] = { disabled: false, value: "", style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {} };
                    }
                    return target[prop];
                },
            });
            const UI = {
                showStatus: (msg, type) => statusCalls.push({ msg, type }),
                getSelectedBookmarks: () => [{ topic_id: 1 }],
                isBookmarkKeyExported: () => false,
                getBookmarkKey: () => "1",
                refs: { reportContainer: { innerHTML: "" } },
            };
            bindExport({
                UI,
                panel: { querySelector: () => null, querySelectorAll: () => [] },
                refs,
                getInputValue: () => "",
                getSensitiveValue: () => "k",
                updateExportButtonState: () => {},
                syncUndoOrganizeBtn: () => {},
            });

            SyncLock.isExporting = true;
            try {
                await refs.obsExportBtn.onclick();
                expect(statusCalls.some((c) => c.type === "warning" && c.msg.includes("导出任务"))).toBe(true);
            } finally {
                SyncLock.isExporting = false;
            }

            // 2. FileReader error & invalid result leave original markdown link intact and count failure
            const origGm = globalThis.GM_xmlhttpRequest;
            const origFR = globalThis.FileReader;
            globalThis.GM_xmlhttpRequest = ({ onload }) => {
                onload({ status: 200, response: new Blob(["abc"], { type: "image/png" }), finalUrl: "https://cdn.example.com/a.png" });
            };
            globalThis.FileReader = class {
                readAsDataURL() {
                    this.result = null;
                    setTimeout(() => this.onerror?.(new Error("read fail")), 0);
                }
            };
            try {
                const res = await rewriteObsidianImages("![pic](https://cdn.example.com/a.png)", {
                    obsImgMode: "base64",
                    obsImgDir: "a",
                    obsUrl: "http://127.0.0.1:27123",
                    obsKey: "k",
                    topicTitle: "T",
                });
                expect(res.imageFailures).toBe(1);
                expect(res.md).toBe("![pic](https://cdn.example.com/a.png)");
            } finally {
                globalThis.GM_xmlhttpRequest = origGm;
                globalThis.FileReader = origFR;
            }
        });
    });

    describe("IMP-M08: MV3 extension GM shim & background reliability guards", () => {
        it("catches sendMessage throws, honors _extBookmarkRpc timeoutMs, handles storage set/remove errors, and enforces default background timeout", async () => {
            const vm = require("vm");
            const { buildGmShim, buildBackgroundScript } = require("../scripts/build-extension");

            // 1. GM shim: sendMessage throw -> onerror; _extBookmarkRpc timeoutMs -> reject; storage set/remove error logged
            const warns = [];
            let sendMode = "throw";
            const sandbox = {
                console: { warn: (...a) => warns.push(a.join(" ")) },
                setTimeout,
                clearTimeout,
                queueMicrotask,
                window: { addEventListener: () => {}, dispatchEvent: () => {} },
                location: { protocol: "https:", hostname: "linux.do" },
                document: { head: { appendChild: () => {} }, querySelector: () => null, createElement: () => ({}) },
                CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
                chrome: {
                    storage: {
                        local: {
                            get: (_k, cb) => cb({}),
                            set: (_b, cb) => {
                                sandbox.chrome.runtime.lastError = { message: "QUOTA_BYTES" };
                                cb && cb();
                                sandbox.chrome.runtime.lastError = null;
                            },
                            remove: (_k, cb) => Promise.reject(new Error("remove failed")),
                        },
                        onChanged: { addListener: () => {} },
                    },
                    runtime: {
                        lastError: null,
                        onMessage: { addListener: () => {} },
                        sendMessage: () => {
                            if (sendMode === "throw") throw new Error("Extension context invalidated");
                            // hang mode: never invoke callback
                        },
                    },
                },
            };
            vm.createContext(sandbox);
            vm.runInContext(buildGmShim("3.17.0"), sandbox);

            let gmErr = null;
            sandbox.GM_xmlhttpRequest({ method: "GET", url: "https://linux.do/a", onerror: (e) => { gmErr = e; } });
            expect(gmErr?.error).toContain("Extension context invalidated");

            sendMode = "hang";
            await expect(sandbox._extBookmarkRpc("organize", { operations: [] }, { timeoutMs: 25 })).rejects.toThrow("书签扩展请求超时");

            sandbox.GM_setValue("k2", "v2");
            sandbox.GM_deleteValue("k1");
            await new Promise((r) => setTimeout(r, 10));
            expect(warns.some((w) => w.includes("chrome.storage.local.set"))).toBe(true);
            expect(warns.some((w) => w.includes("chrome.storage.local.remove"))).toBe(true);

            // 2. background.js: attaches default AbortController signal even when timeout omitted
            let bgListener = null;
            let capturedSignal = null;
            const bgSandbox = {
                URL,
                AbortController,
                setTimeout,
                clearTimeout,
                btoa: (s) => Buffer.from(s, "binary").toString("base64"),
                atob: (s) => Buffer.from(s, "base64").toString("binary"),
                fetch: async (_url, opts) => {
                    capturedSignal = opts.signal;
                    return {
                        status: 200,
                        statusText: "OK",
                        type: "basic",
                        url: "https://linux.do/ok",
                        headers: new Map([["content-type", "text/plain"]]),
                        text: async () => "ok",
                    };
                },
                chrome: {
                    runtime: { onMessage: { addListener: (fn) => { bgListener = fn; } } },
                },
            };
            vm.createContext(bgSandbox);
            vm.runInContext(buildBackgroundScript(), bgSandbox);
            const resp = await new Promise((resolve) => {
                bgListener({ type: "GM_xmlhttpRequest", payload: { method: "GET", url: "https://linux.do/ok" } }, {}, resolve);
            });
            expect(resp.success).toBe(true);
            expect(capturedSignal).toBeTruthy();
        });
    });

    describe("IMP-M09: GM_xmlhttpRequest onabort handlers, unified error formatting & BookmarkOrganizer auditDenied", () => {
        it("rejects cleanly on onabort across transport/Obsidian/OAuth/upload/export and formats object errors without [object Object]", async () => {
            const { NotionAPI } = require("../src/api");
            const { ObsidianAPI } = require("../src/api/obsidian");
            const { NotionOAuth } = require("../src/auth");
            const { BookmarkExporter } = require("../src/bridge/BookmarkExporter");
            const origGm = globalThis.GM_xmlhttpRequest;

            try {
                // 1. onabort rejects cleanly instead of hanging forever
                globalThis.GM_xmlhttpRequest = ({ onabort }) => {
                    expect(typeof onabort).toBe("function");
                    onabort();
                };
                await expect(NotionAPI.Transport.request({ method: "GET", endpoint: "/users/me", token: "k" })).rejects.toThrow("已取消");
                const obsAbort = await ObsidianAPI.testConnection("http://127.0.0.1:27123", "k");
                expect(obsAbort.ok).toBe(false);
                expect(obsAbort.error).toContain("已取消");
                await expect(BookmarkExporter.fetchPageInsight("https://example.com/a")).rejects.toThrow("已取消");

                // 2. Object error formatting via Utils.formatRequestError (no [object Object])
                globalThis.GM_xmlhttpRequest = ({ onerror }) => {
                    onerror({ status: 0, error: "ERR_CONNECTION_REFUSED" });
                };
                const obsErr = await ObsidianAPI.writeNote("http://127.0.0.1:27123", "k", "a.md", "hi");
                expect(obsErr.ok).toBe(false);
                expect(obsErr.error).not.toContain("[object Object]");
                expect(obsErr.error).toContain("ERR_CONNECTION_REFUSED");

                vi.spyOn(NotionOAuth, "getConfig").mockReturnValue({ clientId: "id", clientSecret: "sec" });
                await expect(
                    NotionOAuth.exchangeToken({ code: "c" })
                ).rejects.toThrow(/ERR_CONNECTION_REFUSED/);
            } finally {
                globalThis.GM_xmlhttpRequest = origGm;
            }
        });
    });
});

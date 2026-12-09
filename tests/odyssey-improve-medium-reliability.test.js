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
});

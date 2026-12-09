import { describe, it, expect, afterEach, vi } from "vitest";

describe("odyssey-improve High Performance fixes", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-H12: AutoImporter gates collectDatabaseUrls on dedupStrict && bookmarks.length > 0", () => {
        it("skips NotionAPI.collectDatabaseUrls when no bookmarks fetched or dedupStrict is false", async () => {
            const { AutoImporter } = require("../src/import");
            const { LinuxDoAPI, Exporter } = require("../src/export");
            const { NotionAPI } = require("../src/api");
            const { Utils } = require("../src/utils");
            const { SyncLock } = require("../src/sync-lock");
            const { CONFIG } = require("../src/config");

            const origDoc = global.document;
            global.document = { querySelector: () => null };
            try {
                vi.spyOn(SyncLock, "acquireLease").mockResolvedValue({ owner: "test" });
                vi.spyOn(SyncLock, "renewLease").mockReturnValue(true);
                vi.spyOn(SyncLock, "releaseLease").mockImplementation(() => {});
                vi.spyOn(AutoImporter, "updateStatus").mockImplementation(() => {});
                vi.spyOn(AutoImporter, "buildSettings").mockReturnValue({
                    apiKey: "ntn_test",
                    databaseId: "db-1",
                    exportTargetType: CONFIG.EXPORT_TARGET_TYPES.DATABASE,
                    concurrency: 1,
                });
                vi.spyOn(Utils, "getCurrentLinuxDoUsernameAsync").mockResolvedValue("alice");
                const collectSpy = vi.spyOn(NotionAPI, "collectDatabaseUrls").mockResolvedValue(new Set());

                // 1) 空书签列表跳过远端全表扫描
                vi.spyOn(Utils, "isLinuxDoDedupStrict").mockReturnValue(true);
                vi.spyOn(LinuxDoAPI, "fetchBookmarksSince").mockResolvedValueOnce([]);
                await AutoImporter.run();
                expect(collectSpy).not.toHaveBeenCalled();

                // 2) 非严格去重（allow_duplicates）即使有书签也跳过远端全表扫描
                vi.spyOn(Utils, "isLinuxDoDedupStrict").mockReturnValue(false);
                vi.spyOn(LinuxDoAPI, "fetchBookmarksSince").mockResolvedValueOnce([{ id: 1, topic_id: 101, title: "Demo" }]);
                vi.spyOn(Exporter, "exportTopic").mockResolvedValueOnce({});
                await AutoImporter.run();
                expect(collectSpy).not.toHaveBeenCalled();
            } finally {
                global.document = origDoc;
            }
        });
    });

    describe("IMP-H13: collectDatabaseUrls targetUrl server-side filter & early-stop", () => {
        it("passes starts_with filter and stops pagination immediately once targetUrl matched", async () => {
            const { NotionAPI } = require("../src/api");
            const { GenericExporter } = require("../src/export");

            const querySpy = vi.spyOn(NotionAPI, "queryDatabase").mockResolvedValueOnce({
                results: [
                    { properties: { "链接": { url: "https://zhuanlan.zhihu.com/p/999/" } } },
                ],
                has_more: true,
                next_cursor: "cursor-page-2",
            });

            const res = await GenericExporter.checkClipperRemote("ntn_tok", "db-1", {
                url: "https://zhuanlan.zhihu.com/p/999",
                source: "知乎",
            });

            expect(res.exported).toBe(true);
            expect(querySpy).toHaveBeenCalledTimes(1);
            expect(querySpy).toHaveBeenCalledWith(
                "db-1",
                { property: "链接", url: { starts_with: "https://zhuanlan.zhihu.com/p/999" } },
                null,
                null,
                "ntn_tok",
                100
            );
        });
    });

    describe("IMP-H14: fetchPageBlocks & _extractPageContent early-stop on maxChars and MAX_PAGES", () => {
        it("stops paginating fetchPageBlocks once accumulated text reaches maxChars", async () => {
            const { AIClassifier } = require("../src/ai/ai-classifier");
            const { NotionAPI } = require("../src/api");

            const fetchSpy = vi.spyOn(NotionAPI, "fetchBlocks").mockResolvedValue({
                results: [{
                    type: "paragraph",
                    paragraph: { rich_text: [{ plain_text: "A".repeat(2500) }] },
                }],
                has_more: true,
                next_cursor: "next-page",
            });

            const blocks = await AIClassifier.fetchPageBlocks("page-1", "ntn_tok", 2000);
            expect(blocks.length).toBe(1);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        });

        it("stops _extractPageContent block fallback early once maxChars reached", async () => {
            const { AIAssistant } = require("../src/ai");
            const { NotionAPI } = require("../src/api");

            vi.spyOn(NotionAPI, "fetchPageMarkdown").mockRejectedValueOnce(new Error("404"));
            const fetchSpy = vi.spyOn(NotionAPI, "fetchBlocks").mockResolvedValue({
                results: [{
                    type: "paragraph",
                    paragraph: { rich_text: [{ plain_text: "B".repeat(300) }] },
                }],
                has_more: true,
                next_cursor: "next-page",
            });

            const text = await AIAssistant._extractPageContent("page-2", "ntn_tok", 200);
            expect(text.length).toBe(200);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe("IMP-H15: hoisted lookup context in recomputeExportStats / buildVisualizationModel & numeric key fast path", () => {
        it("calls Storage.get O(1) times across 100 bookmarks instead of O(N) in recomputeExportStats", () => {
            const { UI } = require("../src/ui/main-ui");
            const { Storage } = require("../src/storage");

            const origBookmarks = UI.bookmarks;
            const origSelected = UI.selectedBookmarks;
            try {
                UI.bookmarks = Array.from({ length: 100 }, (_, i) => ({
                    id: 1000 + i,
                    topic_id: 1000 + i,
                    title: `Topic ${i}`,
                }));
                UI.selectedBookmarks = new Set(["1000", "1001"]);
                const getSpy = vi.spyOn(Storage, "get");

                UI.recomputeExportStats();
                // 100 条书签仅需极少次 Storage.get（<= 10），不再每条重复读
                expect(getSpy.mock.calls.length).toBeLessThanOrEqual(10);
                expect(UI.totalUnexportedCount).toBe(100);
                expect(UI.buildBookmarkKeyCanonicalUrl("123456")).toBe("https://linux.do/t/123456");
            } finally {
                UI.bookmarks = origBookmarks;
                UI.selectedBookmarks = origSelected;
            }
        });
    });

    describe("IMP-H16: OperationLog batching eliminates O(N^2) JSON persistence inside batch loops", () => {
        afterEach(() => {
            const { OperationLog } = require("../src/security");
            OperationLog._batchDepth = 0;
            OperationLog._batchBuffer = [];
            OperationLog.clear();
        });

        it("batches 15 entries into a single Storage.set flush, auto-flushes guard.denied immediately, and preserves live getAll visibility", () => {
            const { OperationLog } = require("../src/security");
            const { Storage } = require("../src/storage");
            const { CONFIG } = require("../src/config");

            Storage.set(CONFIG.STORAGE_KEYS.ENABLE_AUDIT_LOG, true);
            OperationLog.clear();
            const setSpy = vi.spyOn(Storage, "set");

            OperationLog.beginBatch();
            for (let i = 0; i < 15; i++) {
                OperationLog.add({ operationName: `op-${i}`, status: "success" });
            }
            // 15 条 < 20 阈值，尚未落盘但 getAll 立即可见
            expect(setSpy).not.toHaveBeenCalled();
            expect(OperationLog.getAll().length).toBe(15);

            // guard.denied 必须立即落盘不延迟
            OperationLog.add({ audit_event: "guard.denied", operationName: "deletePage", status: "denied" });
            expect(setSpy).toHaveBeenCalledTimes(1);

            // 继续写 3 条，endBatch 时单次合并落盘
            for (let i = 0; i < 3; i++) {
                OperationLog.add({ operationName: `tail-${i}`, status: "success" });
            }
            expect(setSpy).toHaveBeenCalledTimes(1);
            OperationLog.endBatch();
            expect(setSpy).toHaveBeenCalledTimes(2);
            expect(OperationLog.getAll().length).toBe(19);
        });
    });
});

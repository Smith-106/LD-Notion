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
});

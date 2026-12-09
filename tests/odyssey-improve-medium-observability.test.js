import { describe, it, expect, vi, afterEach } from "vitest";

describe("odyssey-improve Medium Observability fixes (IMP-M15..M19)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-M15: BatchTrace auth-abort bulkSkipped count & BookmarkAutoImporter early trace init", () => {
        it("records exact bulkSkipped count on auth-abort and persists trace when setupDatabaseProperties fails early", async () => {
            const { BatchTrace } = require("../src/security/BatchTrace");
            const { BookmarkExporter } = require("../src/bridge/BookmarkExporter");
            const { BookmarkAutoImporter } = require("../src/bridge/BookmarkAutoImporter");
            const { NotionAPI } = require("../src/api");
            const { Storage, SyncState } = require("../src/storage");
            const { SyncLock } = require("../src/sync-lock");

            // 1. BatchTrace.record supports aggregate count
            const trace = BatchTrace.create({ operation: "exportBookmarks", itemTotal: 10 });
            BatchTrace.record(trace, { key: "bulk:7项未尝试", action: "export", status: "skipped", count: 7, reason: "认证中止整批" });
            expect(trace.counts.skipped).toBe(7);

            // 2. BookmarkAutoImporter persists trace even when setupDatabaseProperties throws early
            const persisted = [];
            vi.spyOn(BatchTrace, "persist").mockImplementation((t, status, extra) => {
                persisted.push({ t, status, extra });
                return t;
            });
            const { BookmarkBridge } = require("../src/bridge");
            vi.spyOn(BookmarkBridge, "isExtensionAvailable").mockReturnValue(true);
            vi.spyOn(BookmarkAutoImporter, "buildSettings").mockReturnValue({
                enabled: true,
                exportTargetType: "database",
                apiKey: "secret_k",
                databaseId: "db1",
            });
            BookmarkAutoImporter.lastRunAt = 0;
            BookmarkAutoImporter.isRunning = false;
            vi.spyOn(SyncLock, "acquireLease").mockResolvedValue({ owner: "o1", expiresAt: Date.now() + 60000 });
            vi.spyOn(SyncLock, "releaseLease").mockImplementation(() => {});
            vi.spyOn(SyncState, "updateBookmarkState").mockImplementation(() => {});
            vi.spyOn(BookmarkAutoImporter, "updateStatus").mockImplementation(() => {});
            vi.spyOn(BookmarkExporter, "setupDatabaseProperties").mockResolvedValue({
                success: false,
                error: "HTTP 401 unauthorized",
                isAuthTerminal: true,
                authCode: "unauthorized",
            });

            await BookmarkAutoImporter.run();
            expect(persisted.length).toBe(1);
            expect(persisted[0].status).toBe("failed");
            expect(persisted[0].t.errors[0]).toContain("数据库配置失败");
            expect(persisted[0].extra).toEqual({ created: 0, updated: 0, archived: 0, unchanged: 0, failed: 0, denied: 0 });
        });
    });
});

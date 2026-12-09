import { describe, it, expect, afterEach, vi } from "vitest";

describe("odyssey-improve High Reliability fixes", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-H04: SyncStateV2 silent stamps & SyncEngine applyRemote echo suppression", () => {
        it("skips save when settingsStamps unchanged and suppresses emit when silent:true", async () => {
            const { SyncStateV2 } = require("../src/storage/SyncState");
            const { on, off } = require("../src/coordination/event-bus");

            SyncStateV2._cache = null;
            SyncStateV2._dirty = false;
            SyncStateV2._emitOnFlush = false;
            const committedEvents = [];
            const handler = (ev) => committedEvents.push(ev);
            on("storage:state-committed", handler);
            try {
                const stampA = { k1: { h: "abc", t: "2026-01-01T00:00:00.000Z" } };
                SyncStateV2.setSettingsStamps(stampA, { silent: true });
                SyncStateV2.forceFlush();
                expect(committedEvents.length).toBe(0);

                // 再次写入相同 stamps 不触发脏标记与写入
                SyncStateV2.setSettingsStamps({ k1: { h: "abc", t: "2026-01-01T00:00:00.000Z" } });
                expect(SyncStateV2._dirty).toBe(false);
                SyncStateV2.forceFlush();
                expect(committedEvents.length).toBe(0);

                // 正常 watermark 更新仍正常触发 storage:state-committed
                SyncStateV2.updateSourceState("linuxdo", { lastOutcome: "success" });
                SyncStateV2.forceFlush();
                expect(committedEvents.length).toBe(1);
            } finally {
                off("storage:state-committed", handler);
            }
        });

        it("flushes SyncStateV2 inside applyRemote while _applyingRemote is true to suppress push echo", async () => {
            const { SyncEngine } = require("../src/sync/SyncEngine");
            const { Storage, DedupStore } = require("../src/storage");
            const { SyncStateV2 } = require("../src/storage/SyncState");
            const { OperationGuard, OperationLog } = require("../src/security");
            const { on, off } = require("../src/coordination/event-bus");

            SyncEngine.init({ Storage, SyncStateV2, DedupStore, OperationGuard, OperationLog, NotionAPI: {} });
            SyncStateV2._cache = null;
            SyncStateV2._dirty = false;
            SyncStateV2._emitOnFlush = false;
            const observedApplyingFlags = [];
            const handler = () => {
                observedApplyingFlags.push(SyncEngine._applyingRemote);
            };
            on("storage:state-committed", handler);
            try {
                SyncEngine.applyRemote({
                    dedupEntries: [],
                    watermarkWinners: [{
                        source: "linuxdo",
                        watermark: { time: "2026-06-01T00:00:00.000Z", ids: ["100"], epoch: 1 },
                    }],
                    settingsWinners: [],
                }, { SyncStateV2 });

                // 微任务排空后再确认没有延迟泄露事件
                await Promise.resolve();
                await Promise.resolve();
                expect(observedApplyingFlags.length).toBe(1);
                expect(observedApplyingFlags[0]).toBe(true);
                expect(SyncEngine._applyingRemote).toBe(false);
            } finally {
                off("storage:state-committed", handler);
            }
        });
    });

    describe("IMP-H05: Exporter.exportBookmarks outer try/finally guarantees SyncLock & lease cleanup on early throw", () => {
        it("clears SyncLock.isExporting when acquireLease throws", async () => {
            const { Exporter } = require("../src/export");
            const { SyncLock } = require("../src/sync-lock");

            SyncLock.isExporting = false;
            vi.spyOn(SyncLock, "acquireLease").mockRejectedValueOnce(new Error("lease storage boom"));

            await expect(Exporter.exportBookmarks([{ id: 1, title: "t1" }], { concurrency: 1 })).rejects.toThrow("lease storage boom");
            expect(SyncLock.isExporting).toBe(false);
        });

        it("releases lease, clears renewTimer, and resets SyncLock.isExporting when beginBatch throws", async () => {
            const { Exporter } = require("../src/export");
            const { SyncLock } = require("../src/sync-lock");
            const { DedupStore } = require("../src/storage");

            SyncLock.isExporting = false;
            const releaseSpy = vi.spyOn(SyncLock, "releaseLease").mockImplementation(() => {});
            vi.spyOn(SyncLock, "acquireLease").mockResolvedValueOnce({ owner: "test-owner" });
            vi.spyOn(DedupStore, "beginBatch").mockImplementationOnce(() => {
                throw new Error("beginBatch boom");
            });

            await expect(Exporter.exportBookmarks([{ id: 1, title: "t1" }], { concurrency: 1 })).rejects.toThrow("beginBatch boom");
            expect(SyncLock.isExporting).toBe(false);
            expect(releaseSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe("IMP-H06: DedupStore nested batch refcounting and try/finally cleanup", () => {
        it("keeps outer batch active across nested beginBatch/endBatch and cleans cache if flush throws", () => {
            const { DedupStore } = require("../src/storage/DedupStore");
            const src = "linuxdo";
            DedupStore.endBatch();

            const saveSpy = vi.spyOn(DedupStore, "_saveSet");
            DedupStore.beginBatch(src);
            DedupStore.markSeen(src, "outer-1");
            DedupStore.beginBatch(src);
            DedupStore.markSeen(src, "inner-1");
            DedupStore.endBatch(src);

            // 内层结束不应过早拆除批缓存或触发刷盘
            expect(DedupStore._batchGet(src)).toBeTruthy();
            expect(saveSpy).not.toHaveBeenCalled();

            // 外层结束触发单次落盘并清理槽
            DedupStore.endBatch(src);
            expect(DedupStore._batchGet(src)).toBeNull();
            expect(saveSpy).toHaveBeenCalledTimes(1);

            // 若 flushBatch 抛错，finally 仍必须清理残留批缓存
            DedupStore.beginBatch(src);
            DedupStore.markSeen(src, "err-1");
            vi.spyOn(DedupStore, "flushBatch").mockImplementationOnce(() => {
                throw new Error("quota exceeded");
            });
            expect(() => DedupStore.endBatch(src)).toThrow("quota exceeded");
            expect(DedupStore._batchGet(src)).toBeNull();
        });
    });

    describe("IMP-H07: SyncScheduler 32-bit timer clamp, auth-terminal no-retry, partial-fail retry & runUnifiedSyncNow error surfacing", () => {
        afterEach(() => {
            const { SyncScheduler } = require("../src/adapter/SyncScheduler");
            SyncScheduler.stopAll();
        });

        it("clamps setInterval delay to 2147483647ms for huge intervalMinutes", () => {
            const { SyncScheduler } = require("../src/adapter/SyncScheduler");
            const setIntSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(12345);
            vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});

            SyncScheduler.start("linuxdo", 999999);
            expect(setIntSpy).toHaveBeenCalledWith(expect.any(Function), 2147483647);
            SyncScheduler.stop("linuxdo");
        });

        it("skips retry on isAuthTerminal runner result and retries on failedCount > 0", async () => {
            const { SyncScheduler } = require("../src/adapter/SyncScheduler");
            const { AutoImporter } = require("../src/import");

            const retrySpy = vi.spyOn(SyncScheduler, "_scheduleRetry").mockImplementation(() => {});
            const cancelSpy = vi.spyOn(SyncScheduler, "_cancelRetry").mockImplementation(() => {});

            vi.spyOn(AutoImporter, "run").mockResolvedValueOnce({
                importedCount: 0,
                failedCount: 1,
                isAuthTerminal: true,
                errors: ["API token is invalid"],
            });
            await SyncScheduler._doSyncOnce("linuxdo");
            expect(retrySpy).not.toHaveBeenCalled();
            expect(cancelSpy).toHaveBeenCalledWith("linuxdo");

            vi.spyOn(AutoImporter, "run").mockResolvedValueOnce({
                importedCount: 1,
                failedCount: 2,
                isAuthTerminal: false,
                errors: [],
            });
            await SyncScheduler._doSyncOnce("linuxdo");
            expect(retrySpy).toHaveBeenCalledWith("linuxdo");
        });

        it("runUnifiedSyncNow merges returned errors/failedCount into syncErrors instead of falsely reporting all success", async () => {
            const { UI } = require("../src/ui/main-ui");
            const { Storage } = require("../src/storage");
            const { CONFIG } = require("../src/config");
            const { AutoImporter } = require("../src/import");

            vi.spyOn(Storage, "get").mockImplementation((k, d) => {
                if (k === CONFIG.STORAGE_KEYS.AUTO_IMPORT_ENABLED) return true;
                if (k === CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_ENABLED) return false;
                return d;
            });
            vi.spyOn(AutoImporter, "run").mockResolvedValueOnce({
                importedCount: 1,
                failedCount: 2,
                errors: ["HTTP 500"],
            });
            vi.spyOn(UI, "renderSyncCenterSummary").mockImplementation(() => {});
            vi.spyOn(UI, "buildUnifiedSyncModel").mockReturnValue({ issueCount: 1 });
            const statusSpy = vi.spyOn(UI, "showStatus").mockImplementation(() => {});

            await UI.runUnifiedSyncNow();
            expect(statusSpy).toHaveBeenCalledWith(expect.stringContaining("Linux.do 失败"), "error");
        });
    });
});

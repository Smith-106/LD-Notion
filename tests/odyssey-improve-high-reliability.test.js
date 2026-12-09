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
});

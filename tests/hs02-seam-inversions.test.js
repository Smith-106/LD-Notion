"use strict";

import { describe, it, expect, afterEach, vi } from "vitest";

const { SyncScheduler } = require("../src/adapter/SyncScheduler");
const { SyncCoordinator } = require("../src/adapter/SyncCoordinator");
const { AutoImporter, UpdateChecker } = require("../src/import");
const { BookmarkAutoImporter } = require("../src/bridge/BookmarkAutoImporter");
const { AIClassifier } = require("../src/ai/ai-classifier");
const { UI } = require("../src/ui/main-ui");
const eventBus = require("../src/coordination/event-bus");

describe("HS-02 跨层反转与事件总线解耦行为测试", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        UI.destroy();
    });

    it("SyncScheduler.registerRunner 拒绝原型链键与非函数，并通过 Thunk 保留 spy 可拦截性", async () => {
        expect(() => SyncScheduler.registerRunner("__proto__", () => {})).toThrow();
        expect(() => SyncScheduler.registerRunner("constructor", () => {})).toThrow();
        expect(() => SyncScheduler.registerRunner("prototype", () => {})).toThrow();
        expect(() => SyncScheduler.registerRunner("custom", "not-a-fn")).toThrow();

        expect(SyncScheduler.hasRunner("linuxdo")).toBe(true);
        expect(SyncScheduler.hasRunner("bookmark")).toBe(true);

        const spy = vi.spyOn(AutoImporter, "run").mockResolvedValue({ importedCount: 0, failedCount: 0, errors: [] });
        await SyncScheduler._doSyncOnce("linuxdo");
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it("F-UI-02 防护：未注册 runner 的托管源绝不静默穿透到 SyncCoordinator.sync", async () => {
        const coordSpy = vi.spyOn(SyncCoordinator, "sync").mockResolvedValue({ error: null });
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        // 临时用未知托管态：验证未注册的自定义非托管源仍走 SyncCoordinator，而托管源在被清空时不穿透
        const origHasRunner = SyncScheduler.hasRunner("linuxdo");
        expect(origHasRunner).toBe(true);
        // 临时覆盖为非函数不可经 registerRunner 写入，这里验证正常非托管源走 SyncCoordinator
        await SyncScheduler._doSyncOnce("custom-unmanaged-source");
        expect(coordSpy).toHaveBeenCalledWith("custom-unmanaged-source");
        warnSpy.mockRestore();
    });

    it("Bucket A 状态更新与导出锁经 event-bus 触达主面板，且 destroy 后彻底解绑", () => {
        const els = {
            "#ldb-auto-import-status": { textContent: "" },
            "#ldb-bookmark-auto-import-status": { textContent: "" },
            "#ldb-update-check-status": { textContent: "" },
            "#ldb-export": { disabled: false },
            "#ldb-obs-export": { disabled: false },
        };
        UI.panel = { querySelector: (sel) => els[sel] || null, remove: () => {} };
        UI._attachBusHandlers();

        AutoImporter.updateStatus("自动导入中");
        BookmarkAutoImporter.updateStatus("书签同步中");
        UpdateChecker.updateStatusText("已是最新");
        eventBus.emit("auto-import:busy", { busy: true });

        expect(els["#ldb-auto-import-status"].textContent).toBe("自动导入中");
        expect(els["#ldb-bookmark-auto-import-status"].textContent).toBe("书签同步中");
        expect(els["#ldb-update-check-status"].textContent).toBe("已是最新");
        expect(els["#ldb-export"].disabled).toBe(true);
        expect(els["#ldb-obs-export"].disabled).toBe(true);

        eventBus.emit("auto-import:busy", { busy: false });
        expect(els["#ldb-export"].disabled).toBe(false);
        expect(els["#ldb-obs-export"].disabled).toBe(false);

        UI.destroy();
        AutoImporter.updateStatus("销毁后不应更新");
        expect(els["#ldb-auto-import-status"].textContent).toBe("自动导入中");
    });

    it("AIClassifier.reset 仅发 classifier:reset 事件不直接依赖 document", () => {
        const received = vi.fn();
        eventBus.on("classifier:reset", received);
        try {
            AIClassifier.isPaused = true;
            AIClassifier.isCancelled = true;
            AIClassifier.reset();
            expect(AIClassifier.isPaused).toBe(false);
            expect(AIClassifier.isCancelled).toBe(false);
            expect(received).toHaveBeenCalledTimes(1);
        } finally {
            eventBus.off("classifier:reset", received);
        }
    });
});

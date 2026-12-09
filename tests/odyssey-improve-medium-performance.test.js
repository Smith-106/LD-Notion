import { describe, it, expect, vi, afterEach } from "vitest";

describe("odyssey-improve Medium Performance fixes (IMP-M10..M14)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-M10: ChatState & ChatUI skip redundant save/reflow on repeated processing updates", () => {
        it("skips ChatState.save() and DOM innerHTML/scrollHeight thrashing on processing -> processing ticks", () => {
            const { ChatState } = require("../src/ai");
            const { ChatUI } = require("../src/ui/ai-chat-ui");
            const { Storage } = require("../src/storage");

            const setSpy = vi.spyOn(Storage, "set").mockImplementation(() => {});
            ChatState.messages = [];
            ChatState.addMessage("assistant", "开始", "processing");
            expect(setSpy).toHaveBeenCalledTimes(1);

            let scrollReads = 0;
            let innerWrites = 0;
            const bubble = {
                className: "ldb-chat-bubble assistant processing",
                _html: '思考中<span class="ldb-typing-dots"><span></span><span></span><span></span></span>',
                get innerHTML() { return this._html; },
                set innerHTML(v) { innerWrites++; this._html = v; },
            };
            const origDoc = globalThis.document;
            globalThis.document = {
                querySelector: (sel) => (sel === "#ldb-chat-messages" ? {
                    querySelectorAll: () => [{ querySelector: () => bubble }],
                    get scrollHeight() { scrollReads++; return 200; },
                    scrollTop: 0,
                } : null),
            };
            try {
                ChatState.updateLastMessage("进度 1/10", "processing");
                ChatState.updateLastMessage("进度 2/10", "processing");
                expect(setSpy).toHaveBeenCalledTimes(1);
                expect(innerWrites).toBe(0);
                expect(scrollReads).toBe(0);

                ChatState.updateLastMessage("完成！", "complete");
                expect(setSpy).toHaveBeenCalledTimes(2);
                expect(innerWrites).toBe(1);
                expect(scrollReads).toBe(1);
            } finally {
                globalThis.document = origDoc;
            }
        });
    });

    describe("IMP-M11: extension GM_setValue equal-primitive short-circuit & bounded localWriteEchoes", () => {
        it("skips duplicate primitive storage writes and caps _localWriteEchoes queue length", async () => {
            const vm = require("vm");
            const { buildGmShim } = require("../scripts/build-extension");
            const setCalls = [];
            const sandbox = {
                console: { warn: () => {} },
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
                            get: (_k, cb) => cb({ sameKey: "hello" }),
                            set: (batch, cb) => { setCalls.push(batch); cb && cb(); },
                            remove: (_k, cb) => { cb && cb(); },
                        },
                        onChanged: { addListener: () => {} },
                    },
                    runtime: { onMessage: { addListener: () => {} }, sendMessage: () => {} },
                },
            };
            vm.createContext(sandbox);
            vm.runInContext(buildGmShim("3.17.0"), sandbox);
            await sandbox._gmInitStorage();

            // Equal primitive write short-circuits
            sandbox.GM_setValue("sameKey", "hello");
            await new Promise((r) => setTimeout(r, 5));
            expect(setCalls.length).toBe(0);

            // Changed value writes once
            sandbox.GM_setValue("sameKey", "world");
            await new Promise((r) => setTimeout(r, 5));
            expect(setCalls.length).toBe(1);

            // Bounded echo queue under burst writes
            for (let i = 0; i < 60; i++) {
                sandbox._recordLocalEcho("burstKey", true, i);
            }
            const qLen = vm.runInContext("_localWriteEchoes['burstKey'].length", sandbox);
            expect(qLen).toBeLessThanOrEqual(32);
        });
    });

    describe("IMP-M12: GenericUI lazy panel creation & PanelResize batched layout reads/DOM mount", () => {
        it("defers GenericUI.createPanel until first togglePanel/showStatus and reads offsetWidth/Height once in PanelResize", () => {
            const { GenericUI } = require("../src/ui/generic-ui");
            const { PanelResize } = require("../src/ui/panel-resize");

            const origDoc = globalThis.document;
            const origWin = globalThis.window;
            const origPanel = GenericUI.panel;
            try {
                GenericUI.panel = null;
                const injectSpy = vi.spyOn(GenericUI, "injectStyles").mockImplementation(() => {});
                const floatSpy = vi.spyOn(GenericUI, "createFloatButton").mockImplementation(() => {});
                const createPanelSpy = vi.spyOn(GenericUI, "createPanel").mockImplementation(() => {
                    GenericUI.panel = {
                        style: { display: "none" },
                        offsetHeight: 300,
                        classList: { contains: () => false, add: () => {}, remove: () => {} },
                        setAttribute: () => {},
                        querySelector: () => ({ setAttribute: () => {}, textContent: "", className: "" }),
                    };
                });
                const resizeSpy = vi.spyOn(PanelResize, "makeResizable").mockImplementation(() => {});

                globalThis.document = { body: {}, addEventListener: () => {} };
                GenericUI.init();
                expect(injectSpy).toHaveBeenCalledTimes(1);
                expect(floatSpy).toHaveBeenCalledTimes(1);
                expect(createPanelSpy).toHaveBeenCalledTimes(0);
                expect(resizeSpy).toHaveBeenCalledTimes(0);

                // Closing when not yet created stays lazy
                GenericUI.togglePanel(false);
                expect(createPanelSpy).toHaveBeenCalledTimes(0);

                // First showStatus triggers ensurePanel once
                GenericUI.showStatus("ready", "info");
                expect(createPanelSpy).toHaveBeenCalledTimes(1);
                expect(resizeSpy).toHaveBeenCalledTimes(1);

                // PanelResize reads offsetWidth/offsetHeight once across 3 edges & mounts via single fragment appendChild
                resizeSpy.mockRestore();
                vi.spyOn(PanelResize, "injectStyles").mockImplementation(() => {});
                let widthReads = 0;
                let heightReads = 0;
                const appended = [];
                const fragChildren = [];
                globalThis.window = { innerHeight: 1000 };
                globalThis.document = {
                    createDocumentFragment: () => ({
                        _isFrag: true,
                        appendChild: (c) => fragChildren.push(c),
                    }),
                    createElement: () => ({
                        setAttribute: () => {},
                        addEventListener: () => {},
                        style: {},
                    }),
                    addEventListener: () => {},
                };
                const targetEl = {
                    nodeType: 1,
                    style: {},
                    get offsetWidth() { widthReads++; return 360; },
                    get offsetHeight() { heightReads++; return 480; },
                    appendChild: (node) => appended.push(node),
                };
                PanelResize.makeResizable(targetEl, { edges: ["l", "t", "tl"], minWidth: 260, minHeight: 200 });
                expect(widthReads).toBe(1);
                expect(heightReads).toBe(1);
                expect(appended.length).toBe(1);
                expect(appended[0]._isFrag).toBe(true);
                expect(fragChildren.length).toBe(3);
            } finally {
                GenericUI.panel = origPanel;
                globalThis.document = origDoc;
                globalThis.window = origWin;
            }
        });
    });

    describe("IMP-M13: SyncStateV2 hoisted watermark parsing & Set ID lookup", () => {
        it("calls normalizeWatermark once per filterItems/filterOrderedItems call and filters boundary ties accurately", () => {
            const { SyncStateV2 } = require("../src/storage/SyncState");
            const normSpy = vi.spyOn(SyncStateV2, "normalizeWatermark");
            const watermark = { time: "2026-01-02T00:00:00.000Z", ids: ["a", "b"] };
            const items = [
                { id: "c", time: "2026-01-03T00:00:00.000Z" },
                { id: "d", time: "2026-01-02T00:00:00.000Z" },
                { id: "a", time: "2026-01-02T00:00:00.000Z" },
                { id: "old", time: "2026-01-01T00:00:00.000Z" },
            ];
            const filtered = SyncStateV2.filterItems(items, watermark, (x) => x.time, (x) => x.id);
            expect(filtered.map((x) => x.id)).toEqual(["c", "d"]);
            expect(normSpy).toHaveBeenCalledTimes(1);

            normSpy.mockClear();
            const ordered = SyncStateV2.filterOrderedItems(items, watermark, (x) => x.time, (x) => x.id);
            expect(ordered.map((x) => x.id)).toEqual(["c", "d"]);
            expect(normSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe("IMP-M14: BookmarkExporter.flushExported single post-rebase eviction & fast-path normalized keys", () => {
        it("calls _evictByCapacity once, skips duplicate pending===cache scan, and fast-paths canonical URLs", () => {
            const { BookmarkExporter } = require("../src/bridge/BookmarkExporter");
            const { Storage } = require("../src/storage");
            const { Utils } = require("../src/utils");
            const { CONFIG } = require("../src/config");

            const store = new Map();
            store.set(CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED, JSON.stringify({
                "https://example.com/a": 100,
                "https://Example.com/raw/?utm_source=x#top": 150,
            }));
            vi.spyOn(Storage, "get").mockImplementation((k, def) => (store.has(k) ? store.get(k) : def));
            vi.spyOn(Storage, "set").mockImplementation((k, v) => { store.set(k, v); });

            const evictSpy = vi.spyOn(BookmarkExporter, "_evictByCapacity");
            const normSpy = vi.spyOn(Utils, "normalizeDedupUrl");
            const cache = { "https://example.com/a": 200, "https://example.com/b/page.html": 300 };
            BookmarkExporter._exportedCache = cache;

            BookmarkExporter.flushExported(cache);
            expect(evictSpy).toHaveBeenCalledTimes(1);
            // Only the 1 non-canonical URL needed normalizeDedupUrl; canonical keys took fast path
            expect(normSpy).toHaveBeenCalledTimes(1);
            const saved = JSON.parse(store.get(CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED));
            expect(saved["https://example.com/a"]).toBe(200);
            expect(saved["https://example.com/b/page.html"]).toBe(300);
            expect(saved["https://example.com/raw"]).toBe(150);
            BookmarkExporter._exportedCache = null;
        });
    });
});

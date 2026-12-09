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
});

"use strict";

import { describe, it, expect, afterEach, vi } from "vitest";

const { ChatState } = require("../src/ai/index.js");
const { ChatUI } = require("../src/ui/ai-chat-ui.js");

describe("Odyssey Improve Critical 回归测试 (IMP-C01..IMP-C02)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ChatState.messages = [];
    });

    it("IMP-C01: ChatState.addMessage/updateLastMessage/clear 不抛 ChatUI ReferenceError 并经事件总线通知 UI", () => {
        const renderSpy = vi.spyOn(ChatUI, "renderMessages").mockImplementation(() => {});
        const patchSpy = vi.spyOn(ChatUI, "_patchLastBubble").mockReturnValue(true);

        const msg = ChatState.addMessage("user", "hello", "complete");
        expect(msg.content).toBe("hello");
        expect(renderSpy).toHaveBeenCalledTimes(1);

        ChatState.updateLastMessage("updated", "complete");
        expect(patchSpy).toHaveBeenCalledTimes(1);
        expect(renderSpy).toHaveBeenCalledTimes(1);

        patchSpy.mockReturnValue(false);
        ChatState.updateLastMessage("fallback", "complete");
        expect(renderSpy).toHaveBeenCalledTimes(2);

        ChatState.clear();
        expect(ChatState.messages).toEqual([]);
        expect(renderSpy).toHaveBeenCalledTimes(3);
    });
});

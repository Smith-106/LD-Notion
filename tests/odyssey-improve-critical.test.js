"use strict";

import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const { ChatState } = require("../src/ai/index.js");
const { ChatUI } = require("../src/ui/ai-chat-ui.js");
const { buildBackgroundScript } = require("../scripts/build-extension.js");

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

    it("IMP-C02: MV3 扩展 background.js ensureFolder 解析 parentIdRef 支持嵌套整理文件夹", async () => {
        const bgSource = buildBackgroundScript();
        let messageListener = null;
        const created = [];
        const moved = [];
        let nextId = 100;
        const sandbox = {
            console,
            URL,
            AbortController,
            setTimeout,
            clearTimeout,
            chrome: {
                runtime: {
                    onMessage: { addListener: (fn) => { messageListener = fn; } },
                },
                bookmarks: {
                    getChildren: async (parentId) => {
                        if (!parentId) throw new Error("parentId undefined");
                        return [];
                    },
                    create: async ({ parentId, title }) => {
                        const node = { id: `folder-${nextId++}`, parentId, title };
                        created.push(node);
                        return node;
                    },
                    move: async (id, dest) => {
                        moved.push({ id, ...dest });
                        return { id, ...dest };
                    },
                },
            },
        };
        vm.runInNewContext(bgSource, sandbox);
        expect(typeof messageListener).toBe("function");

        const resp = await new Promise((resolve) => {
            messageListener(
                {
                    type: "LD_NOTION_BOOKMARKS",
                    payload: {
                        action: "organize",
                        operations: [
                            { action: "ensureFolder", ref: "organize-root", parentId: "1", title: "LD-Notion 整理" },
                            { action: "ensureFolder", ref: "folder-dup", parentIdRef: "organize-root", title: "重复书签" },
                            { action: "move", id: "bm-99", parentIdRef: "folder-dup" },
                            { action: "ensureFolder", ref: "bad", parentIdRef: "missing-ref", title: "孤儿" },
                        ],
                    },
                },
                { url: "https://linux.do/u/demo/activity/bookmarks" },
                resolve
            );
        });
        expect(resp.success).toBe(true);
        expect(resp.data[0].ok).toBe(true);
        expect(resp.data[1].ok).toBe(true);
        expect(resp.data[2].ok).toBe(true);
        expect(resp.data[3].ok).toBe(false);
        expect(resp.data[3].error).toBe("folder-parent-missing");
        expect(created[1].parentId).toBe(created[0].id);
        expect(moved[0]).toEqual({ id: "bm-99", parentId: created[1].id });
    });
});

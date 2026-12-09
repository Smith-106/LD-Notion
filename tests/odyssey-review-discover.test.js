"use strict";

import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";

const { NotionAPI } = require("../src/api");
const { SyncLedger } = require("../src/sync/SyncLedger");
const { SyncRateLimiter } = require("../src/sync/SyncRateLimiter");
const readTools = require("../src/ai/tools/read-tools");

const ROOT = path.resolve(__dirname, "..");

describe("Odyssey Review Generalize/Discover 兄弟缺陷回归测试 (DISC-01..DISC-03)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("DISC-01: export-bindings.js Obsidian 图片下载经共享 downloadVerifiedImageBlob 统一校验 finalUrl SSRF", () => {
        const src = fs.readFileSync(path.join(ROOT, "src/ui/events/export-bindings.js"), "utf8");
        expect(src).toContain("图片重定向目标未通过安全校验");
        const downloadCalls = src.match(/downloadVerifiedImageBlob\(/g) || [];
        expect(downloadCalls.length).toBeGreaterThanOrEqual(2);
    });

    it("DISC-02: events.js 不再存在未挂 .catch() 的 void UICommandService.execute 调用", () => {
        const src = fs.readFileSync(path.join(ROOT, "src/ui/events.js"), "utf8");
        expect(src).not.toMatch(/void\s+UICommandService\.execute\(/);
    });

    it("DISC-03: SyncLedger.pullRows 在 A->B->A 多跳游标环与空页死循环下安全终止", async () => {
        vi.spyOn(SyncRateLimiter, "selfAcquire").mockResolvedValue();
        vi.spyOn(SyncRateLimiter, "acquire").mockResolvedValue();

        // A -> B -> A 两跳循环
        const cursors = ["cA", "cB", "cA", "cB"];
        let idx = 0;
        const mockNotionAPI = {
            queryDatabase: vi.fn(async () => ({
                results: [],
                has_more: true,
                next_cursor: cursors[idx++ % cursors.length],
            })),
        };
        const rows = await SyncLedger.pullRows({
            NotionAPI: mockNotionAPI,
            apiKey: "secret_test",
            databaseId: "db-sync",
        });
        expect(rows).toEqual([]);
        // 第 1 次返回 cA，第 2 次返回 cB，第 3 次返回 cA（已在 seenCursors）立即退出 → 共 3 次调用
        expect(mockNotionAPI.queryDatabase).toHaveBeenCalledTimes(3);
    });

    it("DISC-03: read-tools search_workspace 在重复游标时立即跳出，不再浪费 10 次分页请求", async () => {
        const searchSpy = vi.spyOn(NotionAPI, "search").mockResolvedValue({
            results: [{ id: "page-1", object: "page", properties: {} }],
            has_more: true,
            next_cursor: "loop-cursor",
        });
        await readTools.search_workspace.execute({ query: "test" }, { notionApiKey: "secret_test" });
        // 第 1 页加入 loop-cursor，第 2 页再次遇到 loop-cursor 即停 → 共 2 次调用而非 10 次
        expect(searchSpy).toHaveBeenCalledTimes(2);
    });

    it("DISC-03: read-tools query_database 在重复游标时立即跳出并标记截断告警", async () => {
        const querySpy = vi.spyOn(NotionAPI, "queryDatabase").mockResolvedValue({
            results: [{ id: "p-1", properties: {} }],
            has_more: true,
            next_cursor: "dup-cursor",
        });
        const out = await readTools.query_database.execute(
            { limit: 5 },
            { notionApiKey: "secret_test", notionDatabaseId: "db-12345678901234567890123456789012" }
        );
        expect(querySpy).toHaveBeenCalledTimes(2);
        expect(out.text).toContain("可能不完整");
    });
});

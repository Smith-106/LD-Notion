import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// R1 批量级回归：exportBookmarks 批量导出时，每项正文 blocks 必须到达各自 /pages 请求
//（exportBookmarks→exportTopic→createDatabasePage children 端到端透传）。
// 夹具：SyncLock 内存租约（沿用 export-bookmarks-concurrency 用例模式）；
// fetchAllPosts/buildContentBlocks/NotionAPI.request 打桩；
// filterPosts/GuardedWrite/OperationGuard/Storage 账本走真实。

vi.mock("../src/sync-lock", () => ({
    SyncLock: {
        _exporting: false,
        get isExporting() {
            return this._exporting;
        },
        set isExporting(val) {
            this._exporting = Boolean(val);
        },
        acquireLease: async () => ({ owner: "test-owner", expiresAt: Date.now() + 60000 }),
        renewLease: () => true,
        releaseLease: () => {},
    },
}));

const { Exporter, LinuxDoAPI } = require("../src/export");
const { NotionAPI } = require("../src/api");

describe("R1: exportBookmarks 批量每项正文透传到各自 /pages", () => {
    const saved = {};
    let pageCalls;

    beforeEach(() => {
        pageCalls = [];
        Exporter.reset();
        saved.fetchAllPosts = LinuxDoAPI.fetchAllPosts;
        saved.buildContentBlocks = Exporter.buildContentBlocks;
        saved.request = NotionAPI.request;
        LinuxDoAPI.fetchAllPosts = async (topicId) => ({
            topic: {
                topicId,
                title: `帖子${topicId}`,
                url: `https://linux.do/t/${topicId}`,
                opUsername: "op",
                categoryName: "",
                tags: [],
            },
            posts: [{
                post_number: 1,
                username: "op",
                name: "楼主",
                cooked: `<p>body-${topicId}</p>`,
                created_at: "2026-01-01T00:01:00.000Z",
            }],
        });
        Exporter.buildContentBlocks = (posts, topic) => posts.map((p) => ({
            type: "paragraph",
            paragraph: { rich_text: [{ type: "text", text: { content: `正文:${topic.title}#${p.post_number}` } }] },
        }));
        NotionAPI.request = async (method, endpoint, data) => {
            pageCalls.push({ method, endpoint, data });
            return { id: `p-${pageCalls.length}` };
        };
    });

    afterEach(() => {
        LinuxDoAPI.fetchAllPosts = saved.fetchAllPosts;
        Exporter.buildContentBlocks = saved.buildContentBlocks;
        NotionAPI.request = saved.request;
        Exporter.reset();
    });

    it("2 收藏并发导出：各 1 次 POST /pages，children 携带各自正文", async () => {
        const bookmarks = [
            { topic_id: "batch-1", title: "帖子batch-1" },
            { topic_id: "batch-2", title: "帖子batch-2" },
        ];
        const settings = {
            apiKey: "k",
            liveApiKey: "k",
            databaseId: "db-1",
            exportTargetType: "database",
            imgMode: "link",
            concurrency: 2,
            rangeStart: 1,
            rangeEnd: 999999,
        };
        const results = await Exporter.exportBookmarks(bookmarks, settings, undefined, 0);
        expect(results.success).toHaveLength(2);
        expect(results.failed).toHaveLength(0);
        const pagePosts = pageCalls.filter((c) => c.method === "POST" && c.endpoint === "/pages");
        expect(pagePosts).toHaveLength(2);
        const bodies = pagePosts.map((c) => c.data?.children?.[0]?.paragraph?.rich_text?.[0]?.text?.content);
        expect(bodies).toContain("正文:帖子batch-1#1");
        expect(bodies).toContain("正文:帖子batch-2#1");
    });
});

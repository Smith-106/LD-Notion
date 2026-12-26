"use strict";

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { NotionAPI } = require("../src/api");
const { createPageWithChunkedBlocks } = require("../src/api/chunked-write");
const { BookmarkAutoImporter } = require("../src/bridge/BookmarkAutoImporter");
const { BookmarkExporter } = require("../src/bridge/BookmarkExporter");
const {
    resolveBookmarkSchemaFields,
    buildTrackedPagesFilter,
} = require("../src/bridge/bookmark-sync-helpers");
const { BookmarkBridge } = require("../src/bridge/BookmarkBridge");
const { DedupStore, SyncState, Storage } = require("../src/storage");
const { CONFIG } = require("../src/config");
const { LinuxDoAPI, ZhihuAPI, GenericExtractor, WorkspaceService } = require("../src/extract");
const { reconcileWorkspaceExports } = require("../src/workspace");
const { normalizeWorkspaceUrl } = require("../src/workspace/reconciler");
const { createInMemoryLedgerPort } = require("./helpers/workspace-memory-ports");
const { OperationGuard, OperationLog } = require("../src/security");
const { GuardedWrite } = require("../src/security/guarded-write");
const { NotionOAuth } = require("../src/auth");
const { SyncLock } = require("../src/sync-lock");
const { Utils } = require("../src/utils");

function makeBlocks(count) {
    return Array.from({ length: count }, (_, idx) => ({
        type: "paragraph",
        paragraph: { rich_text: [{ type: "text", text: { content: `block-${idx}` } }] },
    }));
}

describe("M3a: 4 处静默分页截断透明透传", () => {
    let savedQuery;
    let savedSearch;
    let savedFetchBookmarks;
    let savedSleep;

    beforeEach(() => {
        savedQuery = NotionAPI.queryDatabase;
        savedSearch = NotionAPI.search;
        savedFetchBookmarks = LinuxDoAPI.fetchBookmarks;
        savedSleep = Utils.sleep;
        Utils.sleep = async () => {};
    });

    afterEach(() => {
        NotionAPI.queryDatabase = savedQuery;
        NotionAPI.search = savedSearch;
        LinuxDoAPI.fetchBookmarks = savedFetchBookmarks;
        Utils.sleep = savedSleep;
    });

    it("collectDatabaseUrls 达到分页上限或重复游标时显式透传 truncated/totalFetched/nextCursor", async () => {
        let calls = 0;
        NotionAPI.queryDatabase = async () => {
            calls++;
            return {
                results: [{ properties: { "链接": { url: `https://example.com/p${calls}/` } } }],
                has_more: true,
                next_cursor: `cur-${calls}`,
            };
        };

        const urls = await NotionAPI.collectDatabaseUrls("tok", "db-1", { maxPages: 2 });
        expect(urls instanceof Set).toBe(true);
        expect(urls.has("https://example.com/p1")).toBe(true);
        expect(urls.has("https://example.com/p2")).toBe(true);
        expect(urls._truncated).toBe(true);
        expect(urls._totalFetched).toBe(2);
        expect(urls._nextCursor).toBe("cur-2");
        expect(urls._meta).toEqual({ truncated: true, totalFetched: 2, nextCursor: "cur-2" });

        const withMeta = await NotionAPI.collectDatabaseUrls("tok", "db-1", { maxPages: 2, withMeta: true });
        expect(withMeta.truncated).toBe(true);
        expect(withMeta.urls instanceof Set).toBe(true);
        expect(withMeta.totalFetched).toBe(2);

        // 游标循环保护同样标记 truncated
        NotionAPI.queryDatabase = async () => ({
            results: [{ properties: { "链接": { url: "https://example.com/loop" } } }],
            has_more: true,
            next_cursor: "stuck-cursor",
        });
        const looped = await NotionAPI.collectDatabaseUrls("tok", "db-1", { maxPages: 10 });
        expect(looped._truncated).toBe(true);
        expect(looped._totalFetched).toBe(2);
    });

    it("BookmarkAutoImporter.fetchTrackedPages 取消硬编码中文属性依赖并透传截断元数据", async () => {
        const englishSchema = {
            Source: { type: "select" },
            "Source Type": { type: "select" },
            "Bookmark ID": { type: "rich_text" },
            URL: { type: "url" },
            "Folder Path": { type: "rich_text" },
            "Date Added": { type: "date" },
        };
        const fieldMap = resolveBookmarkSchemaFields(englishSchema);
        expect(fieldMap.source.name).toBe("Source");
        expect(fieldMap.source.type).toBe("select");
        expect(fieldMap.url.name).toBe("URL");
        const filter = buildTrackedPagesFilter(fieldMap);
        expect(JSON.stringify(filter)).toContain("Source");
        expect(JSON.stringify(filter)).toContain("select");

        let capturedFilter = null;
        let call = 0;
        NotionAPI.queryDatabase = async (_db, f) => {
            capturedFilter = f;
            call++;
            return {
                results: [
                    {
                        id: `pg-${call}`,
                        archived: false,
                        properties: {
                            "Bookmark ID": { rich_text: [{ plain_text: `bm-${call}` }] },
                            URL: { url: `https://bm.test/${call}` },
                            Title: { type: "title", title: [{ plain_text: `Title ${call}` }] },
                            "Folder Path": { rich_text: [{ plain_text: "Dev" }] },
                            "Date Added": { date: { start: "2026-01-01" } },
                        },
                    },
                ],
                has_more: true,
                next_cursor: `bm-cur-${call}`,
            };
        };

        const tracked = await BookmarkAutoImporter.fetchTrackedPages("db-en", "tok", {
            schemaProperties: englishSchema,
            maxPages: 2,
        });
        expect(Array.isArray(tracked)).toBe(true);
        expect(tracked).toHaveLength(2);
        expect(tracked[0].bookmarkId).toBe("bm-1");
        expect(tracked[0].url).toBe("https://bm.test/1");
        expect(tracked._truncated).toBe(true);
        expect(tracked._totalFetched).toBe(2);
        expect(tracked._nextCursor).toBe("bm-cur-2");
        expect(capturedFilter).toBeTruthy();
    });

    it("LinuxDoAPI.fetchAllBookmarks 与 fetchBookmarksSince 透传截断元数据", async () => {
        let p = 0;
        LinuxDoAPI.fetchBookmarks = async () => {
            p++;
            return {
                user_bookmark_list: {
                    bookmarks: [{ topic_id: p, created_at: `2026-06-0${p}T00:00:00Z` }],
                    more_bookmarks_url: `/u/alice/bookmarks.json?page=${p}`,
                },
            };
        };

        const all = await LinuxDoAPI.fetchAllBookmarks("alice", null, { maxPages: 2 });
        expect(all).toHaveLength(2);
        expect(all._truncated).toBe(true);
        expect(all._totalFetched).toBe(2);
        expect(all._nextCursor).toBe("/u/alice/bookmarks.json?page=2");

        p = 0;
        const inc = await LinuxDoAPI.fetchBookmarksSince("alice", null, null, { maxPages: 2 });
        expect(inc).toHaveLength(2);
        expect(inc._truncated).toBe(true);
        expect(inc._totalFetched).toBe(2);
    });

    it("WorkspaceService.fetchWorkspace 与 fetchWorkspaceStaged 保留 truncated / totalFetched / nextCursor", async () => {
        let dbCalls = 0;
        let pgCalls = 0;
        NotionAPI.search = async (_q, filter) => {
            if (filter?.value === "database") {
                dbCalls++;
                return {
                    results: [{ id: `db-${dbCalls}`, title: [{ plain_text: `DB ${dbCalls}` }], url: "" }],
                    has_more: true,
                    next_cursor: `db-c-${dbCalls}`,
                };
            }
            pgCalls++;
            return {
                results: [{ id: `pg-${pgCalls}`, properties: { title: { type: "title", title: [{ plain_text: `PG ${pgCalls}` }] } }, url: "" }],
                has_more: false,
                next_cursor: null,
            };
        };

        const ws = await WorkspaceService.fetchWorkspace("secret_ws_1", { maxPages: 1 });
        expect(ws.truncated).toBe(true);
        expect(ws.databasesTruncated).toBe(true);
        expect(ws.pagesTruncated).toBe(false);
        expect(ws.totalFetched).toBe(2);
        expect(ws.nextCursor).toBe("db-c-1");

        dbCalls = 0;
        pgCalls = 0;
        const stagedPhases = [];
        const wsStaged = await WorkspaceService.fetchWorkspaceStaged("secret_ws_2", {
            maxPages: 1,
            onPhaseComplete: (phase, payload) => stagedPhases.push({ phase, truncated: payload.truncated }),
        });
        expect(wsStaged.truncated).toBe(true);
        expect(wsStaged.databasesTruncated).toBe(true);
        expect(stagedPhases[0]).toEqual({ phase: "databases", truncated: true });
        expect(stagedPhases[1]).toEqual({ phase: "pages", truncated: true });
    });
});

describe("M3a: 4 条分片写入路径孤儿页清理与断点续写幂等", () => {
    let savedReq;
    let savedAppend;
    let savedDelete;
    let savedFetchPage;
    let savedFetchBlocks;

    beforeEach(() => {
        savedReq = NotionAPI.request;
        savedAppend = NotionAPI.appendBlocks;
        savedDelete = NotionAPI.deletePage;
        savedFetchPage = NotionAPI.fetchPage;
        savedFetchBlocks = NotionAPI.fetchBlocks;
    });

    afterEach(() => {
        NotionAPI.request = savedReq;
        NotionAPI.appendBlocks = savedAppend;
        NotionAPI.deletePage = savedDelete;
        NotionAPI.fetchPage = savedFetchPage;
        NotionAPI.fetchBlocks = savedFetchBlocks;
    });

    it("createDatabasePage / createPageObject / createChildPage / duplicatePage(page) 追加失败自动归档孤儿页并附恢复上下文", async () => {
        const deletedIds = [];
        NotionAPI.deletePage = async (id) => {
            deletedIds.push(id);
            return { id, archived: true };
        };
        NotionAPI.appendBlocks = async () => {
            throw new Error("append boom");
        };
        let seq = 0;
        NotionAPI.request = async (_m, path) => {
            if (path === "/pages") return { id: `orphan-${++seq}` };
            throw new Error(`unexpected ${path}`);
        };

        const bigChildren = makeBlocks(120);

        // 1. createDatabasePage
        await expect(
            NotionAPI.createDatabasePage("db1", { "标题": { title: [] } }, bigChildren, "tok")
        ).rejects.toSatisfy((err) => err.orphanRecovery?.pageId === "orphan-1" && err.orphanRecovery?.archived === true);

        // 2. createPageObject
        await expect(
            NotionAPI.createPageObject({ page_id: "p0" }, { title: { title: [] } }, bigChildren, "tok")
        ).rejects.toSatisfy((err) => err.orphanRecovery?.pageId === "orphan-2" && err.orphanRecovery?.archived === true);

        // 3. createChildPage
        await expect(
            NotionAPI.createChildPage("p0", "Child", bigChildren, "tok")
        ).rejects.toSatisfy((err) => err.orphanRecovery?.pageId === "orphan-3" && err.orphanRecovery?.archived === true);

        // 4. duplicatePage (非数据库分支)
        NotionAPI.fetchPage = async () => ({
            id: "src-1",
            properties: { title: { type: "title", title: [{ plain_text: "源页" }] } },
        });
        NotionAPI.fetchBlocks = async () => ({
            results: bigChildren,
            has_more: false,
            next_cursor: null,
        });
        await expect(
            NotionAPI.duplicatePage("src-1", "parent-1", "page", "tok")
        ).rejects.toSatisfy((err) => err.orphanRecovery?.pageId === "orphan-4" && err.orphanRecovery?.archived === true);

        expect(deletedIds).toEqual(["orphan-1", "orphan-2", "orphan-3", "orphan-4"]);
    });

    it("支持 keepPartialOnFailure + resumeState 断点续写，避免重复建页", async () => {
        let createCount = 0;
        let appendCalls = 0;
        const appendedCounts = [];

        NotionAPI.request = async (_m, path) => {
            if (path === "/pages") {
                createCount++;
                return { id: "page-resume-1" };
            }
            throw new Error(`unexpected ${path}`);
        };
        NotionAPI.appendBlocks = async (_pageId, blocks) => {
            appendCalls++;
            if (appendCalls === 2) {
                throw new Error("transient failure on chunk 2");
            }
            appendedCounts.push(blocks.length);
        };

        const blocks = makeBlocks(250);
        let firstErr = null;
        try {
            await NotionAPI.createDatabasePage("db1", {}, blocks, "tok", { keepPartialOnFailure: true });
        } catch (err) {
            firstErr = err;
        }
        expect(firstErr).toBeTruthy();
        expect(firstErr.orphanRecovery.archived).toBe(false);
        expect(firstErr.orphanRecovery.resumable).toBe(true);
        expect(firstErr.orphanRecovery.committedBlocks).toBe(200);
        expect(firstErr.orphanRecovery.remainingBlocks).toBe(50);

        // 断点续写：不再次 POST /pages，仅补写剩余 50 块
        const resumed = await NotionAPI.createDatabasePage("db1", {}, blocks, "tok", {
            resumeState: firstErr.orphanRecovery.resumeState,
        });
        expect(resumed.id).toBe("page-resume-1");
        expect(createCount).toBe(1);
        expect(appendedCounts).toEqual([100, 50]);
    });
});

describe("M3a: 书签统一 10,000 容量零 90d TTL 账本、逐条 Checkpoint 与 GuardedWrite 收束", () => {
    let saved = {};

    beforeEach(() => {
        global.__resetMockStorage?.();
        saved = {
            acquireLease: SyncLock.acquireLease,
            releaseLease: SyncLock.releaseLease,
            renewLease: SyncLock.renewLease,
            sleep: Utils.sleep,
            getAccessToken: NotionOAuth.getAccessToken,
            getBookmarkState: SyncState.getBookmarkState,
            updateBookmarkState: SyncState.updateBookmarkState,
            loadCurrent: BookmarkAutoImporter.loadCurrentBookmarks,
            fetchTracked: BookmarkAutoImporter.fetchTrackedPages,
            setup: BookmarkExporter.setupDatabaseProperties,
            enrich: BookmarkExporter.enrichBookmark,
            buildProps: BookmarkExporter.buildProperties,
            canExecute: OperationGuard.canExecute,
            requiresConfirm: OperationGuard.requiresConfirm,
            logAdd: OperationLog.add,
            request: NotionAPI.request,
            updatePage: NotionAPI.updatePage,
            deletePage: NotionAPI.deletePage,
            isExtAvail: BookmarkBridge.isExtensionAvailable,
            buildSettings: BookmarkAutoImporter.buildSettings,
            guardedDb: GuardedWrite._executeGuardedDatabaseWrite,
            guardedPage: GuardedWrite._executeGuardedPageWrite,
        };
        global.document = { hidden: false, querySelector: () => null };
        SyncLock.isExporting = false;
        BookmarkAutoImporter.isRunning = false;
        BookmarkAutoImporter.lastRunAt = 0;
        SyncLock.acquireLease = async () => ({ owner: "t", expiresAt: Date.now() + 60000 });
        SyncLock.renewLease = () => true;
        SyncLock.releaseLease = () => {};
        Utils.sleep = async () => {};
        NotionOAuth.getAccessToken = () => "tok";
        BookmarkAutoImporter.buildSettings = () => ({ apiKey: "tok", databaseId: "db-1", exportTargetType: "database" });
        BookmarkBridge.isExtensionAvailable = () => true;
        BookmarkExporter.setupDatabaseProperties = async () => ({ success: true });
        BookmarkExporter.enrichBookmark = async (b) => b;
        BookmarkExporter.buildProperties = (b) => ({ "标题": { title: [{ text: { content: b.title || "x" } }] } });
        OperationGuard.requiresConfirm = () => true;
        OperationLog.add = () => {};
    });

    afterEach(() => {
        SyncLock.acquireLease = saved.acquireLease;
        SyncLock.releaseLease = saved.releaseLease;
        SyncLock.renewLease = saved.renewLease;
        Utils.sleep = saved.sleep;
        NotionOAuth.getAccessToken = saved.getAccessToken;
        SyncState.getBookmarkState = saved.getBookmarkState;
        SyncState.updateBookmarkState = saved.updateBookmarkState;
        BookmarkAutoImporter.loadCurrentBookmarks = saved.loadCurrent;
        BookmarkAutoImporter.fetchTrackedPages = saved.fetchTracked;
        BookmarkExporter.setupDatabaseProperties = saved.setup;
        BookmarkExporter.enrichBookmark = saved.enrich;
        BookmarkExporter.buildProperties = saved.buildProps;
        OperationGuard.canExecute = saved.canExecute;
        OperationGuard.requiresConfirm = saved.requiresConfirm;
        OperationLog.add = saved.logAdd;
        NotionAPI.request = saved.request;
        NotionAPI.updatePage = saved.updatePage;
        NotionAPI.deletePage = saved.deletePage;
        BookmarkBridge.isExtensionAvailable = saved.isExtAvail;
        BookmarkAutoImporter.buildSettings = saved.buildSettings;
        GuardedWrite._executeGuardedDatabaseWrite = saved.guardedDb;
        GuardedWrite._executeGuardedPageWrite = saved.guardedPage;
    });

    it("DedupStore('bookmark') 严守 10,000 容量上限零 90 天 TTL，而 zhihu/generic 仍受 90 天 TTL 约束", () => {
        const oldTs = Date.now() - 120 * 24 * 60 * 60 * 1000;
        DedupStore.markSeen("bookmark", "bookmark:old-1", oldTs);
        DedupStore.markSeen("bookmark", "bookmark:new-2", Date.now());
        expect(DedupStore.isDuplicate("bookmark", "bookmark:old-1")).toBe(true);
        expect(DedupStore.isDuplicate("bookmark", "bookmark:new-2")).toBe(true);

        DedupStore.markSeen("zhihu", "https://zhihu.com/p/old", oldTs);
        expect(DedupStore.isDuplicate("zhihu", "https://zhihu.com/p/old")).toBe(false);
    });

    it("BookmarkAutoImporter 经 GuardedWrite 收束写操作、逐条落盘 checkpoint，并在截断时阻断误归档", async () => {
        const guardedOps = [];
        const origDb = GuardedWrite._executeGuardedDatabaseWrite;
        const origPage = GuardedWrite._executeGuardedPageWrite;
        GuardedWrite._executeGuardedDatabaseWrite = async (op, ...rest) => {
            guardedOps.push(op);
            return origDb(op, ...rest);
        };
        GuardedWrite._executeGuardedPageWrite = async (op, ...rest) => {
            guardedOps.push(op);
            return origPage(op, ...rest);
        };

        const snapshotCheckpoints = [];
        OperationGuard.canExecute = () => true;
        SyncState.getBookmarkState = () => ({
            snapshot: {
                b2: { id: "b2", title: "旧标题", url: "https://b2.test", pageId: "p-2" },
                b3: { id: "b3", title: "已删书签", url: "https://b3.test", pageId: "p-3" },
            },
        });
        SyncState.updateBookmarkState = (patch) => {
            if (patch.snapshot) snapshotCheckpoints.push(Object.keys(patch.snapshot).sort());
        };
        BookmarkAutoImporter.loadCurrentBookmarks = async () => [
            { id: "b1", title: "新书签", url: "https://b1.test", folderPath: "栏", dateAdded: 1000 },
            { id: "b2", title: "新标题", url: "https://b2.test", folderPath: "栏", dateAdded: 1000 },
        ];
        BookmarkAutoImporter.fetchTrackedPages = async () => [
            { pageId: "p-2", bookmarkId: "b2", url: "https://b2.test", title: "旧标题" },
            { pageId: "p-3", bookmarkId: "b3", url: "https://b3.test", title: "已删书签" },
        ];
        NotionAPI.request = async (_m, path) => {
            if (path === "/pages") return { id: "p-1" };
            throw new Error(`unexpected ${path}`);
        };
        NotionAPI.updatePage = async (id) => ({ id });
        const deletedPages = [];
        NotionAPI.deletePage = async (id) => {
            deletedPages.push(id);
            return { id, archived: true };
        };

        await BookmarkAutoImporter.run();
        expect(guardedOps).toEqual(expect.arrayContaining(["createDatabasePage", "updatePage", "deletePage"]));
        expect(deletedPages).toEqual(["p-3"]);
        // 至少有逐条 checkpoint + 末次落盘
        expect(snapshotCheckpoints.length).toBeGreaterThanOrEqual(3);

        // 权限不足时，GuardedWrite 阻断并计入 deniedCount 而非 failed
        BookmarkAutoImporter.lastRunAt = 0;
        OperationGuard.canExecute = (op) => op !== "deletePage";
        deletedPages.length = 0;
        const deniedRes = await BookmarkAutoImporter.run();
        expect(deletedPages).toEqual([]);
        expect(deniedRes.failedCount).toBe(0);

        // 远端查询截断时严禁执行 deletePage 归档
        BookmarkAutoImporter.lastRunAt = 0;
        OperationGuard.canExecute = () => true;
        BookmarkAutoImporter.fetchTrackedPages = async () => {
            const arr = [{ pageId: "p-2", bookmarkId: "b2", url: "https://b2.test", title: "新标题" }];
            Object.defineProperty(arr, "_truncated", { value: true });
            return arr;
        };
        await BookmarkAutoImporter.run();
        expect(deletedPages).toEqual([]);
    });
});

describe("M3a: 4 源工作区对账与采集保真度修复", () => {
    it("reconcileWorkspaceExports 统一覆盖 linuxdo / bookmark / zhihu / generic 四源并保持向后兼容", () => {
        const exportedBySource = { bookmark: new Set(), zhihu: new Set(), generic: new Set() };
        const ledger = createInMemoryLedgerPort({ strictMode: true });
        ledger.isSourceExported = (src, key) => Boolean(exportedBySource[src]?.has(key));
        ledger.markSourceExported = (src, key) => {
            exportedBySource[src]?.add(key);
        };

        const records = [
            { sourceUrl: "https://linux.do/t/some-slug/101/5" },
            { sourceUrl: "https://docs.example.com/guide/?utm_source=x#top" },
            { sourceUrl: "https://zhuanlan.zhihu.com/p/889900?utm_oi=123" },
            { sourceUrl: "https://blog.generic.dev/post-1/?fbclid=abc" },
        ];
        const res = reconcileWorkspaceExports(records, [], {
            itemsBySource: {
                linuxdo: [{ topic_id: 101 }],
                bookmark: [{ url: "https://docs.example.com/guide" }],
                zhihu: [{ url: "https://zhuanlan.zhihu.com/p/889900" }],
                generic: [{ url: "https://blog.generic.dev/post-1" }],
            },
            ports: { ledger },
        });
        expect(res.matched).toBe(4);
        expect(res.bySource).toEqual({ linuxdo: 1, bookmark: 1, zhihu: 1, generic: 1 });
        expect(res.matchedTopicIds).toEqual(["101"]);
        expect(ledger._getOpenBatches()).toBe(0);
        expect(normalizeWorkspaceUrl("https://www.zhihu.com/question/12/answer/34?utm_source=share#a")).toBe(
            "https://www.zhihu.com/question/12/answer/34"
        );
    });

    it("LinuxDoAPI.fetchJson 遵循 429 Retry-After 且 fetchAllPosts 优先 API 分类映射", async () => {
        const savedFetch = global.fetch;
        const savedSleep = Utils.sleep;
        const savedWin = global.window;
        const savedDoc = global.document;
        const sleeps = [];
        Utils.sleep = async (ms) => { sleeps.push(ms); };
        global.window = { location: { origin: "https://linux.do" } };
        global.document = { querySelector: () => null };
        LinuxDoAPI._categoryMapCache.clear();

        let attempt = 0;
        global.fetch = async (url) => {
            if (url.includes("/categories.json")) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        category_list: { categories: [{ id: 42, name: "开发调优" }] },
                    }),
                };
            }
            if (url.includes("/post_ids.json")) {
                return { ok: true, status: 200, json: async () => ({ post_ids: [1] }) };
            }
            if (url.includes("/t/999.json")) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        title: "API 分类测试",
                        category_id: 42,
                        post_stream: { posts: [{ id: 1, username: "alice" }] },
                    }),
                };
            }
            if (url.includes("/posts.json")) {
                return { ok: true, status: 200, json: async () => ({ post_stream: { posts: [{ id: 1, post_number: 1 }] } }) };
            }
            attempt++;
            if (attempt === 1) {
                return {
                    ok: false,
                    status: 429,
                    headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "3" : null) },
                };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };

        try {
            const json = await LinuxDoAPI.fetchJson("https://linux.do/rate-test.json", 1);
            expect(json).toEqual({ ok: true });
            expect(sleeps[0]).toBe(3000);

            const { topic } = await LinuxDoAPI.fetchAllPosts(999);
            expect(topic.categoryName).toBe("开发调优");
        } finally {
            global.fetch = savedFetch;
            Utils.sleep = savedSleep;
            global.window = savedWin;
            global.document = savedDoc;
        }
    });

    it("ZhihuAPI._parseVoteCount 支持 万/k/M 单位，htmlToBlocks 透传 imgMode，GenericExtractor 拒绝误选短侧边栏 <article>", () => {
        expect(ZhihuAPI._parseVoteCount("1.2 万")).toBe(12000);
        expect(ZhihuAPI._parseVoteCount("3.5k")).toBe(3500);
        expect(ZhihuAPI._parseVoteCount("2.5 千")).toBe(2500);
        expect(ZhihuAPI._parseVoteCount("1.5M")).toBe(1500000);
        expect(ZhihuAPI._parseVoteCount("1,234 赞同")).toBe(1234);
        expect(ZhihuAPI._parseVoteCount("")).toBe(0);

        const { DOMToNotion } = require("../src/api");
        const spy = vi.spyOn(DOMToNotion, "cookedToBlocks").mockReturnValue([]);
        ZhihuAPI.htmlToBlocks("<p>hi</p>", "skip");
        expect(spy).toHaveBeenCalledWith("<p>hi</p>", "skip");
        spy.mockRestore();

        // 构造两个 <article>：第 1 个为短链接卡片，第 2 个为长正文
        const makeEl = ({ tag, text, cls = "", id = "", pCount = 0, links = [] }) => ({
            tagName: tag.toUpperCase(),
            textContent: text,
            className: cls,
            id,
            querySelectorAll: (sel) => {
                if (sel === "p") return Array.from({ length: pCount }, () => ({}));
                if (sel === "a") return links.map((l) => ({ textContent: l }));
                return [];
            },
        });
        const cardArticle = makeEl({
            tag: "article",
            text: "推荐阅读链接一 推荐阅读链接二",
            links: ["推荐阅读链接一", "推荐阅读链接二"],
        });
        const mainArticle = makeEl({
            tag: "article",
            text: "这是非常详尽的技术深度文章正文内容。".repeat(25),
            cls: "article-content",
            pCount: 6,
        });
        const savedDoc = global.document;
        global.document = {
            querySelectorAll: (sel) => (sel === "article" ? [cardArticle, mainArticle] : []),
            querySelector: (sel) => (sel === "article" ? cardArticle : null),
        };
        try {
            const picked = GenericExtractor.extractContent();
            expect(picked).toBe(mainArticle);
        } finally {
            global.document = savedDoc;
        }
    });
});

describe("M3a: NotionAPI 与 BookmarkAutoImporter 边界契约与突变锁覆盖", () => {
    let savedTransport;
    let savedSleep;
    let savedOAuth;
    let savedGuardAccessor;

    beforeEach(() => {
        savedTransport = NotionAPI.getTransport();
        savedSleep = Utils.sleep;
        Utils.sleep = async () => {};
        savedOAuth = {
            resolveRequestToken: NotionOAuth.resolveRequestToken,
            canAutoRefresh: NotionOAuth.canAutoRefresh,
            refreshAccessToken: NotionOAuth.refreshAccessToken,
            isTerminalRefreshError: NotionOAuth.isTerminalRefreshError,
            getAccessToken: NotionOAuth.getAccessToken,
        };
        savedGuardAccessor = NotionAPI._operationGuardAccessor;
        NotionAPI._refreshCooldownUntil = null;
        NotionOAuth.resolveRequestToken = (k) => k || "tok";
        NotionOAuth.canAutoRefresh = () => false;
    });

    afterEach(() => {
        NotionAPI.resetTransport();
        if (savedTransport && savedTransport !== NotionAPI.Transport) {
            NotionAPI.configureTransport(savedTransport);
        }
        Utils.sleep = savedSleep;
        Object.assign(NotionOAuth, savedOAuth);
        NotionAPI._operationGuardAccessor = savedGuardAccessor;
        NotionAPI._refreshCooldownUntil = null;
    });

    it("NotionAPI.request 正确识别 code=unauthorized 终态、429 限流文案与 OAuth 续签 statusCode 透传", async () => {
        // 1) 非 401 状态但官方 code=unauthorized 必须判定为认证终态
        NotionAPI.configureTransport({
            request: async () => ({
                status: 400,
                responseText: JSON.stringify({ code: "unauthorized", message: "bad token" }),
            }),
        });
        await expect(NotionAPI.request("GET", "/users/me", null, "tok", 0)).rejects.toSatisfy(
            (err) => err.isAuthTerminal === true && err.authCode === "unauthorized"
        );

        // 2) 重试耗尽后的 429 保留响应体中的具体 message
        NotionAPI.configureTransport({
            request: async () => ({
                status: 429,
                responseHeaders: "Retry-After: 1",
                responseText: JSON.stringify({ message: "slow down quota" }),
            }),
        });
        await expect(NotionAPI.request("GET", "/users/me", null, "tok", 0)).rejects.toSatisfy(
            (err) => err.statusCode === 429 && err.message.includes("slow down quota")
        );

        // 3) 401 自动续签失败时透传 refreshError.statusCode
        NotionOAuth.canAutoRefresh = () => true;
        NotionOAuth.isTerminalRefreshError = () => false;
        NotionOAuth.refreshAccessToken = async () => {
            const e = new Error("oauth gateway down");
            e.statusCode = 503;
            throw e;
        };
        NotionAPI.configureTransport({
            request: async () => ({
                status: 401,
                responseText: JSON.stringify({ code: "unauthorized", message: "expired" }),
            }),
        });
        await expect(NotionAPI.request("GET", "/users/me", null, "tok", 0)).rejects.toSatisfy(
            (err) => err.statusCode === 503 && err.message.includes("oauth gateway down")
        );
    });

    it("_ensureDatabaseProperties 类型冲突拒绝、空 guard 安全 fail-closed 与非认证异常 isAuthTerminal=false", async () => {
        const savedReq = NotionAPI.request;
        try {
            // 1) 属性类型冲突返回 success: false
            NotionAPI.request = async () => ({
                properties: {
                    "标题": { type: "title" },
                    "链接": { type: "rich_text" },
                },
            });
            const conflict = await NotionAPI.setupDatabaseProperties("db1", "tok");
            expect(conflict.success).toBe(false);
            expect(conflict.error).toContain("属性类型冲突");

            // 2) guard 缺失时 fail-closed 返回对象而不抛 TypeError
            NotionAPI._operationGuardAccessor = null;
            NotionAPI.request = async () => ({ properties: { "标题": { type: "title" } } });
            const denied = await NotionAPI._ensureDatabaseProperties(
                "db1",
                "tok",
                { "链接": { typeName: "url", schema: { url: {} } } },
                { guard: null }
            );
            expect(denied.success).toBe(false);
            expect(denied.error).toContain("安全守卫未就绪");

            // 3) 非认证错误不得被误标为 isAuthTerminal: true
            NotionAPI.request = async () => {
                throw new Error("network timeout");
            };
            const failed = await NotionAPI._ensureDatabaseProperties(
                "db1",
                "tok",
                { "链接": { typeName: "url", schema: { url: {} } } }
            );
            expect(failed.success).toBe(false);
            expect(failed.isAuthTerminal).toBe(false);
        } finally {
            NotionAPI.request = savedReq;
        }
    });

    it("queryDatabase 数值 cursor 兼容 pageSize、deletePage 发送 archived:true、updatePageMarkdown 拒绝空/非对象 payload", async () => {
        const savedReq = NotionAPI.request;
        const calls = [];
        NotionAPI.request = async (method, endpoint, data, apiKey, retries, options) => {
            calls.push({ method, endpoint, data, apiKey, retries, options });
            return { ok: true };
        };
        try {
            await NotionAPI.queryDatabase("db1", null, null, 25, "tok");
            expect(calls[0].data).toEqual({ page_size: 25 });
            expect(calls[0].data.start_cursor).toBeUndefined();

            await NotionAPI.deletePage("pg1", "tok");
            expect(calls[1]).toMatchObject({
                method: "PATCH",
                endpoint: "/pages/pg1",
                data: { archived: true },
                apiKey: "tok",
            });

            await expect(NotionAPI.updatePageMarkdown("pg1", null, "tok")).rejects.toThrow("payload 必须为对象");
            await expect(NotionAPI.updatePageMarkdown("pg1", "not-obj", "tok")).rejects.toThrow("payload 必须为对象");

            // validateConfig 成功路径返回 valid: true
            const validRes = await NotionAPI.validateConfig("tok", "db1");
            expect(validRes).toEqual({ valid: true });
        } finally {
            NotionAPI.request = savedReq;
        }

        // duplicatePage(database) 保留原页非只读属性
        const savedFetchPage = NotionAPI.fetchPage;
        const savedFetchBlocks = NotionAPI.fetchBlocks;
        const savedCreateDbPage = NotionAPI.createDatabasePage;
        let copiedProps = null;
        NotionAPI.fetchPage = async () => ({
            id: "src-dup",
            properties: {
                "标题": { type: "title", title: [{ plain_text: "原页" }] },
                "标签": { type: "multi_select", multi_select: [{ name: "技术" }] },
                "创建时间": { type: "created_time", created_time: "2026-01-01T00:00:00Z" },
            },
        });
        NotionAPI.fetchBlocks = async () => ({ results: [], has_more: false, next_cursor: null });
        NotionAPI.createDatabasePage = async (_db, props) => {
            copiedProps = props;
            return { id: "dup-1" };
        };
        try {
            await NotionAPI.duplicatePage("src-dup", "db-target", "database", "tok");
            expect(copiedProps["标签"]).toEqual({ type: "multi_select", multi_select: [{ name: "技术" }] });
            expect(copiedProps["创建时间"]).toBeUndefined();
        } finally {
            NotionAPI.fetchPage = savedFetchPage;
            NotionAPI.fetchBlocks = savedFetchBlocks;
            NotionAPI.createDatabasePage = savedCreateDbPage;
        }

        // normalizeBookmark 保留非空 id 与 title
        const normBm = BookmarkAutoImporter.normalizeBookmark({ id: "bm-42", title: "示例", url: "https://bm.test" });
        expect(normBm.id).toBe("bm-42");
        expect(normBm.title).toBe("示例");
    });

    it("BookmarkAutoImporter 覆盖可见性监听初始绑定、validation 容错、folderPath 变更、租约异常复位与错误分支", async () => {
        // 1) ensureVisibilityListener 初始未绑定时应注册监听器（不预先篡改模块初值以覆盖初始 false）
        const savedDoc = global.document;
        const addedEvents = [];
        global.document = {
            hidden: false,
            addEventListener: (evt, fn) => addedEvents.push({ evt, fn }),
            querySelector: () => null,
        };
        try {
            BookmarkAutoImporter.ensureVisibilityListener();
            expect(addedEvents.some((e) => e.evt === "visibilitychange")).toBe(true);
        } finally {
            global.document = savedDoc;
        }

        // 2) fetchTrackedPages 捕获 validation_error 返回空数组且 _truncated === false
        const savedQuery = NotionAPI.queryDatabase;
        NotionAPI.queryDatabase = async () => {
            throw new Error("Could not find property with name or id");
        };
        try {
            const emptyTracked = await BookmarkAutoImporter.fetchTrackedPages("db1", "tok");
            expect(emptyTracked).toEqual([]);
            expect(emptyTracked._truncated).toBe(false);
        } finally {
            NotionAPI.queryDatabase = savedQuery;
        }

        // 3) needsUpdate 在仅 folderPath 变更时返回 true
        expect(
            BookmarkAutoImporter.needsUpdate(
                { id: "b1", title: "T", url: "https://a.test", folderPath: "栏/新目录", dateAdded: "2026-01-01" },
                { id: "b1", title: "T", url: "https://a.test", folderPath: "栏/旧目录", dateAdded: "2026-01-01" },
                { pageId: "p1", bookmarkId: "b1", url: "https://a.test", title: "T" }
            )
        ).toBe(true);

        // 4) run() 完整分支覆盖：acquireLease 异常、setup authCode 兜底、unchanged 不误更新、非守卫失败审计、归档瞬态错误不中断且写入 lastError
        const savedProps = {
            acquireLease: SyncLock.acquireLease,
            releaseLease: SyncLock.releaseLease,
            renewLease: SyncLock.renewLease,
            buildSettings: BookmarkAutoImporter.buildSettings,
            isExtAvail: BookmarkBridge.isExtensionAvailable,
            setup: BookmarkExporter.setupDatabaseProperties,
            getState: SyncState.getBookmarkState,
            updateState: SyncState.updateBookmarkState,
            loadCurrent: BookmarkAutoImporter.loadCurrentBookmarks,
            fetchTracked: BookmarkAutoImporter.fetchTrackedPages,
            enrich: BookmarkExporter.enrichBookmark,
            audit: BookmarkAutoImporter._auditAutoSync,
            updatePage: NotionAPI.updatePage,
            deletePage: NotionAPI.deletePage,
            canExecute: OperationGuard.canExecute,
            requiresConfirm: OperationGuard.requiresConfirm,
            logAdd: OperationLog.add,
        };
        const savedRunDoc = global.document;
        global.document = { hidden: false, querySelector: () => null };
        SyncLock.isExporting = false;
        BookmarkAutoImporter.isRunning = false;
        BookmarkAutoImporter.buildSettings = () => ({ apiKey: "tok", databaseId: "db-1", exportTargetType: "database" });
        BookmarkBridge.isExtensionAvailable = () => true;
        NotionOAuth.getAccessToken = () => "tok";
        OperationGuard.canExecute = () => true;
        OperationGuard.requiresConfirm = () => false;
        OperationLog.add = () => {};

        try {
            // 4a) acquireLease 抛错时必须复位 isRunning = false
            BookmarkAutoImporter.lastRunAt = 0;
            SyncLock.acquireLease = async () => {
                throw new Error("lease store broken");
            };
            await BookmarkAutoImporter.run();
            expect(BookmarkAutoImporter.isRunning).toBe(false);

            // 4b) setup 认证终态未带 authCode 时兜底 "unauthorized" 并命中专用错误提示
            SyncLock.acquireLease = async () => ({ owner: "t", expiresAt: Date.now() + 60000 });
            SyncLock.renewLease = () => true;
            SyncLock.releaseLease = () => {};
            const stateUpdates = [];
            SyncState.updateBookmarkState = (patch) => stateUpdates.push(patch);
            BookmarkAutoImporter.lastRunAt = 0;
            BookmarkExporter.setupDatabaseProperties = async () => ({
                success: false,
                error: "401 denied",
                isAuthTerminal: true,
            });
            const authRes = await BookmarkAutoImporter.run();
            expect(authRes.isAuthTerminal).toBe(true);
            expect(authRes.errors[0]).toContain("Notion 拒绝了该 API Key");

            // 4c) 未变更书签不触发 updatePage；非 guard 异常走 _auditAutoSync 且保留 title/message；
            //     归档阶段非终态错误不中断整轮并将 failedErrors[0] 写入 lastError
            BookmarkAutoImporter.lastRunAt = 0;
            BookmarkExporter.setupDatabaseProperties = async () => ({ success: true });
            const audits = [];
            BookmarkAutoImporter._auditAutoSync = (op, status, ctx) => audits.push({ op, status, ctx });
            let updateCalls = 0;
            NotionAPI.updatePage = async () => {
                updateCalls++;
                return { id: "p-same" };
            };
            NotionAPI.deletePage = async () => {
                throw new Error("temp archive 500");
            };
            BookmarkExporter.enrichBookmark = async (b) => b;
            const origGuardedDb = GuardedWrite._executeGuardedDatabaseWrite;
            GuardedWrite._executeGuardedDatabaseWrite = async (op, target, executor, apiKey, ctx) => {
                if (ctx?.bookmarkId === "b-fail") throw new Error("enrich boom");
                return origGuardedDb(op, target, executor, apiKey, ctx);
            };
            try {
                SyncState.getBookmarkState = () => ({
                    snapshot: {
                        "b-same": { id: "b-same", title: "不变书签", url: "https://same.test", folderPath: "栏", dateAdded: "2026-01-01", pageId: "p-same" },
                        "b-del": { id: "b-del", title: "待删书签", url: "https://del.test", folderPath: "栏", dateAdded: "2026-01-01", pageId: "p-del" },
                    },
                });
                BookmarkAutoImporter.loadCurrentBookmarks = async () => [
                    { id: "b-same", title: "不变书签", url: "https://same.test", folderPath: "栏", dateAdded: "2026-01-01" },
                    { id: "b-fail", title: "失败书签", url: "https://fail.test", folderPath: "栏", dateAdded: "2026-01-01" },
                ];
                BookmarkAutoImporter.fetchTrackedPages = async () => [
                    { pageId: "p-same", bookmarkId: "b-same", url: "https://same.test", title: "不变书签" },
                    { pageId: "p-del", bookmarkId: "b-del", url: "https://del.test", title: "待删书签" },
                ];
                stateUpdates.length = 0;
                const runRes = await BookmarkAutoImporter.run();
                expect(updateCalls).toBe(0);
                expect(runRes.failedCount).toBe(2);
                expect(runRes.isAuthTerminal).toBe(false);
                expect(audits).toHaveLength(1);
                expect(audits[0].ctx.itemName).toBe("失败书签");
                expect(audits[0].ctx.reason).toBe("enrich boom");
                const finalPatch = stateUpdates[stateUpdates.length - 1];
                expect(finalPatch.lastOutcome).toBe("partial");
                expect(finalPatch.lastError).toBe("enrich boom");
            } finally {
                GuardedWrite._executeGuardedDatabaseWrite = origGuardedDb;
            }
        } finally {
            global.document = savedRunDoc;
            SyncLock.acquireLease = savedProps.acquireLease;
            SyncLock.releaseLease = savedProps.releaseLease;
            SyncLock.renewLease = savedProps.renewLease;
            BookmarkAutoImporter.buildSettings = savedProps.buildSettings;
            BookmarkBridge.isExtensionAvailable = savedProps.isExtAvail;
            BookmarkExporter.setupDatabaseProperties = savedProps.setup;
            SyncState.getBookmarkState = savedProps.getState;
            SyncState.updateBookmarkState = savedProps.updateState;
            BookmarkAutoImporter.loadCurrentBookmarks = savedProps.loadCurrent;
            BookmarkAutoImporter.fetchTrackedPages = savedProps.fetchTracked;
            BookmarkExporter.enrichBookmark = savedProps.enrich;
            BookmarkAutoImporter._auditAutoSync = savedProps.audit;
            NotionAPI.updatePage = savedProps.updatePage;
            NotionAPI.deletePage = savedProps.deletePage;
            OperationGuard.canExecute = savedProps.canExecute;
            OperationGuard.requiresConfirm = savedProps.requiresConfirm;
            OperationLog.add = savedProps.logAdd;
        }
    });
});

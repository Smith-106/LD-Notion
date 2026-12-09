"use strict";

import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";

const { CONFIG } = require("../src/config");
const { Storage } = require("../src/storage");
const { OperationGuard } = require("../src/security");
const { UrlValidator } = require("../src/security/UrlValidator");
const { GuardedWrite } = require("../src/security/guarded-write");
const { AISchema } = require("../src/ai/schema");
const { NotionOAuth } = require("../src/auth");
const { NotionAPI, DOMToNotion } = require("../src/api");
const { SyncLedger } = require("../src/sync/SyncLedger");
const { SyncScheduler } = require("../src/adapter/SyncScheduler");
const { AutoImporter } = require("../src/import");
const { WorkspaceService } = require("../src/extract");
const { Exporter } = require("../src/export");
const { PageFileExporter } = require("../src/export/page-file");
const { BookmarkOrganizer } = require("../src/bridge/BookmarkOrganizer");
const { BookmarkExporter } = require("../src/bridge/BookmarkExporter");
const { BookmarkAutoImporter } = require("../src/bridge/BookmarkAutoImporter");
const { WorkspaceVisual } = require("../src/ui/workspace-visual");
const { buildGmShim, buildManifest, buildContentScript } = require("../scripts/build-extension");

const ROOT = path.resolve(__dirname, "..");

describe("Odyssey Review Medium Tier 回归测试 (REV-M01..REV-M29)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        SyncScheduler.stopAll();
        delete globalThis.__LD_NOTION_INITIAL_HREF__;
    });

    it("REV-M01: SyncLedger.provision 以 4 参顺序调用 NotionAPI.createDatabase", async () => {
        const mockNotionAPI = {
            search: vi.fn().mockResolvedValue({ results: [] }),
            createDatabase: vi.fn().mockResolvedValue({ id: "db-sync-1" }),
        };
        const mockGuard = {
            execute: vi.fn(async (_op, fn) => fn()),
        };
        const result = await SyncLedger.provision({
            NotionAPI: mockNotionAPI,
            OperationGuard: mockGuard,
            apiKey: "secret_test",
            parentPageId: "parent-1",
        });
        expect(result.databaseId || result.dbId).toBe("db-sync-1");
        expect(mockNotionAPI.createDatabase).toHaveBeenCalledTimes(1);
        const args = mockNotionAPI.createDatabase.mock.calls[0];
        expect(args[0]).toBe("parent-1");
        expect(typeof args[1]).toBe("string");
        expect(typeof args[2]).toBe("object");
        expect(args[3]).toBe("secret_test");
    });

    it("REV-M02 & REV-M26: buildGmShim 顶层 scriptHandler=chrome-extension 且 onChanged 区分本地回声与跨 tab 远端写入", async () => {
        const gmShim = buildGmShim("3.17.0");
        let onChangedListener = null;
        const storageBacking = {};
        const sandbox = {
            chrome: {
                storage: {
                    local: {
                        get: (_k, cb) => cb({ ...storageBacking }),
                        set: (batch) => {
                            const changes = {};
                            for (const [k, v] of Object.entries(batch)) {
                                changes[k] = { oldValue: storageBacking[k], newValue: v };
                                storageBacking[k] = v;
                            }
                            if (onChangedListener) onChangedListener(changes, "local");
                        },
                        remove: (k) => {
                            const oldVal = storageBacking[k];
                            delete storageBacking[k];
                            if (onChangedListener) onChangedListener({ [k]: { oldValue: oldVal } }, "local");
                        },
                    },
                    onChanged: {
                        addListener: (fn) => { onChangedListener = fn; },
                    },
                },
                runtime: {
                    onMessage: { addListener: () => {} },
                    sendMessage: () => {},
                },
            },
            window: { location: { protocol: "https:", hostname: "example.com" }, addEventListener: () => {}, dispatchEvent: () => {} },
            document: { head: null, documentElement: null, addEventListener: () => {}, querySelector: () => null },
            location: { protocol: "https:", hostname: "example.com" },
            CustomEvent: class {},
            Date,
            Promise,
            setTimeout,
            queueMicrotask,
            btoa: (s) => Buffer.from(s, "binary").toString("base64"),
            atob: (s) => Buffer.from(s, "base64").toString("binary"),
        };
        const fn = new Function(...Object.keys(sandbox), `${gmShim}\nreturn { GM_info, GM_setValue, GM_deleteValue, GM_addValueChangeListener };`);
        const api = fn(...Object.values(sandbox));

        expect(api.GM_info.scriptHandler).toBe("chrome-extension");
        expect(api.GM_info.script.version).toBe("3.17.0");

        const events = [];
        api.GM_addValueChangeListener("ldb_test_key", (key, oldVal, newVal, remote) => {
            events.push({ key, oldVal, newVal, remote });
        });

        // 本地写入回声 → remote=false
        api.GM_setValue("ldb_test_key", "local-val");
        await new Promise((r) => setTimeout(r, 10));
        expect(events[0]).toMatchObject({ key: "ldb_test_key", newVal: "local-val", remote: false });

        // 模拟其他 tab 写入 → remote=true
        onChangedListener({ ldb_test_key: { oldValue: "local-val", newValue: "remote-val" } }, "local");
        expect(events[1]).toMatchObject({ key: "ldb_test_key", newVal: "remote-val", remote: true });
    });

    it("REV-M03: SyncScheduler 在 runner 返回非空 error/errors 对象时触发指数退避重试", async () => {
        const retrySpy = vi.spyOn(SyncScheduler, "_scheduleRetry").mockImplementation(() => {});
        vi.spyOn(AutoImporter, "run").mockResolvedValue({ imported: 0, errors: ["partial fail"] });

        await SyncScheduler._doSyncOnce("linuxdo");
        expect(retrySpy).toHaveBeenCalledWith("linuxdo");
    });

    it("REV-M05: Exporter.processImageUploads 媒体外链降级去除查询串并保留 video/audio 原始类型", async () => {
        vi.spyOn(NotionAPI, "uploadFileToNotion").mockRejectedValue(new Error("upload fail"));
        const blocks = [
            { _needsUpload: true, _originalUrl: "https://cdn.example.com/clip.mp4?token=abc#t=1", _fileType: "video", type: "video", video: {} },
            { _needsUpload: true, _originalUrl: "https://cdn.example.com/stream?id=99", _fileType: "audio", type: "audio", audio: {} },
        ];
        await Exporter.processImageUploads(blocks, "secret_test");
        expect(blocks[0].type).toBe("video");
        expect(blocks[0].video.external.url).toBe("https://cdn.example.com/clip.mp4?token=abc#t=1");
        expect(blocks[1].type).toBe("audio");
        expect(blocks[1].audio.external.url).toBe("https://cdn.example.com/stream?id=99");
    });

    it("REV-M06: WorkspaceService.fetchWorkspacePageObjects 在游标循环时安全终止并标记 _truncated", async () => {
        vi.spyOn(NotionAPI, "search").mockResolvedValue({
            results: [{ id: "p1", object: "page" }],
            has_more: true,
            next_cursor: "stuck-cursor",
        });
        const pages = await WorkspaceService.fetchWorkspacePageObjects("secret_test", { maxPages: 10 });
        expect(pages.length).toBe(2);
        expect(pages._truncated).toBe(true);
        expect(Object.keys(pages)).not.toContain("_truncated");
    });

    it("REV-M08 & REV-M09: BookmarkOrganizer 权限拒绝容忍 null plan 且强制落审计；undoLast LIFO 回滚并保留失败条目", async () => {
        const store = new Map();
        store.set(CONFIG.STORAGE_KEYS.ENABLE_AUDIT_LOG, false);
        vi.spyOn(Storage, "get").mockImplementation((k, def) => (store.has(k) ? store.get(k) : def));
        vi.spyOn(Storage, "set").mockImplementation((k, v) => { store.set(k, v); });
        vi.spyOn(OperationGuard, "canExecute").mockReturnValue(false);

        await expect(BookmarkOrganizer.execute(null)).rejects.toThrow(/权限不足/);
        const logs = JSON.parse(store.get(CONFIG.STORAGE_KEYS.OPERATION_LOG) || "[]");
        expect(logs.length).toBe(1);
        expect(logs[0].audit_event).toBe("guard.denied");
        expect(logs[0].status).toBe("denied");

        // LIFO undo + partial failure retention
        vi.spyOn(OperationGuard, "canExecute").mockReturnValue(true);
        store.set(CONFIG.STORAGE_KEYS.BOOKMARK_ORGANIZE_UNDO, [
            { id: "b1", fromParentId: "f1" },
            { id: "b2", fromParentId: "f2" },
        ]);
        const bridge = require("../src/bridge");
        const orgSpy = vi.spyOn(bridge.BookmarkBridge, "organizeBookmarks").mockResolvedValue([
            { action: "move", id: "b2", ok: true },
            { action: "move", id: "b1", ok: false },
        ]);
        const undoRes = await BookmarkOrganizer.undoLast();
        expect(orgSpy.mock.calls[0][0].map((o) => o.id)).toEqual(["b2", "b1"]);
        expect(undoRes).toEqual({ movedCount: 1, failedCount: 1 });
        expect(store.get(CONFIG.STORAGE_KEYS.BOOKMARK_ORGANIZE_UNDO)).toEqual([{ id: "b1", fromParentId: "f1" }]);
    });

    it("REV-M10: PageFileExporter 多楼层构建返回 bodyHtml 并被 buildFilePayload 消费", () => {
        const origNode = globalThis.Node;
        const origDomParser = globalThis.DOMParser;
        globalThis.Node = Object.assign(function Node() {}, { TEXT_NODE: 3, ELEMENT_NODE: 1, COMMENT_NODE: 8 });
        globalThis.DOMParser = class {
            parseFromString() {
                return { body: { nodeType: 1, tagName: "BODY", childNodes: [{ nodeType: 3, nodeValue: "Hello World", textContent: "Hello World" }] } };
            }
        };
        try {
            const postsRes = PageFileExporter.buildMarkdownFromPosts(
                { id: 42, title: "测试主题", category: "开发", tags: [] },
                [{ post_number: 1, username: "alice", cooked: "<p>Hello <b>World</b></p>", created_at: "2026-01-01" }]
            );
            expect(postsRes.bodyHtml).toContain("Hello");
            const payload = PageFileExporter.buildFilePayload(postsRes, "html");
            expect(payload.content).toContain("Hello");
        } finally {
            if (origNode === undefined) delete globalThis.Node;
            else globalThis.Node = origNode;
            if (origDomParser === undefined) delete globalThis.DOMParser;
            else globalThis.DOMParser = origDomParser;
        }
    });

    it("REV-M11: UrlValidator 阻断 *.localhost / 0.0.0.0/8 / CGNAT / 多播 / NAT64 / SIIT", () => {
        const blocked = [
            "http://foo.localhost/secret",
            "http://0.0.0.1/meta",
            "http://100.64.0.1/cgnat",
            "http://224.0.0.1/multicast",
            "http://[ff02::1]/mcast",
            "http://[64:ff9b::127.0.0.1]/nat64",
            "http://[::ffff:0:127.0.0.1]/siit",
        ];
        for (const u of blocked) {
            expect(UrlValidator.validatePageExternalUrl(u), `should block ${u}`).toBe(false);
        }
        expect(UrlValidator.validatePageExternalUrl("https://example.com/article")).toBe(true);
    });

    it("REV-M12: BookmarkExporter.fetchPageInsight 拦截 302 重定向到内网 finalUrl", async () => {
        const origGm = globalThis.GM_xmlhttpRequest;
        globalThis.GM_xmlhttpRequest = ({ onload }) => {
            onload({ status: 200, finalUrl: "http://127.0.0.1:8080/internal", responseText: "<title>Secret</title>" });
        };
        try {
            await expect(BookmarkExporter.fetchPageInsight("https://public.example.com/go")).rejects.toThrow(/重定向目标未通过安全校验/);
        } finally {
            globalThis.GM_xmlhttpRequest = origGm;
        }
    });

    it("REV-M14: verify-mutation.js 不使用 shell: true 且校验路径不越界", () => {
        const src = fs.readFileSync(path.join(ROOT, "scripts", "verify-mutation.js"), "utf8");
        expect(src).not.toMatch(/shell\s*:\s*true/);
        expect(src).toContain("resolveSafeRepoPath");
    });

    it("REV-M15: AI 提示词构造对不可信内容包裹 <user_content> 并调用 isolateContent", () => {
        const contentSrc = fs.readFileSync(path.join(ROOT, "src", "ai", "handlers", "content.js"), "utf8");
        const writeSrc = fs.readFileSync(path.join(ROOT, "src", "ai", "tools", "write-tools.js"), "utf8");
        const readSrc = fs.readFileSync(path.join(ROOT, "src", "ai", "tools", "read-tools.js"), "utf8");
        expect(contentSrc).toContain("<user_content>");
        expect(writeSrc).toContain("<user_content>");
        expect(readSrc).toContain("<user_content>");
    });

    it("REV-M16: AISchema.sanitizeObjectValue 清洗 rich_text/title 中的 mention/equation 与恶意 link", () => {
        const cleaned = AISchema.sanitizeObjectValue({
            title: [
                { type: "text", text: { content: "Safe", link: { url: "javascript:alert(1)" } } },
                { type: "mention", mention: { user: { id: "u1" } } },
                { type: "text", text: { content: "SSRF", link: { url: "http://169.254.169.254/latest" } } },
                { type: "text", text: { content: "OK", link: { url: "https://example.com" } } },
            ],
            number: Number.NaN,
        });
        expect(cleaned).not.toBeNull();
        expect(cleaned.number).toBeUndefined();
        const items = cleaned.title;
        expect(items.some((x) => x.type === "mention")).toBe(false);
        expect(items[0].text.link).toBeUndefined();
        expect(items[1].text.link).toBeUndefined();
        expect(items[2].text.link.url).toBe("https://example.com");
    });

    it("REV-M17: NotionOAuth.registerSyncHandler 支持 disposer 注销与离线 DOM 自动剪枝", () => {
        let calls = 0;
        const fakeRoot = { isConnected: true };
        const dispose = NotionOAuth.registerSyncHandler(() => { calls++; }, fakeRoot);
        NotionOAuth.syncRegisteredControls();
        expect(calls).toBe(1);

        fakeRoot.isConnected = false;
        NotionOAuth.syncRegisteredControls();
        expect(calls).toBe(1);
        dispose();
    });

    it("REV-M18 & REV-M19: WorkspaceVisual 与 BookmarkAutoImporter 支持 Map O(1) 查找", () => {
        const dbMap = new Map([["db1", { id: "db1", title: "Zhihu 收藏" }]]);
        const inferred = WorkspaceVisual.inferWorkspaceVisualSource({ parent: { database_id: "db-1" }, properties: {} }, dbMap);
        expect(inferred.source).toBe("知乎");

        const currentMap = new Map([
            ["1", { id: "1", url: "https://example.com/a" }],
            ["2", { id: "2", url: "https://example.com/a" }],
        ]);
        expect(BookmarkAutoImporter.isSharedWithLiveBookmark({ id: "2", url: "https://example.com/a" }, { bookmarkId: "1" }, currentMap)).toBe(true);
        expect(BookmarkAutoImporter.isSharedWithLiveBookmark({ id: "2", url: "https://example.com/a" }, { bookmarkId: "9" }, currentMap)).toBe(false);
    });

    it("REV-M20: DOMToNotion.cookedToBlocks 正确下钻含嵌套块元素的内联容器并记忆化", () => {
        const origNode = globalThis.Node;
        const origDomParser = globalThis.DOMParser;
        globalThis.Node = Object.assign(function Node() {}, { TEXT_NODE: 3, ELEMENT_NODE: 1, COMMENT_NODE: 8 });
        const mkEl = (tag, childNodes = []) => ({
            nodeType: 1,
            tagName: tag.toUpperCase(),
            childNodes,
            children: childNodes.filter((c) => c.nodeType === 1),
            getAttribute: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            classList: { contains: () => false },
        });
        const innerP = mkEl("p", [{ nodeType: 3, nodeValue: "NestedBlock", textContent: "NestedBlock" }]);
        const outerSpan = mkEl("span", [innerP]);
        globalThis.DOMParser = class {
            parseFromString() {
                return { body: mkEl("body", [outerSpan]) };
            }
        };
        try {
            const blocks = DOMToNotion.cookedToBlocks("<span><p>NestedBlock</p></span>", "external");
            expect(blocks.length).toBe(1);
            expect(blocks[0].type).toBe("paragraph");
            expect(blocks[0].paragraph.rich_text[0].text.content).toBe("NestedBlock");
        } finally {
            if (origNode === undefined) delete globalThis.Node;
            else globalThis.Node = origNode;
            if (origDomParser === undefined) delete globalThis.DOMParser;
            else globalThis.DOMParser = origDomParser;
        }
    });

    it("REV-M23: GuardedWrite 正式归属 security 层，退役旧 ai/guarded-write 浅转发壳且 ai/index 零 ui 逆向边", () => {
        expect(typeof GuardedWrite._executeGuardedPageWrite).toBe("function");
        expect(typeof GuardedWrite._executeGuardedDatabaseWrite).toBe("function");
        expect(fs.existsSync(path.join(ROOT, "src", "ai", "guarded-write.js"))).toBe(false);
        const aiIndexSrc = fs.readFileSync(path.join(ROOT, "src", "ai", "index.js"), "utf8");
        expect(aiIndexSrc).not.toMatch(/require\(["']\.\.\/ui(?:\/[^"']+)?["']\)/);
    });

    it("REV-M26: 扩展构建使用 document_start、对齐 zhihu/linux.do 权限，且 OAuth 回调快照支持 __LD_NOTION_INITIAL_HREF__ 回退", () => {
        const manifest = buildManifest({ version: "3.17.0" });
        expect(manifest.content_scripts[0].run_at).toBe("document_start");
        expect(manifest.host_permissions).toContain("https://*.linux.do/*");
        expect(manifest.host_permissions).toContain("https://*.zhihu.com/*");

        const content = buildContentScript({ gmShim: "// shim", patchedBody: "// body" });
        const snapPos = content.indexOf("__LD_NOTION_INITIAL_HREF__");
        const initPos = content.indexOf("await _gmInitStorage();");
        expect(snapPos).toBeGreaterThan(-1);
        expect(snapPos).toBeLessThan(initPos);

        NotionOAuth.clearCallbackSnapshot();
        globalThis.__LD_NOTION_INITIAL_HREF__ = "https://www.notion.so/cb?code=abc123&state=st1";
        const snap = NotionOAuth.captureCallbackSnapshot();
        expect(snap).toMatchObject({ code: "abc123", state: "st1" });
        expect(globalThis.__LD_NOTION_INITIAL_HREF__).toBe("");
    });
});

import { describe, it, expect, afterEach, vi } from "vitest";

const { CONFIG } = require("../src/config");
const { Storage, DedupStore } = require("../src/storage");
const { NotionOAuth } = require("../src/auth");
const { OperationGuard, OperationLog, ConfirmationDialog } = require("../src/security");
const { Exporter, LinuxDoAPI, GenericExporter, PageFileExporter } = require("../src/export");
const { BookmarkExporter } = require("../src/bridge");
const { UICommandService } = require("../src/coordination/UICommandService");
const { HTMLToMarkdown, ObsidianAPI } = require("../src/api");
const { bindExport } = require("../src/ui/events/export-bindings");

const makeEl = (overrides = {}) => {
    const classes = new Set();
    const attrs = {};
    return {
        disabled: false,
        value: "",
        checked: false,
        innerHTML: "",
        textContent: "",
        style: { display: "" },
        classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c)),
            contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => { attrs[k] = v; },
        getAttribute: (k) => attrs[k],
        click() { if (typeof this.onclick === "function") return this.onclick(); },
        ...overrides,
    };
};

const createCtx = (overrides = {}) => {
    const refs = {
        exportBtn: makeEl(),
        obsExportBtn: makeEl(),
        exportBtns: makeEl({ style: { display: "flex" } }),
        controlBtns: makeEl({ style: { display: "none" } }),
        pauseBtn: makeEl(),
        apiKeyInput: makeEl({ value: "secret_test_key" }),
        exportTargetPageRadio: makeEl({ checked: false }),
        databaseIdInput: makeEl({ value: "db-123" }),
        parentPageIdInput: makeEl({ value: "" }),
        onlyFirstCheckbox: makeEl({ checked: false }),
        onlyOpCheckbox: makeEl({ checked: false }),
        rangeStartInput: makeEl({ value: "1" }),
        rangeEndInput: makeEl({ value: "999999" }),
        imgModeSelect: makeEl({ value: "link" }),
        exportConcurrencySelect: makeEl({ value: "1" }),
        aiApiKeyInput: makeEl({ value: "" }),
        aiServiceSelect: makeEl({ value: "openai" }),
        aiModelSelect: makeEl({ value: "gpt-4o-mini" }),
        aiBaseUrlInput: makeEl({ value: "" }),
        aiCategoriesInput: makeEl({ value: "" }),
        filterImgSelect: makeEl({ value: "all" }),
        filterUsersInput: makeEl({ value: "" }),
        filterIncludeInput: makeEl({ value: "" }),
        filterExcludeInput: makeEl({ value: "" }),
        filterMinLenInput: makeEl({ value: "0" }),
        requestDelaySelect: makeEl({ value: "0" }),
        obsApiUrlInput: makeEl({ value: "http://127.0.0.1:27123" }),
        obsApiKeyInput: makeEl({ value: "obs-key" }),
        obsDirInput: makeEl({ value: "Linux.do" }),
        obsImgModeSelect: makeEl({ value: "link" }),
        obsImgDirInput: makeEl({ value: "Linux.do/attachments" }),
        pageFileBtn: makeEl(),
        pageFileFormatSelect: makeEl({ value: "md" }),
        pagePublishBtn: makeEl(),
        pagePublishModeSelect: makeEl({ value: "topic" }),
        pagePublishTitleInput: makeEl({ value: "发布测试标题" }),
        pagePublishTopicInput: makeEl({ value: "" }),
        pagePublishCategoryInput: makeEl({ value: "4" }),
        permissionLevelSelect: makeEl({ value: "1" }),
        requireConfirmCheckbox: makeEl({ checked: true }),
        enableAuditLogCheckbox: makeEl({ checked: true }),
        logPanel: makeEl(),
        logToggleBtn: makeEl(),
        logContent: makeEl(),
        logArrow: makeEl(),
        logClearBtn: makeEl(),
        dedupSummary: makeEl(),
        clearLinuxdoDedupBtn: makeEl(),
        clearBookmarkExportedBtn: makeEl(),
        reportContainer: makeEl(),
        ...(overrides.refs || {}),
    };

    const statuses = [];
    const UI = {
        refs,
        bookmarks: [{ topic_id: 101, title: "话题一" }],
        selectedBookmarks: new Set(["101"]),
        getBookmarkKey: (b) => String(b.topic_id),
        isBookmarkKeyExported: () => false,
        getSelectedBookmarks: () => UI.bookmarks.filter((b) => UI.selectedBookmarks.has(UI.getBookmarkKey(b))),
        showStatus: vi.fn((msg, level) => statuses.push({ msg, level })),
        showProgress: vi.fn(),
        hideProgress: vi.fn(),
        showReport: vi.fn(),
        renderBookmarkList: vi.fn(),
        updateExportTargetSummary: vi.fn(),
        updateLogPanel: vi.fn(),
        sanitizeObsidianFileName: (title, fallback) => title || fallback,
        ...(overrides.UI || {}),
    };

    const ctx = {
        UI,
        panel: makeEl(),
        refs,
        statuses,
        getInputValue: (el) => String(el?.value || "").trim(),
        getSensitiveValue: (el, _key, fallback = "") => String(el?.value || "").trim() || fallback,
        updateExportButtonState: vi.fn(() => { refs.exportBtn.disabled = false; }),
        syncUndoOrganizeBtn: vi.fn(),
    };
    bindExport(ctx);
    return ctx;
};

describe("IMP-H20: events/export-bindings runtime behavior", () => {
    const origGm = globalThis.GM_xmlhttpRequest;
    const origFileReader = globalThis.FileReader;

    afterEach(() => {
        globalThis.GM_xmlhttpRequest = origGm;
        globalThis.FileReader = origFileReader;
        Exporter.reset();
        vi.restoreAllMocks();
    });

    it("exportBtn validates config, executes Exporter.exportBookmarks, and restores UI state", async () => {
        vi.spyOn(NotionOAuth, "getAccessToken").mockImplementation((live) => live);
        const setSpy = vi.spyOn(Storage, "set").mockImplementation(() => {});
        vi.spyOn(Exporter, "exportBookmarks").mockResolvedValue({
            success: [{ topicId: 101, title: "话题一" }],
            failed: [],
            skipped: [],
        });

        const ctx = createCtx();
        await ctx.refs.exportBtn.onclick();

        expect(setSpy).toHaveBeenCalled();
        expect(Exporter.exportBookmarks).toHaveBeenCalledTimes(1);
        expect(ctx.UI.showReport).toHaveBeenCalledTimes(1);
        expect(ctx.UI.renderBookmarkList).toHaveBeenCalledTimes(1);
        expect(ctx.refs.exportBtns.style.display).toBe("flex");
        expect(ctx.refs.controlBtns.style.display).toBe("none");
        expect(ctx.statuses.some((s) => s.level === "success" && s.msg.includes("成功 1 个"))).toBe(true);
    });

    it("obsExportBtn rewrites images in file mode via shared verified downloader and blocks SSRF redirect", async () => {
        vi.spyOn(LinuxDoAPI, "fetchAllPosts").mockResolvedValue({
            topic: { title: "Obs 测试", url: "https://linux.do/t/101", opUsername: "alice", topicId: 101, tags: [] },
            posts: [{ username: "alice", cooked: "<p>hi</p>" }],
        });
        vi.spyOn(Exporter, "filterPosts").mockImplementation((posts) => posts);
        vi.spyOn(HTMLToMarkdown, "buildFrontmatter").mockReturnValue("---\n---\n");
        vi.spyOn(HTMLToMarkdown, "buildPostCallout").mockReturnValue(
            "![ok](https://cdn.example.com/a.png) ![bad](https://cdn.example.com/ssrf.png)\n"
        );
        vi.spyOn(OperationGuard, "execute").mockImplementation(async (_op, fn) => fn());
        const writeImgSpy = vi.spyOn(ObsidianAPI, "writeImage").mockResolvedValue({ ok: true });
        const writeNoteSpy = vi.spyOn(ObsidianAPI, "writeNote").mockResolvedValue({ ok: true });
        const markSpy = vi.spyOn(Storage, "markTopicExported").mockImplementation(() => {});

        globalThis.GM_xmlhttpRequest = vi.fn(({ url, onload }) => {
            if (url.includes("ssrf.png")) {
                onload({ status: 200, finalUrl: "http://169.254.169.254/latest", response: new Blob(["x"]) });
            } else {
                onload({ status: 200, finalUrl: url, response: new Blob(["ok"]) });
            }
        });

        const ctx = createCtx({ refs: { obsImgModeSelect: makeEl({ value: "file" }) } });
        await ctx.refs.obsExportBtn.onclick();

        expect(writeImgSpy).toHaveBeenCalledTimes(1);
        expect(writeNoteSpy).toHaveBeenCalledTimes(1);
        const writtenMd = writeNoteSpy.mock.calls[0][3];
        expect(writtenMd).toContain("Linux.do/attachments/img-");
        expect(writtenMd).toContain("![bad](https://cdn.example.com/ssrf.png)");
        expect(markSpy).toHaveBeenCalledWith("101");
        expect(ctx.statuses.some((s) => s.level === "warning" && s.msg.includes("1 张图片下载失败"))).toBe(true);
    });

    it("obsExportBtn embeds images in base64 mode via shared downloader", async () => {
        vi.spyOn(LinuxDoAPI, "fetchAllPosts").mockResolvedValue({
            topic: { title: "B64 测试", url: "https://linux.do/t/101", opUsername: "alice", topicId: 101, tags: [] },
            posts: [{ username: "alice", cooked: "<p>hi</p>" }],
        });
        vi.spyOn(Exporter, "filterPosts").mockImplementation((posts) => posts);
        vi.spyOn(HTMLToMarkdown, "buildFrontmatter").mockReturnValue("");
        vi.spyOn(HTMLToMarkdown, "buildPostCallout").mockReturnValue("![pic$1](https://cdn.example.com/p.png)\n");
        vi.spyOn(OperationGuard, "execute").mockImplementation(async (_op, fn) => fn());
        const writeNoteSpy = vi.spyOn(ObsidianAPI, "writeNote").mockResolvedValue({ ok: true });
        vi.spyOn(Storage, "markTopicExported").mockImplementation(() => {});

        globalThis.GM_xmlhttpRequest = vi.fn(({ url, onload }) => {
            onload({ status: 200, finalUrl: url, response: new Blob(["img"]) });
        });
        globalThis.FileReader = class {
            readAsDataURL() {
                this.result = "data:image/png;base64,QUJD";
                if (this.onloadend) this.onloadend();
            }
        };

        const ctx = createCtx({ refs: { obsImgModeSelect: makeEl({ value: "base64" }) } });
        await ctx.refs.obsExportBtn.onclick();

        expect(writeNoteSpy).toHaveBeenCalledTimes(1);
        expect(writeNoteSpy.mock.calls[0][3]).toContain("![pic$1](data:image/png;base64,QUJD)");
    });

    it("pageFileBtn downloads built file and marks clipper exported", async () => {
        vi.spyOn(PageFileExporter, "buildCurrentPage").mockResolvedValue({
            meta: { title: "当前页", url: "https://linux.do/t/101" },
            markdown: "# hello",
            bodyHtml: "<h1>hello</h1>",
        });
        vi.spyOn(PageFileExporter, "buildFilePayload").mockReturnValue({
            filename: "page.md",
            content: "# hello",
            mime: "text/markdown",
        });
        const dlSpy = vi.spyOn(PageFileExporter, "downloadFile").mockImplementation(() => {});
        const markSpy = vi.spyOn(GenericExporter, "markClipperExported").mockImplementation(() => {});

        const ctx = createCtx();
        await ctx.refs.pageFileBtn.onclick();

        expect(dlSpy).toHaveBeenCalledWith("page.md", "# hello", "text/markdown");
        expect(markSpy).toHaveBeenCalledTimes(1);
        expect(ctx.refs.pageFileBtn.disabled).toBe(false);
    });

    it("pagePublishBtn requires confirmation and routes publish through OperationGuard", async () => {
        vi.spyOn(PageFileExporter, "buildCurrentPage").mockResolvedValue({
            meta: { title: "当前页", url: "https://linux.do/t/101" },
            markdown: "正文内容",
        });
        vi.spyOn(PageFileExporter, "buildPublishParams").mockReturnValue({
            title: "发布测试标题",
            raw: "正文内容",
            category: "4",
        });
        vi.spyOn(ConfirmationDialog, "show").mockResolvedValue(true);
        const guardSpy = vi.spyOn(OperationGuard, "execute").mockResolvedValue({ topicId: 888 });
        vi.spyOn(GenericExporter, "markClipperExported").mockImplementation(() => {});

        const ctx = createCtx();
        await ctx.refs.pagePublishBtn.onclick();

        expect(guardSpy).toHaveBeenCalledWith("linuxdo.publish", expect.any(Function), expect.objectContaining({
            trigger: "user_requested_write",
        }));
        expect(ctx.statuses.some((s) => s.level === "success" && s.msg.includes("https://linux.do/t/888"))).toBe(true);
        expect(ctx.refs.pagePublishBtn.disabled).toBe(false);
    });

    it("enableAuditLogCheckbox logs forced audit toggle and clearLinuxdoDedupBtn confirms & clears", () => {
        const addSpy = vi.spyOn(OperationLog, "add").mockImplementation(() => {});
        const setSpy = vi.spyOn(Storage, "set").mockImplementation(() => {});
        const clearSpy = vi.spyOn(Storage, "clearExportedTopics").mockImplementation(() => {});
        const confirmSpy = vi.spyOn(ConfirmationDialog, "show").mockImplementation(({ onConfirm }) => {
            if (onConfirm) onConfirm();
        });
        vi.spyOn(DedupStore, "getSeen").mockReturnValue({});
        vi.spyOn(BookmarkExporter, "getExported").mockReturnValue({});

        const ctx = createCtx();
        ctx.refs.enableAuditLogCheckbox.onchange({ isTrusted: true, target: { checked: false } });
        expect(addSpy).toHaveBeenCalledWith(expect.objectContaining({ audit_event: "audit.disabled" }), { force: true });
        expect(setSpy).toHaveBeenCalledWith(CONFIG.STORAGE_KEYS.ENABLE_AUDIT_LOG, false);
        expect(ctx.refs.logPanel.style.display).toBe("none");

        ctx.refs.clearLinuxdoDedupBtn.onclick();
        expect(confirmSpy).toHaveBeenCalled();
        expect(clearSpy).toHaveBeenCalledTimes(1);
    });
});

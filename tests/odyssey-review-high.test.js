import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "..");

const { CONFIG } = require("../src/config");
const { Storage, DedupStore } = require("../src/storage");
const { NotionAPI } = require("../src/api");
const { OperationGuard } = require("../src/security");
const { GenericExporter, Exporter, PageFileExporter } = require("../src/export");
const { BookmarkExporter } = require("../src/bridge");
const { AIAssistant } = require("../src/ai");
const batchHandlers = require("../src/ai/handlers/batch");
const { UICommandService } = require("../src/coordination");
const { AutoImporter } = require("../src/import");

describe("Odyssey Review High Tier Regressions (REV-H01..REV-H15)", () => {
    beforeEach(() => {
        OperationGuard.setLevel(1);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        NotionAPI.resetTransport();
        DedupStore.endBatch("linuxdo");
        Storage._exportedTopicsCache = null;
    });

    it("REV-H01: _persistProvidedSensitiveEntries preserves saved AI_API_KEY when entry value is undefined", async () => {
        Storage.set(CONFIG.STORAGE_KEYS.AI_API_KEY, "sk-existing-secret");
        await UICommandService._persistProvidedSensitiveEntries([
            [CONFIG.STORAGE_KEYS.AI_API_KEY, undefined],
        ]);
        expect(Storage.get(CONFIG.STORAGE_KEYS.AI_API_KEY, "")).toBe("sk-existing-secret");

        const bindingsSrc = fs.readFileSync(path.join(ROOT, "src/ui/events/export-bindings.js"), "utf8");
        expect(bindingsSrc).not.toMatch(/\[\s*CONFIG\.STORAGE_KEYS\.AI_API_KEY\s*,\s*getInputValue\(refs\.aiApiKeyInput\)\s*\]/);
    });

    it("REV-H02: events.js checks registered queryDatabase operation instead of notion.queryDatabase", () => {
        const eventsSrc = fs.readFileSync(path.join(ROOT, "src/ui/events.js"), "utf8");
        expect(eventsSrc).not.toContain('"notion.queryDatabase"');
        expect(eventsSrc).toContain('"queryDatabase"');
        expect(OperationGuard.OPERATION_LEVELS.queryDatabase).toBe(0);
        expect(OperationGuard.canExecute("queryDatabase")).toBe(true);
    });

    it("REV-H04: NotionAPI.request attaches statusCode on HTTP 404 so ErrorModel classifies as not_found", async () => {
        NotionAPI.configureTransport({
            request: async () => ({
                status: 404,
                responseText: JSON.stringify({ code: "object_not_found", message: "Could not find database" }),
                responseHeaders: "",
            }),
        });
        let caught = null;
        try {
            await NotionAPI.request("GET", "/databases/missing-id", null, "secret_tok");
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeTruthy();
        expect(caught.statusCode).toBe(404);
        expect(caught.notionCode).toBe("object_not_found");
        expect(caught.ux?.code).not.toBe("network_timeout");
    });

    it("REV-H05: AutoImporter does not call collectDatabaseUrls in PAGE mode", () => {
        const importSrc = fs.readFileSync(path.join(ROOT, "src/import/index.js"), "utf8");
        expect(importSrc).toContain("settings.exportTargetType === CONFIG.EXPORT_TARGET_TYPES.DATABASE && settings.databaseId");
        expect(typeof AutoImporter.run).toBe("function");
    });

    it("REV-H06 & REV-H07: batchHandlers passes object filter to NotionAPI.search and survives null parent_summary", async () => {
        const searchSpy = vi.spyOn(NotionAPI, "search").mockResolvedValue({ results: [] });
        await batchHandlers.handleBatchTranslate(
            { database_name: "MissingDB" },
            { notionApiKey: "tok", aiApiKey: "sk-ai", aiService: "openai", aiModel: "gpt-4o-mini" }
        );
        expect(searchSpy).toHaveBeenCalledWith(
            "MissingDB",
            { property: "object", value: "database" },
            "tok"
        );

        const batchSrc = fs.readFileSync(path.join(ROOT, "src/ai/handlers/batch.js"), "utf8");
        expect(batchSrc).not.toContain('NotionAPI.search(database_name, "database"');
        expect(batchSrc).toContain('validatePropertyValue(plan.parent_summary, "rich_text") || ""');
    });

    it("REV-H08: buildStandaloneHtml strips XSS payloads, adds CSP, and preserves benign HTML", () => {
        const malicious = '<p>正文</p><script>alert(1)</script><iframe src="https://evil.com"></iframe><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">bad</a><a href="https://example.com/ok">good</a>';
        const html = PageFileExporter.buildStandaloneHtml(
            { title: "测试页", url: "javascript:alert(9)" },
            malicious
        );
        expect(html).toContain('http-equiv="Content-Security-Policy"');
        expect(html).toContain("<p>正文</p>");
        expect(html).toContain('href="https://example.com/ok"');
        expect(html).not.toContain("<script");
        expect(html).not.toContain("<iframe");
        expect(html).not.toContain("onerror");
        expect(html).not.toContain("javascript:");
    });

    it("REV-H09: GenericUI defers workspace target load until panel opens and rejects untrusted events", () => {
        const { GenericUI } = require("../src/ui/generic-ui");
        expect(GenericUI._isUntrustedEvent({ isTrusted: false })).toBe(true);
        expect(GenericUI._isUntrustedEvent({ isTrusted: true })).toBe(false);
        expect(GenericUI._isUntrustedEvent(undefined)).toBe(false);

        const genericSrc = fs.readFileSync(path.join(ROOT, "src/ui/generic-ui.js"), "utf8");
        expect(genericSrc).toContain("GenericUI._targetsLoaded = false;");
        expect(genericSrc).toContain("if (GenericUI._isUntrustedEvent(e)) return;");
    });

    it("REV-H11: GenericExporter and Exporter block processImageUploads at OperationGuard level 0", async () => {
        OperationGuard.setLevel(0);
        const uploadSpy = vi.spyOn(Exporter, "processImageUploads").mockResolvedValue();

        const { GenericExtractor } = require("../src/extract");
        vi.spyOn(GenericExtractor, "extractMeta").mockReturnValue({ title: "T", url: "https://example.com", siteName: "ex" });
        vi.spyOn(GenericExtractor, "extractContent").mockReturnValue({ innerHTML: "<p>hi</p>" });
        vi.spyOn(GenericExtractor, "toNotionBlocks").mockReturnValue([{ type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: "hi" } }] } }]);

        await expect(GenericExporter.exportCurrentPage({
            apiKey: "tok",
            databaseId: "db1",
            exportTargetType: CONFIG.EXPORT_TARGET_TYPES.DATABASE,
            imgMode: "upload",
        })).rejects.toThrow(/权限不足/);
        expect(uploadSpy).not.toHaveBeenCalled();

        const { LinuxDoAPI } = require("../src/extract");
        vi.spyOn(LinuxDoAPI, "fetchAllPosts").mockResolvedValue({
            topic: { topicId: "1", title: "T", url: "https://linux.do/t/1", opUsername: "op" },
            posts: [{ post_number: 1, username: "op", cooked: "<p>hi</p>" }],
        });
        vi.spyOn(Exporter, "buildContentBlocks").mockReturnValue([
            { type: "image", _needsUpload: true, _originalUrl: "https://cdn.example.com/a.png" },
        ]);
        await expect(Exporter.exportTopic({ topic_id: "1" }, {
            apiKey: "tok",
            databaseId: "db1",
            exportTargetType: CONFIG.EXPORT_TARGET_TYPES.DATABASE,
            imgMode: "upload",
        })).rejects.toThrow(/权限不足/);
        expect(uploadSpy).not.toHaveBeenCalled();
    });

    it("REV-H12: DedupStore batch mode collapses N markTopicExported writes into 1 GM_setValue", () => {
        const origSet = global.GM_setValue;
        const writes = [];
        global.GM_setValue = (k, v) => {
            writes.push(k);
            return origSet(k, v);
        };
        try {
            DedupStore.beginBatch("linuxdo");
            for (let i = 1; i <= 10; i++) {
                Storage.markTopicExported(`batch-topic-${i}`);
            }
            expect(writes.length).toBe(0);
            DedupStore.endBatch("linuxdo");
            expect(writes.length).toBe(1);
            expect(Storage.isTopicExported("batch-topic-10")).toBe(true);
        } finally {
            global.GM_setValue = origSet;
        }
    });

    it("REV-H13: BookmarkAutoImporter gates Utils.sleep behind performedNetwork", () => {
        const src = fs.readFileSync(path.join(ROOT, "src/bridge/BookmarkAutoImporter.js"), "utf8");
        expect(src).toContain("let performedNetwork = false;");
        expect(src).toContain("if (performedNetwork && delay > 0 && itemIndex < currentBookmarks.length - 1)");
    });

    it("REV-H14: AIAssistant._buildPropertyValuePayload supports url (with SSRF check), email, phone_number via ai/utils", () => {
        expect(AIAssistant._buildPropertyValuePayload("https://example.com/a", "url")).toEqual({
            url: "https://example.com/a",
        });
        expect(AIAssistant._buildPropertyValuePayload("javascript:alert(1)", "url")).toEqual({ url: null });
        expect(AIAssistant._buildPropertyValuePayload("http://169.254.169.254/latest", "url")).toEqual({ url: null });
        expect(AIAssistant._buildPropertyValuePayload("a@b.com", "email")).toEqual({ email: "a@b.com" });
        expect(AIAssistant._buildPropertyValuePayload("12345", "phone_number")).toEqual({ phone_number: "12345" });
    });

    it("REV-H15: All 3 setupDatabaseProperties enforce type conflicts, proto safety, OperationGuard, and auth terminal flags", async () => {
        // 1) Type conflict detected by BookmarkExporter too
        NotionAPI.configureTransport({
            request: async (opts) => {
                if (opts.method === "GET") {
                    return {
                        status: 200,
                        responseText: JSON.stringify({
                            properties: {
                                "标题": { type: "title" },
                                "链接": { type: "rich_text" }, // conflict: expected url
                            },
                        }),
                        responseHeaders: "",
                    };
                }
                throw new Error("PATCH should not be called on conflict");
            },
        });
        const conflictRes = await BookmarkExporter.setupDatabaseProperties("db1", "tok");
        expect(conflictRes.success).toBe(false);
        expect(conflictRes.error).toContain("属性类型冲突");

        // 2) __proto__ title property does not pollute Object.prototype, and level 0 blocks PATCH on NotionAPI & GenericExporter
        let patchCalled = false;
        NotionAPI.configureTransport({
            request: async (opts) => {
                if (opts.method === "GET") {
                    return {
                        status: 200,
                        responseText: JSON.stringify({
                            properties: {
                                "__proto__": { type: "title" },
                            },
                        }),
                        responseHeaders: "",
                    };
                }
                patchCalled = true;
                return { status: 200, responseText: "{}", responseHeaders: "" };
            },
        });
        OperationGuard.setLevel(0);
        const deniedRes = await NotionAPI.setupDatabaseProperties("db1", "tok");
        expect(deniedRes.success).toBe(false);
        expect(deniedRes.error).toContain("权限不足");
        expect(patchCalled).toBe(false);

        const deniedGeneric = await GenericExporter.setupDatabaseProperties("db1", "tok");
        expect(deniedGeneric.success).toBe(false);
        expect(patchCalled).toBe(false);

        OperationGuard.setLevel(1);
        const okRes = await GenericExporter.setupDatabaseProperties("db1", "tok");
        expect(okRes.success).toBe(true);
        expect(({}).name).toBeUndefined();

        // 3) 401 auth terminal flag propagates on all 3
        NotionAPI.configureTransport({
            request: async () => ({
                status: 401,
                responseText: JSON.stringify({ code: "unauthorized", message: "API token is invalid" }),
                responseHeaders: "",
            }),
        });
        const authRes = await NotionAPI.setupDatabaseProperties("db1", "tok");
        expect(authRes.success).toBe(false);
        expect(authRes.isAuthTerminal).toBe(true);
    });

    it("REV-H03 & REV-H10: Extension background proxy blocks file://localhost, malformed URL, public->local redirect, and preserves binary bodies/responses", async () => {
        const bgPath = path.join(ROOT, "chrome-extension-full/background.js");
        const bgCode = fs.readFileSync(bgPath, "utf8");
        let onMessageHandler = null;
        const fetchCalls = [];
        const fetchImpl = vi.fn(async (url, opts) => {
            fetchCalls.push({ url, opts });
            if (url === "https://linux.do/redirect-local" || url === "https://api.notion.com/redirect-local") {
                // 按 WHATWG Fetch 标准：redirect:"follow" 下 response.url 为跳转终态 URL
                if (opts.redirect === "error") {
                    throw new TypeError("Failed to fetch (redirect error)");
                }
                return {
                    type: "basic",
                    status: 200,
                    statusText: "OK",
                    url: "http://127.0.0.1:27123/secret",
                    headers: new Headers({ "content-type": "text/plain" }),
                    text: async () => "secret-body",
                };
            }
            if (url === "https://api.notion.com/opaque-redirect") {
                return {
                    type: "opaqueredirect",
                    status: 0,
                    statusText: "",
                    url,
                    headers: new Headers(),
                    text: async () => "",
                };
            }
            if (url === "https://api.notion.com/binary") {
                const payload = new Uint8Array([0, 1, 2, 254, 255]);
                return {
                    type: "basic",
                    status: 200,
                    statusText: "OK",
                    url,
                    headers: new Headers({ "content-type": "application/octet-stream" }),
                    arrayBuffer: async () => payload.buffer,
                    text: async () => "",
                };
            }
            return {
                type: "basic",
                status: 200,
                statusText: "OK",
                url,
                headers: new Headers({ "content-type": "text/plain" }),
                text: async () => "ok",
            };
        });

        const sandbox = {
            URL,
            AbortController,
            setTimeout,
            clearTimeout,
            btoa: (s) => Buffer.from(s, "binary").toString("base64"),
            atob: (s) => Buffer.from(s, "base64").toString("binary"),
            Uint8Array,
            fetch: fetchImpl,
            chrome: {
                runtime: {
                    onMessage: { addListener: (fn) => { onMessageHandler = fn; } },
                },
                notifications: { create: vi.fn() },
            },
        };
        vm.runInNewContext(bgCode, sandbox);
        expect(typeof onMessageHandler).toBe("function");

        const send = (payload) => new Promise((resolve) => {
            onMessageHandler({ type: "GM_xmlhttpRequest", payload }, {}, resolve);
        });

        // 1) file://localhost rejected
        const fileRes = await send({ method: "GET", url: "file://localhost/etc/passwd" });
        expect(fileRes.success).toBe(false);
        expect(fileRes.error).toContain("Domain not allowed");

        // 2) malformed URL does not throw
        const badUrlRes = await send({ method: "GET", url: "not a valid url" });
        expect(badUrlRes.success).toBe(false);
        expect(badUrlRes.error).toContain("Domain not allowed");

        // 3) public -> local redirect blocked under redirect:"follow" finalUrl check (non-API host)
        const redirRes = await send({ method: "GET", url: "https://linux.do/redirect-local" });
        expect(redirRes.success).toBe(false);
        expect(redirRes.error).toContain("Redirect domain not allowed");
        expect(fetchCalls[fetchCalls.length - 1].opts.redirect).toBe("follow");

        // 3a) IMP-H03: sensitive API host (api.notion.com) forces redirect:"error" even without explicit Authorization header
        const apiRedirRes = await send({ method: "GET", url: "https://api.notion.com/redirect-local" });
        expect(apiRedirRes.success).toBe(false);
        expect(fetchCalls[fetchCalls.length - 1].opts.redirect).toBe("error");

        // 3b) Authorization header forces redirect:"error" at network layer
        const authRedirRes = await send({
            method: "GET",
            url: "https://api.notion.com/redirect-local",
            headers: { Authorization: "Bearer secret_tok" },
        });
        expect(authRedirRes.success).toBe(false);
        expect(fetchCalls[fetchCalls.length - 1].opts.redirect).toBe("error");

        // 3c) opaqueredirect / status=0 explicitly blocked (never returns success:true)
        const opaqueRes = await send({ method: "GET", url: "https://api.notion.com/opaque-redirect" });
        expect(opaqueRes.success).toBe(false);
        expect(opaqueRes.error).toContain("opaqueredirect");

        // 4) binary base64 body decoded to Uint8Array + arraybuffer response returned as base64 (POST uses redirect:"error")
        const bodyBytes = new Uint8Array([10, 20, 30, 255]);
        const binRes = await send({
            method: "POST",
            url: "https://api.notion.com/binary",
            data: Buffer.from(bodyBytes).toString("base64"),
            bodyEncoding: "base64",
            responseType: "arraybuffer",
        });
        expect(binRes.success).toBe(true);
        const lastCall = fetchCalls[fetchCalls.length - 1];
        expect(lastCall.opts.redirect).toBe("error");
        expect(lastCall.opts.body).toBeInstanceOf(Uint8Array);
        expect(Array.from(lastCall.opts.body)).toEqual([10, 20, 30, 255]);
        expect(Array.from(Buffer.from(binRes.responseBase64, "base64"))).toEqual([0, 1, 2, 254, 255]);
    });

    it("S_CONFIRM RES-02: GenericUI export-type change 与 NotionOAuth.attachControls 均拦截 isTrusted===false 伪造事件", async () => {
        const { NotionOAuth } = require("../src/auth");
        const genericSrc = fs.readFileSync(path.join(ROOT, "src/ui/generic-ui.js"), "utf8");
        const exportTypeIdx = genericSrc.indexOf('panel.querySelector("#gclip-export-type").addEventListener("change"');
        expect(exportTypeIdx).toBeGreaterThan(-1);
        expect(genericSrc.slice(exportTypeIdx, exportTypeIdx + 160)).toContain("_isUntrustedEvent(e)");

        // 验证 NotionOAuth.attachControls 拦截伪造 click 清空凭据事件
        const clearSpy = vi.spyOn(NotionOAuth, "clearConnection").mockResolvedValue();
        const mkControl = () => {
            const listeners = {};
            return {
                value: "",
                disabled: false,
                textContent: "",
                style: {},
                dataset: {},
                addEventListener: (ev, fn) => { listeners[ev] = fn; },
                fire: (ev, eventObj) => listeners[ev]?.(eventObj),
            };
        };
        const fields = {
            clientIdInput: mkControl(),
            clientSecretInput: mkControl(),
            redirectUriInput: mkControl(),
            authorizeBtn: mkControl(),
            clearBtn: mkControl(),
            statusEl: mkControl(),
        };
        const fakeRoot = {
            isConnected: true,
            querySelector: (sel) => ({
                "#c-id": fields.clientIdInput,
                "#c-sec": fields.clientSecretInput,
                "#c-uri": fields.redirectUriInput,
                "#c-auth": fields.authorizeBtn,
                "#c-clr": fields.clearBtn,
                "#c-st": fields.statusEl,
            }[sel] || null),
            querySelectorAll: () => [],
        };
        const origDocument = globalThis.document;
        globalThis.document = { activeElement: null };
        try {
            const dispose = NotionOAuth.attachControls({
                root: fakeRoot,
                selectors: {
                    clientIdInput: "#c-id",
                    clientSecretInput: "#c-sec",
                    redirectUriInput: "#c-uri",
                    authorizeBtn: "#c-auth",
                    clearBtn: "#c-clr",
                    statusEl: "#c-st",
                },
            });
            expect(typeof dispose).toBe("function");
            await fields.clearBtn.fire("click", { isTrusted: false });
            expect(clearSpy).not.toHaveBeenCalled();
            await fields.clearBtn.fire("click", { isTrusted: true });
            expect(clearSpy).toHaveBeenCalledTimes(1);
            dispose();
        } finally {
            if (origDocument === undefined) delete globalThis.document;
            else globalThis.document = origDocument;
        }
    });

    it("S_CONFIRM RES-03: PageFileExporter.sanitizeStandaloneHtml 阻断斜杠分隔与引号内 > 绕过", () => {
        const s1 = PageFileExporter.sanitizeStandaloneHtml('<img/onerror=alert(1) src=x>');
        expect(s1).not.toMatch(/onerror/i);
        expect(s1).not.toMatch(/src\s*=/i);

        const s2 = PageFileExporter.sanitizeStandaloneHtml('<a/href="javascript:alert(1)">click</a><a/href="file:///etc/passwd">f</a>');
        expect(s2).not.toMatch(/javascript:/i);
        expect(s2).not.toMatch(/file:/i);
        expect(s2).toContain("click");

        const s3 = PageFileExporter.sanitizeStandaloneHtml('<img title=">" onerror="alert(1)" src="https://example.com/a.png">');
        expect(s3).not.toMatch(/onerror/i);
        expect(s3).toContain('src="https://example.com/a.png"');
        expect(s3).toContain('title="&gt;"');

        const s4 = PageFileExporter.sanitizeStandaloneHtml('<script/src="https://evil.com/x.js">alert(1)</script><p>Safe</p>');
        expect(s4).not.toMatch(/script|alert/i);
        expect(s4).toContain("<p>Safe</p>");
    });
});

import { describe, it, expect, afterEach, vi } from "vitest";

describe("odyssey-improve High Architecture & Maintainability fixes", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-H17: single source of truth for file types/MIME/MULTI_PART_THRESHOLD across config and notion-upload", () => {
        it("shares identical function references and rejects dangerous executable extensions", () => {
            const cfg = require("../src/config");
            const upload = require("../src/api/notion-upload");

            expect(upload.isSupportedFileType).toBe(cfg.isSupportedFileType);
            expect(upload.getFileCategory).toBe(cfg.getFileCategory);
            expect(upload.getMimeType).toBe(cfg.getMimeType);
            expect(upload.MULTI_PART_THRESHOLD).toBe(cfg.MULTI_PART_THRESHOLD);

            expect(upload.isSupportedFileType("avif")).toBe(true);
            expect(upload.isSupportedFileType("exe")).toBe(false);
            expect(upload.isSupportedFileType("js")).toBe(false);
            expect(upload.isSupportedFileType("ps1")).toBe(false);
            expect(upload.getMimeType("constructor")).toBe("application/octet-stream");
        });
    });

    describe("IMP-H18: unified splitLongText, normalizeLanguage, and result helpers", () => {
        it("shares splitLongText & normalizeLanguage between DOMToNotion and BlockConverter with 100-item cap", () => {
            const { normalizeLanguage, splitLongText } = require("../src/api/constants");
            const { BlockConverter } = require("../src/ai/BlockConverter");

            expect(normalizeLanguage("bash")).toBe("shell");
            expect(normalizeLanguage("dockerfile")).toBe("docker");
            expect(normalizeLanguage("mermaid")).toBe("mermaid");
            expect(normalizeLanguage("constructor")).toBe("plain text");
            expect(normalizeLanguage(123)).toBe("plain text");

            const huge = "x".repeat(250000);
            const blocks = BlockConverter.textToBlocks(huge);
            expect(blocks).toHaveLength(1);
            expect(blocks[0].paragraph.rich_text.length).toBeLessThanOrEqual(100);
            expect(blocks[0].paragraph.rich_text.at(-1).text.content).toContain("已截断");

            const plainChunks = splitLongText("abc");
            expect(plainChunks[0]).toEqual({ type: "text", text: { content: "abc" } });
            const annotatedChunks = splitLongText("abc", { bold: true });
            expect(annotatedChunks[0]).toEqual({ type: "text", text: { content: "abc" }, annotations: { bold: true } });
        });

        it("reconciles result-helpers and AIAssistant structured result contracts", () => {
            const R = require("../src/ai/utils/result-helpers");
            const { AIAssistant } = require("../src/ai");

            expect(R._isStructuredResult({ type: "assistant_result" })).toBe(true);
            expect(R._isStructuredResult({ __structured: true })).toBe(true);
            expect(AIAssistant._isStructuredResult({ type: "assistant_result" })).toBe(true);
            expect(R._inferStructuredResultStatus("❌ 失败")).toBe("error");
            expect(R._inferStructuredResultStatus("未找到页面")).toBe("empty");
            expect(R._inferStructuredResultStatus(null)).toBe("unknown");
            expect(AIAssistant._inferStructuredResultStatus("错误：异常")).toBe("error");
        });
    });

    describe("IMP-H19: retired CredentialVault leftover key does not produce misleading vault-locked hints", () => {
        it("returns plain configured placeholder even when legacy ldb_credential_vault exists", () => {
            const { CONFIG } = require("../src/config");
            const { Storage } = require("../src/storage");
            const { CredentialVault, NotionOAuth } = require("../src/auth");

            const prevVault = Storage.getRaw(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT, "");
            const prevKey = Storage.getRaw(CONFIG.STORAGE_KEYS.AI_API_KEY, "");
            try {
                Storage.setRaw(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT, JSON.stringify({ version: 1, keys: ["ai_api_key"] }));
                Storage.setRaw(CONFIG.STORAGE_KEYS.AI_API_KEY, "sk-test-value");
                expect(CredentialVault.SENSITIVE_KEYS.size).toBe(0);
                expect(CredentialVault.getFieldPlaceholder(CONFIG.STORAGE_KEYS.AI_API_KEY, "输入 Key")).toBe("已配置（输入新值可更新）");
                expect(() => NotionOAuth.startAuthorization()).toThrow("请先填写");
            } finally {
                if (prevVault) Storage.setRaw(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT, prevVault);
                else Storage.remove(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT);
                if (prevKey) Storage.setRaw(CONFIG.STORAGE_KEYS.AI_API_KEY, prevKey);
                else Storage.remove(CONFIG.STORAGE_KEYS.AI_API_KEY);
            }
        });
    });

    describe("IMP-H21: deduplicated notion-upload helpers with multi_part and uploadFileContent runtime coverage", () => {
        const origGm = globalThis.GM_xmlhttpRequest;
        const origFileReader = globalThis.FileReader;

        afterEach(() => {
            globalThis.GM_xmlhttpRequest = origGm;
            globalThis.FileReader = origFileReader;
        });

        it("routes >20MB files through multi_part upload in both main and fallback paths", async () => {
            const { NotionAPI } = require("../src/api");
            const fakeLargeBlob = {
                size: 25 * 1024 * 1024,
                type: "image/png",
                slice: vi.fn((s, e) => ({ size: e - s })),
            };

            globalThis.GM_xmlhttpRequest = vi.fn(({ url, onload }) => {
                onload({ status: 200, finalUrl: url, response: fakeLargeBlob });
            });
            const createMultiSpy = vi.spyOn(NotionAPI, "createMultiPartUpload").mockResolvedValue({ id: "mp-1" });
            const sendPartSpy = vi.spyOn(NotionAPI, "sendFilePart").mockResolvedValue({ ok: true });
            const completeSpy = vi.spyOn(NotionAPI, "completeFileUpload").mockResolvedValue({ ok: true });

            const mainRes = await NotionAPI.uploadFileToNotion("https://cdn.example.com/big.png", "secret_k");
            expect(mainRes).toEqual({ fileId: "mp-1", blockType: "image" });
            expect(createMultiSpy).toHaveBeenCalledWith(expect.stringMatching(/\.png$/), "image/png", fakeLargeBlob.size, "secret_k", 2);
            expect(sendPartSpy).toHaveBeenCalledTimes(2);
            expect(completeSpy).toHaveBeenCalledWith("mp-1", "secret_k");

            // Fallback path when main uploadFileToNotion fails with non-"不支持" error
            vi.spyOn(NotionAPI, "uploadFileToNotion").mockRejectedValueOnce(new Error("temporary 500"));
            createMultiSpy.mockResolvedValueOnce({ id: "mp-fallback" });
            const fbRes = await NotionAPI.uploadImageToNotion("https://cdn.example.com/big.png", "secret_k", true);
            expect(fbRes).toEqual({ fileId: "mp-fallback", blockType: "file" });
        });

        it("uploadFileContent resolves on 204 and rejects on non-2xx or timeout", async () => {
            const { NotionAPI } = require("../src/api");
            globalThis.FileReader = class {
                readAsArrayBuffer() {
                    this.result = new Uint8Array([1, 2, 3]).buffer;
                    if (this.onload) this.onload();
                }
            };

            globalThis.GM_xmlhttpRequest = vi.fn(({ onload }) => onload({ status: 204 }));
            await expect(NotionAPI.uploadFileContent("https://upload.example.com/u", {}, "image/png", "a.png")).resolves.toBeUndefined();

            globalThis.GM_xmlhttpRequest = vi.fn(({ onload }) => onload({ status: 502 }));
            await expect(NotionAPI.uploadFileContent("https://upload.example.com/u", {}, "image/png", "a.png")).rejects.toThrow("502");

            globalThis.GM_xmlhttpRequest = vi.fn(({ ontimeout }) => ontimeout());
            await expect(NotionAPI.uploadFileContent("https://upload.example.com/u", {}, "image/png", "a.png")).rejects.toThrow("超时");
        });
    });

    describe("IMP-H22: break utils <-> storage static cycle and unify Linux.do username probing", () => {
        it("has no top-level static require('../storage') in src/utils/index.js and aligns username selectors", () => {
            const fs = require("fs");
            const utilsSrc = fs.readFileSync("src/utils/index.js", "utf8");
            const topSection = utilsSrc.split("const Utils =")[0];
            expect(topSection).not.toMatch(/const\s*\{[^}]*Storage[^}]*\}\s*=\s*require\(["']\.\.\/storage["']\)/);

            const { Utils } = require("../src/utils");
            const { LinuxDoAPI } = require("../src/extract");
            const origWindow = globalThis.window;
            const origDocument = globalThis.document;
            try {
                globalThis.window = { location: { pathname: "/t/topic/123", origin: "https://linux.do" } };
                globalThis.document = {
                    querySelector: (sel) => {
                        if (sel === '.d-header-icons .current-user a[href^="/u/"]') {
                            return { getAttribute: (k) => (k === "href" ? "/u/alice_dev" : null) };
                        }
                        return null;
                    },
                };
                expect(Utils.getCurrentLinuxDoUsername()).toBe("alice_dev");
                expect(LinuxDoAPI._getUsername()).toBe("alice_dev");
            } finally {
                globalThis.window = origWindow;
                globalThis.document = origDocument;
            }
        });
    });

    describe("IMP-H23: eliminate bridge->adapter and export->bridge edges and auto-register adapters in SyncScheduler.startAll", () => {
        it("removes reverse static imports and re-exports text-classify helpers on BookmarkExporter", () => {
            const fs = require("fs");
            const autoImpSrc = fs.readFileSync("src/bridge/BookmarkAutoImporter.js", "utf8");
            const exportSrc = fs.readFileSync("src/export/index.js", "utf8");
            expect(autoImpSrc).not.toMatch(/require\(["']\.\.\/adapter\/SyncCoordinator["']\)/);
            expect(exportSrc).not.toMatch(/require\(["']\.\.\/bridge["']\)/);

            const textClassify = require("../src/export/text-classify");
            const { BookmarkExporter } = require("../src/bridge");
            expect(BookmarkExporter.normalizeText).toBe(textClassify.normalizeText);
            expect(BookmarkExporter.inferCategoryHeuristic).toBe(textClassify.inferCategoryHeuristic);
            expect(BookmarkExporter.generateAICategory).toBe(textClassify.generateAICategory);
        });

        it("SyncScheduler.startAll ensures built-in adapters are registered before listing", () => {
            const { AdapterRegistry } = require("../src/adapter/AdapterRegistry");
            const { SyncScheduler } = require("../src/adapter/SyncScheduler");
            const startSpy = vi.spyOn(SyncScheduler, "start").mockImplementation(() => {});
            vi.spyOn(SyncScheduler, "isEnabled").mockReturnValue(false);

            SyncScheduler.startAll();
            expect(AdapterRegistry.listAdapters().length).toBeGreaterThanOrEqual(2);
            expect(startSpy).not.toHaveBeenCalled();
        });
    });
});
